import {
  situatedFromLocal,
  type Activity,
  type Item,
  type Project,
  type ProjectTemplate,
  type SituatedDateTime,
  type StableId,
} from '@cesta/domain'
import type { SettingsArchiveStats } from './features/settings/SettingsView.js'
import { currentListeningRecords, preservedOriginalBytes } from './utils.js'

/** Safely parses a `datetime-local` input value into a SituatedDateTime without throwing on blank/invalid input. */
export function safeSituatedDate(local: string, timeZone: string): SituatedDateTime | undefined {
  const trimmed = local.trim()
  if (!trimmed) return undefined
  return situatedFromLocal(trimmed, timeZone)
}

export function archiveStats(
  items: Item[],
  projectCount: number,
  pendingJobCount: number,
  noteCount: number,
  scoreCount: number,
): SettingsArchiveStats {
  return {
    itemCount: items.length,
    soundItemCount: items.filter((item) => item.audioAssets.length > 0).length,
    audioAssetCount: items.reduce((total, item) => total + item.audioAssets.length, 0),
    preservedOriginalBytes: preservedOriginalBytes(items),
    listeningRecordCount: items.reduce(
      (total, item) => total + currentListeningRecords(item).length,
      0,
    ),
    noteCount,
    scoreCount,
    projectCount,
    pendingJobCount,
  }
}

export function collectExistingIds(
  projects: Project[],
  templates: ProjectTemplate[],
  activities: Activity[],
  items: Item[],
): Set<StableId> {
  const ids = new Set<StableId>([
    ...projects.map((entry) => entry.id),
    ...templates.map((entry) => entry.id),
    ...activities.map((entry) => entry.id),
  ])
  for (const item of items) {
    ids.add(item.id)
    for (const location of item.locations) ids.add(location.id)
    for (const asset of item.audioAssets) ids.add(asset.id)
    for (const attachment of item.attachments ?? []) ids.add(attachment.id)
    for (const recipe of item.editRecipes ?? []) ids.add(recipe.id)
    for (const event of item.captureEvents) ids.add(event.id)
    for (const record of item.listeningRecords) {
      ids.add(record.id)
      for (const statement of record.statements) ids.add(statement.id)
      for (const annotation of record.annotations) ids.add(annotation.id)
    }
  }
  return ids
}

export function triggerDownload(url: string, filename: string): void {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  // Firefox requires the anchor in the document, and revoking synchronously
  // after click() can cancel the download in Safari/Firefox.
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

export function downloadBytes(bytes: Uint8Array, filename: string, mimeType: string): void {
  const copy = new Uint8Array(bytes)
  triggerDownload(URL.createObjectURL(new Blob([copy.buffer], { type: mimeType })), filename)
}
