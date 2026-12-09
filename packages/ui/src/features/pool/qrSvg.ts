/**
 * Minimal, zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L,
 * Versions 1–8 up to 192 UTF-8 bytes, data mask chosen by penalty) producing a crisp SVG
 * matrix for offline LAN Workshop Join QR codes without calling any external QR service.
 */

// Version 1..8 metadata for Error Correction Level L (total codewords, data codewords, ec per block, blocks, alignment centers)
interface QrVersionSpec {
  version: number
  size: number
  dataCodewords: number
  ecPerBlock: number
  blocks: number
  alignment: readonly number[]
}

const VERSION_SPECS: readonly QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, ecPerBlock: 7, blocks: 1, alignment: [] },
  { version: 2, size: 25, dataCodewords: 34, ecPerBlock: 10, blocks: 1, alignment: [6, 18] },
  { version: 3, size: 29, dataCodewords: 55, ecPerBlock: 15, blocks: 1, alignment: [6, 22] },
  { version: 4, size: 33, dataCodewords: 80, ecPerBlock: 20, blocks: 1, alignment: [6, 26] },
  { version: 5, size: 37, dataCodewords: 108, ecPerBlock: 26, blocks: 1, alignment: [6, 30] },
  { version: 6, size: 41, dataCodewords: 136, ecPerBlock: 18, blocks: 2, alignment: [6, 34] },
  { version: 7, size: 45, dataCodewords: 156, ecPerBlock: 20, blocks: 2, alignment: [6, 22, 38] },
  { version: 8, size: 49, dataCodewords: 194, ecPerBlock: 24, blocks: 2, alignment: [6, 24, 42] },
]

// Precomputed GF(256) exp/log tables with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1)
    const factor = GF_EXP[i]!
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = (next[j]! ^ poly[j]!) & 0xff
      next[j + 1] = (next[j + 1]! ^ gfMul(poly[j]!, factor)) & 0xff
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount)
  const remainder = new Uint8Array(ecCount)
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i]! ^ remainder[0]!
    for (let j = 0; j < ecCount - 1; j += 1) {
      remainder[j] = remainder[j + 1]! ^ gfMul(gen[j + 1]!, factor)
    }
    remainder[ecCount - 1] = gfMul(gen[ecCount]!, factor)
  }
  return remainder
}

function encodeBits(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const bits: number[] = []
  const push = (val: number, count: number) => {
    for (let i = count - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1)
    }
  }
  // Mode 0100 (Byte), 8-bit character count (Versions 1–9)
  push(0b0100, 4)
  push(bytes.length, 8)
  for (const byte of bytes) push(byte, 8)

  const maxBits = spec.dataCodewords * 8
  const terminator = Math.min(4, maxBits - bits.length)
  push(0, terminator)
  while (bits.length % 8 !== 0) bits.push(0)

  const codewords = new Uint8Array(spec.dataCodewords)
  let cwIndex = 0
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0
    for (let b = 0; b < 8; b += 1) val = (val << 1) | (bits[i + b] ?? 0)
    codewords[cwIndex++] = val
  }
  let padToggle = true
  while (cwIndex < spec.dataCodewords) {
    codewords[cwIndex++] = padToggle ? 0xec : 0x11
    padToggle = !padToggle
  }

  // Split into blocks, compute RS ECC, and interleave
  const blockDataSize = Math.floor(spec.dataCodewords / spec.blocks)
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  for (let b = 0; b < spec.blocks; b += 1) {
    const slice = codewords.slice(b * blockDataSize, (b + 1) * blockDataSize)
    dataBlocks.push(slice)
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock))
  }

  const out: number[] = []
  for (let i = 0; i < blockDataSize; i += 1) {
    for (const block of dataBlocks) out.push(block[i]!)
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const block of ecBlocks) out.push(block[i]!)
  }
  return new Uint8Array(out)
}

