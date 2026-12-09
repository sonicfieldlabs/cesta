import type { SituatedDateTime } from '@cesta/domain'

export interface MetadataCandidate<T> {
  value: T
  source: SituatedDateTime['source']
  rawValue: unknown
  extractor?: string
  extractorVersion?: string
  confirmedByUser?: boolean
}

const precedence: Record<SituatedDateTime['source'], number> = {
  user: 7,
  embedded_bwf: 6,
  embedded_ixml: 6,
  embedded_generic: 5,
  filename: 4,
  filesystem: 3,
  inherited: 2,
  ingest: 1,
}

export function preferredCandidate<T>(
  candidates: MetadataCandidate<T>[],
): MetadataCandidate<T> | null {
  return (
    [...candidates].sort((left, right) => {
      const confirmed =
        Number(Boolean(right.confirmedByUser)) - Number(Boolean(left.confirmedByUser))
      return confirmed || precedence[right.source] - precedence[left.source]
    })[0] ?? null
  )
}
