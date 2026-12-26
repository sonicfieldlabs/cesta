import {
  browserMediaInventory,
  isBrowserMediaUri,
  registerBrowserAudio,
  removeOwnedMedia,
  retainStoredMedia,
  withArchiveLock,
  type ItemRepository,
  type LocalArchiveState,
  type LocalArchiveStateRepository,
  type StoredMediaBlob,
} from '@cesta/client'
import {
  assertValidItem,
  assertValidProjectTemplate,
  createStableId,
  isStableId,
  type Item,
  type StableId,
} from '@cesta/domain'
import {
  canonicalJson,
  createZip,
  decodeUtf8,
  estimateZip,
  readZip,
  sha256,
  utf8,
} from '@cesta/export'
import { PROJECT_BUNDLE_LIMITS } from '../../app/archiveHelpers.js'
import { readBlobBytes } from '../projects/bundlePayloads.js'
import {
  CUSTOM_EXERCISES_STORAGE_KEY as exerciseKey,
  validateExercise,
} from '../study/customExercisesStore.js'
import { exerciseCopyKeys } from '../study/exerciseRecovery.js'
import { createWorkstationRecoveryReport, parseWorkstationState } from './store.js'
import { recoveryCopies } from './pendingArchive.js'

const preferenceKeys = [
  exerciseKey,
  'cesta.theme',
  'cesta.playback.continuous.v1',
  'cesta.recorder.calibrations.v1',
]
const format = 'cesta-browser-backup@1'
type Snapshot = { items: Item[]; value: LocalArchiveState; preferences: Record<string, string> }
type FileEntry = {
  itemId: string
  id: string
  path: string
  type: string
  name: string
  hash: string
  size: number
}
type Manifest = {
  format: typeof format
  snapshotHash: string
  media: FileEntry[]
  external: string[]
}
function preferences() {
  const result: Record<string, string> = {}
  for (const key of preferenceKeys) {
    const raw = window.localStorage.getItem(key)
    if (raw !== null) result[key] = raw
  }
  return result
}

function workstation(value: LocalArchiveState) {
  const report = createWorkstationRecoveryReport()
  const state = parseWorkstationState(value.workstation, report)
  if (!state || report.droppedNotes || report.droppedRuntime || report.droppedScores)
    throw new Error('Invalid workstation records.')
  return state
}

export function mediaReferences(items: Item[], value: LocalArchiveState) {
  const notes = workstation(value).notes
  return [
    ...items.flatMap((item) => [...item.audioAssets, ...(item.attachments ?? [])]),
    ...notes.flatMap((note) => note.attachments ?? []),
  ]
}

function uniqueIds(list: { id: StableId }[]) {
  const ids = new Set(list.map((row) => row.id))
  if (ids.size !== list.length || list.some((row) => !isStableId(row.id)))
    throw new Error('Invalid or duplicate Library identifier.')
  return ids
}

