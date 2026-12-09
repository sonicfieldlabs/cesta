import type { LocalArchiveState } from '@cesta/client'

interface PendingArchive {
  format: 'cesta-local-archive-pending@1'
  revision: number
  value: LocalArchiveState
  updatedAt: number
}

const PREFIX = 'cesta.ui.local-archive.pending.v1.'

function storage(): Storage | undefined {
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

export function pendingTabId(): string {
  try {
    if (window.name.startsWith('cesta-pending:')) return window.name.slice('cesta-pending:'.length)
    const created = crypto.randomUUID()
    // window.name survives a reload but is not copied from the opener's
    // sessionStorage into a second tab. Keep an existing host-provided name.
    if (!window.name) window.name = `cesta-pending:${created}`
    return created
  } catch {
    return crypto.randomUUID()
  }
}

function key(scope: string, tabId: string): string {
  return `${PREFIX}${encodeURIComponent(scope)}.${tabId}`
}

export function storePendingArchive(
  scope: string | null,
  tabId: string,
  revision: number,
  value: LocalArchiveState,
): void {
  if (!scope) return
  const pending: PendingArchive = {
    format: 'cesta-local-archive-pending@1',
    revision,
    value,
    updatedAt: Date.now(),
  }
  try {
    storage()?.setItem(key(scope, tabId), JSON.stringify(pending))
  } catch {
    /* Durable save still reports its own failure. */
  }
}

export function clearPendingArchive(scope: string | null, tabId: string): void {
  if (!scope) return
  try {
    storage()?.removeItem(key(scope, tabId))
  } catch {
    /* Preserve the committed archive. */
  }
}

export function recoverPendingArchive(
  scope: string,
  tabId: string,
  revision: number,
): LocalArchiveState | undefined {
  try {
    const pending = JSON.parse(
      storage()?.getItem(key(scope, tabId)) ?? 'null',
    ) as Partial<PendingArchive> | null
    if (pending?.format === 'cesta-local-archive-pending@1' && pending.revision === revision)
      return pending.value
  } catch {
    return undefined
  }
  return undefined
}

/**
 * Removes recovery entries other tabs left behind for this scope that can no
 * longer apply: their revision is older than the committed one, so the
 * compare-and-swap save would reject them. Entries this code cannot parse and
 * entries at the committed revision (possibly another live tab) are kept.
 */
export function prunePendingArchives(
  scope: string,
  currentTabId: string,
  committedRevision: number,
): number {
  const store = storage()
  if (!store) return 0
  const prefix = `${PREFIX}${encodeURIComponent(scope)}.`
  const stale: string[] = []
  try {
    for (let index = 0; index < store.length; index += 1) {
      const entryKey = store.key(index)
      if (!entryKey?.startsWith(prefix) || entryKey === key(scope, currentTabId)) continue
      try {
        const pending = JSON.parse(
          store.getItem(entryKey) ?? 'null',
        ) as Partial<PendingArchive> | null
        if (
          pending?.format === 'cesta-local-archive-pending@1' &&
          typeof pending.revision === 'number' &&
          pending.revision < committedRevision
        )
          stale.push(entryKey)
      } catch {
        /* Unreadable entries are left for a person to inspect. */
      }
    }
    for (const entryKey of stale) store.removeItem(entryKey)
  } catch {
    return 0
  }
  return stale.length
}
