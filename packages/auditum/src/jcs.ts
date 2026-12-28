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
