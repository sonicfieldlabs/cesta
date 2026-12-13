import { mergeItems } from './mergeItems.js'
import { serializeItemSidecar } from '@cesta/export'
import { releaseBrowserAudio, createBrowserAudioReference } from '@cesta/client'
import {
  applyActivityInheritance,
  captureDefaults,
  addCaptureEvent,
  addListeningRecord,
  attachAudioAsset,
  createStableId,
  DEFAULT_LICENSE,
  createItemDraft,
  type Item,
  updateItem,
  type CaptureEvent,
  type ListeningRecord,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
import type { NewItemFormValue } from '../features/create/CreateItemDialog.js'
import { captureLocations } from '../features/create/location.js'
import { safeSituatedDate } from '../cestaAppHelpers.js'
import type { ArchiveCore } from './useArchiveCore.js'
import type { LocalArchivePersistence } from './useLocalArchivePersistence.js'
import type { SettingsActions } from './useSettingsActions.js'
import type { BundleActions } from './useBundleActions.js'
import type { ItemActions } from './useItemActions.js'
import type { CaptureActions } from './useCaptureActions.js'

/** Desktop Library switching and Item creation, with or without native audio. */
export function useLibraryActions(
  context: ArchiveCore &
    LocalArchivePersistence &
    SettingsActions &
    BundleActions &
    ItemActions &
    CaptureActions,
) {
  const {
    repository,
    workspace,
    localLibrary,
    localContributor,
    setItems,
    activities,
    projects,
    projectTemplates,
    setProcessingJobs,
    attachNativeAudioToItem,
    locale,
    setSelectedId,
    setActiveLibraryPath,
    notify,
    reportError,
    setSection,
    setOpenItemId,
    localStateReadyRef,
    loadLocalArchive,
  } = context
  async function switchLibraryFolder(): Promise<void> {
    if (!localLibrary) return
    try {
      if (!context.confirmLeavingWork({ section: context.section }, true)) return
      await context.localStateWriteRef.current
      if (
        context.localStateConflict ||
        JSON.stringify(context.localStateValueRef.current) !==
          context.localStatePersistedRef.current
      )
        throw new Error(translate(locale, 'backupBlocked'))
      const status = await localLibrary.chooseLibraryFolder()
      if (!status) return
      setActiveLibraryPath(status.path)
      await refreshAfterLibraryChange()
      setProcessingJobs((await localLibrary.listProcessingJobs().catch(() => [])) ?? [])
      notify(translate(locale, 'switchedLibraryToPath', { path: status.path }))
    } catch (caught) {
      reportError(caught)
    }
  }

  async function refreshAfterLibraryChange() {
    localStateReadyRef.current = false
    const status = localLibrary ? await localLibrary.getStatus().catch(() => null) : null
    setActiveLibraryPath(status?.path)
    const nextItems = repository.reload ? await repository.reload() : await repository.list()
    await loadLocalArchive(nextItems)
    setItems(nextItems)
    setSelectedId(nextItems[0]?.id)
  }

  function locationDefault(value: NewItemFormValue) {
    return value.visibility === 'private'
      ? ('hidden' as const)
      : captureDefaults(
          projects.find((p) => p.id === value.projectId),
          activities.find((a) => a.id === value.activityId),
          projectTemplates.find((t) => t.projectId === value.projectId),
        ).publicLocationPolicy
  }
  async function createItem(value: NewItemFormValue, intent: 'draft' | 'create') {
    const owner = localContributor
    if (!owner) throw new Error('The prototype needs at least one local profile.')
    const now = new Date().toISOString()
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    const enteredDate = safeSituatedDate(value.date, timeZone)
    const draft = createItemDraft({
      workspaceId: workspace.id,
      projectId: value.projectId,
      ...(value.activityId ? { activityId: value.activityId } : {}),
      ownerUserId: owner.id,
      createdByUserId: owner.id,
      createdByActorId: owner.actorId,
      title: value.title,
      visibility: value.visibility,
      language: locale,
      rights: {
        rightsHolder: owner.displayName,
        license: DEFAULT_LICENSE,
        consentStatus: value.rightsAcknowledged ? 'pending' : 'unknown',
        sensitivity: 'normal',
        publicationAllowed: false,
        machineProcessingAllowed: false,
        publicLocationPolicy: locationDefault(value),
      },
    })

    if (value.visibilityChosen)
      draft.provenance['/visibility'] = {
        source: 'user',
        actorId: owner.actorId,
        updatedAt: now,
        acceptedByUser: true,
      }
    let next = draft
    if (value.place || value.coordinates || value.picker) {
      const locations = captureLocations(
        {
          ...value,
          locationPrivacy: value.locationPrivacy ?? locationDefault(value),
        },
        now,
        locale,
      )
      next = updateItem(next, { locations }, next.revision, new Date(now), owner.actorId)
    }

    function finish(item: Item): Item {
      let next = item
      if ((value.mode === 'listening' || value.mode === 'both') && value.note) {
        const location = next.locations.find((loc) => loc.role === 'listening')
        const asset = next.audioAssets[0]
        const record: ListeningRecord = {
          id: createStableId(),
          itemId: draft.id,
          target: asset ? { type: 'asset', assetId: asset.id } : { type: 'item' },
          authorIdentityId: localContributor.actorId,
          actorKind: 'human',
          authorship: 'human',
          body: value.note,
          language: locale,
          ...(enteredDate ? { listenedAt: enteredDate } : {}),
          ...(location ? { locationId: location.id } : {}),
          visibility: value.visibility,
          statements: [],
          annotations: [],
          customFields: {},
          createdAt: now,
          updatedAt: now,
          revision: 1,
        }
        next = addListeningRecord(next, record)
      }
      const activity = activities.find((a) => a.id === value.activityId)
      return activity
        ? applyActivityInheritance(next, activity, next.revision, new Date(now))
        : next
    }

    let saved: Item
    if (value.file && localLibrary?.mode === 'native') {
      saved = await attachNativeAudioToItem(
        next,
        value.file,
        { equipment: {}, ...(enteredDate ? { startedAt: enteredDate } : {}) },
        finish,
      )
    } else {
      let stagedId: string | undefined
      try {
        if (value.file) {
          const reference = await createBrowserAudioReference(value.file, draft.id)
          stagedId = reference.id
          next = attachAudioAsset(next, reference)
          const captureLocation = next.locations.find((candidate) => candidate.role === 'capture')
          const event: CaptureEvent = {
            id: createStableId(),
            itemId: draft.id,
            assetId: reference.id,
            ...(enteredDate ? { startedAt: enteredDate } : {}),
            ...(captureLocation ? { locationId: captureLocation.id } : {}),
            recordistIdentityIds: [owner.actorId],
            equipment: {},
            customFields: {},
            createdAt: now,
            updatedAt: now,
            revision: 1,
          }
          next = addCaptureEvent(next, event)
        }

        saved = await repository.importSidecar(serializeItemSidecar(finish(next)))
      } catch (error) {
        if (stagedId) releaseBrowserAudio(draft.id, stagedId)
        throw error
      }
    }
    setItems((current) => mergeItems(current, [saved]))
    setSelectedId(saved.id)
    setOpenItemId(saved.id)
    setSection('library')
    notify(translate(locale, intent === 'draft' ? 'draftSavedLocally' : 'itemCreatedLocally'))
  }

  return {
    switchLibraryFolder,
    refreshAfterLibraryChange,
    createItem,
  }
}

export type LibraryActions = ReturnType<typeof useLibraryActions>
