import { browserMediaUri, registerBrowserAudio, releaseBrowserAudio } from '@cesta/client'
import type { EditRenderProgress } from '@cesta/client'
import {
  attachAudioAsset,
  createStableId,
  type AudioAsset,
  type EditRecipe,
  type Item,
  type ParametricEqOperation,
} from '@cesta/domain'
import { createEqAudioChain } from './audioEq.js'
import { applyRecipeOperations, type PcmBuffer } from './browserRenderCore.js'
import { readPcmWav } from './wavReader.js'

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function safeSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-+|-+$/gu, '')
      .slice(0, 48) || 'excerpt'
  )
}

/**
 * Encodes planar PCM as 24-bit signed little-endian PCM RIFF WAV bytes.
 */
export function encodeWav24(buffer: PcmBuffer): Uint8Array<ArrayBuffer> {
  const numChannels = buffer.channels.length
  const sampleRate = buffer.sampleRate
  const length = buffer.channels[0]?.length ?? 0
  const bytesPerSample = 3
  const blockAlign = numChannels * bytesPerSample
  const dataSize = length * blockAlign
  if (
    !Number.isSafeInteger(sampleRate) ||
    sampleRate < 1 ||
    numChannels < 1 ||
    numChannels > 32 ||
    sampleRate * blockAlign > 0xffffffff ||
    dataSize > 0xffffffff - 36 ||
    buffer.channels.some((c) => c.length !== length)
  )
    throw new RangeError('Invalid WAV layout.')
  const out = new Uint8Array(44 + dataSize)
  const view = new DataView(out.buffer)

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) out[offset + i] = text.charCodeAt(i)
  }

  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 24, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataSize, true)

  const channels = buffer.channels
  let offset = 44
  for (let i = 0; i < length; i += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      const sample = Math.max(-1, Math.min(1, channels[ch]![i]!))
      const scaled = Math.round(sample < 0 ? sample * 8_388_608 : sample * 8_388_607)
      out[offset] = scaled & 0xff
      out[offset + 1] = (scaled >> 8) & 0xff
      out[offset + 2] = (scaled >> 16) & 0xff
      offset += 3
    }
  }
  return out
}

/** Runs the EQ stage through Web Audio biquads, as live audition does. */
async function runEqOffline(buffer: PcmBuffer, eq: ParametricEqOperation): Promise<PcmBuffer> {
  const length = buffer.channels[0]?.length ?? 0
  const offline = new OfflineAudioContext(
    buffer.channels.length,
    Math.max(1, length),
    buffer.sampleRate,
  )
  const input = offline.createBuffer(buffer.channels.length, Math.max(1, length), buffer.sampleRate)
  buffer.channels.forEach((channel, index) => input.getChannelData(index).set(channel))
  const source = offline.createBufferSource()
  source.buffer = input
  const chain = createEqAudioChain(offline, eq, false)
  source.connect(chain.input)
  chain.output.connect(offline.destination)
  source.start(0)
  const rendered = await offline.startRendering()
  return {
    sampleRate: rendered.sampleRate,
    channels: Array.from({ length: rendered.numberOfChannels }, (_, index) =>
      rendered.getChannelData(index).slice(0, length),
    ),
  }
}

/**
 * The rate the derivative is rendered at: the recipe's chosen rate, or the source's own rate for
 * `preserve`. Null when the source rate is unknown (the browser's decoding rate is used then).
 */
export function browserRenderSampleRate(recipe: EditRecipe, original: AudioAsset): number | null {
  if (recipe.output.sampleRatePolicy !== 'preserve') return Number(recipe.output.sampleRatePolicy)
  return original.sampleRateHz && original.sampleRateHz >= 3_000 && original.sampleRateHz <= 768_000
    ? original.sampleRateHz
    : null
}

/**
 * The source as samples at the render rate. A PCM WAV already at that rate is read in slices
 * (`readPcmWav`) without a second whole-file copy; anything else, or a rate change, goes through
 * `decodeAudioData`, which resamples to its context's rate.
 */
export const DECODE_BUDGET = 256 * 1024 * 1024
export function canDecode(
  asset: AudioAsset,
  rate = asset.sampleRateHz ?? 48000,
  size = asset.fileSizeBytes,
) {
  if (asset.durationMs === undefined) {
    return size > 0 && size * 9 <= DECODE_BUDGET
  }
  const decoded =
    Math.ceil((asset.durationMs * Math.max(rate, asset.sampleRateHz ?? 0)) / 1000) *
    (asset.channels ?? 2) *
    4
  return decoded > 0 && size + decoded * 4 <= DECODE_BUDGET
}

