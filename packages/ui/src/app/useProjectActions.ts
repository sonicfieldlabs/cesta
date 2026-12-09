import { clearPersistedBrowserAudio } from '@cesta/client'
import {
  assertValidProjectTemplate,
  createStableId,
  createDefaultProjectTemplate,
  type Activity,
  type Project,
  type ProjectTemplate,
  type StableId,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { serializeWorkstationState } from '../features/workstation/index.js'
import { createEphemeralWorkstationState } from './archiveHelpers.js'
import type { ArchiveCore } from './useArchiveCore.js'
import type { LocalArchivePersistence } from './useLocalArchivePersistence.js'
import type { SettingsActions } from './useSettingsActions.js'
import type { BundleActions } from './useBundleActions.js'
import type { ItemActions } from './useItemActions.js'
import type { CaptureActions } from './useCaptureActions.js'
import type { LibraryActions } from './useLibraryActions.js'

/** Projects, their configuration, Activities and the workspace reset. */
export function useProjectActions(
  context: ArchiveCore &
    LocalArchivePersistence &
    SettingsActions &
    BundleActions &
    ItemActions &
    CaptureActions &
    LibraryActions,
) {
  const {
    repository,
    localStateRepository,
    workspace,
    initialProjects,
    initialActivities,
    localLibrary,
    localContributor,
    setItems,
    projects,
    setProjects,
    activities,
    setActivities,
    projectTemplates,
    setProjectTemplates,
    locale,
    setSelectedId,
    setWorkstationState,
    effectiveUsers,
    defaultProjectTemplates,
    notify,
    setOpenItemId,
    workstationStateRef,
    stageLocalArchive,
    loadLocalArchive,
  } = context
  function createProject(value: { title: Project['title']; description?: Project['description'] }) {
    const owner = localContributor
    if (!owner) return
    const now = new Date().toISOString()
    const project: Project = {
      id: createStableId(),
      workspaceId: workspace.id,
      slug: (value.title.en ?? value.title.es ?? 'project')
        .toLocaleLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, ''),
      title: value.title,
      ...(value.description ? { description: value.description } : {}),
      status: 'active',
      defaultLanguage: locale,
      defaultVisibility: 'private',
      defaultLocationPrivacy: 'hidden',
      createdByUserId: owner.id,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    }
    const nextProjects = [...projects, project]
    const nextTemplates = [
      ...projectTemplates,
      createDefaultProjectTemplate(project.id, owner.id, new Date(now)),
    ]
    setProjects(nextProjects)
    setProjectTemplates(nextTemplates)
    stageLocalArchive({ projects: nextProjects, projectTemplates: nextTemplates })
    notify(translate(locale, 'projectCreatedLocally'))
    return project
  }

  function createQuickProject(title: string): Project | undefined {
    return createProject({ title: { en: title, es: title } })
  }

  function saveProjectConfiguration(project: Project, template: ProjectTemplate) {
    const now = new Date().toISOString()
    const validatedTemplate = assertValidProjectTemplate(template)
    const nextProjects = projects.map((candidate) =>
      candidate.id === project.id
        ? { ...project, revision: candidate.revision + 1, updatedAt: now }
        : candidate,
    )
    const nextTemplates = projectTemplates.map((candidate) =>
      candidate.id === validatedTemplate.id
        ? { ...validatedTemplate, revision: candidate.revision + 1, updatedAt: now }
        : candidate,
    )
    setProjects(nextProjects)
    setProjectTemplates(nextTemplates)
    stageLocalArchive({ projects: nextProjects, projectTemplates: nextTemplates })
    notify(translate(locale, 'projectTemplateSaved'))
  }

  function createActivity(title: string, projectId: StableId) {
    const owner = localContributor
    if (!owner) return
    const now = new Date().toISOString()
    const nextActivities: Activity[] = [
      ...activities,
      {
        id: createStableId(),
        projectId,
        title: { [locale]: title },
        defaultTags: [],
        defaultVisibility: 'project',
        createdByUserId: owner.id,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      },
    ]
    setActivities(nextActivities)
    stageLocalArchive({ activities: nextActivities })
    notify(translate(locale, 'activitySavedInTheLocalArchive'))
  }

  async function resetWorkspace() {
    const resetItems = await repository.reset()
    if (localLibrary?.mode === 'native') {
      await loadLocalArchive(resetItems)
      setItems(resetItems)
      setSelectedId(resetItems[0]?.id)
      setOpenItemId(undefined)
      notify(translate(locale, 'localLibraryReloaded'))
      return
    }
    await clearPersistedBrowserAudio().catch(() => undefined)
    setProjects(initialProjects)
    setActivities(initialActivities)
    setProjectTemplates(defaultProjectTemplates)
    setItems(resetItems)
    const resetWorkstation = createEphemeralWorkstationState(resetItems, effectiveUsers, workspace)
    workstationStateRef.current = resetWorkstation
    setWorkstationState(resetWorkstation)
    if (localStateRepository)
      stageLocalArchive({
        projects: initialProjects,
        activities: initialActivities,
        projectTemplates: defaultProjectTemplates,
        workstation: serializeWorkstationState(resetWorkstation),
      })
    setSelectedId(resetItems[0]?.id)
    setOpenItemId(undefined)
    notify(translate(locale, 'localWorkspaceReset'))
  }

  /** Asks before leaving unsaved editor changes or an active recorder; true means go ahead. */
  return {
    createProject,
    createQuickProject,
    saveProjectConfiguration,
    createActivity,
    resetWorkspace,
  }
}

export type ProjectActions = ReturnType<typeof useProjectActions>
