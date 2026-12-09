import type { StableId } from './types.js'

const UUID_V7_PATTERN =
  /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function createStableId(now = Date.now()): StableId {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)

  let timestamp = BigInt(now)
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = Number(timestamp & 0xffn)
    timestamp >>= 8n
  }

  bytes[6] = (bytes[6]! & 0x0f) | 0x70
  bytes[8] = (bytes[8]! & 0x3f) | 0x80

  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0'))
  const uuid = `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex
    .slice(6, 8)
    .join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`

  return `urn:uuid:${uuid}`
}

export function isStableId(value: unknown): value is StableId {
  return typeof value === 'string' && UUID_V7_PATTERN.test(value)
}

export function requireStableId(value: string): StableId {
  if (!isStableId(value)) {
    throw new TypeError(`Expected a UUIDv7 URN, received: ${value}`)
  }

  return value
}
