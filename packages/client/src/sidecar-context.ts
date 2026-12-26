import type { Activity, Item, Project, StableId, WorkstationNote } from '@cesta/domain'

/** A single Item file carries references only. It cannot create or move archive context. */
export function sidecarContextIssue(
  item: Item,
  workspaceId: StableId,
  projects: readonly Project[],
  activities: readonly Activity[],
) {
  const project = projects.find((row) => row.id === item.projectId)
  if (item.workspaceId !== workspaceId || (project && project.workspaceId !== workspaceId))
    return 'workspace'
  const activity = item.activityId && activities.find((row) => row.id === item.activityId)
  if (activity && activity.projectId !== item.projectId) return 'activityProject'
  if (!project) return 'project'
  if (item.activityId && !activity) return 'activity'
  return undefined
}

// Notes and Items share the media owner namespace. A sidecar may be an
// identical retry, but a different owner cannot reuse a media or record ID.
export function conflictingImportId(
  incoming: readonly Item[],
  existing: readonly Item[],
  notes: readonly WorkstationNote[],
): StableId | undefined {
  const owners = new Set<StableId>()
  const noteIds = new Set(notes.map((note) => note.id))
  const media = new Set(notes.flatMap((note) => note.attachments?.map((file) => file.id) ?? []))
  const records = new Set<StableId>()
  for (const item of incoming) {
    if (noteIds.has(item.id) || owners.has(item.id)) return item.id
    owners.add(item.id)
    for (const ref of [...item.audioAssets, ...(item.attachments ?? [])]) {
      if (media.has(ref.id)) return ref.id
      media.add(ref.id)
    }
    for (const record of item.listeningRecords) {
      if (records.has(record.id)) return record.id
      records.add(record.id)
    }
  }
  for (const item of existing) {
    if (owners.has(item.id)) continue
    for (const ref of [...item.audioAssets, ...(item.attachments ?? [])])
      if (media.has(ref.id)) return ref.id
    for (const record of item.listeningRecords) if (records.has(record.id)) return record.id
  }
  return undefined
}

export function storedNotes(workstation?: string): WorkstationNote[] {
  if (!workstation) return []
  const envelope = JSON.parse(workstation) as { notes?: WorkstationNote[] }
  return envelope.notes ?? []
}
