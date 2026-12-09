/**
 * Per-channel stereo FFT analyzer avoiding mono sum phase cancellation,
 * adapted for Cesta's live EQ spectrum display.
 */
export interface StereoSpectrumAnalyser {
  readonly binCount: number
  readonly sampleRate: number
  readPowerDb(target: Float32Array): void
  dispose(): void
}

export function createStereoSpectrumAnalyser(
  context: AudioContext,
  source: AudioNode,
  fftSize = 2048,
): StereoSpectrumAnalyser {
  const splitter = context.createChannelSplitter(2)
  const left = context.createAnalyser()
  const right = context.createAnalyser()
  left.fftSize = fftSize
  right.fftSize = fftSize
  left.smoothingTimeConstant = 0.78
  right.smoothingTimeConstant = 0.78
  left.minDecibels = -100
  right.minDecibels = -100
  left.maxDecibels = 0
  right.maxDecibels = 0

  source.connect(splitter)
  splitter.connect(left, 0)
  splitter.connect(right, 1)

  const binCount = left.frequencyBinCount
  const leftBuf = new Float32Array(binCount)
  const rightBuf = new Float32Array(binCount)

  return {
    binCount,
    sampleRate: context.sampleRate,
    readPowerDb(target: Float32Array) {
      left.getFloatFrequencyData(leftBuf)
      right.getFloatFrequencyData(rightBuf)
      const count = Math.min(binCount, target.length)
      for (let i = 0; i < count; i += 1) {
        // Combine L/R by power average in linear domain to prevent phase nulls.
        const lDb = Number.isFinite(leftBuf[i]) ? leftBuf[i]! : -100
        const rDb = Number.isFinite(rightBuf[i]) ? rightBuf[i]! : -100
        const power = 0.5 * (Math.pow(10, lDb / 10) + Math.pow(10, rDb / 10))
        target[i] = 10 * Math.log10(Math.max(power, 1e-10))
      }
    },
    dispose() {
      try {
        source.disconnect(splitter)
      } catch {
        // Ignore
      }
      try {
        splitter.disconnect()
      } catch {
        // Ignore
      }
    },
  }
}
