import { canDecode, renderEditRecipeInBrowser } from '../src/features/item/browserRender.js'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { EditOperation, AudioAsset, Item, EditRecipe } from '@cesta/domain'
import {
  applyRecipeOperations,
  BrowserRenderError,
  integratedLoudness,
  kWeightingCoefficients,
  samplePeak,
  type EqRunner,
  type PcmBuffer,
} from '../src/features/item/browserRenderCore.js'
import { browserRenderSampleRate } from '../src/features/item/browserRender.js'

function sine(amplitude: number, seconds: number, sampleRate = 48_000, frequency = 1_000) {
  const channel = new Float32Array(Math.round(seconds * sampleRate))
  for (let index = 0; index < channel.length; index += 1) {
    channel[index] = amplitude * Math.sin((2 * Math.PI * frequency * index) / sampleRate)
  }
  return channel
}

const noEq: EqRunner = async (buffer) => buffer

describe('BS.1770-4 integrated loudness', () => {
  it('matches the published 48 kHz K-weighting coefficients', () => {
    const [shelf, highPass] = kWeightingCoefficients(48_000)
    const expected = [
      [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
      [1, -2, 1, -1.99004745483398, 0.99007225036621],
    ]
    shelf.forEach((value, index) => expect(value).toBeCloseTo(expected[0]![index]!, 6))
    highPass.forEach((value, index) => expect(value).toBeCloseTo(expected[1]![index]!, 6))
  })

  it('reads a full-scale 1 kHz sine on one channel as -3.01 LUFS', () => {
    const loudness = integratedLoudness({ sampleRate: 48_000, channels: [sine(1, 5)] })
    expect(loudness).toBeCloseTo(-3.01, 1)
  })

  it('adds 3 LU for the same sine on two channels and tracks level at 44.1 kHz', () => {
    const stereo = integratedLoudness({ sampleRate: 48_000, channels: [sine(1, 5), sine(1, 5)] })
    expect(stereo).toBeCloseTo(0, 1)
    const quiet = integratedLoudness({ sampleRate: 44_100, channels: [sine(0.1, 5, 44_100)] })
    expect(quiet).toBeCloseTo(-23.01, 1)
  })

  it('gates silence and refuses audio shorter than one block', () => {
    expect(integratedLoudness({ sampleRate: 48_000, channels: [new Float32Array(48_000)] })).toBe(
      null,
    )
    expect(integratedLoudness({ sampleRate: 48_000, channels: [sine(1, 0.2)] })).toBe(null)
  })

  it('ignores long silence when measuring a short loud passage (relative gate)', () => {
    const loud = sine(0.1, 3)
    const padded = new Float32Array(loud.length * 5)
    padded.set(loud, 0)
    const gated = integratedLoudness({ sampleRate: 48_000, channels: [padded] })
    expect(gated).toBeCloseTo(-23.01, 0)
  })
})

describe('recipe order in browser renders', () => {
  const input = (): PcmBuffer => ({
    sampleRate: 1_000,
    channels: [new Float32Array(1_000).fill(0.5), new Float32Array(1_000).fill(-0.25)],
  })

  it('fades relative to the trimmed audio when the trim comes first', async () => {
    const operations: EditOperation[] = [
      { type: 'trim', startMs: 200, endMs: 700 },
      { type: 'fade_out', durationMs: 100, curve: 'linear' },
    ]
    const { buffer } = await applyRecipeOperations(input(), operations, 'preserve', noEq)
    expect(buffer.channels[0]).toHaveLength(500)
    expect(buffer.channels[0]![399]).toBeCloseTo(0.5)
    expect(buffer.channels[0]![450]).toBeCloseTo(0.25)
  })

  it('fades relative to the whole file when the fade comes before the trim', async () => {
    const operations: EditOperation[] = [
      { type: 'fade_out', durationMs: 100, curve: 'linear' },
      { type: 'trim', startMs: 200, endMs: 700 },
    ]
    const { buffer } = await applyRecipeOperations(input(), operations, 'preserve', noEq)
    expect(buffer.channels[0]!.every((sample) => Math.abs(sample - 0.5) < 1e-6)).toBe(true)
  })

  it('runs EQ at its place in the chain, after earlier gain', async () => {
    const seen: number[] = []
    const spy: EqRunner = async (buffer) => {
      seen.push(buffer.channels[0]![0]!)
      return buffer
    }
    await applyRecipeOperations(
      input(),
      [
        { type: 'gain', db: 20 * Math.log10(2) },
        {
          type: 'eq',
          highpass: { enabled: true, frequencyHz: 80 },
          bands: [],
          lowpass: { enabled: false, frequencyHz: 16_000 },
        },
        { type: 'gain', db: -6 },
      ],
      'preserve',
      spy,
    )
    expect(seen[0]).toBeCloseTo(1)
  })

  it('downmixes right from the second channel and refuses it on one channel', async () => {
    const right = await applyRecipeOperations(
      input(),
      [{ type: 'mono_downmix', strategy: 'right' }],
      'preserve',
      noEq,
    )
    expect(right.buffer.channels).toHaveLength(1)
    expect(right.buffer.channels[0]![0]).toBeCloseTo(-0.25)
    await expect(
      applyRecipeOperations(
        { sampleRate: 1_000, channels: [new Float32Array(10)] },
        [{ type: 'mono_downmix', strategy: 'right' }],
        'preserve',
        noEq,
      ),
    ).rejects.toBeInstanceOf(BrowserRenderError)
  })

  it('selects channels after a downmix, in recipe order', async () => {
    await expect(
      applyRecipeOperations(
        input(),
        [
          { type: 'mono_downmix', strategy: 'average' },
          { type: 'channel_select', channels: [2] },
        ],
        'preserve',
        noEq,
      ),
    ).rejects.toBeInstanceOf(BrowserRenderError)
  })

  it('peak-normalises on the sample peak and reports it', async () => {
    const { buffer, normalization } = await applyRecipeOperations(
      input(),
      [{ type: 'peak_normalize', targetDbfs: -1 }],
      'preserve',
      noEq,
    )
    expect(samplePeak(buffer)).toBeCloseTo(Math.pow(10, -1 / 20), 5)
    expect(normalization).toMatchObject({ type: 'peak_normalize' })
    expect(normalization?.samplePeakDbfs).toBeCloseTo(20 * Math.log10(0.5), 5)
  })

  it('loudness-normalises to the target unless the sample-peak ceiling is lower', async () => {
    const quiet = { sampleRate: 48_000, channels: [sine(0.01, 4)] }
    const toTarget = await applyRecipeOperations(
      quiet,
      [{ type: 'loudness_normalize', integratedLufs: -23, truePeakDbtp: -1, mode: 'two_pass' }],
      'preserve',
      noEq,
    )
    expect(integratedLoudness(toTarget.buffer)).toBeCloseTo(-23, 1)
    expect(toTarget.normalization?.limitedByPeak).toBeUndefined()
    const limited = await applyRecipeOperations(
      quiet,
      [{ type: 'loudness_normalize', integratedLufs: -5, truePeakDbtp: -6, mode: 'two_pass' }],
      'preserve',
      noEq,
    )
    expect(20 * Math.log10(samplePeak(limited.buffer))).toBeCloseTo(-6, 3)
    expect(limited.normalization?.limitedByPeak).toBe(true)
  })

  it('applies the mono channel policy after the operations', async () => {
    const { buffer } = await applyRecipeOperations(input(), [], 'mono', noEq)
    expect(buffer.channels).toHaveLength(1)
    expect(buffer.channels[0]![0]).toBeCloseTo(0.125)
  })
})

describe('browser render sample rate', () => {
  const recipe = (policy: string) =>
    ({ output: { sampleRatePolicy: policy } }) as unknown as Parameters<
      typeof browserRenderSampleRate
    >[0]
  const asset = (rate?: number) =>
    ({ sampleRateHz: rate }) as unknown as Parameters<typeof browserRenderSampleRate>[1]

  it('renders at the source rate for preserve and at the chosen rate otherwise', () => {
    expect(browserRenderSampleRate(recipe('preserve'), asset(96_000))).toBe(96_000)
    expect(browserRenderSampleRate(recipe('preserve'), asset())).toBeNull()
    expect(browserRenderSampleRate(recipe('44100'), asset(96_000))).toBe(44_100)
  })
})

it('rejects excessive decode estimates and honors cancellation before source loading', async () => {
  const asset = {
    sampleRateHz: 48000,
    channels: 2,
    durationMs: 600000,
    fileSizeBytes: 1000,
  } as AudioAsset
  expect(canDecode(asset)).toBe(false)
  expect(canDecode({ ...asset, durationMs: 2000 })).toBe(true)
  const signal = new AbortController()
  signal.abort()
  await expect(
    renderEditRecipeInBrowser(
      {} as Item,
      asset,
      {} as EditRecipe,
      'blob:test',
      () => undefined,
      signal.signal,
    ),
  ).rejects.toMatchObject({ name: 'AbortError' })
})