function validateSnapshot(snapshot: Snapshot, manifest: Manifest) {
  const { items, value, preferences: settings } = snapshot
  if (
    !isStableId(value.attribution.id) ||
    !isStableId(value.attribution.actorId) ||
    !isStableId(value.attribution.workspaceId) ||
    !['en', 'es'].includes(value.attribution.locale) ||
    typeof value.attribution.displayName !== 'string'
  )
    throw new Error('Invalid attribution.')
  const projects = uniqueIds(value.projects)
  const projectWorkspaces = new Map(
    value.projects.map((project) => [project.id, project.workspaceId]),
  )
  uniqueIds(value.activities)
  const activities = new Map(value.activities.map((activity) => [activity.id, activity.projectId]))
  for (const record of [...value.projects, ...value.activities]) {
    if (
      !record.title ||
      !(typeof record.title.en === 'string' || typeof record.title.es === 'string') ||
      !Number.isSafeInteger(record.revision) ||
      record.revision < 1 ||
      !['private', 'project', 'link', 'public', 'restricted'].includes(record.defaultVisibility)
    )
      throw new Error('Invalid Project or Activity.')
  }
  for (const project of value.projects) {
    if (
      !isStableId(project.workspaceId) ||
      typeof project.slug !== 'string' ||
      !['hidden', 'blurred', 'area_only', 'exact'].includes(project.defaultLocationPrivacy)
    )
      throw new Error('Invalid Project.')
  }
  uniqueIds(items)
  uniqueIds(value.projectTemplates)
  for (const template of value.projectTemplates) {
    assertValidProjectTemplate(template)
    if (!projects.has(template.projectId)) throw new Error('Missing template Project.')
  }
  for (const activity of value.activities)
    if (
      !projects.has(activity.projectId) ||
      !Array.isArray(activity.defaultTags) ||
      activity.defaultTags.some((tag) => typeof tag !== 'string')
    )
      throw new Error('Invalid Activity or missing Project.')
  for (const item of items) {
    assertValidItem(item)
    if (
      projectWorkspaces.get(item.projectId) !== item.workspaceId ||
      (item.activityId && activities.get(item.activityId) !== item.projectId)
    )
      throw new Error('Missing Item context.')
  }
  const state = workstation(value)
  const notes = uniqueIds(state.notes)
  uniqueIds(state.scores)
  for (const entry of [...state.notes, ...state.scores])
    if (entry.projectId && !projects.has(entry.projectId))
      throw new Error('Missing workstation Project.')
  const records = uniqueIds(items.flatMap((item) => item.listeningRecords))
  const assets = uniqueIds(items.flatMap((item) => item.audioAssets))
  for (const score of state.scores)
    for (const track of score.tracks)
      for (const cue of track.cues) {
        if (
          (cue.kind === 'sound' && !assets.has(cue.audioAssetId)) ||
          (cue.kind === 'listening' && !records.has(cue.listeningRecordId)) ||
          (cue.kind === 'text' && !notes.has(cue.noteId))
        )
          throw new Error('Missing score reference: ' + cue.id)
      }
  for (const [key, raw] of Object.entries(settings)) {
    if (!preferenceKeys.includes(key) || typeof raw !== 'string')
      throw new Error('Unsupported preference.')
    if (key === exerciseKey) {
      const entries = JSON.parse(raw) as unknown
      if (!Array.isArray(entries) || entries.some((entry) => !validateExercise(entry).ok))
        throw new Error('Invalid custom exercises.')
    }
  }
  const files = new Map(manifest.media.map((row) => [row.id, row]))
  if (files.size !== manifest.media.length) throw new Error('Duplicate backup file.')
  const references = mediaReferences(items, value)
  uniqueIds(references)
  for (const ref of references) {
    if (!isBrowserMediaUri(ref.storageUri, ref.id)) continue
    const entry = files.get(ref.id)
    if (
      !entry ||
      entry.itemId !== ref.itemId ||
      entry.hash !== ref.sha256.toLowerCase() ||
      entry.size !== ref.fileSizeBytes
    )
      throw new Error('Missing or mismatched media: ' + ref.id)
  }
  const expected = references
    .filter((r) => !isBrowserMediaUri(r.storageUri, r.id))
    .map((r) => r.id)
    .sort()
  if (canonicalJson(expected) !== canonicalJson(manifest.external))
    throw new Error('External file list differs from the archive.')
}

/** Includes unlinked bytes so a backup never silently drops recovery candidates. */
export async function createBrowserBackup(
  items: Item[],
  value: LocalArchiveState,
  rows: StoredMediaBlob[],
  settings = preferences(),
) {
  const snapshot: Snapshot = { items, value, preferences: settings }
  const data = utf8(canonicalJson(snapshot))
  const files: Record<string, Uint8Array> = { 'archive.json': data }
  const manifest: Manifest = {
    format,
    snapshotHash: await sha256(data),
    media: [],
    external: mediaReferences(items, value)
      .filter((r) => !isBrowserMediaUri(r.storageUri, r.id))
      .map((r) => r.id)
      .sort(),
  }
  let total = data.length
  for (const [i, row] of rows.entries()) {
    total += row.blob.size
    if (
      total > PROJECT_BUNDLE_LIMITS.maxUncompressedBytes ||
      row.blob.size > PROJECT_BUNDLE_LIMITS.maxFileBytes
    )
      throw new Error('Library exceeds the in-memory backup limit.')
    const path = 'media/' + i + '.bin'
    const bytes = await readBlobBytes(row.blob)
    files[path] = bytes
    manifest.media.push({
      id: row.assetId,
      itemId: row.itemId,
      path,
      type: row.mimeType,
      name: row.name,
      hash: await sha256(bytes),
      size: bytes.length,
    })
  }
  validateSnapshot(snapshot, manifest)
  files['manifest.json'] = utf8(canonicalJson(manifest))
  const archive = await createZip(files, PROJECT_BUNDLE_LIMITS)
  // Snapshot and every media hash were verified above; preflight the central directory without
  // re-inflating and re-hashing every blob in memory.
  const estimate = estimateZip(archive, PROJECT_BUNDLE_LIMITS)
  if (estimate.fileCount !== Object.keys(files).length) {
    throw new Error('Invalid backup manifest.')
  }
  return archive
}

