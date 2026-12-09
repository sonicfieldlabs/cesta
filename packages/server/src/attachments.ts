import type { MediaAttachmentKind } from '@cesta/domain'
import { HostedError } from './errors.js'

/** Largest attachment the hosted API accepts, after any metadata is removed or not. */
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024

/**
 * Attachment types the hosted API stores. Each is recognised from its leading bytes, and the
 * image types are rewritten without their metadata blocks. HEIC, GIF, SVG, video and plain text
 * are refused: they cannot be sniffed reliably or cleaned of location metadata here.
 */
export const HOSTED_ATTACHMENT_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const

export type HostedAttachmentMime = (typeof HOSTED_ATTACHMENT_MIME_TYPES)[number]

const MIME_SET: ReadonlySet<string> = new Set(HOSTED_ATTACHMENT_MIME_TYPES)

export function isHostedAttachmentMime(value: string): value is HostedAttachmentMime {
  return MIME_SET.has(value)
}

export function sniffAttachmentMime(prefix: Uint8Array): HostedAttachmentMime | undefined {
  const bytes = Buffer.from(prefix.buffer, prefix.byteOffset, prefix.byteLength)
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png'
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp'
  }
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'application/pdf'
  }
  return undefined
}

/** The attachment kinds a stored type may be filed under. */
export function attachmentKindsFor(mime: HostedAttachmentMime): MediaAttachmentKind[] {
  return mime === 'application/pdf' ? ['document'] : ['image', 'sketch']
}

export interface CleanedAttachment {
  bytes: Buffer
  /** True when the type carries image metadata and it was removed (or was absent). */
  metadataStripped: boolean
  width?: number
  height?: number
}

function malformed(detail: string): HostedError {
  return new HostedError(
    422,
    'attachment_verification_failed',
    'The attachment could not be read as its declared type.',
    { detail },
  )
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// APP1 holds EXIF (GPS, device serials) and XMP; APP13 holds IPTC/Photoshop blocks; COM is
// free text. APP0 (JFIF), APP2 (ICC colour) and APP14 (Adobe colour transform) are kept so the
// image still renders the same.
const JPEG_DROPPED_MARKERS = new Set([0xe1, 0xed, 0xfe])
// Start-of-frame markers that carry the image dimensions (not DHT 0xc4, JPG 0xc8 or DAC 0xcc).
const JPEG_FRAME_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
])

function stripJpeg(input: Buffer): CleanedAttachment {
  const output: Buffer[] = [input.subarray(0, 2)]
  let width: number | undefined
  let height: number | undefined
  let offset = 2
  let ended = false
  while (offset < input.length) {
    if (input[offset] !== 0xff) throw malformed('JPEG segment does not start with a marker.')
    while (input[offset + 1] === 0xff) offset += 1 // fill bytes before a marker
    const marker = input[offset + 1]
    if (marker === undefined) throw malformed('JPEG ends inside a marker.')
    if (marker === 0xd9) {
      output.push(input.subarray(offset, offset + 2))
      ended = true
      break // anything after EOI (appended previews, motion-photo video) is dropped
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      output.push(input.subarray(offset, offset + 2))
      offset += 2
      continue
    }
    if (offset + 4 > input.length) throw malformed('JPEG segment header is truncated.')
    const length = input.readUInt16BE(offset + 2)
    const end = offset + 2 + length
    if (length < 2 || end > input.length) throw malformed('JPEG segment length is invalid.')
    if (JPEG_FRAME_MARKERS.has(marker) && length >= 7) {
      height = input.readUInt16BE(offset + 5)
      width = input.readUInt16BE(offset + 7)
    }
    if (!JPEG_DROPPED_MARKERS.has(marker)) output.push(input.subarray(offset, end))
    offset = end
    if (marker === 0xda) {
      // Entropy-coded scan data runs until the next marker that is not a stuffed 0xFF00, a
      // restart marker or a fill byte.
      let scan = offset
      while (scan < input.length) {
        if (input[scan] !== 0xff) {
          scan += 1
          continue
        }
        const next = input[scan + 1]
        if (next === 0x00 || (next !== undefined && next >= 0xd0 && next <= 0xd7)) {
          scan += 2
          continue
        }
        if (next === 0xff) {
          scan += 1
          continue
        }
        break
      }
      output.push(input.subarray(offset, scan))
      offset = scan
    }
  }
  if (!ended) throw malformed('JPEG has no end-of-image marker.')
  return {
    bytes: Buffer.concat(output),
    metadataStripped: true,
    ...(width && height ? { width, height } : {}),
  }
}