function bchFormatBits(ecLevelBits: number, mask: number): number {
  const data = (ecLevelBits << 3) | mask
  let rem = data << 10
  const poly = 0b10100110111
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 10)
  }
  return ((data << 10) | rem) ^ 0b101010000010010
}

function bchVersionBits(version: number): number {
  let rem = version << 12
  const poly = 0b1111100100101
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 12)
  }
  return (version << 12) | rem
}

export interface QrMatrix {
  version: number
  size: number
  /** The data mask (0–7) the matrix was written with. */
  mask: number
  modules: boolean[][]
}

export interface QrEncodeOptions {
  /** Forces a data mask; by default the mask with the lowest ISO 18004 penalty is chosen. */
  mask?: number
}

/** ISO/IEC 18004 data mask conditions (a module is inverted where the condition holds). */
const MASKS: readonly ((row: number, col: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
]

/**
 * Writes the 15-bit format string (bit 14 is the most significant). First copy: bits 0–7 down
 * column 8 (skipping the timing row), bits 8–14 leftwards along row 8; second copy: bits 0–7
 * leftwards along row 8 from the right edge, bits 8–14 down column 8 to the bottom edge.
 */
function writeFormatBits(modules: boolean[][], size: number, mask: number) {
  const bits = bchFormatBits(0b01, mask)
  const bit = (i: number) => ((bits >>> i) & 1) === 1
  for (let i = 0; i <= 5; i += 1) modules[i]![8] = bit(i)
  modules[7]![8] = bit(6)
  modules[8]![8] = bit(7)
  modules[8]![7] = bit(8)
  for (let i = 9; i < 15; i += 1) modules[8]![14 - i] = bit(i)
  for (let i = 0; i < 8; i += 1) modules[8]![size - 1 - i] = bit(i)
  for (let i = 8; i < 15; i += 1) modules[size - 15 + i]![8] = bit(i)
}

/** The ISO/IEC 18004 penalty score (rules N1–N4); lower scans more reliably. */
export function qrPenalty(modules: readonly (readonly boolean[])[]): number {
  const size = modules.length
  const at = (r: number, c: number) => modules[r]![c]!
  let penalty = 0
  // N1: runs of five or more modules of one colour, in rows and in columns.
  for (let line = 0; line < size; line += 1) {
    for (const horizontal of [true, false]) {
      let run = 1
      for (let i = 1; i <= size; i += 1) {
        const same =
          i < size &&
          (horizontal ? at(line, i) === at(line, i - 1) : at(i, line) === at(i - 1, line))
        if (same) {
          run += 1
        } else {
          if (run >= 5) penalty += 3 + (run - 5)
          run = 1
        }
      }
    }
  }
  // N2: 2×2 blocks of one colour.
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const colour = at(r, c)
      if (at(r, c + 1) === colour && at(r + 1, c) === colour && at(r + 1, c + 1) === colour) {
        penalty += 3
      }
    }
  }
  // N3: finder-like 1:1:3:1:1 patterns with four light modules on one side.
  const patterns = [
    [true, false, true, true, true, false, true, false, false, false, false],
    [false, false, false, false, true, false, true, true, true, false, true],
  ]
  for (let line = 0; line < size; line += 1) {
    for (let start = 0; start + 11 <= size; start += 1) {
      for (const pattern of patterns) {
        if (pattern.every((dark, k) => at(line, start + k) === dark)) penalty += 40
        if (pattern.every((dark, k) => at(start + k, line) === dark)) penalty += 40
      }
    }
  }
  // N4: distance of the dark share from 50 %, in steps of 5 %.
  let dark = 0
  for (const row of modules) for (const module of row) if (module) dark += 1
  penalty += 10 * Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5)
  return penalty
}