export async function readBrowserBackup(archive: Uint8Array) {
  const files = await readZip(archive, PROJECT_BUNDLE_LIMITS)
  if (!files['archive.json'] || !files['manifest.json'])
    throw new Error('A browser backup is required.')
  const manifest = JSON.parse(decodeUtf8(files['manifest.json'])) as Manifest
  if (
    manifest.format !== format ||
    !Array.isArray(manifest.media) ||
    manifest.media.length + 2 !== Object.keys(files).length ||
    (await sha256(files['archive.json'])) !== manifest.snapshotHash
  )
    throw new Error('Invalid backup manifest.')
  for (const [i, entry] of manifest.media.entries()) {
    const data = files[entry.path]
    if (
      entry.path !== 'media/' + i + '.bin' ||
      !data ||
      data.length !== entry.size ||
      !isStableId(entry.id) ||
      !isStableId(entry.itemId) ||
      typeof entry.type !== 'string' ||
      typeof entry.name !== 'string' ||
      (await sha256(data)) !== entry.hash
    )
      throw new Error('Invalid backup media: ' + entry.id)
  }
  const snapshot = JSON.parse(decodeUtf8(files['archive.json'])) as Snapshot
  validateSnapshot(snapshot, manifest)
  return { manifest, snapshot, files }
}

export interface BrowserTarget {
  scope: string
  state: LocalArchiveStateRepository
  repository: ItemRepository
  revision: number
  previous: Item[]
}
function assertNoDrafts(scope: string) {
  if (recoveryCopies(scope, true).length) throw new Error('Review pending recovery copies first.')
}
function savePreferences(settings: Record<string, string>) {
  for (const key of preferenceKeys) {
    const raw = settings[key]
    if (raw === undefined) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, raw)
  }
}

type RestoreJournal = {
  id: string
  old: Record<string, string>
  digest: string
  media: Pick<FileEntry, 'id' | 'itemId' | 'hash'>[]
}
const restoreKey = (scope: string) => 'cesta.restore.v1.' + encodeURIComponent(scope)
function hasJournal(key: string) {
  try {
    return !!window.localStorage.getItem(key)
  } catch {
    return false
  }
}
export function restoreInProgress(scope: string) {
  return hasJournal(restoreKey(scope))
}
function snapshotDigest(snapshot: Snapshot) {
  return sha256(
    utf8(
      canonicalJson({
        ...snapshot,
        items: [...snapshot.items].sort((a, b) => a.id.localeCompare(b.id)),
      }),
    ),
  )
}

async function finishRestore(target: BrowserTarget, journal: RestoreJournal) {
  const { scope, state, repository } = target
  if (!state.lastReplacement || !isStableId(journal.id)) throw new Error('Unknown restore status.')
  const committed = (await state.lastReplacement()) === journal.id
  const reopened = await state.load(scope)
  if (!reopened) throw new Error('Cannot read the Library after restore.')
  const items = await repository.list()
  const rows = await browserMediaInventory()
  if (committed) {
    if (
      (await snapshotDigest({ items, value: reopened.value, preferences: preferences() })) !==
      journal.digest
    )
      throw new Error('Restored records differ from the backup.')
    const inventory = new Map(rows.map((row) => [row.assetId, row]))
    for (const file of journal.media) {
      const row = inventory.get(file.id)
      if (
        !row ||
        row.itemId !== file.itemId ||
        (await sha256(await readBlobBytes(row.blob))) !== file.hash
      )
        throw new Error('Restored media differs from the backup.')
    }
  } else {
    assertNoDrafts(scope)
    const live = new Set<string>(mediaReferences(items, reopened.value).map((row) => row.id))
    savePreferences(journal.old)
    for (const row of rows)
      if (row.operationId === journal.id && !live.has(row.assetId))
        await removeOwnedMedia(row.itemId, row.assetId, journal.id)
  }
  window.localStorage.removeItem(restoreKey(scope))
  return committed
}

export function recoverInterruptedRestore(target: BrowserTarget) {
  return withArchiveLock(target.scope, async () => {
    const raw = window.localStorage.getItem(restoreKey(target.scope))
    if (!raw) throw new Error('No interrupted restore.')
    return finishRestore(target, JSON.parse(raw) as RestoreJournal)
  })
}

