import { EQ_MAX_PEAKING_BANDS, type ParametricEqOperation } from '@cesta/domain'

export const BUTTERWORTH_Q_DB = 20 * Math.log10(Math.SQRT1_2) // -3.0103 dB for Web Audio HPF/LPF

export type EqPresetId = 'flat' | 'wind_cut' | 'voice' | 'ambient_clean'

export function createDefaultEq(): ParametricEqOperation {
  return {
    type: 'eq',
    highpass: { enabled: false, frequencyHz: 80 },
    bands: [
      { enabled: true, frequencyHz: 180, gainDb: 0, q: 1.0 },
      { enabled: true, frequencyHz: 1000, gainDb: 0, q: 1.0 },
      { enabled: true, frequencyHz: 5000, gainDb: 0, q: 1.0 },
    ],
    lowpass: { enabled: false, frequencyHz: 16_000 },
  }
}

export const EQ_PRESETS: Record<EqPresetId, () => ParametricEqOperation> = {
  flat: createDefaultEq,
  wind_cut: () => ({
    type: 'eq',
    highpass: { enabled: true, frequencyHz: 100 },
    bands: [
      { enabled: true, frequencyHz: 160, gainDb: -2.5, q: 1.2 },
      { enabled: true, frequencyHz: 1000, gainDb: 0, q: 1.0 },
      { enabled: true, frequencyHz: 5000, gainDb: 0, q: 1.0 },
    ],
    lowpass: { enabled: false, frequencyHz: 16_000 },
  }),
  voice: () => ({
    type: 'eq',
    highpass: { enabled: true, frequencyHz: 85 },
    bands: [
      { enabled: true, frequencyHz: 220, gainDb: -2.0, q: 1.4 },
      { enabled: true, frequencyHz: 2800, gainDb: 3.0, q: 1.2 },
      { enabled: true, frequencyHz: 6500, gainDb: 1.0, q: 1.0 },
    ],
    lowpass: { enabled: true, frequencyHz: 12_000 },
  }),
  ambient_clean: () => ({
    type: 'eq',
    highpass: { enabled: true, frequencyHz: 45 },
    bands: [
      { enabled: true, frequencyHz: 160, gainDb: -1.5, q: 1.0 },
      { enabled: true, frequencyHz: 1200, gainDb: 0, q: 1.0 },
      { enabled: true, frequencyHz: 6000, gainDb: 1.5, q: 0.9 },
    ],
    lowpass: { enabled: false, frequencyHz: 18_000 },
  }),
}

/** Range input resolution for logarithmic frequency sliders. */
export const LOG_SLIDER_STEPS = 1000

/** Position (0–LOG_SLIDER_STEPS) of `frequency` on a logarithmic slider from `min` to `max`. */
export function frequencyToSlider(frequency: number, min: number, max: number): number {
  const clamped = Math.min(max, Math.max(min, frequency))
  return Math.round(
    ((Math.log10(clamped) - Math.log10(min)) / (Math.log10(max) - Math.log10(min))) *
      LOG_SLIDER_STEPS,
  )
}

/** Frequency at slider position `value`, rounded to 3 significant figures. */
export function sliderToFrequency(value: number, min: number, max: number): number {
  const fraction = Math.min(1, Math.max(0, value / LOG_SLIDER_STEPS))
  const frequency = Math.pow(10, Math.log10(min) + fraction * (Math.log10(max) - Math.log10(min)))
  return Number(frequency.toPrecision(3))
}

export function isEqActive(eq: ParametricEqOperation | undefined): boolean {
  if (!eq) return false
  if (eq.highpass.enabled || eq.lowpass.enabled) return true
  return eq.bands.some((band) => band.enabled && Math.abs(band.gainDb) > 0.01)
}

export function clampEqFrequency(hz: number): number {
  return Math.min(20_000, Math.max(20, Number.isFinite(hz) ? hz : 1000))
}

export function clampEqGain(db: number): number {
  return Math.min(18, Math.max(-18, Number.isFinite(db) ? db : 0))
}

export function clampEqQ(q: number): number {
  return Math.min(12, Math.max(0.2, Number.isFinite(q) ? q : 1))
}

/**
 * Evaluates the composite magnitude response (in dB) of a parametric EQ (high-pass, the peaking
 * bands, low-pass)
 * at each frequency in `frequencies`, using standard digital biquad transfer
 * equations matching Web Audio's `BiquadFilterNode` and FFmpeg's `highpass` /
 * `equalizer` / `lowpass`.
 */
export function computeEqCurveDb(
  eq: ParametricEqOperation,
  frequencies: Float32Array,
  sampleRate = 48_000,
): Float32Array {
  const result = new Float32Array(frequencies.length)
  const stages: Array<[number, number, number, number, number, number]> = []

  if (eq.highpass.enabled) {
    stages.push(highpassBiquad(clampEqFrequency(eq.highpass.frequencyHz), sampleRate))
  }
  for (const band of eq.bands) {
    if (!band.enabled || Math.abs(band.gainDb) <= 1e-4) continue
    stages.push(
      peakingBiquad(
        clampEqFrequency(band.frequencyHz),
        clampEqGain(band.gainDb),
        clampEqQ(band.q),
        sampleRate,
      ),
    )
  }
  if (eq.lowpass.enabled) {
    stages.push(lowpassBiquad(clampEqFrequency(eq.lowpass.frequencyHz), sampleRate))
  }

  for (let i = 0; i < frequencies.length; i += 1) {
    const freq = frequencies[i]!
    const w = (2 * Math.PI * freq) / sampleRate
    const cosW = Math.cos(w)
    const cos2W = Math.cos(2 * w)
    const sinW = Math.sin(w)
    const sin2W = Math.sin(2 * w)
    let magSq = 1
    for (const [b0, b1, b2, a0, a1, a2] of stages) {
      const numRe = b0 + b1 * cosW + b2 * cos2W
      const numIm = -(b1 * sinW + b2 * sin2W)
      const denRe = a0 + a1 * cosW + a2 * cos2W
      const denIm = -(a1 * sinW + a2 * sin2W)
      const den = denRe * denRe + denIm * denIm
      if (den > 1e-24) {
        magSq *= (numRe * numRe + numIm * numIm) / den
      }
    }
    result[i] = 10 * Math.log10(Math.max(magSq, 1e-12))
  }
  return result
}

