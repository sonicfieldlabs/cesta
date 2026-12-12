import type { Locale } from '@cesta/domain'
import { birdnetAnalysisAvailable, BIRDNET_MANIFEST } from './birdnetManifest.js'
import {
  allowedSpecies,
  BIRDNET_RATE,
  BIRDNET_WINDOW,
  birdnetWeek,
  createMonoResampler,
  createWindower,
  parseLabels,
  summarizeDetections,
  type BirdnetAnalysisResult,
  type BirdnetLabel,
  type BirdnetWindowPrediction,
} from './birdnetLogic.js'
import type { GraphModel, LayersModel, Tensor } from '@tensorflow/tfjs'
import {
  getBirdnetInstallStatus,
  readCachedBirdnetBytes,
  readCachedBirdnetText,
} from './birdnetStorage.js'
import { birdnetModelHandler, loadTensorflow, selectBirdnetBackend, type Tf } from './birdnetTf.js'
import { translate } from '@cesta/i18n'

export interface BirdnetRunRequest {
  machineProcessingAllowed: boolean
  signal?: AbortSignal
  pcmSamples: Float32Array | Int16Array
  sampleRate: number
  channels: number
  minConfidence: number
  useGeoFilter: boolean
  coordinates?: { lat: number; lng: number }
  recordedAt?: Date
  locale: Locale
  onProgress?: (stage: 'model' | 'analyzing', percent: number) => void
}

export type BirdnetInferenceRunner = (request: BirdnetRunRequest) => Promise<BirdnetAnalysisResult>

let customRunner: BirdnetInferenceRunner | null = null

export function setBirdnetInferenceRunner(runner: BirdnetInferenceRunner | null): void {
  customRunner = runner
}

export async function decodeAudioUrlToPcm(
  audioUrl: string,
): Promise<{ samples: Float32Array; sampleRate: number; channels: number }> {
  if (typeof AudioContext === 'undefined') {
    throw new Error('AudioContext is required to decode audio for BirdNET analysis.')
  }
  const response = await fetch(audioUrl)
  if (!response.ok) throw new Error(`Unable to fetch audio for BirdNET (${response.status}).`)
  const buffer = await response.arrayBuffer()
  const ctx = new AudioContext()
  try {
    const decoded = await ctx.decodeAudioData(buffer.slice(0))
    const channels = decoded.numberOfChannels
    const frames = decoded.length
    const interleaved = new Float32Array(frames * channels)
    for (let ch = 0; ch < channels; ch += 1) {
      const channelData = decoded.getChannelData(ch)
      for (let i = 0; i < frames; i += 1) {
        interleaved[i * channels + ch] = channelData[i]!
      }
    }
    return { samples: interleaved, sampleRate: decoded.sampleRate, channels }
  } finally {
    await ctx.close().catch(() => undefined)
  }
}

/** Scores for a batch of 3-second windows at 48 kHz, one row of class scores per window. */
export type BirdnetPredictBatch = (windows: Float32Array, count: number) => Promise<number[][]>

export interface BirdnetPcmAnalysis {
  request: Pick<
    BirdnetRunRequest,
    'pcmSamples' | 'sampleRate' | 'channels' | 'minConfidence' | 'locale' | 'onProgress' | 'signal'
  >
  predict: BirdnetPredictBatch
  labelsEn: readonly BirdnetLabel[]
  labelsEs: readonly BirdnetLabel[]
  /** Area-model scores per class for the place and week, or null to skip the filter. */
  geoscores: number[] | null
  week: number
  runtime: string
  batchSize?: number
  now?: () => Date
}

/** Window scores kept per window: classes at or above this score, best first, at most ten. */
const WINDOW_SCORE_FLOOR = 0.1
const WINDOW_TOP = 10

/**
 * The analysis itself, independent of how the model is loaded: resample to 48 kHz mono, cut
 * 3-second windows, score them in batches and summarise the detections.
 */