export async function restoreBrowserBackup(
  backup: Awaited<ReturnType<typeof readBrowserBackup>>,
  target: BrowserTarget,
) {
  const { scope, state, previous, revision } = target
  const { manifest, snapshot, files } = backup
  return withArchiveLock(scope, async () => {
    assertNoDrafts(scope)
    const current = await state.load(scope)
    if (
      !state.replaceArchive ||
      !state.lastReplacement ||
      resetInProgress(scope) ||
      restoreInProgress(scope) ||
      !current ||
      current.value.attribution.workspaceId !== snapshot.value.attribution.workspaceId ||
      current.revision !== revision
    )
      throw new Error('Library changed before restore.')
    const operationId = createStableId()
    const journal: RestoreJournal = {
      id: operationId,
      old: preferences(),
      digest: await snapshotDigest(snapshot),
      media: manifest.media.map(({ id, itemId, hash }) => ({ id, itemId, hash })),
    }
    const existing = new Map((await browserMediaInventory()).map((r) => [r.assetId, r]))
    window.localStorage.setItem(restoreKey(scope), JSON.stringify(journal))
    try {
      for (const entry of manifest.media) {
        const row = existing.get(entry.id)
        if (row) {
          if (
            row.itemId !== entry.itemId ||
            (await sha256(await readBlobBytes(row.blob))) !== entry.hash
          )
            throw new Error('Existing media differs: ' + entry.id)
          await retainStoredMedia(row)
          continue
        }
        await registerBrowserAudio(
          entry.itemId,
          entry.id,
          new File([new Uint8Array(files[entry.path]!)], entry.name, { type: entry.type }),
          operationId,
        )
      }
      assertNoDrafts(scope)
      savePreferences(snapshot.preferences)
      await state.replaceArchive(snapshot.items, snapshot.value, revision, previous, operationId)
    } catch (error) {
      // Leave the journal and all bytes intact if we cannot establish the commit outcome.
      if (!(await finishRestore(target, journal))) throw error
      return
    }
    if (!(await finishRestore(target, journal))) throw new Error('Restore did not commit.')
  })
}

type ResetJournal = {
  id: string
  revision: number
  files: { itemId: string; id: string; operationId?: string }[]
}
const resetKey = (scope: string) => 'cesta.reset.v1.' + encodeURIComponent(scope)
export function resetInProgress(scope: string) {
  return hasJournal(resetKey(scope))
}

/** Commit the metadata first. On restart, the transaction marker distinguishes
 * a refused write from a committed replacement whose file cleanup was interrupted. */
export async function resetBrowserArchive(
  target: BrowserTarget,
  starter: Item[],
  value: LocalArchiveState,
) {
  const { scope, state, revision, previous } = target
  return withArchiveLock(scope, async () => {
    assertNoDrafts(scope)
    if (!state.replaceArchive || !state.lastReplacement || restoreInProgress(scope))
      throw new Error('This Library cannot be reset atomically.')
    const key = resetKey(scope)
    const pending = window.localStorage.getItem(key)
    const journal: ResetJournal = pending
      ? (JSON.parse(pending) as ResetJournal)
      : {
          id: createStableId(),
          revision,
          files: (await browserMediaInventory()).map((r) => ({
            itemId: r.itemId,
            id: r.assetId,
            operationId: r.operationId,
          })),
        }
    if (!pending) window.localStorage.setItem(key, JSON.stringify(journal))
    if ((await state.lastReplacement()) !== journal.id) {
      if (journal.revision !== revision) throw new Error('Library changed since reset began.')
      try {
        await state.replaceArchive(starter, value, revision, previous, journal.id)
      } catch (error) {
        if ((await state.lastReplacement()) !== journal.id) window.localStorage.removeItem(key)
        throw error
      }
    }
    if ((await state.load(scope))?.revision !== journal.revision + 1)
      throw new Error('The Library changed during reset. Files preserved.')
    const referenced = new Set<string>(
      (await target.repository.list()).flatMap((item) =>
        [...item.audioAssets, ...(item.attachments ?? [])].map((file) => file.id),
      ),
    )
    for (const row of journal.files)
      if (!referenced.has(row.id)) await removeOwnedMedia(row.itemId, row.id, row.operationId)
    const storage = window.localStorage
    storage.removeItem(exerciseKey)
    for (const copyKey of exerciseCopyKeys(storage)) storage.removeItem(copyKey)
    const remaining = await browserMediaInventory()
    if (
      remaining.length ||
      storage.getItem(exerciseKey) !== null ||
      exerciseCopyKeys(storage).length
    )
      throw new Error('Incomplete file cleanup.')
    window.localStorage.removeItem(key)
  })
}
