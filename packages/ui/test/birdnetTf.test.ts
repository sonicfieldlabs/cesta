// @vitest-environment node
import * as tf from '@tensorflow/tfjs'
import { describe, expect, it } from 'vitest'
import { BIRDNET_WINDOW } from '../src/features/bioacoustics/birdnetLogic.js'
import { analyzePcmWithBirdnet } from '../src/features/bioacoustics/birdnetRunner.js'
import {
  birdnetModelHandler,
  registerBirdnetOps,
  STFT_KERNEL,
  stftFrameCount,
  stftRealPart,
} from '../src/features/bioacoustics/birdnetTf.js'

/** Real part of the DFT of one Hann-windowed frame, computed directly. */
function naiveFrame(signal: number[], offset: number, length: number): number[] {
  const out: number[] = []
  for (let k = 0; k <= length / 2; k += 1) {
    let sum = 0
    for (let n = 0; n < length; n += 1) {
      const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / length)
      sum += signal[offset + n]! * hann * Math.cos((2 * Math.PI * k * n) / length)
    }
    out.push(sum)
  }
  return out
}

function syntheticSignal(length: number): number[] {
  return Array.from(
    { length },
    (_, n) => Math.sin(n * 0.37) + 0.5 * Math.cos(n * 1.91) + ((n * 7919) % 13) / 26 - 0.25,
  )
}

describe('BirdNET STFT', () => {
  it('counts frames the way tf.signal.stft does without end padding', () => {
    expect(stftFrameCount(144_000, 2048, 278)).toBe(511)
    expect(stftFrameCount(144_000, 1024, 280)).toBe(511)
    expect(stftFrameCount(100, 128, 32)).toBe(0)
  })

  it('matches a direct DFT of each Hann-windowed frame', () => {
    const signal = syntheticSignal(200)
    const out = stftRealPart(signal, 64, 24)
    const frames = stftFrameCount(signal.length, 64, 24)
    expect(out.length).toBe(frames * 33)
    for (let frame = 0; frame < frames; frame += 1) {
      const expected = naiveFrame(signal, frame * 24, 64)
      expected.forEach((value, bin) => expect(out[frame * 33 + bin]).toBeCloseTo(value, 4))
    }
  })

  it('runs as a TensorFlow.js CPU kernel', async () => {
    await tf.setBackend('cpu')
    registerBirdnetOps(tf)
    const signal = syntheticSignal(300)
    const input = tf.tensor1d(signal)
    const result = tf
      .engine()
      .runKernel(STFT_KERNEL, { signal: input }, { frameLength: 128, frameStep: 50 }) as tf.Tensor
    expect(result.shape).toEqual([stftFrameCount(300, 128, 50), 65])
    const values = await result.data()
    naiveFrame(signal, 50, 128).forEach((value, bin) =>
      expect(values[65 + bin]).toBeCloseTo(value, 3),
    )
    input.dispose()
    result.dispose()
  })
})

describe('BirdNET model loading', () => {
  it('builds a model with the BirdNET spectrogram layer from bytes', async () => {
    await tf.setBackend('cpu')
    registerBirdnetOps(tf)
    const frameLength = 256
    const bins = frameLength / 2 + 1
    const mels = 8
    const filterbank = Array.from({ length: bins }, (_, row) =>
      Array.from({ length: mels }, (_, col) => (row % mels === col ? 1 : 0)),
    )
    const topology = {
      class_name: 'Sequential',
      config: {
        name: 'tiny',
        layers: [
          {
            class_name: 'MelSpecLayerSimple',
            config: {
              name: 'MEL',
              batch_input_shape: [null, 2048],
              dtype: 'float32',
              sample_rate: 48000,
              spec_shape: [mels, 15],
              frame_length: frameLength,
              frame_step: 128,
              mel_filterbank: filterbank,
            },
          },
        ],
      },
    }
    const files = new Map<string, ArrayBuffer>([
      [
        'model.json',
        new TextEncoder().encode(
          JSON.stringify({
            format: 'layers-model',
            modelTopology: { model_config: topology },
            weightsManifest: [
              {
                paths: ['shard.bin'],
                weights: [{ name: 'MEL/magnitude_scaling', shape: [], dtype: 'float32' }],
              },
            ],
          }),
        ).buffer as ArrayBuffer,
      ],
      ['shard.bin', new Float32Array([1.23]).buffer],
    ])
    const model = await tf.loadLayersModel(
      birdnetModelHandler(async (path) => {
        const bytes = files.get(path)
        if (!bytes) throw new Error(`missing ${path}`)
        return bytes
      }),
    )
    const input = tf.tensor2d(Float32Array.from(syntheticSignal(4096)), [2, 2048])
    const output = model.predict(input) as tf.Tensor
    expect(output.shape).toEqual([2, mels, stftFrameCount(2048, frameLength, 128), 1])
    const values = await output.data()
    expect(values.every((value) => Number.isFinite(value) && value >= 0)).toBe(true)
    input.dispose()
    output.dispose()
    model.dispose()
  })
})

describe('BirdNET analysis', () => {
  it('scores 3-second windows and summarises detections above the threshold', async () => {
    // Two full windows and a 2-second tail, which is padded (tails under 1.5 s are dropped).
    const seconds = 8
    const pcm = new Float32Array(48_000 * seconds)
    const calls: number[] = []
    const result = await analyzePcmWithBirdnet({
      request: {
        pcmSamples: pcm,
        sampleRate: 48_000,
        channels: 1,
        minConfidence: 0.5,
        locale: 'en',
      },
      predict: async (windows, count) => {
        calls.push(count)
        expect(windows.length).toBe(count * BIRDNET_WINDOW)
        return Array.from({ length: count }, (_, i) => [i === 0 ? 0.9 : 0.05, 0.3])
      },
      labelsEn: [
        { scientific: 'Turdus merula', common: 'Eurasian Blackbird' },
        { scientific: 'Erithacus rubecula', common: 'European Robin' },
      ],
      labelsEs: [
        { scientific: 'Turdus merula', common: 'Mirlo común' },
        { scientific: 'Erithacus rubecula', common: 'Petirrojo europeo' },
      ],
      geoscores: null,
      week: 12,
      runtime: 'tfjs-cpu',
      now: () => new Date('2026-12-08T00:00:00.000Z'),
    })
    expect(calls).toEqual([3])
    expect(result.runtime).toBe('tfjs-cpu')
    expect(result.week).toBe(12)
    expect(result.geoFiltered).toBe(false)
    expect(result.species.map((entry) => entry.scientific)).toEqual(['Turdus merula'])
    expect(result.species[0]!.maxConfidence).toBeCloseTo(0.9)
  })
})
