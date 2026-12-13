import {
  applyBulkMetadata,
  type BulkMetadataChanges,
  type Item,
  type StableId,
} from '@cesta/domain'
import type { ItemRepository } from '@cesta/client'

export type BatchRow = {
  id: StableId
  title: string
  revision: number
  next?: Item
  diff: Record<string, { before: unknown; after: unknown }>
  status: 'ready' | 'saved' | 'skipped' | 'failed'
  reason?: string
}

export function prepareBatch(
  items: Item[],
  changes: BulkMetadataChanges,
  actor?: StableId,
): BatchRow[] {
  return items.map((item) => {
    const row: BatchRow = {
      id: item.id,
      title: item.title,
      revision: item.revision,
      status: 'skipped',
      diff: {},
    }
    try {
      const next = applyBulkMetadata(
        item,
        changes,
        item.revision,
        actor ?? item.contributors[0]?.actorId ?? item.createdByUserId,
      )
      for (const key of Object.keys({ ...item, ...next }) as (keyof Item)[]) {
        if (
          key === 'revision' ||
          key === 'updatedAt' ||
          JSON.stringify(item[key]) === JSON.stringify(next[key])
        )
          continue
        row.diff[key] = { before: item[key] ?? null, after: next[key] ?? null }
      }
      if (Object.keys(row.diff).some((key) => key !== 'provenance')) {
        row.next = next
        row.status = 'ready'
      }
    } catch (error) {
      row.reason = String(error)
    }
    return row
  })
}

/** Retry the original patch only when the exact source revision still exists. */
export async function commitBatch(
  repository: ItemRepository,
  rows: BatchRow[],
): Promise<BatchRow[]> {
  const results: BatchRow[] = []
  for (const row of rows) {
    if (!row.next || !['ready', 'failed'].includes(row.status)) {
      results.push(row)
      continue
    }
    try {
      const current = await repository.get(row.id)
      if (!current || current.revision !== row.revision) {
        results.push({
          ...row,
          status:
            current && JSON.stringify(current) === JSON.stringify(row.next) ? 'saved' : 'skipped',
          reason: undefined,
        })
        continue
      }
      const next = await repository.save(row.next, row.revision)
      results.push({ ...row, next, status: 'saved', reason: undefined })
    } catch (error) {
      results.push({ ...row, status: 'failed', reason: String(error) })
    }
  }
  return results
}
