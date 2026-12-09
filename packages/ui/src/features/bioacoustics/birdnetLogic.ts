import {
  createStableId,
  type Annotation,
  type AudioAsset,
  type Item,
  type ListeningRecord,
  type ListeningStatement,
  type Locale,
  type StableId,
} from '@cesta/domain'
import { BIRDNET_MANIFEST } from './birdnetManifest.js'
import { translate } from '@cesta/i18n'

export const BIRDNET_RATE = 48_000
export const BIRDNET_WINDOW = 3 * BIRDNET_RATE
export const GEO_THRESHOLD = 0.03

export interface BirdnetLabel {
  scientific: string
  common: string
}

export interface BirdnetWindowPrediction {
  startSec: number
  scores: Array<[number, number]>
}

export interface BirdnetInterval {
  startSec: number
  endSec: number
  confidence: number
}

export interface BirdnetSpeciesSummary {
  index: number
  scientific: string
  common: string
  other: boolean
  maxConfidence: number
  detections: BirdnetInterval[]
}

export interface BirdnetAnalysisResult {
  model: string
  modelVersion: string
  analyzedAt: string
  minConfidence: number
  geoFiltered: boolean
  week?: number
  /** Where the model ran, for example `tfjs-webgl` or `tfjs-cpu`. */
  runtime?: string
  species: BirdnetSpeciesSummary[]
}

export const NON_AVIAN_LABELS: Readonly<Record<string, { en: string; es: string }>> = {
  Dog: { en: 'Dog', es: 'Perro' },
  Engine: { en: 'Engine', es: 'Motor' },
  Environmental: { en: 'Environmental', es: 'Ambiente' },
  Fireworks: { en: 'Fireworks', es: 'Pólvora' },
  Gun: { en: 'Gunshot', es: 'Disparo' },
  'Human non-vocal': { en: 'Human non-vocal', es: 'Sonido humano' },
  'Human vocal': { en: 'Human vocal', es: 'Voz humana' },
  'Human whistle': { en: 'Human whistle', es: 'Silbido humano' },
  Noise: { en: 'Noise', es: 'Ruido' },
  'Power tools': { en: 'Power tools', es: 'Herramienta eléctrica' },
  Siren: { en: 'Siren', es: 'Sirena' },
}

export function createMonoResampler(sampleRate: number, channels: number) {
  const step = sampleRate / BIRDNET_RATE
  let position = 0
  let previous = 0
  return (samples: Int16Array | Float32Array): Float32Array => {
    const frames = Math.floor(samples.length / channels)
    const mono = new Float32Array(frames)
    const isInt16 = samples instanceof Int16Array
    for (let frame = 0; frame < frames; frame += 1) {
      let sum = 0
      for (let ch = 0; ch < channels; ch += 1) {
        sum += samples[frame * channels + ch]!
      }
      mono[frame] = isInt16 ? sum / channels / 32_768 : sum / channels
    }
    if (Math.abs(step - 1) < 1e-6) return mono
    const out: number[] = []
    const at = (index: number) => (index < 0 ? previous : mono[index]!)
    while (position < frames - 1) {
      const base = Math.floor(position)
      const fraction = position - base
      out.push(at(base) + (at(base + 1) - at(base)) * fraction)
      position += step
    }
    previous = frames > 0 ? mono[frames - 1]! : previous
    position -= frames
    return Float32Array.from(out)
  }
}

export function createWindower(windowSize = BIRDNET_WINDOW) {
  let current = new Float32Array(windowSize)
  let filled = 0
  return {
    push(samples: Float32Array): Float32Array[] {
      const windows: Float32Array[] = []
      let offset = 0
      while (offset < samples.length) {
        const take = Math.min(windowSize - filled, samples.length - offset)
        current.set(samples.subarray(offset, offset + take), filled)
        filled += take
        offset += take
        if (filled === windowSize) {
          windows.push(current)
          current = new Float32Array(windowSize)
          filled = 0
        }
      }
      return windows
    },
    finish(): Float32Array[] {
      const last = filled >= windowSize / 2 ? current : null
      current = new Float32Array(windowSize)
      filled = 0
      return last ? [last] : []
    },
  }
}

export function birdnetWeek(date = new Date()): number {
  const startOfYear = new Date(date.getFullYear(), 0, 1)
  startOfYear.setDate(startOfYear.getDate() + (1 - (startOfYear.getDay() % 7)))
  const raw = Math.round((date.getTime() - startOfYear.getTime()) / 604_800_000) + 1
  return Math.max(1, Math.min(48, raw))
}

