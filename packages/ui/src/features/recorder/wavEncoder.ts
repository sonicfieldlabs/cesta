/**
 * Encodes interleaved 16-bit signed PCM chunks into a standard RIFF WAV file
 * without any lossy transcoding.
 */
export function encodePcm16ChunksToWav(
  chunks: readonly Int16Array[],
  sampleRate: number,
  channels: number,
): Uint8Array<ArrayBuffer> {
  const [header, ...samples] = wavParts(chunks, sampleRate, channels)
  const out = new Uint8Array(44 + new DataView(header.buffer).getUint32(40, true))
  out.set(header)
  let offset = 44
  for (const chunk of samples) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

export const TAKE_BYTES = 96 * 1024 * 1024
export function takeCapacity(rate: number, channels: number, space?: StorageEstimate) {
  // Keep room for both the PCM journal and the completed Library copy.
  const remaining =
    space?.quota === undefined
      ? Infinity
      : Math.max(0, space.quota - (space.usage ?? 0) - 8 * 1024 * 1024)
  const bytes = Math.min(TAKE_BYTES, Math.floor(remaining / 2))
  return { bytes, seconds: Math.floor(bytes / (rate * channels * 2)) }
}

export function wavParts(
  chunks: readonly Int16Array[],
  sampleRate: number,
  channels: number,
): [Uint8Array<ArrayBuffer>, ...Uint8Array<ArrayBuffer>[]] {
  const dataSize = chunks.reduce((sum, c) => sum + c.byteLength, 0)
  if (
    !Number.isSafeInteger(sampleRate) ||
    sampleRate < 1 ||
    sampleRate > 384000 ||
    ![1, 2].includes(channels) ||
    dataSize > 0xffffffff - 36 ||
    chunks.some((c) => c.length % channels !== 0)
  )
    throw new RangeError('Invalid PCM format or RIFF size.')
  const out = new Uint8Array(44)
  const view = new DataView(out.buffer)

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) out[offset + i] = text.charCodeAt(i)
  }

  const blockAlign = channels * 2
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM header size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataSize, true)

  return [
    out,
    ...chunks.map(
      (chunk) => new Uint8Array(chunk.buffer as ArrayBuffer, chunk.byteOffset, chunk.byteLength),
    ),
  ]
}

export function buildFieldRecordingFilename(startedAt: Date, extension: string): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  const stamp = `${startedAt.getFullYear()}${pad(startedAt.getMonth() + 1)}${pad(
    startedAt.getDate(),
  )}-${pad(startedAt.getHours())}${pad(startedAt.getMinutes())}${pad(startedAt.getSeconds())}`
  return `cesta-field-${stamp}.${extension}`
}
