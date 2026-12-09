/**
 * Encodes interleaved 16-bit signed PCM chunks into a standard RIFF WAV file
 * without any lossy transcoding.
 */
export function encodePcm16ChunksToWav(
  chunks: readonly Int16Array[],
  sampleRate: number,
  channels: number,
): Uint8Array<ArrayBuffer> {
  const totalSamples = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const dataSize = totalSamples * 2
  const out = new Uint8Array(new ArrayBuffer(44 + dataSize))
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

  let offset = 44
  for (const chunk of chunks) {
    const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    out.set(bytes, offset)
    offset += bytes.byteLength
  }
  return out
}

export function buildFieldRecordingFilename(startedAt: Date, extension: string): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  const stamp = `${startedAt.getFullYear()}${pad(startedAt.getMonth() + 1)}${pad(
    startedAt.getDate(),
  )}-${pad(startedAt.getHours())}${pad(startedAt.getMinutes())}${pad(startedAt.getSeconds())}`
  return `cesta-field-${stamp}.${extension}`
}
