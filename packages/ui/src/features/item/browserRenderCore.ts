import type { EditOperation, FadeCurve, ParametricEqOperation } from '@cesta/domain'

/** Planar PCM: one Float32Array per channel, all the same length. */
export interface PcmBuffer {
  channels: Float32Array[]
  sampleRate: number
}

export type EqRunner = (buffer: PcmBuffer, eq: ParametricEqOperation) => Promise<PcmBuffer>

type Normalization = Extract<EditOperation, { type: 'peak_normalize' | 'loudness_normalize' }>

export interface NormalizationReport {
  type: Normalization['type']
  /** Sample peak before normalisation, dBFS. Not a true (inter-sample) peak. */
  samplePeakDbfs: number
  /** BS.1770-4 gated integrated loudness before normalisation, LUFS (loudness only). */
  integratedLufs?: number
  appliedGainDb: number
  /** True when the sample-peak ceiling, not the loudness target, set the gain. */
  limitedByPeak?: boolean
}

export interface RecipeRenderResult {
  buffer: PcmBuffer
  normalization?: NormalizationReport
}

export class BrowserRenderError extends Error {
  override readonly name = 'BrowserRenderError'
}

export function fadeGain(progress: number, curve: FadeCurve): number {
  const t = Math.min(1, Math.max(0, progress))
  if (curve === 'qsin') return Math.sin((t * Math.PI) / 2)
  if (curve === 'exp') return t === 0 ? 0 : Math.pow(t, 2.2)
  return t
}

function frames(buffer: PcmBuffer): number {
  return buffer.channels[0]?.length ?? 0
}

function msToFrames(ms: number, sampleRate: number): number {
  return Math.round((ms / 1000) * sampleRate)
}

function scaled(buffer: PcmBuffer, gain: number): PcmBuffer {
  return {
    sampleRate: buffer.sampleRate,
    channels: buffer.channels.map((channel) => channel.map((sample) => sample * gain)),
  }
}

function average(channels: Float32Array[]): Float32Array {
  const length = channels[0]?.length ?? 0
  const out = new Float32Array(length)
  const weight = 1 / Math.max(1, channels.length)
  for (const channel of channels) {
    for (let index = 0; index < length; index += 1)
      out[index] = out[index]! + channel[index]! * weight
  }
  return out
}

export function samplePeak(buffer: PcmBuffer): number {
  let peak = 0
  for (const channel of buffer.channels) {
    for (const sample of channel) {
      const value = Math.abs(sample)
      if (value > peak) peak = value
    }
  }
  return peak
}

type Biquad = [b0: number, b1: number, b2: number, a1: number, a2: number]

