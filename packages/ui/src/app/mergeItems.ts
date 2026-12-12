import type { Item } from '@cesta/domain'

/** Reconcile committed rows with the repository's newest-update-first order.
 * Keep object identity for untouched rows and ignore late save completions. */
export function mergeItems(current: Item[], saved: readonly Item[]): Item[] {
  if (!saved.length) return current
  // A single save is the common case. The current array is already sorted.
  if (saved.length === 1) {
    const row = saved[0]!
    const index = current.findIndex((item) => item.id === row.id)
    const old = current[index]
    if (old && old.revision > row.revision) return current
    const next = current.slice()
    if (old) next.splice(index, 1)
    let lower = 0,
      upper = next.length
    while (lower < upper) {
      const mid = (lower + upper) >>> 1
      const comparison = next[mid]!.updatedAt.localeCompare(row.updatedAt)
      if (comparison > 0 || (comparison === 0 && (!old || mid < index))) lower = mid + 1
      else upper = mid
    }
    next.splice(lower, 0, row)
    return next
  }
  const changes = new Map(saved.map((item) => [item.id, item]))
  const next = current.map((item) => {
    const replacement = changes.get(item.id)
    if (!replacement) return item
    changes.delete(item.id)
    return replacement.revision >= item.revision ? replacement : item
  })
  next.push(...changes.values())
  return next.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}