function highpassBiquad(
  freqHz: number,
  sampleRate: number,
): [number, number, number, number, number, number] {
  const w0 = (2 * Math.PI * Math.min(freqHz, sampleRate * 0.49)) / sampleRate
  const cosW0 = Math.cos(w0)
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2)
  return [(1 + cosW0) / 2, -(1 + cosW0), (1 + cosW0) / 2, 1 + alpha, -2 * cosW0, 1 - alpha]
}

function lowpassBiquad(
  freqHz: number,
  sampleRate: number,
): [number, number, number, number, number, number] {
  const w0 = (2 * Math.PI * Math.min(freqHz, sampleRate * 0.49)) / sampleRate
  const cosW0 = Math.cos(w0)
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2)
  return [(1 - cosW0) / 2, 1 - cosW0, (1 - cosW0) / 2, 1 + alpha, -2 * cosW0, 1 - alpha]
}

function peakingBiquad(
  freqHz: number,
  gainDb: number,
  q: number,
  sampleRate: number,
): [number, number, number, number, number, number] {
  const w0 = (2 * Math.PI * Math.min(freqHz, sampleRate * 0.49)) / sampleRate
  const cosW0 = Math.cos(w0)
  const a = Math.pow(10, gainDb / 40)
  const alpha = Math.sin(w0) / (2 * q)
  return [1 + alpha * a, -2 * cosW0, 1 - alpha * a, 1 + alpha / a, -2 * cosW0, 1 - alpha / a]
}

export interface EqAudioChain {
  input: AudioNode
  output: AudioNode
  update(eq: ParametricEqOperation, bypassed: boolean): void
  dispose(): void
}

/**
 * Builds a live or offline Web Audio parametric EQ chain (high-pass, one node per peaking band, at
 * least three, low-pass) matching the domain `ParametricEqOperation` contract.
 */
export function createEqAudioChain(
  context: BaseAudioContext,
  initialEq: ParametricEqOperation,
  bypassed = false,
): EqAudioChain {
  const hpf = context.createBiquadFilter()
  const bandNodes = Array.from(
    { length: Math.max(EQ_MAX_PEAKING_BANDS, initialEq.bands.length) },
    () => context.createBiquadFilter(),
  )
  const lpf = context.createBiquadFilter()

  const allNodes: BiquadFilterNode[] = [hpf, ...bandNodes, lpf]
  for (let i = 0; i < allNodes.length - 1; i += 1) {
    allNodes[i]!.connect(allNodes[i + 1]!)
  }

  function apply(eq: ParametricEqOperation, isBypassed: boolean) {
    const nyquist = context.sampleRate / 2 - 100
    // A peaking filter with 0 dB gain and Q = 1 has transfer function H(z) === 1
    // (unity magnitude, zero phase shift, positive Q) for glitch-free true bypass.
    if (isBypassed || !eq.highpass.enabled) {
      hpf.type = 'peaking'
      hpf.gain.value = 0
      hpf.frequency.value = Math.min(nyquist, clampEqFrequency(eq.highpass.frequencyHz))
      hpf.Q.value = 1
    } else {
      hpf.type = 'highpass'
      hpf.frequency.value = Math.min(nyquist, clampEqFrequency(eq.highpass.frequencyHz))
      hpf.Q.value = BUTTERWORTH_Q_DB
    }

    for (let i = 0; i < bandNodes.length; i += 1) {
      const node = bandNodes[i]!
      const band = eq.bands[i]
      if (isBypassed || !band || !band.enabled || Math.abs(band.gainDb) <= 1e-4) {
        node.type = 'peaking'
        node.gain.value = 0
        node.frequency.value = band ? Math.min(nyquist, clampEqFrequency(band.frequencyHz)) : 1000
        node.Q.value = band ? clampEqQ(band.q) : 1
      } else {
        node.type = 'peaking'
        node.frequency.value = Math.min(nyquist, clampEqFrequency(band.frequencyHz))
        node.gain.value = clampEqGain(band.gainDb)
        node.Q.value = clampEqQ(band.q)
      }
    }

    if (isBypassed || !eq.lowpass.enabled) {
      lpf.type = 'peaking'
      lpf.gain.value = 0
      lpf.frequency.value = Math.min(nyquist, clampEqFrequency(eq.lowpass.frequencyHz))
      lpf.Q.value = 1
    } else {
      lpf.type = 'lowpass'
      lpf.frequency.value = Math.min(nyquist, clampEqFrequency(eq.lowpass.frequencyHz))
      lpf.Q.value = BUTTERWORTH_Q_DB
    }
  }

  apply(initialEq, bypassed)

  return {
    input: hpf,
    output: lpf,
    update: apply,
    dispose() {
      for (const node of allNodes) {
        try {
          node.disconnect()
        } catch {
          // Ignore already disconnected nodes.
        }
      }
    },
  }
}