// eXIf is EXIF; iTXt/tEXt/zTXt carry XMP and free-text fields; tIME is the edit timestamp.
const PNG_DROPPED_CHUNKS = new Set(['eXIf', 'iTXt', 'tEXt', 'zTXt', 'tIME'])

function stripPng(input: Buffer): CleanedAttachment {
  const output: Buffer[] = [PNG_SIGNATURE]
  let width: number | undefined
  let height: number | undefined
  let offset = 8
  let ended = false
  while (offset + 12 <= input.length) {
    const length = input.readUInt32BE(offset)
    const type = input.subarray(offset + 4, offset + 8).toString('latin1')
    const end = offset + 12 + length
    if (end > input.length) throw malformed(`PNG chunk ${type} is truncated.`)
    if (type === 'IHDR' && length >= 8) {
      width = input.readUInt32BE(offset + 8)
      height = input.readUInt32BE(offset + 12)
    }
    if (!PNG_DROPPED_CHUNKS.has(type)) output.push(input.subarray(offset, end))
    offset = end
    if (type === 'IEND') {
      ended = true
      break
    }
  }
  if (!ended) throw malformed('PNG has no IEND chunk.')
  return {
    bytes: Buffer.concat(output),
    metadataStripped: true,
    ...(width && height ? { width, height } : {}),
  }
}

const WEBP_DROPPED_CHUNKS = new Set(['EXIF', 'XMP '])
const VP8X_EXIF_FLAG = 0x08
const VP8X_XMP_FLAG = 0x04

function stripWebp(input: Buffer): CleanedAttachment {
  const declared = input.readUInt32LE(4) + 8
  if (declared > input.length || declared < 12) throw malformed('WebP RIFF size is invalid.')
  const chunks: Buffer[] = []
  let width: number | undefined
  let height: number | undefined
  let offset = 12
  while (offset + 8 <= declared) {
    const type = input.subarray(offset, offset + 4).toString('latin1')
    const size = input.readUInt32LE(offset + 4)
    const end = offset + 8 + size + (size % 2)
    if (offset + 8 + size > declared) throw malformed(`WebP chunk ${type} is truncated.`)
    const chunk = Buffer.from(input.subarray(offset, Math.min(end, declared)))
    if (type === 'VP8X' && size >= 10) {
      chunk[8] = chunk[8]! & ~(VP8X_EXIF_FLAG | VP8X_XMP_FLAG)
      width = chunk.readUIntLE(12, 3) + 1
      height = chunk.readUIntLE(15, 3) + 1
    }
    if (!WEBP_DROPPED_CHUNKS.has(type)) chunks.push(chunk)
    offset = end
  }
  if (chunks.length === 0) throw malformed('WebP has no image chunk.')
  const body = Buffer.concat(chunks)
  const header = Buffer.alloc(12)
  header.write('RIFF', 0, 'latin1')
  header.writeUInt32LE(body.length + 4, 4)
  header.write('WEBP', 8, 'latin1')
  return {
    bytes: Buffer.concat([header, body]),
    metadataStripped: true,
    ...(width && height ? { width, height } : {}),
  }
}

/**
 * Removes the metadata blocks that can hold an exact location (EXIF GPS, XMP) or personal text
 * from JPEG, PNG and WebP images, without re-encoding pixels. PDFs are stored as received.
 */
export function cleanAttachment(input: Buffer, mime: HostedAttachmentMime): CleanedAttachment {
  switch (mime) {
    case 'image/jpeg':
      return stripJpeg(input)
    case 'image/png':
      return stripPng(input)
    case 'image/webp':
      return stripWebp(input)
    case 'application/pdf':
      return { bytes: input, metadataStripped: false }
  }
}

/** Keeps the last path segment, removes control characters, and bounds the length. */
export function sanitizeAttachmentFilename(value: string): string {
  const base = value.split(/[\\/]/u).at(-1) ?? ''
  const cleaned = [...base]
    .filter((character) => {
      const code = character.codePointAt(0)!
      return code > 0x1f && code !== 0x7f
    })
    .join('')
    .trim()
  const bounded = [...cleaned].slice(0, 200).join('')
  return bounded && bounded !== '.' && bounded !== '..' ? bounded : 'attachment'
}
