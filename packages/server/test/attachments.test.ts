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
})