export function encodeQrMatrix(text: string, options: QrEncodeOptions = {}): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const spec = VERSION_SPECS.find((candidate) => bytes.length + 2 <= candidate.dataCodewords)
  if (!spec) {
    throw new Error('QR payload exceeds supported length (192 bytes).')
  }

  const size = spec.size
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))

  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return
    modules[r]![c] = dark
    reserved[r]![c] = true
  }

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6
        const onBorder = r === 0 || r === 6 || c === 0 || c === 6
        const inInner = r >= 2 && r <= 4 && c >= 2 && c <= 4
        setFixed(top + r, left + c, inOuter && (onBorder || inInner))
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFixed(6, i, i % 2 === 0)
    setFixed(i, 6, i % 2 === 0)
  }

  // Alignment patterns: every pair of centres except the three finder corners. Centres on the
  // timing lines (versions 7 and up) are drawn over the timing pattern.
  const firstCenter = spec.alignment[0]
  const lastCenter = spec.alignment[spec.alignment.length - 1]
  for (const rCenter of spec.alignment) {
    for (const cCenter of spec.alignment) {
      const finderCorner =
        (rCenter === firstCenter && (cCenter === firstCenter || cCenter === lastCenter)) ||
        (rCenter === lastCenter && cCenter === firstCenter)
      if (finderCorner) continue
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFixed(rCenter + dr, cCenter + dc, dist === 0 || dist === 2)
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i < 9; i += 1) {
    if (!reserved[8]![i]) setFixed(8, i, false)
    if (!reserved[i]![8]) setFixed(i, 8, false)
  }
  for (let i = size - 8; i < size; i += 1) {
    setFixed(8, i, false)
    setFixed(i, 8, false)
  }
  setFixed(size - 8, 8, true)

  // Version info (versions >= 7)
  if (spec.version >= 7) {
    const vBits = bchVersionBits(spec.version)
    for (let i = 0; i < 18; i += 1) {
      const bit = ((vBits >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFixed(a, b, bit)
      setFixed(b, a, bit)
    }
  }

  // Place data bits, unmasked, in upward/downward zigzag column pairs right to left.
  const codewords = encodeBits(bytes, spec)
  const dataModules: [number, number][] = []
  let bitIndex = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx += 1) {
        const c = col - dx
        if (reserved[row]![c]) continue
        let dark = false
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3]!
          dark = ((byte >>> (7 - (bitIndex & 7))) & 1) === 1
        }
        bitIndex += 1
        modules[row]![c] = dark
        dataModules.push([row, c])
      }
    }
    upward = !upward
  }

  const masked = (mask: number): boolean[][] => {
    const candidate = modules.map((row) => [...row])
    const condition = MASKS[mask]!
    for (const [row, col] of dataModules) {
      if (condition(row, col)) candidate[row]![col] = !candidate[row]![col]
    }
    writeFormatBits(candidate, size, mask)
    return candidate
  }

  if (options.mask !== undefined) {
    if (!Number.isInteger(options.mask) || options.mask < 0 || options.mask > 7) {
      throw new Error('QR mask must be an integer from 0 to 7.')
    }
    return { version: spec.version, size, mask: options.mask, modules: masked(options.mask) }
  }
  let best = { mask: 0, modules: masked(0), penalty: Number.POSITIVE_INFINITY }
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = mask === 0 ? best.modules : masked(mask)
    const penalty = qrPenalty(candidate)
    if (penalty < best.penalty) best = { mask, modules: candidate, penalty }
  }
  return { version: spec.version, size, mask: best.mask, modules: best.modules }
}

export function renderQrSvgPath(
  matrix: QrMatrix,
  quietZone = 4,
): {
  viewBoxSize: number
  pathData: string
} {
  const viewBoxSize = matrix.size + quietZone * 2
  const parts: string[] = []
  for (let r = 0; r < matrix.size; r += 1) {
    for (let c = 0; c < matrix.size; c += 1) {
      if (matrix.modules[r]![c]) {
        parts.push(`M${c + quietZone} ${r + quietZone}h1v1h-1z`)
      }
    }
  }
  return { viewBoxSize, pathData: parts.join('') }
}
