import { describe, expect, it } from 'vitest'
import {
  cleanAttachment,
  sanitizeAttachmentFilename,
  sniffAttachmentMime,
} from '../src/attachments.js'

// Synthetic structures only: the parser walks segments and chunks, it never decodes pixels.
const GPS_TEXT = 'GPSLatitude 6.2442 GPSLongitude -75.5812'

function jpegSegment(marker: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(4)
  header[0] = 0xff
  header[1] = marker
  header.writeUInt16BE(payload.length + 2, 2)
  return Buffer.concat([header, payload])
}

function syntheticJpeg(): Buffer {
  const frame = Buffer.from([8, 0, 48, 0, 64, 1, 1, 0x11, 0]) // 8-bit, 48 high, 64 wide
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    jpegSegment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    jpegSegment(0xe1, Buffer.from(`Exif\0\0${GPS_TEXT}`, 'latin1')),
    jpegSegment(0xe2, Buffer.from('ICC_PROFILE\0colour', 'latin1')),
    jpegSegment(0xed, Buffer.from('Photoshop 3.0\0IPTC by-line', 'latin1')),
    jpegSegment(0xfe, Buffer.from('comment: home address', 'latin1')),
    jpegSegment(0xc0, frame),
    jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    // Scan data with a stuffed 0xFF00 and a restart marker, which are not segment markers.
    Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]),
    Buffer.from([0xff, 0xd9]),
    // Trailer after EOI, as appended by motion-photo cameras.
    Buffer.from(`trailer ${GPS_TEXT}`, 'latin1'),
  ])
}

function crcless(type: string, payload: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(payload.length)
  return Buffer.concat([length, Buffer.from(type, 'latin1'), payload, Buffer.alloc(4)])
}

function syntheticPng(): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(32, 0)
  ihdr.writeUInt32BE(16, 4)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    crcless('IHDR', ihdr),
    crcless('tEXt', Buffer.from(`Comment\0${GPS_TEXT}`, 'latin1')),
    crcless('eXIf', Buffer.from(`MM\0*${GPS_TEXT}`, 'latin1')),
    crcless('iTXt', Buffer.from(`XML:com.adobe.xmp\0\0\0\0\0${GPS_TEXT}`, 'latin1')),
    crcless('IDAT', Buffer.from([1, 2, 3])),
    crcless('IEND', Buffer.alloc(0)),
  ])
}

function riffChunk(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8)
  header.write(type, 0, 'latin1')
  header.writeUInt32LE(payload.length, 4)
  return Buffer.concat([header, payload, payload.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)])
}

function syntheticWebp(): Buffer {
  const vp8x = Buffer.alloc(10)
  vp8x[0] = 0x08 | 0x04 // EXIF and XMP present
  vp8x.writeUIntLE(99, 4, 3) // width 100
  vp8x.writeUIntLE(49, 7, 3) // height 50
  const body = Buffer.concat([
    riffChunk('VP8X', vp8x),
    riffChunk('VP8L', Buffer.from([0x2f, 1, 2, 3, 4])),
    riffChunk('EXIF', Buffer.from(GPS_TEXT, 'latin1')),
    riffChunk('XMP ', Buffer.from(`<x>${GPS_TEXT}</x>`, 'latin1')),
  ])
  const header = Buffer.alloc(12)
  header.write('RIFF', 0, 'latin1')
  header.writeUInt32LE(body.length + 4, 4)
  header.write('WEBP', 8, 'latin1')
  return Buffer.concat([header, body])
}