/** BS.1770-4 K-weighting (pre-filter shelf, then RLB high-pass) for any sample rate. */
export function kWeightingCoefficients(sampleRate: number): [Biquad, Biquad] {
  // Stage 1: high shelf.
  const shelfK = Math.tan((Math.PI * 1681.974450955533) / sampleRate)
  const shelfQ = 0.7071752369554196
  const vh = Math.pow(10, 3.999843853973347 / 20)
  const vb = Math.pow(vh, 0.4996667741545416)
  const shelfA0 = 1 + shelfK / shelfQ + shelfK * shelfK
  const shelf: Biquad = [
    (vh + (vb * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
    (2 * (shelfK * shelfK - vh)) / shelfA0,
    (vh - (vb * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
    (2 * (shelfK * shelfK - 1)) / shelfA0,
    (1 - shelfK / shelfQ + shelfK * shelfK) / shelfA0,
  ]
  // Stage 2: RLB high-pass.
  const passK = Math.tan((Math.PI * 38.13547087602444) / sampleRate)
  const passQ = 0.5003270373238773
  const passA0 = 1 + passK / passQ + passK * passK
  const highPass: Biquad = [
    1,
    -2,
    1,
    (2 * (passK * passK - 1)) / passA0,
    (1 - passK / passQ + passK * passK) / passA0,
  ]
  return [shelf, highPass]
}

function filtered(channel: ArrayLike<number>, [b0, b1, b2, a1, a2]: Biquad): Float64Array {
  const out = new Float64Array(channel.length)
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  for (let index = 0; index < channel.length; index += 1) {
    const x = channel[index]!
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1
    x1 = x
    y2 = y1
    y1 = y
    out[index] = y
  }
  return out
}

function channelWeights(count: number): number[] {
  // 5.1 in the usual L R C LFE Ls Rs order: LFE excluded, surrounds weighted 1.41.
  if (count === 6) return [1, 1, 1, 0, 1.41, 1.41]
  return Array.from({ length: count }, () => 1)
}

/**
 * Integrated loudness per ITU-R BS.1770-4: K-weighted mean square over 400 ms blocks with 75 %
 * overlap, an absolute gate at -70 LUFS and a relative gate 10 LU below the absolutely gated
 * level. Returns null when no block passes the gates (silence, or shorter than one block).
 */
export function integratedLoudness(buffer: PcmBuffer): number | null {
  const { sampleRate } = buffer
  const blockLength = Math.round(0.4 * sampleRate)
  const step = Math.round(0.1 * sampleRate)
  const length = frames(buffer)
  if (length < blockLength || blockLength === 0) return null
  const [shelf, highPass] = kWeightingCoefficients(sampleRate)
  const weights = channelWeights(buffer.channels.length)
  // Prefix sums of squared K-weighted samples make every block an O(1) lookup.
  const prefix = buffer.channels.map((channel) => {
    const weighted = filtered(filtered(channel, shelf), highPass)
    const sums = new Float64Array(weighted.length + 1)
    for (let index = 0; index < weighted.length; index += 1) {
      sums[index + 1] = sums[index]! + weighted[index]! * weighted[index]!
    }
    return sums
  })
  const blocks: number[][] = []
  for (let start = 0; start + blockLength <= length; start += step) {
    blocks.push(prefix.map((sums) => (sums[start + blockLength]! - sums[start]!) / blockLength))
  }
  const loudnessOf = (meanSquares: number[]) =>
    -0.691 +
    10 *
      Math.log10(
        Math.max(
          meanSquares.reduce((sum, value, channel) => sum + weights[channel]! * value, 0),
          1e-20,
        ),
      )
  const meanOf = (selected: number[][]) =>
    buffer.channels.map(
      (_, channel) => selected.reduce((sum, block) => sum + block[channel]!, 0) / selected.length,
    )
  const absolute = blocks.filter((block) => loudnessOf(block) > -70)
  if (absolute.length === 0) return null
  const relativeGate = loudnessOf(meanOf(absolute)) - 10
  const gated = absolute.filter((block) => loudnessOf(block) > relativeGate)
  if (gated.length === 0) return null
  return loudnessOf(meanOf(gated))
}

function applyNormalization(
  buffer: PcmBuffer,
  operation: Normalization,
): { buffer: PcmBuffer; report?: NormalizationReport } {
  const peak = samplePeak(buffer)
  if (peak <= 1e-8) return { buffer }
  const samplePeakDbfs = 20 * Math.log10(peak)
  if (operation.type === 'peak_normalize') {
    const gainDb = operation.targetDbfs - samplePeakDbfs
    return {
      buffer: scaled(buffer, Math.pow(10, gainDb / 20)),
      report: { type: operation.type, samplePeakDbfs, appliedGainDb: gainDb },
    }
  }
  const measured = integratedLoudness(buffer)
  if (measured === null) return { buffer }
  const loudnessGainDb = operation.integratedLufs - measured
  const ceilingGainDb = operation.truePeakDbtp - samplePeakDbfs
  const gainDb = Math.min(loudnessGainDb, ceilingGainDb)
  return {
    buffer: scaled(buffer, Math.pow(10, gainDb / 20)),
    report: {
      type: operation.type,
      samplePeakDbfs,
      integratedLufs: measured,
      appliedGainDb: gainDb,
      ...(ceilingGainDb < loudnessGainDb ? { limitedByPeak: true } : {}),
    },
  }
}

/**
 * Applies a recipe's operations in recipe order, as the FFmpeg renderers build their filter
 * chain: trims, fades, gain, routing and EQ run in sequence on the result so far, and the last
 * normalisation runs once at the end. Channel policy `mono`/`stereo` is applied after the
 * operations and before normalisation.
 */
export async function applyRecipeOperations(
  input: PcmBuffer,
  operations: readonly EditOperation[],
  channelPolicy: 'preserve' | 'mono' | 'stereo',
  runEq: EqRunner,
): Promise<RecipeRenderResult> {
  let buffer: PcmBuffer = {
    sampleRate: input.sampleRate,
    channels: input.channels.map((channel) => Float32Array.from(channel)),
  }
  let normalization: Normalization | undefined
  for (const operation of operations) {
    switch (operation.type) {
      case 'trim': {
        const start = Math.max(0, Math.floor((operation.startMs / 1000) * buffer.sampleRate))
        const end = Math.min(
          frames(buffer),
          Math.ceil((operation.endMs / 1000) * buffer.sampleRate),
        )
        if (end <= start) throw new BrowserRenderError('The trim selects no audio.')
        buffer = {
          ...buffer,
          channels: buffer.channels.map((channel) => channel.slice(start, end)),
        }
        break
      }
      case 'fade_in': {
        const count = Math.min(frames(buffer), msToFrames(operation.durationMs, buffer.sampleRate))
        for (const channel of buffer.channels) {
          for (let index = 0; index < count; index += 1) {
            channel[index] = channel[index]! * fadeGain(index / count, operation.curve)
          }
        }
        break
      }
      case 'fade_out': {
        const length = frames(buffer)
        const count = Math.min(length, msToFrames(operation.durationMs, buffer.sampleRate))
        const start = length - count
        for (const channel of buffer.channels) {
          for (let index = 0; index < count; index += 1) {
            channel[start + index] =
              channel[start + index]! * fadeGain(1 - index / count, operation.curve)
          }
        }
        break
      }
      case 'gain':
        if (Math.abs(operation.db) > 1e-4) buffer = scaled(buffer, Math.pow(10, operation.db / 20))
        break
      case 'channel_select': {
        const picked = operation.channels.map((channel) => buffer.channels[channel - 1])
        if (picked.some((channel) => channel === undefined)) {
          throw new BrowserRenderError(
            `The source has ${buffer.channels.length} channel(s); channel ${operation.channels.join(', ')} cannot be selected.`,
          )
        }
        buffer = { ...buffer, channels: picked as Float32Array[] }
        break
      }
      case 'mono_downmix': {
        if (operation.strategy === 'average') {
          buffer = { ...buffer, channels: [average(buffer.channels)] }
          break
        }
        const index = operation.strategy === 'left' ? 0 : 1
        const channel = buffer.channels[index]
        if (!channel) {
          throw new BrowserRenderError(
            `A ${operation.strategy} downmix needs ${index + 1} channels; the audio has ${buffer.channels.length}.`,
          )
        }
        buffer = { ...buffer, channels: [channel] }
        break
      }
      case 'eq':
        buffer = await runEq(buffer, operation)
        break
      case 'peak_normalize':
      case 'loudness_normalize':
        normalization = operation
        break
    }
  }
  if (channelPolicy === 'mono' && buffer.channels.length > 1) {
    buffer = { ...buffer, channels: [average(buffer.channels)] }
  } else if (channelPolicy === 'stereo' && buffer.channels.length !== 2) {
    if (buffer.channels.length === 1) {
      buffer = {
        ...buffer,
        channels: [buffer.channels[0]!, Float32Array.from(buffer.channels[0]!)],
      }
    } else {
      throw new BrowserRenderError(
        `Browser renders cannot fold ${buffer.channels.length} channels to stereo; render on the desktop.`,
      )
    }
  }
  if (!normalization) return { buffer }
  const normalized = applyNormalization(buffer, normalization)
  return {
    buffer: normalized.buffer,
    ...(normalized.report ? { normalization: normalized.report } : {}),
  }
}
