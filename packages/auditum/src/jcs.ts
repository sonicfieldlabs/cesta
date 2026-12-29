/**
 * Minimal RFC 8785 JCS canonicalization, Web Crypto SHA-256 helpers,
 * RFC 3339 UTC normalization, and deterministic UUIDv7 generation.
 */

import type { StableId } from '@cesta/domain'
import type {
  AuditumDisclosure,
  AuditumLayer,
  Rfc3339Timestamp,
  Sha256Hex,
  Sha256Ref,
} from './auditum-types.js'

const utf8Encoder = new TextEncoder()

const AUDITUM_RFC3339_PATTERN =
  /^(?!0000)[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]{1,9})?Z$/

function compareUtf16CodeUnits(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}

function serializeJcsString(value: string): string {
  let out = '"'
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code === 0x22) out += '\\"'
    else if (code === 0x5c) out += '\\\\'
    else if (code === 0x08) out += '\\b'
    else if (code === 0x09) out += '\\t'
    else if (code === 0x0a) out += '\\n'
    else if (code === 0x0c) out += '\\f'
    else if (code === 0x0d) out += '\\r'
    else if (code < 0x20) out += `\\u00${code.toString(16).padStart(2, '0')}`
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) {
        throw new Error(`Lone high surrogate U+${code.toString(16).toUpperCase()} in JCS string.`)
      }
      out += value[index]! + value[index + 1]!
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error(`Lone low surrogate U+${code.toString(16).toUpperCase()} in JCS string.`)
    } else {
      out += value[index]!
    }
  }
  return `${out}"`
}

function serializeJcsNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`Non-finite number (${String(value)}) cannot be serialized in RFC 8785 JCS.`)
  }
  if (Object.is(value, -0) || value === 0) return '0'
  return Number.prototype.toString.call(value)
}

function serializeJcsValue(value: unknown, depth: number): string {
  if (depth >= 128 && value !== null && typeof value === 'object') {
    throw new Error('JSON nesting depth exceeds Auditum limit (128).')
  }
  if (value === null) return 'null'
  const kind = typeof value
  if (kind === 'boolean') return value ? 'true' : 'false'
  if (kind === 'number') return serializeJcsNumber(value as number)
  if (kind === 'string') return serializeJcsString(value as string)
  if (kind === 'object') {
    if (Array.isArray(value)) {
      const parts: string[] = []
      for (let index = 0; index < value.length; index += 1) {
        const elem = value[index]
        parts.push(elem === undefined ? 'null' : serializeJcsValue(elem, depth + 1))
      }
      return `[${parts.join(',')}]`
    }
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort(compareUtf16CodeUnits)
    const parts: string[] = []
    for (const key of keys) {
      const prop = record[key]
      if (prop === undefined) continue
      parts.push(`${serializeJcsString(key)}:${serializeJcsValue(prop, depth + 1)}`)
    }
    return `{${parts.join(',')}}`
  }
  throw new Error(`Unsupported value type "${kind}" in RFC 8785 JCS.`)
}

/** Serialize a JSON-compatible value according to RFC 8785 JCS (no trailing newline). */
export function canonicalizeJcs(value: unknown): string {
  if (value === undefined) {
    throw new Error('Top-level undefined value cannot be serialized in RFC 8785 JCS.')
  }
  return serializeJcsValue(value, 0)
}

/** Serialize a JSON-compatible value into UTF-8 RFC 8785 JCS bytes. */
export function canonicalizeJcsBytes(value: unknown): Uint8Array {
  return utf8Encoder.encode(canonicalizeJcs(value))
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

/**
 * Pure ES2023 synchronous FIPS 180-4 SHA-256 hex digest over raw bytes.
 * Used internally where synchronous verification APIs need SHA-256 without Node crypto.
 */
export function sha256BytesSync(bytes: Uint8Array): Sha256Hex {
  const bitLen = BigInt(bytes.byteLength) * 8n
  const paddedLen = Math.ceil((bytes.byteLength + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(bytes, 0)
  buf[bytes.byteLength] = 0x80
  const view = new DataView(buf.buffer)
  view.setBigUint64(paddedLen - 8, bitLen, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]!
      const w2 = w[i - 2]!
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3)
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('')
}

/** Compute lowercase hexadecimal SHA-256 digest over raw bytes via Web Crypto. */
export async function sha256Hex(bytes: Uint8Array): Promise<Sha256Hex> {
  const input =
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : new Uint8Array(bytes).buffer
  const digest = await globalThis.crypto.subtle.digest('SHA-256', input)
  let hex = ''
  for (const byte of new Uint8Array(digest)) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

/** Canonicalize with RFC 8785 JCS and compute SHA-256 hex digest and `sha256:` reference. */
export async function sha256Jcs(value: unknown): Promise<{
  canonical: string
  bytes: Uint8Array
  sha256: Sha256Hex
  ref: Sha256Ref
}> {
  const canonical = canonicalizeJcs(value)
  const bytes = utf8Encoder.encode(canonical)
  const sha256 = await sha256Hex(bytes)
  return { canonical, bytes, sha256, ref: `sha256:${sha256}` }
}

/** Compute the content-addressed Auditum layer ID (`sha256:<hex>`) and archive path. */
export async function computeAuditumLayerId(layer: AuditumLayer): Promise<{
  id: Sha256Ref
  sha256: Sha256Hex
  bytes: Uint8Array
  path: string
}> {
  const res = await sha256Jcs(layer)
  return {
    id: res.ref,
    sha256: res.sha256,
    bytes: res.bytes,
    path: `layers/sha256/${res.sha256}.json`,
  }
}

/** Compute the content-addressed Auditum disclosure ID (`sha256:<hex>`) and archive path. */
export async function computeAuditumDisclosureId(disclosure: AuditumDisclosure): Promise<{
  id: Sha256Ref
  sha256: Sha256Hex
  bytes: Uint8Array
  path: string
}> {
  const res = await sha256Jcs(disclosure)
  return {
    id: res.ref,
    sha256: res.sha256,
    bytes: res.bytes,
    path: `disclosures/sha256/${res.sha256}.json`,
  }
}

/**
 * Normalize an ISO-8601 timestamp into the strict UTC `Z` RFC 3339 format required
 * by Auditum Record schemas.
 */
export function toAuditumRfc3339(value: string | undefined, fallback?: Date): Rfc3339Timestamp {
  if (value && AUDITUM_RFC3339_PATTERN.test(value)) {
    return value
  }
  const parsedMs = value ? Date.parse(value) : NaN
  const date = Number.isFinite(parsedMs) ? new Date(parsedMs) : (fallback ?? new Date())
  return date.toISOString()
}

/**
 * Derive a deterministic, schema-valid Cesta UUIDv7 `StableId` from a seed string
 * and millisecond timestamp. Used when importing third-party Auditum records or
 * collections that do not carry native Cesta UUIDv7 identifiers.
 */
export async function deterministicStableId(seed: string, timestampMs: number): Promise<StableId> {
  const digest = await sha256Hex(utf8Encoder.encode(seed))
  const bytes = new Uint8Array(16)
  for (let index = 0; index < 16; index += 1) {
    bytes[index] = Number.parseInt(digest.slice(index * 2, index * 2 + 2), 16)
  }
  const clampedMs = Math.max(0, Math.floor(Number.isFinite(timestampMs) ? timestampMs : 0))
  let ts = BigInt(clampedMs)
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = Number(ts & 0xffn)
    ts >>= 8n
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70
  bytes[8] = (bytes[8]! & 0x3f) | 0x80

  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0'))
  return `urn:uuid:${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex
    .slice(6, 8)
    .join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`
}
