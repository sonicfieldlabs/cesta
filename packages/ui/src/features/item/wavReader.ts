/**
 * Reads uncompressed PCM WAV into per-channel Float32 samples, a slice at a time, so a long take is
 * never held twice in memory (encoded bytes plus a decoded copy) the way `decodeAudioData`
 * requires. Anything that is not plain PCM (compressed WAV, other containers) returns null and the
 * caller falls back to the browser decoder.
 */

export interface PcmWav {
  sampleRate: number
  channels: Float32Array[]
}

interface WavLayout {
  format: 'int' | 'float'
  channelCount: number
  sampleRate: number
  bitsPerSample: number
  dataOffset: number
  dataBytes: number
}

const WAVE_FORMAT_PCM = 1
const WAVE_FORMAT_IEEE_FLOAT = 3
const WAVE_FORMAT_EXTENSIBLE = 0xfffe
/** Bytes read per slice; a multiple of every supported frame size up to 8 channels × 4 bytes. */
const SLICE_BYTES = 4 * 1024 * 1024 - ((4 * 1024 * 1024) % 96)

function ascii(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  )
}

/** Finds the `fmt ` and `data` chunks; null when the file is not a PCM or float WAV it can read. */
export async function readWavLayout(source: Blob): Promise<WavLayout | null> {
  if (source.size < 12) return null
  const head = new DataView(await source.slice(0, 12).arrayBuffer())
  const containerTag = ascii(head, 0)
  const isRf64 = containerTag === 'RF64'
  if ((containerTag !== 'RIFF' && !isRf64) || ascii(head, 8) !== 'WAVE') return null
  let offset = 12
  let format: WavLayout['format'] | undefined
  let channelCount = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let rf64DataSize: number | undefined
  while (offset + 8 <= source.size) {
    const header = new DataView(await source.slice(offset, offset + 8).arrayBuffer())
    const id = ascii(header, 0)
    const size = header.getUint32(4, true)
    const body = offset + 8
    if (isRf64 && id === 'ds64' && size >= 28 && body + 28 <= source.size) {
      const ds64 = new DataView(await source.slice(body, body + 28).arrayBuffer())
      const lo = ds64.getUint32(8, true)
      const hi = ds64.getUint32(12, true)
      rf64DataSize = hi * 4_294_967_296 + lo
    } else if (id === 'fmt ') {
      if (size < 16) return null
      const fmt = new DataView(await source.slice(body, body + Math.min(size, 40)).arrayBuffer())
      let tag = fmt.getUint16(0, true)
      channelCount = fmt.getUint16(2, true)
      sampleRate = fmt.getUint32(4, true)
      bitsPerSample = fmt.getUint16(14, true)
      if (tag === WAVE_FORMAT_EXTENSIBLE) {
        if (size < 40) return null
        // The first two bytes of the sub-format GUID carry the format tag.
        tag = fmt.getUint16(24, true)
      }
      if (tag === WAVE_FORMAT_PCM && [8, 16, 24, 32].includes(bitsPerSample)) format = 'int'
      else if (tag === WAVE_FORMAT_IEEE_FLOAT && bitsPerSample === 32) format = 'float'
      else return null
    } else if (id === 'data') {
      if (!format || channelCount < 1 || channelCount > 8 || sampleRate < 1) return null
      // RF64 stores the true 64-bit data size in `ds64` when the chunk header holds 0xFFFFFFFF.
      const declaredSize =
        isRf64 && size === 0xffffffff && rf64DataSize !== undefined ? rf64DataSize : size
      const dataBytes = Math.min(declaredSize, Math.max(0, source.size - body))
      return { format, channelCount, sampleRate, bitsPerSample, dataOffset: body, dataBytes }
    }
    const nextOffset = body + size + (size % 2)
    if (nextOffset <= offset) break
    offset = nextOffset
  }
  return null
}

function sampleReader(layout: WavLayout): (view: DataView, at: number) => number {
  if (layout.format === 'float') return (view, at) => view.getFloat32(at, true)
  switch (layout.bitsPerSample) {
    case 8:
      return (view, at) => (view.getUint8(at) - 128) / 128
    case 16:
      return (view, at) => view.getInt16(at, true) / 32_768
    case 24:
      return (view, at) => {
        const value =
          view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getInt8(at + 2) << 16)
        return value / 8_388_608
      }
    default:
      return (view, at) => view.getInt32(at, true) / 2_147_483_648
  }
}

/** Decodes a PCM or float WAV; null when the source is not one (use the browser decoder then). */
export async function readPcmWav(
  source: Blob,
  options: { maxBytes?: number; targetRate?: number | null; signal?: AbortSignal } = {},
): Promise<PcmWav | null> {
  const layout = await readWavLayout(source)
  if (!layout || (options.targetRate && options.targetRate !== layout.sampleRate)) return null
  const bytesPerSample = layout.bitsPerSample / 8
  const frameBytes = bytesPerSample * layout.channelCount
  const frames = Math.floor(layout.dataBytes / frameBytes)
  if (frames * layout.channelCount * 4 > (options.maxBytes ?? Infinity))
    throw new RangeError('PCM capacity exceeded.')
  const channels = Array.from({ length: layout.channelCount }, () => new Float32Array(frames))
  const read = sampleReader(layout)
  const sliceBytes = SLICE_BYTES - (SLICE_BYTES % frameBytes)
  let frame = 0
  for (let start = 0; frame < frames; start += sliceBytes) {
    options.signal?.throwIfAborted()
    const end = Math.min(start + sliceBytes, frames * frameBytes)
    const view = new DataView(
      await source.slice(layout.dataOffset + start, layout.dataOffset + end).arrayBuffer(),
    )
    for (let at = 0; at + frameBytes <= view.byteLength; at += frameBytes, frame += 1) {
      for (let channel = 0; channel < layout.channelCount; channel += 1) {
        channels[channel]![frame] = read(view, at + channel * bytesPerSample)
      }
    }
  }
  return { sampleRate: layout.sampleRate, channels }
}
