// @vitest-environment node
import jsQR from 'jsqr'
import { describe, expect, it } from 'vitest'
import {
  encodeQrMatrix,
  qrPenalty,
  renderQrSvgPath,
  type QrMatrix,
} from '../src/features/pool/qrSvg.js'

const SCALE = 4

/** Rasterises the SVG path the picker draws (not the matrix) into RGBA pixels for a decoder. */
function rasterise(matrix: QrMatrix): { data: Uint8ClampedArray; width: number } {
  const { viewBoxSize, pathData } = renderQrSvgPath(matrix)
  const width = viewBoxSize * SCALE
  const data = new Uint8ClampedArray(width * width * 4).fill(255)
  for (const [, x, y] of pathData.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let dy = 0; dy < SCALE; dy += 1) {
      for (let dx = 0; dx < SCALE; dx += 1) {
        const offset = ((Number(y) * SCALE + dy) * width + Number(x) * SCALE + dx) * 4
        data[offset] = 0
        data[offset + 1] = 0
        data[offset + 2] = 0
      }
    }
  }
  return { data, width }
}

function decode(matrix: QrMatrix): string | undefined {
  const { data, width } = rasterise(matrix)
  return jsQR(data, width, width, { inversionAttempts: 'dontInvert' })?.data
}

/** A payload of `length` UTF-8 bytes shaped like a workshop join link. */
function payload(length: number): string {
  const base = 'cesta://pool/join?u=http%3A%2F%2F192.168.1.20%3A8787&c='
  let text = base
  for (let i = 0; text.length < length; i += 1) text += 'ABCDEFGHJKMNPQRSTVWXYZ23456789'[i % 30]
  return text.slice(0, Math.max(length, 1))
}

// Largest byte payload per version at level L (data codewords minus the 2-byte header).
const CAPACITY = [17, 32, 53, 78, 106, 134, 154, 192]

describe('QR encoder decodes with a real decoder', () => {
  it.each(CAPACITY.map((bytes, index) => [index + 1, bytes] as const))(
    'version %i at its full %i-byte capacity',
    (version, bytes) => {
      const text = payload(bytes)
      const matrix = encodeQrMatrix(text)
      expect(matrix.version).toBe(version)
      expect(decode(matrix)).toBe(text)
    },
  )

  it('decodes short, accented and one-past-the-boundary payloads', () => {
    for (const text of ['A', 'Escucha en la quebrada · ñandú', payload(18), payload(54)]) {
      expect(decode(encodeQrMatrix(text))).toBe(text)
    }
  })

  it.each([1, 3, 7, 8])('decodes version %i under each of the eight data masks', (version) => {
    const text = payload(CAPACITY[version - 1]!)
    for (let mask = 0; mask < 8; mask += 1) {
      const matrix = encodeQrMatrix(text, { mask })
      expect(matrix.version).toBe(version)
      expect(matrix.mask).toBe(mask)
      expect(decode(matrix)).toBe(text)
    }
  })

  it('chooses the mask with the lowest penalty', () => {
    for (const bytes of [10, 60, 150]) {
      const text = payload(bytes)
      const chosen = encodeQrMatrix(text)
      const penalties = Array.from({ length: 8 }, (_, mask) =>
        qrPenalty(encodeQrMatrix(text, { mask }).modules),
      )
      expect(qrPenalty(chosen.modules)).toBe(Math.min(...penalties))
      expect(penalties.indexOf(Math.min(...penalties))).toBe(chosen.mask)
    }
  })

  it('draws the alignment patterns that sit on the timing lines from version 7', () => {
    for (let mask = 0; mask < 8; mask += 1) {
      const { modules } = encodeQrMatrix(payload(CAPACITY[6]!), { mask })
      // Centres (6, 22) and (22, 6): a dark centre, a light ring, a dark border.
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          expect(modules[6 + dr]![22 + dc]).toBe(dark)
          expect(modules[22 + dr]![6 + dc]).toBe(dark)
        }
      }
    }
  })

  it('refuses a mask outside 0–7 and a payload past version 8', () => {
    expect(() => encodeQrMatrix('x', { mask: 8 })).toThrow(/mask/)
    expect(() => encodeQrMatrix(payload(193))).toThrow(/192 bytes/)
  })
})
