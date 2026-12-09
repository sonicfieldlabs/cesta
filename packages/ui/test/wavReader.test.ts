import { describe, expect, it } from 'vitest'
import { encodeWav24 } from '../src/features/item/browserRender.js'
import { readPcmWav, readWavLayout } from '../src/features/item/wavReader.js'

function wav(options: {
  tag: number
  bits: number
  channels: number
  rate: number
  samples: number[]
  extensible?: boolean
  extraChunk?: boolean
}): Blob {
  const bytesPerSample = options.bits / 8
  const data = new Uint8Array(options.samples.length * bytesPerSample)
  const view = new DataView(data.buffer)
  options.samples.forEach((sample, index) => {
    const at = index * bytesPerSample
    if (options.tag === 3) view.setFloat32(at, sample, true)
    else if (options.bits === 16) view.setInt16(at, Math.round(sample * 32_767), true)
    else if (options.bits === 8) view.setUint8(at, Math.round(sample * 127 + 128))
  })
  const fmtSize = options.extensible ? 40 : 16
  const extra = options.extraChunk ? 8 + 3 + 1 : 0
  const out = new Uint8Array(12 + 8 + fmtSize + extra + 8 + data.length)
  const header = new DataView(out.buffer)
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) out[at + i] = value.charCodeAt(i)
  }
  text(0, 'RIFF')
  header.setUint32(4, out.length - 8, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  header.setUint32(16, fmtSize, true)
  header.setUint16(20, options.extensible ? 0xfffe : options.tag, true)
  header.setUint16(22, options.channels, true)
  header.setUint32(24, options.rate, true)
  header.setUint32(28, options.rate * options.channels * bytesPerSample, true)
  header.setUint16(32, options.channels * bytesPerSample, true)
  header.setUint16(34, options.bits, true)
  if (options.extensible) header.setUint16(20 + 24, options.tag, true)
  let at = 20 + fmtSize
  if (options.extraChunk) {
    text(at, 'LIST')
    header.setUint32(at + 4, 3, true)
    at += 8 + 3 + 1 // odd chunk sizes are padded to an even length
  }
  text(at, 'data')
  header.setUint32(at + 4, data.length, true)
  out.set(data, at + 8)
  return new Blob([out])
}

describe('slice-reading WAV decoder', () => {
  it('reads interleaved 16-bit stereo into separate channels', async () => {
    const decoded = await readPcmWav(
      wav({ tag: 1, bits: 16, channels: 2, rate: 48_000, samples: [0.5, -0.5, 0.25, -1] }),
    )
    expect(decoded?.sampleRate).toBe(48_000)
    expect(decoded?.channels).toHaveLength(2)
    expect(decoded?.channels[0]?.[0]).toBeCloseTo(0.5, 3)
    expect(decoded?.channels[1]?.[0]).toBeCloseTo(-0.5, 3)
    expect(decoded?.channels[0]?.[1]).toBeCloseTo(0.25, 3)
    expect(decoded?.channels[1]?.[1]).toBeCloseTo(-1, 3)
  })

  it('round-trips the 24-bit WAV the browser render writes', async () => {
    const source = [0, 0.5, -0.5, 0.999, -1, 0.123456]
    const encoded = encodeWav24({ sampleRate: 96_000, channels: [Float32Array.from(source)] })
    const decoded = await readPcmWav(new Blob([new Uint8Array(encoded)]))
    expect(decoded?.sampleRate).toBe(96_000)
    decoded?.channels[0]?.forEach((sample, index) => expect(sample).toBeCloseTo(source[index]!, 5))
  })

  it('reads float and extensible WAV and skips padded chunks before data', async () => {
    const float = await readPcmWav(
      wav({
        tag: 3,
        bits: 32,
        channels: 1,
        rate: 44_100,
        samples: [0.75, -0.125],
        extraChunk: true,
      }),
    )
    expect(Array.from(float?.channels[0] ?? [])).toEqual([0.75, -0.125])
    const extensible = await readPcmWav(
      wav({ tag: 1, bits: 16, channels: 1, rate: 22_050, samples: [0.5], extensible: true }),
    )
    expect(extensible?.channels[0]?.[0]).toBeCloseTo(0.5, 3)
  })

  it('leaves compressed or foreign sources to the browser decoder', async () => {
    expect(await readPcmWav(wav({ tag: 2, bits: 4, channels: 1, rate: 8_000, samples: [] }))).toBe(
      null,
    )
    expect(await readPcmWav(new Blob(['OggS not a wav file']))).toBeNull()
    expect(await readWavLayout(new Blob([]))).toBeNull()
  })
})