export function parseLabels(text: string): BirdnetLabel[] {
  return text
    .split('\n')
    .filter((line, index, lines) => line.length > 0 || index < lines.length - 1)
    .map((line) => {
      const [scientific, ...common] = line.trim().split('_')
      return {
        scientific: scientific ?? '',
        common: common.join('_') || (scientific ?? ''),
      }
    })
}

export function allowedSpecies(
  geoscores: readonly number[] | null | undefined,
  threshold = GEO_THRESHOLD,
): number[] | null {
  if (!geoscores) return null
  const allowed: number[] = []
  for (let i = 0; i < geoscores.length; i += 1) {
    if (geoscores[i]! >= threshold) allowed.push(i)
  }
  return allowed
}

const round2 = (value: number) => Math.round(value * 100) / 100

export function summarizeDetections(
  windows: readonly BirdnetWindowPrediction[],
  options: {
    labelsEn: readonly BirdnetLabel[]
    labelsEs?: readonly BirdnetLabel[]
    locale?: Locale
    minConfidence?: number
    allowed?: readonly number[] | null
    windowSeconds?: number
  },
): BirdnetSpeciesSummary[] {
  const locale = options.locale ?? 'en'
  const minConfidence = options.minConfidence ?? 0.5
  const windowSeconds = options.windowSeconds ?? 3
  const permitted = options.allowed ? new Set(options.allowed) : null
  const labelsPrimary = locale === 'es' && options.labelsEs ? options.labelsEs : options.labelsEn
  const bySpecies = new Map<number, BirdnetSpeciesSummary>()

  for (const { startSec, scores } of windows) {
    for (const [index, confidence] of scores) {
      if (confidence < minConfidence) continue
      if (permitted && !permitted.has(index)) continue
      let entry = bySpecies.get(index)
      if (!entry) {
        const enLabel = options.labelsEn[index]
        const locLabel = labelsPrimary[index]
        const scientific = enLabel?.scientific ?? String(index)
        const nonAvian = NON_AVIAN_LABELS[scientific]
        entry = {
          index,
          scientific,
          common: nonAvian ? nonAvian[locale] : (locLabel?.common ?? enLabel?.common ?? scientific),
          other: Boolean(nonAvian),
          maxConfidence: 0,
          detections: [],
        }
        bySpecies.set(index, entry)
      }
      entry.maxConfidence = Math.max(entry.maxConfidence, confidence)
      const last = entry.detections.at(-1)
      if (last && Math.abs(last.endSec - startSec) < 0.01) {
        last.endSec = startSec + windowSeconds
        last.confidence = Math.max(last.confidence, confidence)
      } else {
        entry.detections.push({ startSec, endSec: startSec + windowSeconds, confidence })
      }
    }
  }

  return [...bySpecies.values()]
    .map((entry) => ({
      ...entry,
      maxConfidence: round2(entry.maxConfidence),
      detections: entry.detections.map((item) => ({
        ...item,
        confidence: round2(item.confidence),
      })),
    }))
    .sort(
      (left, right) =>
        right.maxConfidence - left.maxConfidence ||
        (left.detections[0]?.startSec ?? 0) - (right.detections[0]?.startSec ?? 0),
    )
}

function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds))
  const mins = Math.floor(whole / 60)
  const secs = String(whole % 60).padStart(2, '0')
  return `${mins}:${secs}`
}

/**
 * Converts a BirdNET 2.4 analysis into a domain-valid, explicitly attributed,
 * machine-authored `ListeningRecord` (`actorKind: 'agent'`, `authorship: 'machine'`,
 * `epistemicStatus: 'inferred'`, never `'heard'`).
 */
/**
 * The actor every in-app BirdNET account is attributed to. A fixed identifier, so the same model
 * run on any device is the same author; the person who started the run is recorded separately as
 * `agentProvenance.responsibleUserId`.
 */
export const BIRDNET_AGENT_IDENTITY_ID: StableId = 'urn:uuid:01938a7c-0000-7000-8000-00000b14d024'

