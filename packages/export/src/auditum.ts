import { canonicalizeJcs, validateAuditumCollection, type AuditumCollection } from '@cesta/auditum'
import { canonicalJson } from './canonical.js'

export * from '@cesta/auditum'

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
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `Invalid Auditum collection JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  return validateAuditumCollection(parsed as AuditumCollection)
}
