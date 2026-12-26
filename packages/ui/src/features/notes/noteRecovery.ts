import { isStableId, type StableId } from '@cesta/domain'
import { downloadBytes } from '../../cestaAppHelpers.js'

export interface NoteDraft {
  id: StableId
  title: string
  body: string
  baseRevision: number
}

// A conflicted edit cannot be staged in the archive without overwriting the
// winner. Keep it separate and never automatically apply it to a saved Note.
export function noteRecovery(scope: string, writer: string) {
  const prefix = 'cesta.ui.note-conflict.v1.' + encodeURIComponent(scope) + ':'
  const key = prefix + writer

  function read(entry: string): NoteDraft | undefined {
    try {
      const value = JSON.parse(window.localStorage.getItem(entry) ?? 'null') as NoteDraft | null
      if (
        value &&
        isStableId(value.id) &&
        typeof value.title === 'string' &&
        typeof value.body === 'string' &&
        Number.isSafeInteger(value.baseRevision) &&
        value.baseRevision > 0
      )
        return value
    } catch {
      // Leave unreadable entries alone.
    }
  }

  return {
    load: () => read(key),
    store(draft: NoteDraft) {
      try {
        window.localStorage.setItem(key, JSON.stringify(draft))
        return true
      } catch {
        return false
      }
    },
    clear(draft: NoteDraft, entry = key) {
      try {
        if (window.localStorage.getItem(entry) !== JSON.stringify(draft)) return false
        window.localStorage.removeItem(entry)
        return true
      } catch {
        return false
      }
    },
    // A closed tab may never come back. Expose its copies for manual recovery
    // without loading them into another writer's editor.
    otherCopies() {
      const copies: { key: string; draft: NoteDraft }[] = []
      try {
        const storage = window.localStorage
        for (let i = 0; i < storage.length; i++) {
          const entry = storage.key(i)
          if (!entry?.startsWith(prefix) || entry === key) continue
          const draft = read(entry)
          if (draft) copies.push({ key: entry, draft })
        }
      } catch {
        // Storage can be unavailable in a private window.
      }
      return copies
    },
  }
}

export function downloadNoteDraft(draft: NoteDraft) {
  downloadBytes(
    new TextEncoder().encode(JSON.stringify(draft, null, 2)),
    `cesta-note-conflict-${draft.id.slice(-8)}.json`,
    'application/json',
  )
}
