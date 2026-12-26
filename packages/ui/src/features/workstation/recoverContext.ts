import type {
  Activity,
  Item,
  Locale,
  Project,
  StableId,
  Workspace,
  WorkstationNote,
  ListeningScore,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'

/** Keep archival references navigable when migrating Items saved before context was durable. */
export function recoverReferencedContext(
  items: readonly Item[],
  notes: readonly WorkstationNote[],
  scores: readonly ListeningScore[],
  projects: readonly Project[],
  activities: readonly Activity[],
  workspace: Workspace,
  locale: Locale = workspace.defaultLanguage,
): { projects: Project[]; activities: Activity[]; recoveredCount: number } {
  const nextProjects = [...projects]
  const nextActivities = [...activities]
  const projectIds = new Set(projects.map((project) => project.id))
  const activityProjects = new Map(activities.map((activity) => [activity.id, activity.projectId]))
  let recoveredCount = 0

  function addProject(id: StableId | undefined, creatorId: StableId, createdAt: string) {
    if (!id || projectIds.has(id)) return
    nextProjects.push({
      id,
      workspaceId: workspace.id,
      slug: `recovered-${id.slice(-12)}`,
      title: { en: `Recovered project ${id.slice(-8)}`, es: `Proyecto recuperado ${id.slice(-8)}` },
      description: {
        en: 'Placeholder for an existing archive reference. Name and settings need review.',
        es: 'Marcador para una referencia existente. Revise el nombre y la configuración.',
      },
      status: 'active',
      defaultLanguage: workspace.defaultLanguage,
      defaultVisibility: 'private',
      defaultLocationPrivacy: 'hidden',
      createdByUserId: creatorId,
      revision: 1,
      createdAt,
      updatedAt: createdAt,
    })
    projectIds.add(id)
    recoveredCount += 1
  }

  for (const activity of activities)
    addProject(activity.projectId, activity.createdByUserId, activity.createdAt)
  for (const item of items.filter((candidate) => candidate.workspaceId === workspace.id)) {
    addProject(item.projectId, item.createdByUserId, item.createdAt)
    if (!item.activityId) continue
    const existingProject = activityProjects.get(item.activityId)
    if (existingProject && existingProject !== item.projectId) {
      throw new Error(
        translate(locale, 'archiveActivityConflict', {
          activity: item.activityId,
          project: item.projectId,
          owner: existingProject,
          item: item.id,
        }),
      )
    }
    if (existingProject) continue
    nextActivities.push({
      id: item.activityId,
      projectId: item.projectId,
      title: {
        en: `Recovered activity ${item.activityId.slice(-8)}`,
        es: `Actividad recuperada ${item.activityId.slice(-8)}`,
      },
      defaultTags: [],
      defaultVisibility: 'private',
      createdByUserId: item.createdByUserId,
      revision: 1,
      createdAt: item.createdAt,
      updatedAt: item.createdAt,
    })
    activityProjects.set(item.activityId, item.projectId)
    recoveredCount += 1
  }
  for (const note of notes) addProject(note.projectId, note.createdByUserId, note.createdAt)
  for (const score of scores) addProject(score.projectId, score.createdByUserId, score.createdAt)
  return { projects: nextProjects, activities: nextActivities, recoveredCount }
}
