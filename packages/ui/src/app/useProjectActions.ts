import { clearPersistedBrowserAudio } from '@cesta/client'
import { resetBrowserArchive, resetInProgress } from '../features/workstation/browserBackup.js'
import {
  assertValidProjectTemplate,
  captureDefaults,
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
    localStateRevisionRef,
    localStateScopeRef,
    localStateWriteRef,
    localStateValueRef,
    localStatePersistedRef,
    items,
    localStateConflict,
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
        ? {
            ...project,
            defaultLocationPrivacy: validatedTemplate.defaultLocationPrivacy,
            revision: candidate.revision + 1,
            updatedAt: now,
          }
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

  function createActivity(
    title: string,
    projectId: StableId,
    visibility?: 'project' | 'private',
    editId?: StableId,
  ) {
    const owner = localContributor
    if (!owner) return
    const now = new Date().toISOString()
    const defaults = captureDefaults(
      projects.find((p) => p.id === projectId),
      undefined,
      projectTemplates.find((t) => t.projectId === projectId),
    )
    const nextActivities: Activity[] = editId
      ? activities.map((a) =>
          a.id === editId && a.projectId === projectId
            ? {
                ...a,
                defaultVisibility: visibility ?? defaults.visibility,
                updatedAt: now,
                revision: a.revision + 1,
              }
            : a,
        )
      : [
          ...activities,
          {
            id: createStableId(),
            projectId,
            title: { [locale]: title },
            defaultTags: [],
            defaultVisibility: visibility ?? defaults.visibility,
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

  async function refreshAfterReset() {
    const restored = await repository.list()
    await loadLocalArchive(restored)
    setItems(restored)
    setSelectedId(restored[0]?.id)
    setOpenItemId(undefined)
  }

  async function resetWorkspace() {
    await localStateWriteRef.current
    const scope = localStateScopeRef.current
    if (
      localStateRepository &&
      (localStateConflict ||
        JSON.stringify(localStateValueRef.current) !== localStatePersistedRef.current)
    )
      throw new Error(translate(locale, 'backupBlocked'))
    if (localLibrary?.mode === 'native') {
      const resetItems = await repository.reset()
      await loadLocalArchive(resetItems)
      setItems(resetItems)
      setSelectedId(resetItems[0]?.id)
      setOpenItemId(undefined)
      notify(translate(locale, 'localLibraryReloaded'))
      return
    }
    if (scope && localStateRepository?.replaceArchive && repository.starterItems) {
      const starter = repository.starterItems()
      const value = {
        projects: initialProjects,
        activities: initialActivities,
        projectTemplates: defaultProjectTemplates,
        attribution: localContributor,
        workstation: serializeWorkstationState(
          createEphemeralWorkstationState(starter, effectiveUsers, workspace),
        ),
      }
      try {
        await resetBrowserArchive(
          {
            state: localStateRepository,
            repository,
            scope,
            previous: items,
            revision: localStateRevisionRef.current,
          },
          starter,
          value,
        )
        await refreshAfterReset()
        notify(translate(locale, 'localWorkspaceReset'))
      } catch (error) {
        if (resetInProgress(scope)) {
          await refreshAfterReset()
          throw new Error(translate(locale, 'resetPending'), { cause: error })
        }
        throw error
      }
      return
    }
    const resetItems = await repository.reset()
    if (typeof indexedDB !== 'undefined') await clearPersistedBrowserAudio()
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