describe('hosted attachment cleaning', () => {
  it('recognises the accepted types from their bytes only', () => {
    expect(sniffAttachmentMime(syntheticJpeg())).toBe('image/jpeg')
    expect(sniffAttachmentMime(syntheticPng())).toBe('image/png')
    expect(sniffAttachmentMime(syntheticWebp())).toBe('image/webp')
    expect(sniffAttachmentMime(Buffer.from('%PDF-1.7\n'))).toBe('application/pdf')
    expect(sniffAttachmentMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">'))).toBe(
      undefined,
    )
    expect(sniffAttachmentMime(Buffer.from('GIF89a'))).toBe(undefined)
  })

  it('removes EXIF, IPTC, comments and trailing data from a JPEG and keeps colour segments', () => {
    const cleaned = cleanAttachment(syntheticJpeg(), 'image/jpeg')
    const text = cleaned.bytes.toString('latin1')
    expect(text).not.toContain('GPSLatitude')
    expect(text).not.toContain('IPTC')
    expect(text).not.toContain('home address')
    expect(text).toContain('JFIF')
    expect(text).toContain('ICC_PROFILE')
    expect(cleaned.bytes.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]))
    // The scan data survives byte for byte, including the stuffed byte and restart marker.
    expect(cleaned.bytes.includes(Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]))).toBe(
      true,
    )
    expect(cleaned).toMatchObject({ metadataStripped: true, width: 64, height: 48 })
  })

  it('removes text, EXIF and XMP chunks from a PNG', () => {
    const cleaned = cleanAttachment(syntheticPng(), 'image/png')
    const text = cleaned.bytes.toString('latin1')
    expect(text).not.toContain('GPSLatitude')
    expect(text).toContain('IHDR')
    expect(text).toContain('IDAT')
    expect(text.endsWith('IEND\0\0\0\0')).toBe(true)
    expect(cleaned).toMatchObject({ width: 32, height: 16 })
  })

  it('removes EXIF and XMP chunks from a WebP and clears their flags', () => {
    const cleaned = cleanAttachment(syntheticWebp(), 'image/webp')
    expect(cleaned.bytes.toString('latin1')).not.toContain('GPSLatitude')
    expect(cleaned.bytes.readUInt32LE(4)).toBe(cleaned.bytes.length - 8)
    expect(cleaned.bytes[20]! & 0x0c).toBe(0)
    expect(cleaned).toMatchObject({ width: 100, height: 50 })
  })

  it('refuses truncated images instead of storing them unread', () => {
    const jpeg = syntheticJpeg()
    const withoutEnd = jpeg.subarray(0, jpeg.indexOf(Buffer.from([0xff, 0xd9])))
    expect(() => cleanAttachment(withoutEnd, 'image/jpeg')).toThrow(/declared type/)
    expect(() => cleanAttachment(syntheticPng().subarray(0, 40), 'image/png')).toThrow(
      /declared type/,
    )
  })

  it('keeps PDFs as received', () => {
    const pdf = Buffer.from('%PDF-1.7\n%%EOF\n')
    expect(cleanAttachment(pdf, 'application/pdf')).toEqual({
      bytes: pdf,
      metadataStripped: false,
    })
  })

  it('keeps non-ASCII names and drops paths and control characters', () => {
    expect(sanitizeAttachmentFilename('C:\\fotos\\Cañón del río.jpg')).toBe('Cañón del río.jpg')
    expect(sanitizeAttachmentFilename('../../etc/pass\u0000wd')).toBe('passwd')
    expect(sanitizeAttachmentFilename('..')).toBe('attachment')
  })

  it('preserves minimal EXIF orientation for rotated JPEGs while stripping GPS and swapping dimensions', () => {
    // Build an APP1 EXIF segment carrying both Orientation=6 (90° CW) and sensitive GPS text.
    const tiff = Buffer.alloc(64)
    tiff.write('Exif\0\0', 0, 'latin1')
    tiff.write('MM', 6, 'latin1')
    tiff.writeUInt16BE(0x002a, 8)
    tiff.writeUInt32BE(8, 10)
    tiff.writeUInt16BE(1, 14) // 1 IFD0 entry
    tiff.writeUInt16BE(0x0112, 16) // Orientation
    tiff.writeUInt16BE(3, 18) // SHORT
    tiff.writeUInt32BE(1, 20)
    tiff.writeUInt16BE(6, 24) // Rotate 90 CW
    tiff.writeUInt32BE(0, 28)
    tiff.write('GPSLatitude=6.2442', 32, 'latin1')
    const app1 = Buffer.alloc(4 + tiff.length)
    app1[0] = 0xff
    app1[1] = 0xe1
    app1.writeUInt16BE(2 + tiff.length, 2)
    tiff.copy(app1, 4)

    const sof0 = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 8, 0, 48, 0, 64, 1, 1, 0x11, 0])
    const sos = Buffer.from([0xff, 0xda, 0x00, 0x06, 0x01, 0x00, 0x00, 0x00, 0x12, 0xff, 0xd9])
    const rotated = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof0, sos])

    const cleaned = cleanAttachment(rotated, 'image/jpeg')
    const text = cleaned.bytes.toString('latin1')
    expect(text).not.toContain('GPSLatitude')
    expect(text).toContain('Exif\0\0')
    // Orientation 6 swaps 64x48 -> 48x64
    expect(cleaned).toMatchObject({ metadataStripped: true, width: 48, height: 64 })
  })

  it('extracts dimensions from plain lossy VP8 and lossless VP8L WebP images without VP8X', () => {
    const vp8Payload = Buffer.alloc(10)
    vp8Payload[0] = 0x00 // keyframe (bit 0 = 0)
    vp8Payload[3] = 0x9d
    vp8Payload[4] = 0x01
    vp8Payload[5] = 0x2a
    vp8Payload.writeUInt16LE(320, 6)
    vp8Payload.writeUInt16LE(240, 8)
    const vp8Header = Buffer.alloc(8)
    vp8Header.write('VP8 ', 0, 'latin1')
    vp8Header.writeUInt32LE(vp8Payload.length, 4)
    const vp8Riff = Buffer.alloc(12)
    vp8Riff.write('RIFF', 0, 'latin1')
    vp8Riff.writeUInt32LE(4 + vp8Header.length + vp8Payload.length, 4)
    vp8Riff.write('WEBP', 8, 'latin1')
    expect(
      cleanAttachment(Buffer.concat([vp8Riff, vp8Header, vp8Payload]), 'image/webp'),
    ).toMatchObject({
      width: 320,
      height: 240,
      metadataStripped: true,
    })

    const vp8lPayload = Buffer.alloc(6)
    vp8lPayload[0] = 0x2f
    const packed = ((120 - 1) & 0x3fff) | (((80 - 1) & 0x3fff) << 14)
    vp8lPayload.writeUInt32LE(packed >>> 0, 1)
    const vp8lHeader = Buffer.alloc(8)
    vp8lHeader.write('VP8L', 0, 'latin1')
    vp8lHeader.writeUInt32LE(vp8lPayload.length, 4)
    const vp8lRiff = Buffer.alloc(12)
    vp8lRiff.write('RIFF', 0, 'latin1')
    vp8lRiff.writeUInt32LE(4 + vp8lHeader.length + vp8lPayload.length, 4)
    vp8lRiff.write('WEBP', 8, 'latin1')
    expect(
      cleanAttachment(Buffer.concat([vp8lRiff, vp8lHeader, vp8lPayload]), 'image/webp'),
    ).toMatchObject({
      width: 120,
      height: 80,
      metadataStripped: true,
    })
  })
})