async function decodeSource(
  source: Blob,
  targetRate: number | null,
  signal?: AbortSignal,
): Promise<PcmBuffer> {
  const wav = await readPcmWav(source, {
    targetRate,
    signal,
    maxBytes: (DECODE_BUDGET - source.size) / 4,
  })
  if (wav && (targetRate === null || targetRate === wav.sampleRate)) return wav
  signal?.throwIfAborted()
  const encoded = await source.arrayBuffer()
  let decoded: AudioBuffer
  if (targetRate !== null) {
    decoded = await new OfflineAudioContext(1, 1, targetRate).decodeAudioData(encoded)
  } else {
    if (typeof AudioContext === 'undefined') {
      throw new Error('Offline audio rendering is not supported in this browser.')
    }
    const decodeCtx = new AudioContext()
    try {
      decoded = await decodeCtx.decodeAudioData(encoded)
    } finally {
      await decodeCtx.close().catch(() => undefined)
    }
  }
  const decodedBytes = decoded.length * decoded.numberOfChannels * 4
  if (source.size + decodedBytes * 4 > DECODE_BUDGET) {
    throw new RangeError('Decode capacity exceeded.')
  }
  return {
    sampleRate: decoded.sampleRate,
    channels: Array.from({ length: decoded.numberOfChannels }, (_, index) =>
      decoded.getChannelData(index),
    ),
  }
}

/**
 * Renders a non-destructive `EditRecipe` in the browser and stores the result as a 24-bit WAV
 * derivative in IndexedDB. Operations run in recipe order (see `applyRecipeOperations`). Browser
 * rendering accepts only an explicit WAV target.
 */
export async function renderEditRecipeInBrowser(
  item: Item,
  original: AudioAsset,
  recipe: EditRecipe,
  audioUrl: string,
  onProgress: (progress: EditRenderProgress) => void,
  signal?: AbortSignal,
): Promise<{ item: Item; asset: AudioAsset }> {
  signal?.throwIfAborted()
  const targetRate = browserRenderSampleRate(recipe, original)
  if (!canDecode(original, targetRate ?? 48000)) throw new RangeError('Decode capacity exceeded.')
  if (recipe.output.container !== 'wav')
    throw new RangeError('Browser rendering requires WAV output.')
  if (typeof OfflineAudioContext === 'undefined') {
    throw new Error('Offline audio rendering is not supported in this browser.')
  }

  onProgress({
    recipeId: recipe.id,
    stage: 'queued',
    percent: 5,
    message: 'Loading source audio for browser render…',
  })

  const response = await fetch(audioUrl, { signal })
  if (!response.ok) throw new Error(`Unable to fetch source audio (${response.status}).`)
  const source = await response.blob()
  if (!canDecode(original, targetRate ?? 48000, source.size))
    throw new RangeError('Decode capacity exceeded.')
  const pcm = await decodeSource(source, targetRate, signal)
  signal?.throwIfAborted()

  onProgress({
    recipeId: recipe.id,
    stage: 'rendering',
    percent: 40,
    message: 'Applying the recipe in order…',
  })

  const { buffer: rendered, normalization } = await applyRecipeOperations(
    pcm,
    recipe.operations,
    recipe.output.channelPolicy,
    runEqOffline,
  )

  onProgress({
    recipeId: recipe.id,
    stage: 'validating',
    percent: 88,
    message: 'Encoding 24-bit WAV and hashing derivative…',
  })

  signal?.throwIfAborted()
  const wavBytes = encodeWav24(rendered)
  const wavBuffer = wavBytes.buffer
  const digest = await crypto.subtle.digest('SHA-256', wavBuffer)
  const sha256 = bytesToHex(new Uint8Array(digest))
  const assetId = createStableId()
  const filename = `${safeSlug(recipe.name)}-v${recipe.version}-${assetId.slice(-8)}.wav`
  const file = new File([wavBuffer], filename, { type: 'audio/wav' })
  signal?.throwIfAborted()
  await registerBrowserAudio(item.id, assetId, file)
  if (signal?.aborted) {
    releaseBrowserAudio(item.id, assetId)
    signal.throwIfAborted()
  }

  const frameCount = rendered.channels[0]?.length ?? 0
  const derivativeAsset: AudioAsset = {
    id: assetId,
    itemId: item.id,
    role: 'edited_derivative',
    sourceAssetId: original.id,
    editRecipeId: recipe.id,
    originalFilename: filename,
    storageUri: browserMediaUri(assetId),
    mimeType: 'audio/wav',
    container: 'wav',
    codec: 'pcm_s24le',
    fileSizeBytes: wavBytes.byteLength,
    sha256,
    durationMs: Math.round((frameCount / rendered.sampleRate) * 1000),
    sampleRateHz: rendered.sampleRate,
    bitDepth: 24,
    channels: rendered.channels.length,
    embeddedMetadata: {},
    rawExtraction: {
      renderer: {
        tool: 'web-audio-offline',
        sourceSha256: original.sha256,
        recipeId: recipe.id,
        requestedContainer: recipe.output.container,
        ...(targetRate === null ? { sampleRateSource: 'browser-decoder' } : {}),
        ...(normalization ? { normalization } : {}),
      },
    },
    extractorName: 'web-audio-offline',
    extractorVersion: '2.0',
    ingestStatus: 'ready',
    createdAt: new Date().toISOString(),
  }

  onProgress({
    recipeId: recipe.id,
    stage: 'ready',
    percent: 100,
    message: 'Derivative rendered in browser.',
  })

  return { item: attachAudioAsset(item, derivativeAsset), asset: derivativeAsset }
}
