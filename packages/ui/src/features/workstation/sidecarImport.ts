import {
  browserMediaInventory,
  conflictingImportId,
  isBrowserMediaUri,
  sidecarContextIssue,
  withArchiveLock,
} from '@cesta/client'
import { type Activity, type Item, type Locale, type Project, type StableId } from '@cesta/domain'
import { deserializeItemSidecar, sha256 } from '@cesta/export'
import { translate } from '@cesta/i18n'
import type { ArchiveCore } from '../../app/useArchiveCore.js'
import type { LocalArchivePersistence } from '../../app/useLocalArchivePersistence.js'
import { activityName, projectName } from '../../utils.js'
import { readBlobBytes } from '../projects/bundlePayloads.js'

export function describeContextIssue(
  item: Item,
  workspaceId: StableId,
  projects: Project[],
  activities: Activity[],
  locale: Locale,
): string | undefined {
  const issue = sidecarContextIssue(item, workspaceId, projects, activities)
  if (!issue) return
  const project = (id: StableId) =>
    projects.some((row) => row.id === id) ? `${projectName(projects, id, locale)} (${id})` : id
  if (issue === 'workspace') {
    const owner = projects.find((row) => row.id === item.projectId)?.workspaceId
    return translate(locale, 'sidecarWorkspaceMismatch', {
      workspace:
        owner && owner !== item.workspaceId ? `${item.workspaceId} / ${owner}` : item.workspaceId,
      project: project(item.projectId),
      active: workspaceId,
    })
  }
  if (issue === 'project')
    return translate(locale, 'sidecarMissingProject', { project: item.projectId })
  if (issue === 'activity')
    return translate(locale, 'sidecarMissingActivity', {
      activity: item.activityId!,
      project: project(item.projectId),
    })
  const activity = activities.find((row) => row.id === item.activityId)!
  return translate(locale, 'sidecarActivityMismatch', {
    activity: `${activityName(activities, activity.id, locale)} (${activity.id})`,
    owner: project(activity.projectId),
    project: project(item.projectId),
  })
}

/** A file can refer to managed browser bytes, but cannot supply them. */
async function checkBrowserFiles(item: Item, locale: Locale) {
  const managed = [...item.audioAssets, ...(item.attachments ?? [])].filter((entry) =>
    isBrowserMediaUri(entry.storageUri, entry.id),
  )
  if (!managed.length) return
  const files = new Map((await browserMediaInventory()).map((entry) => [entry.assetId, entry]))
  for (const ref of managed) {
    const file = files.get(ref.id)
    if (
      file?.itemId !== item.id ||
      file.blob.size !== ref.fileSizeBytes ||
      (await sha256(await readBlobBytes(file.blob))) !== ref.sha256.toLowerCase()
    )
      throw new Error(translate(locale, 'sidecarMissingMedia', { id: ref.id }))
  }
}

export async function importSidecarFile(
  value: unknown,
  context: ArchiveCore & LocalArchivePersistence,
) {
  const { workspace, projects, activities, locale, repository, localStateRepository } = context
  const item = await deserializeItemSidecar(value)
  const issue = describeContextIssue(item, workspace.id, projects, activities, locale)
  if (issue) throw new Error(issue)
  const scope = context.localStateScopeRef.current
  return withArchiveLock(scope ?? 'browser', async () => {
    await context.localStateWriteRef.current
    const revision = context.localStateRevisionRef.current
    if (
      localStateRepository &&
      (!scope ||
        context.localStateConflict ||
        context.localStatePersistedRef.current !==
          JSON.stringify(context.localStateValueRef.current) ||
        (await localStateRepository.load(scope))?.revision !== revision)
    )
      throw new Error(translate(locale, 'backupBlocked'))

    // The backup format requires distinct record IDs and distinct media IDs across
    // all Items and Notes. An identical retry is checked by the repository.
    const items = await repository.list()
    const duplicate = conflictingImportId([item], items, context.workstationState?.notes ?? [])
    if (duplicate) throw new Error(translate(locale, 'sidecarDuplicateId', { id: duplicate }))
    if (context.browserArchive) await checkBrowserFiles(item, locale)
    return repository.importSidecar(value, localStateRepository ? revision : undefined)
  })
}
