import { canonicalizeJcs, validateAuditumCollection, type AuditumCollection } from '@cesta/auditum'
import { canonicalJson } from './canonical.js'

export * from '@cesta/auditum'

const MAX_JSON_DEPTH = 128

/**
 * Zero-dependency RFC 8259 recursive-descent JSON scanner rejecting duplicate object keys
 * (including Unicode-escaped equivalents and `__proto__`) at any nesting depth.
 */
function assertNoDuplicateJsonKeys(text: string): void {
  let pos = 0
  const len = text.length

  const skipWs = (): void => {
    while (pos < len) {
      const ch = text.charCodeAt(pos)
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos += 1
      } else {
        break
      }
    }
  }

  const readString = (): string => {
    if (text.charCodeAt(pos) !== 0x22) {
      throw new Error(`Expected '"' at position ${pos}`)
    }
    const start = pos
    pos += 1
    while (pos < len) {
      const ch = text.charCodeAt(pos)
      if (ch === 0x22) {
        pos += 1
        return JSON.parse(text.slice(start, pos)) as string
      }
      if (ch === 0x5c) {
        pos += 1
        if (pos >= len) throw new Error('Unterminated escape sequence')
        const esc = text.charCodeAt(pos)
        if (esc === 0x75) {
          pos += 5
        } else {
          pos += 1
        }
      } else if (ch < 0x20) {
        throw new Error(`Unescaped control character at position ${pos}`)
      } else {
        pos += 1
      }
    }
    throw new Error('Unterminated JSON string')
  }

  const readNumber = (): void => {
    const start = pos
    if (text.charCodeAt(pos) === 0x2d) pos += 1
    if (pos >= len) throw new Error('Invalid JSON number')
    if (text.charCodeAt(pos) === 0x30) {
      pos += 1
    } else if (text.charCodeAt(pos) >= 0x31 && text.charCodeAt(pos) <= 0x39) {
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos += 1
    } else {
      throw new Error(`Invalid JSON number at position ${start}`)
    }
    if (pos < len && text.charCodeAt(pos) === 0x2e) {
      pos += 1
      const fracStart = pos
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos += 1
      if (pos === fracStart) throw new Error(`Invalid JSON fraction at position ${pos}`)
    }
    if (pos < len && (text.charCodeAt(pos) === 0x65 || text.charCodeAt(pos) === 0x45)) {
      pos += 1
      if (pos < len && (text.charCodeAt(pos) === 0x2b || text.charCodeAt(pos) === 0x2d)) pos += 1
      const expStart = pos
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos += 1
      if (pos === expStart) throw new Error(`Invalid JSON exponent at position ${pos}`)
    }
  }

  const scanValue = (depth: number): void => {
    skipWs()
    if (pos >= len) throw new Error('Unexpected end of JSON input')
    const ch = text.charCodeAt(pos)
    if (ch === 0x7b) {
      if (depth >= MAX_JSON_DEPTH) {
        throw new Error(`JSON nesting depth exceeds limit (${MAX_JSON_DEPTH})`)
      }
      pos += 1
      skipWs()
      if (pos < len && text.charCodeAt(pos) === 0x7d) {
        pos += 1
        return
      }
      const seenKeys = new Set<string>()
      while (true) {
        skipWs()
        const key = readString()
        if (seenKeys.has(key)) {
          throw new Error(`Duplicate JSON object key ${JSON.stringify(key)}`)
        }
        seenKeys.add(key)
        skipWs()
        if (text.charCodeAt(pos) !== 0x3a) {
          throw new Error(`Expected ':' at position ${pos}`)
        }
        pos += 1
        scanValue(depth + 1)
        skipWs()
        const sep = text.charCodeAt(pos)
        if (sep === 0x2c) {
          pos += 1
          continue
        }
        if (sep === 0x7d) {
          pos += 1
          return
        }
        throw new Error(`Expected ',' or '}' at position ${pos}`)
      }
    }
    if (ch === 0x5b) {
      if (depth >= MAX_JSON_DEPTH) {
        throw new Error(`JSON nesting depth exceeds limit (${MAX_JSON_DEPTH})`)
      }
      pos += 1
      skipWs()
      if (pos < len && text.charCodeAt(pos) === 0x5d) {
        pos += 1
        return
      }
      while (true) {
        scanValue(depth + 1)
        skipWs()
        const sep = text.charCodeAt(pos)
        if (sep === 0x2c) {
          pos += 1
          continue
        }
        if (sep === 0x5d) {
          pos += 1
          return
        }
        throw new Error(`Expected ',' or ']' at position ${pos}`)
      }
    }
    if (ch === 0x22) {
      readString()
      return
    }
    if (ch === 0x74 && text.startsWith('true', pos)) {
      pos += 4
      return
    }
    if (ch === 0x66 && text.startsWith('false', pos)) {
      pos += 5
      return
    }
    if (ch === 0x6e && text.startsWith('null', pos)) {
      pos += 4
      return
    }
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      readNumber()
      return
    }
    throw new Error(`Unexpected token at position ${pos}`)
  }

  scanValue(0)
  skipWs()
  if (pos !== len) {
    throw new Error(`Unexpected trailing content at position ${pos}`)
  }
}

export interface StringifyAuditumCollectionOptions {
  /** Emit compact RFC 8785 JCS instead of indented canonical JSON (defaults to `false`). */
  canonical?: boolean
}

/**
 * Validate and deterministically serialize a Tier 2 `auditum.collection/1` document
 * (for example a Cesta Listening Score exported via `cestaScoreToAuditumCollection`).
 */
export function stringifyAuditumCollection(
  collection: AuditumCollection,
  options: StringifyAuditumCollectionOptions = {},
): string {
  const validated = validateAuditumCollection(collection)
  return options.canonical ? canonicalizeJcs(validated) : canonicalJson(validated)
}

/**
 * Parse and fail-closed validate an `auditum.collection/1` JSON string before
 * reconstructing a Cesta Listening Score via `auditumCollectionToCestaScore`.
 */
export function parseAuditumCollection(text: string): AuditumCollection {
  let parsed: unknown
  try {
    if (typeof text !== 'string') {
      throw new Error('Expected JSON string')
    }
    assertNoDuplicateJsonKeys(text)
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `Invalid Auditum collection JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  return validateAuditumCollection(parsed as AuditumCollection)
}
