import type { LocalArchiveState, MediaRelease } from '@cesta/client'
import { createRandomUuid } from '../../utils.js'

export interface PendingArchive {
  writer?: string
  releases?: MediaRelease[]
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
    const created = createRandomUuid()
    // window.name survives a reload but is not copied from the opener's
    // sessionStorage into a second tab. Keep an existing host-provided name.
    if (!window.name) window.name = `cesta-pending:${created}`
    return created
  } catch {
    return createRandomUuid()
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
  releases: MediaRelease[] = [],
): boolean {
  if (!scope) return false
  const pending: PendingArchive = {
    format: 'cesta-local-archive-pending@1',
    revision,
    writer: tabId,
    ...(releases.length ? { releases } : {}),
    value,
    updatedAt: Date.now(),
  }
  try {
    const store = storage()
    if (!store) return false
    store.setItem(key(scope, tabId), JSON.stringify(pending))
    return true
  } catch {
    return false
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
 * Retires recovery entries left behind for this scope that can no
 * longer apply: their revision is older than the committed one, so the
 * compare-and-swap save would reject them. Entries this code cannot parse and
 * entries at the committed revision (possibly another live tab) are kept.
 */
export function prunePendingArchives(
  scope: string,
  _currentTabId: string,
  committedRevision: number,
): number {
  const store = storage()
  if (!store) return 0
  const prefix = `${PREFIX}${encodeURIComponent(scope)}.`
  const stale: string[] = []
  try {
    for (let index = 0; index < store.length; index += 1) {
      const entryKey = store.key(index)
      if (!entryKey?.startsWith(prefix)) continue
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
    for (const entryKey of stale) {
      const raw = store.getItem(entryKey)
      if (!raw) continue
      // Stale copies can contain the only copy of an edit. Retire them from
      // automatic replay but keep them discoverable for explicit recovery.
      store.setItem(entryKey.replace(PREFIX, CONFLICT_PREFIX) + '.' + createRandomUuid(), raw)
      store.removeItem(entryKey)
    }
  } catch {
    return 0
  }
  return stale.length
}

const CONFLICT_PREFIX = 'cesta.ui.local-archive.recovery.v1.'

export interface RecoveryCopy {
  key: string
  writer: string
  raw: string
  pending?: PendingArchive
}
export function recoveryCopies(scope: string | null, strict = false): RecoveryCopy[] {
  try {
    return readRecoveryCopies(scope, strict)
  } catch (error) {
    if (strict) throw error
    return []
  }
}
function readRecoveryCopies(scope: string | null, strict: boolean): RecoveryCopy[] {
  if (!scope) return []
  const store = storage()
  if (!store && strict) throw new Error('Recovery storage unavailable.')
  if (!store) return []
  const prefixes = [PREFIX, CONFLICT_PREFIX].map((p) => p + encodeURIComponent(scope) + '.')
  const copies: RecoveryCopy[] = []
  for (let index = 0; index < store.length; index++) {
    const entryKey = store.key(index)
    if (!entryKey) continue
    const prefix = prefixes.find((p) => entryKey.startsWith(p))
    if (!prefix) continue
    const raw = store.getItem(entryKey)
    if (!raw) continue
    const entry: RecoveryCopy = { key: entryKey, writer: entryKey.slice(prefix.length), raw }
    try {
      const pending = JSON.parse(raw) as PendingArchive
      if (
        pending.format === 'cesta-local-archive-pending@1' &&
        Number.isSafeInteger(pending.revision) &&
        pending.value
      )
        entry.pending = pending
    } catch {
      /* Raw recovery export remains available. */
    }
    copies.push(entry)
  }
  return copies.sort((a, b) => (b.pending?.updatedAt ?? 0) - (a.pending?.updatedAt ?? 0))
}
