import { DomainInvariantError, listeningRecordAuthorship } from './invariants.js'
import type { Item } from './types.js'

/** JSON value comparison independent of property insertion order. */
export function sameArchiveValue(left: unknown, right: unknown): boolean {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical)
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, entry]) => entry !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, entry]) => [key, canonical(entry)]),
      )
    }
    return value
  }
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right))
}

/** Enforce historical integrity even when callers bypass domain edit helpers. */
export function assertPreservedItemHistory(previous: Item, next: Item): void {
  const issues: string[] = []
  const revised = new Set(
    [...previous.listeningRecords, ...next.listeningRecords]
      .map((record) => record.revisesRecordId)
      .filter(Boolean),
  )
  for (const record of previous.listeningRecords) {
    if (listeningRecordAuthorship(record) === 'machine' || revised.has(record.id)) {
      const replacement = next.listeningRecords.find((candidate) => candidate.id === record.id)
      if (!sameArchiveValue(record, replacement))
        issues.push(`Listening Record ${record.id} is immutable history.`)
    }
  }
  for (const asset of previous.audioAssets.filter(
    (candidate) => candidate.role === 'original' || candidate.role === 'preservation_master',
  )) {
    const replacement = next.audioAssets.find((candidate) => candidate.id === asset.id)
    for (const key of [
      'role',
      'sha256',
      'fileSizeBytes',
      'storageUri',
      'originalFilename',
    ] as const) {
      if (!replacement || !sameArchiveValue(asset[key], replacement[key])) {
        const label = asset.role === 'preservation_master' ? 'Preservation Master' : 'Original'
        issues.push(`${label} Asset ${asset.id} cannot be replaced or removed.`)
        break
      }
    }
  }
  if (issues.length)
    throw new DomainInvariantError('The save would replace protected archive history.', issues)
}

export function assertSafeSidecarImport(previous: Item | undefined, imported: Item): void {
  if (previous && !sameArchiveValue(previous, imported)) {
    throw new DomainInvariantError(
      'Sidecar import conflicts with an existing Item. Preserve both versions and review the conflict.',
      [`Item ${imported.id} already exists; an import cannot replace its content.`],
    )
  }
}
