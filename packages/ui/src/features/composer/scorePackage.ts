import {
  browserMediaUri,
  isBrowserMediaUri,
  readBrowserMediaBlob,
  type LocalArchiveState,
  type LocalLibraryController,
  type StoredMediaBlob,
} from '@cesta/client'
import type { Item, ListeningScore, Locale, WorkstationNote } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { sha256 } from '@cesta/export'
import { PROJECT_BUNDLE_LIMITS } from '../../app/archiveHelpers.js'
import { readBlobBytes } from '../projects/bundlePayloads.js'
import { serializeWorkstationState, type ListeningScoreRuntime } from '../workstation/store.js'
import { createBrowserBackup } from '../workstation/browserBackup.js'

import { sourceReport, dependsOnItem } from './scoreReferences.js'
/** A private, scoped backup for restoration through Settings in a fresh browser profile.
 * Keep complete referenced Items, including history, so no archival relationships break. */
export async function scorePackage(
  score: ListeningScore,
  runtime: ListeningScoreRuntime | undefined,
  items: Item[],
  notes: WorkstationNote[],
  context: Omit<LocalArchiveState, 'workstation'>,
  locale: Locale,
  library?: LocalLibraryController,
) {
  const issues = sourceReport(score, items, notes)
  if (issues.length) throw new Error(translate(locale, 'scoreReviewReferences'))
  const selected = structuredClone(items.filter((item) => dependsOnItem(score, item)))
  const used = new Set(
    score.tracks.flatMap((track) =>
      track.kind === 'text' ? track.cues.map((cue) => cue.noteId) : [],
    ),
  )
  const included = structuredClone(notes.filter((note) => used.has(note.id)))
  const projects = new Set([
    score.projectId,
    ...selected.map((i) => i.projectId),
    ...included.map((n) => n.projectId),
  ])
  const rows: StoredMediaBlob[] = []
  let total = 0
  const errors: string[] = []
  for (const item of selected) {
    const policy = item.rights.downloadPolicy
    if (
      (policy && policy !== 'public_original') ||
      ['withdrawn', 'restricted'].includes(item.rights.consentStatus) ||
      item.rights.sensitivity === 'confidential'
    ) {
      throw new Error(translate(locale, 'scoreBlocked') + ' ' + item.title)
    }
  }
  for (const ref of [
    ...selected.flatMap((item) => [...item.audioAssets, ...(item.attachments ?? [])]),
    ...included.flatMap((n) => n.attachments ?? []),
  ]) {
    const owner = selected.find((i) => i.id === ref.itemId)
    total += ref.fileSizeBytes
    if (
      total > PROJECT_BUNDLE_LIMITS.maxUncompressedBytes ||
      ref.fileSizeBytes > PROJECT_BUNDLE_LIMITS.maxFileBytes
    )
      throw new Error(translate(locale, 'scorePackageLarge'))
    let blob: Blob | null = null
    try {
      if (isBrowserMediaUri(ref.storageUri, ref.id)) blob = await readBrowserMediaBlob(ref.id)
      else if (owner && library?.readStoredMedia)
        blob = await library.readStoredMedia(
          owner,
          'role' in ref ? { kind: 'asset', asset: ref } : { kind: 'attachment', attachment: ref },
        )
      else if (!('role' in ref)) {
        const url = library?.resolveAttachmentUrl?.({ id: ref.itemId }, ref)
        if (url) {
          const response = await fetch(url)
          if (response.ok) blob = await response.blob()
        }
      }
      if (
        !blob ||
        blob.size !== ref.fileSizeBytes ||
        (await sha256(await readBlobBytes(blob))) !== ref.sha256.toLowerCase()
      )
        throw new Error()
    } catch {
      const ids = score.tracks.flatMap((t) =>
        t.cues
          .filter((c) =>
            c.kind === 'sound'
              ? c.audioAssetId === ref.id
              : c.kind === 'text'
                ? c.noteId === ref.itemId
                : owner?.listeningRecords.some((r) => r.id === c.listeningRecordId),
          )
          .map((c) => c.id),
      )
      errors.push([ref.originalFilename, ref.id, ...ids].join(' · '))
      continue
    }
    rows.push({
      itemId: ref.itemId,
      assetId: ref.id,
      blob,
      mimeType: ref.mimeType,
      name: ref.originalFilename,
      savedAt: new Date().toISOString(),
    })
    ref.storageUri = browserMediaUri(ref.id)
    if ('previewUri' in ref) delete ref.previewUri
  }
  if (errors.length)
    throw new Error(translate(locale, 'scoreFilesMissing') + ' ' + errors.join(' / '))
  return createBrowserBackup(
    selected,
    {
      projects: context.projects.filter((p) => projects.has(p.id)),
      activities: context.activities.filter((a) => selected.some((i) => i.activityId === a.id)),
      projectTemplates: context.projectTemplates.filter((t) => projects.has(t.projectId)),
      attribution: context.attribution,
      workstation: serializeWorkstationState({
        scores: [score],
        notes: included,
        scoreRuntime: runtime ? [runtime] : [],
      }),
    },
    rows,
    {},
  )
}