export function buildBirdnetListeningRecord(params: {
  item: Item
  asset: AudioAsset
  analysis: BirdnetAnalysisResult
  responsibleUserId: StableId
  agentIdentityId?: StableId
  locale: Locale
  now?: Date
}): ListeningRecord {
  const { item, asset, analysis, responsibleUserId, locale } = params
  const agentIdentityId = params.agentIdentityId ?? BIRDNET_AGENT_IDENTITY_ID
  if (agentIdentityId === responsibleUserId) {
    throw new Error('A BirdNET account cannot be attributed to the person who ran it.')
  }
  if (!item.rights.machineProcessingAllowed) {
    throw new Error(translate(locale, 'thisItemSRightsRecordDoes'))
  }

  const now = params.now ?? new Date()
  const timestamp = now.toISOString()
  const recordId = createStableId(now.getTime())
  const birds = analysis.species.filter((entry) => !entry.other)
  const others = analysis.species.filter((entry) => entry.other)

  const lines: string[] = []
  if (birds.length > 0) {
    const formatted = birds
      .map((entry) => {
        const times = entry.detections
          .slice(0, 4)
          .map((d) => `${formatClock(d.startSec)}–${formatClock(d.endSec)}`)
          .join(', ')
        const pct = `${Math.round(entry.maxConfidence * 100)}%`
        const name =
          entry.common && entry.common !== entry.scientific
            ? `${entry.common} (${entry.scientific})`
            : entry.scientific
        return `${name} [${times}; ${pct}]`
      })
      .join('; ')
    lines.push(translate(locale, 'bioacousticSuggestionsInferredByBirdnet2', { formatted }))
  } else {
    lines.push(
      translate(locale, 'birdnet24FoundNoAvian', {
        round: Math.round(analysis.minConfidence * 100),
      }),
    )
  }
  if (others.length > 0) {
    lines.push(
      translate(locale, 'otherInferredAcousticClassesJoin', {
        join: others.map((o) => o.common).join(', '),
      }),
    )
  }

  const maxDurationMs = asset.durationMs
  const clampMs = (ms: number) => {
    const whole = Math.max(0, Math.round(ms))
    return maxDurationMs !== undefined ? Math.min(maxDurationMs, whole) : whole
  }

  const statements: ListeningStatement[] = analysis.species.map((entry, idx) => ({
    id: createStableId(now.getTime() + idx + 1),
    category: 'inferred',
    body: `${entry.common} (${entry.scientific}) — ${Math.round(entry.maxConfidence * 100)}%`,
    confidence: entry.maxConfidence,
    ...(entry.detections[0]
      ? {
          startMs: clampMs(entry.detections[0].startSec * 1000),
          endMs: clampMs(entry.detections[0].endSec * 1000),
        }
      : {}),
  }))

  let annotationCounter = statements.length + 1
  const annotations: Annotation[] = []
  for (const entry of analysis.species) {
    for (const detection of entry.detections) {
      const startMs = clampMs(detection.startSec * 1000)
      const endMs = clampMs(detection.endSec * 1000)
      if (maxDurationMs !== undefined && startMs >= maxDurationMs) continue
      annotations.push({
        id: createStableId(now.getTime() + annotationCounter),
        listeningRecordId: recordId,
        targetAssetId: asset.id,
        startMs,
        ...(endMs > startMs ? { endMs } : {}),
        body: `${entry.common} (${entry.scientific}) · ${Math.round(detection.confidence * 100)}%`,
        motivation: 'classifying',
        epistemicStatus: 'inferred',
        confidence: detection.confidence,
        tags: ['birdnet-2.4', entry.scientific],
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      annotationCounter += 1
    }
  }

  return {
    id: recordId,
    itemId: item.id,
    target: {
      type: 'asset',
      assetId: asset.id,
    },
    authorIdentityId: agentIdentityId,
    actorKind: 'agent',
    authorship: 'machine',
    title: translate(locale, 'birdnet24AnalysisBirdCountSpecies', { birdCount: birds.length }),
    body: lines.join('\n'),
    language: locale,
    visibility: item.visibility,
    epistemicSummary: ['inferred'],
    agentProvenance: {
      agentIdentityId,
      model: BIRDNET_MANIFEST.model,
      modelVersion: BIRDNET_MANIFEST.modelVersion,
      providerOrRuntime: 'local-browser-birdnet',
      harness: 'cesta-bioacoustics-v1',
      executedAt: analysis.analyzedAt,
      inputAssetSha256: asset.sha256,
      parameters: {
        minConfidence: analysis.minConfidence,
        geoFiltered: analysis.geoFiltered,
        ...(analysis.week !== undefined ? { week: analysis.week } : {}),
        ...(analysis.runtime ? { runtime: analysis.runtime } : {}),
        manifestCommit: BIRDNET_MANIFEST.commit,
      },
      responsibleUserId,
      responsiblePolicy: 'local-opt-in-human-review-required',
    },
    statements,
    annotations,
    customFields: {
      'cesta:birdnet': {
        speciesCount: birds.length,
        otherCount: others.length,
        minConfidence: analysis.minConfidence,
        geoFiltered: analysis.geoFiltered,
      },
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    revision: 1,
  }
}
