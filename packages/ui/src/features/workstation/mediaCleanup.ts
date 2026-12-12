import {
  isBrowserMediaUri,
  removeOwnedMedia,
  withArchiveLock,
  type LocalArchiveState,
  type LocalArchiveStateRepository,
  type MediaRelease,
  type ItemRepository,
} from '@cesta/client'
import { parseWorkstationState, createWorkstationRecoveryReport } from './store.js'
import { recoveryCopies } from './pendingArchive.js'

export function noteMedia(value: LocalArchiveState) {
  const report = createWorkstationRecoveryReport()
  const state = parseWorkstationState(value.workstation, report)
  if (!state || report.droppedNotes) throw new Error('Cannot verify Note attachments.')
  return state.notes.flatMap((note) =>
    (note.attachments ?? [])
      .filter((a) => isBrowserMediaUri(a.storageUri, a.id))
      .map((a) => ({ itemId: note.id, id: a.id })),
  )
}

export function removedNoteMedia(previous: LocalArchiveState, next: LocalArchiveState) {
  const live = new Set(noteMedia(next).map((entry) => entry.id))
  return noteMedia(previous).filter((entry) => !live.has(entry.id))
}

/** Queue entries and the Note edit are committed in one transaction. A failed
 * sweep leaves the queue intact. Unreadable snapshots always prevent removal. */
export async function drainMediaCleanup(
  state: LocalArchiveStateRepository,
  repository: ItemRepository,
  scope: string,
) {
  if (!state.cleanupQueue) return
  await withArchiveLock(scope, async () => {
    const queue = await state.cleanupQueue!()
    if (!queue.length) return
    const doc = await state.load(scope)
    if (!doc) return
    const references = new Set<string>(noteMedia(doc.value).map((m) => m.id))
    for (const copy of recoveryCopies(scope, true)) {
      if (!copy.pending) return
      for (const media of noteMedia(copy.pending.value)) references.add(media.id)
    }
    for (const item of await repository.list()) {
      for (const media of [...item.audioAssets, ...(item.attachments ?? [])])
        references.add(media.id)
    }
    if (repository.quarantined?.length) return
    const done: MediaRelease[] = []
    for (const entry of queue) {
      if (references.has(entry.id)) continue
      await removeOwnedMedia(entry.itemId, entry.id)
      done.push(entry)
    }
    if (done.length) await state.cleanupQueue!(done)
  })
}