export async function analyzePcmWithBirdnet(
  input: BirdnetPcmAnalysis,
): Promise<BirdnetAnalysisResult> {
  const { request, predict } = input
  const resample = createMonoResampler(request.sampleRate, request.channels)
  const windower = createWindower(BIRDNET_WINDOW)
  const resampled = resample(request.pcmSamples)
  const allWindows = [...windower.push(resampled), ...windower.finish()]

  const predictions: BirdnetWindowPrediction[] = []
  const batchSize = input.batchSize ?? 4
  for (let start = 0; start < allWindows.length; start += batchSize) {
    request.signal?.throwIfAborted()
    const slice = allWindows.slice(start, start + batchSize)
    const flat = new Float32Array(slice.length * BIRDNET_WINDOW)
    slice.forEach((win, i) => flat.set(win, i * BIRDNET_WINDOW))
    const rows = await predict(flat, slice.length)
    request.signal?.throwIfAborted()
    for (const row of rows) {
      const top: Array<[number, number]> = []
      for (let idx = 0; idx < row.length; idx += 1) {
        if (row[idx]! >= WINDOW_SCORE_FLOOR) top.push([idx, Math.round(row[idx]! * 1000) / 1000])
      }
      top.sort((a, b) => b[1] - a[1])
      predictions.push({
        startSec: predictions.length * (BIRDNET_WINDOW / BIRDNET_RATE),
        scores: top.slice(0, WINDOW_TOP),
      })
    }
    request.onProgress?.(
      'analyzing',
      Math.round(((start + slice.length) / Math.max(1, allWindows.length)) * 100),
    )
  }

  const allowed = allowedSpecies(input.geoscores)
  const species = summarizeDetections(predictions, {
    labelsEn: input.labelsEn,
    labelsEs: input.labelsEs,
    locale: request.locale,
    minConfidence: request.minConfidence,
    allowed,
  })

  return {
    model: BIRDNET_MANIFEST.model,
    modelVersion: BIRDNET_MANIFEST.modelVersion,
    analyzedAt: (input.now?.() ?? new Date()).toISOString(),
    minConfidence: request.minConfidence,
    geoFiltered: Boolean(allowed),
    week: input.week,
    runtime: input.runtime,
    species,
  }
}

/** Builds a batch predictor over a loaded BirdNET model. */
export function birdnetPredictor(tf: Tf, model: LayersModel): BirdnetPredictBatch {
  return async (windows, count) => {
    const input = tf.tensor2d(windows, [count, BIRDNET_WINDOW])
    const output = model.predict(input) as Tensor
    try {
      return (await output.array()) as number[][]
    } finally {
      input.dispose()
      output.dispose()
    }
  }
}

/** Area-model scores for a place and week, or null when the area model cannot run. */
export async function birdnetAreaScores(
  tf: Tf,
  area: GraphModel,
  coordinates: { lat: number; lng: number },
  week: number,
): Promise<number[]> {
  const geoInput = tf.tensor([[coordinates.lat, coordinates.lng, week]])
  const geoOut = area.predict(geoInput) as Tensor
  try {
    return Array.from(await geoOut.data())
  } finally {
    geoInput.dispose()
    geoOut.dispose()
  }
}

/**
 * Runs BirdNET 2.4 locally on the verified model in the browser cache. TensorFlow.js is loaded
 * on first use; WebGL is used where the runtime offers it, the CPU backend otherwise. A host
 * runner registered with `setBirdnetInferenceRunner` (tests) takes precedence.
 */
export async function runBirdnetAnalysis(
  request: BirdnetRunRequest,
): Promise<BirdnetAnalysisResult> {
  if (!request.machineProcessingAllowed || !birdnetAnalysisAvailable())
    throw new Error(translate(request.locale, 'thisItemSRightsRecordDoes'))
  request.signal?.throwIfAborted()
  if (customRunner) {
    return customRunner(request)
  }

  const status = await getBirdnetInstallStatus()
  if (!status.installed) {
    throw new Error(translate(request.locale, 'birdnet24IsNotInstalled'))
  }

  request.onProgress?.('model', 5)
  const tf = await loadTensorflow()
  const backend = await selectBirdnetBackend(tf)
  request.onProgress?.('model', 15)

  const model = await tf.loadLayersModel(birdnetModelHandler(readCachedBirdnetBytes))
  try {
    request.signal?.throwIfAborted()
    request.onProgress?.('model', 80)

    const week = request.recordedAt ? birdnetWeek(request.recordedAt) : birdnetWeek()
    let geoscores: number[] | null = null
    if (request.useGeoFilter && request.coordinates) {
      try {
        const area = await tf.loadGraphModel(
          birdnetModelHandler(readCachedBirdnetBytes, 'area-model/'),
        )
        try {
          geoscores = await birdnetAreaScores(tf, area, request.coordinates, week)
        } finally {
          area.dispose()
        }
      } catch {
        geoscores = null
      }
    }
    request.onProgress?.('model', 90)

    const [enText, esText] = await Promise.all([
      readCachedBirdnetText('labels/en_us.txt'),
      readCachedBirdnetText('labels/es.txt'),
    ])
    const labelsEn = enText ? parseLabels(enText) : []
    const labelsEs = esText ? parseLabels(esText) : labelsEn

    return await analyzePcmWithBirdnet({
      request,
      predict: birdnetPredictor(tf, model),
      labelsEn,
      labelsEs,
      geoscores,
      week,
      runtime: `tfjs-${backend}`,
    })
  } finally {
    model.dispose()
  }
}
