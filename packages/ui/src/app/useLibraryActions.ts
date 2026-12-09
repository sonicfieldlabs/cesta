import { createBrowserAudioReference } from '@cesta/client'
import {
  applyActivityInheritance,
  addCaptureEvent,
  addListeningRecord,
  attachAudioAsset,
  createStableId,
  DEFAULT_LICENSE,
  updateCaptureEvent,
  updateItem,
  type CaptureEvent,
  type ListeningRecord,
  type UserProfile,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
import type { NewItemFormValue } from '../features/create/CreateItemDialog.js'
import { captureLocations } from '../features/create/location.js'
import { primaryAudioAsset } from '../utils.js'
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
    setProcessingJobs,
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

  async function createItem(value: NewItemFormValue, intent: 'draft' | 'create') {
    const owner = localContributor
    if (!owner) throw new Error('The prototype needs at least one local profile.')
    // On the native runtime, audio (recorded or attached) goes through the
    // real ingest pipeline so the original is durably preserved.
    if (value.file && localLibrary?.mode === 'native' && localLibrary.saveRecording) {
      await createItemWithNativeAudio(value, owner, intent)
      return
    }
    const now = new Date().toISOString()
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    const enteredDate = safeSituatedDate(value.date, timeZone)
    const draft = await repository.createDraft({
      workspaceId: workspace.id,
      projectId: value.projectId,
      ...(value.activityId ? { activityId: value.activityId } : {}),
      ownerUserId: owner.id,
      createdByUserId: owner.id,
      title: value.title,
      summary: value.note,
      visibility: value.visibility,
      language: locale,
      rights: {
        rightsHolder: owner.displayName,
        license: DEFAULT_LICENSE,
        consentStatus: value.rightsAcknowledged ? 'pending' : 'unknown',
        sensitivity: 'normal',
        publicationAllowed: false,
        machineProcessingAllowed: false,
        publicLocationPolicy: value.visibility === 'private' ? 'hidden' : 'blurred',
      },
    })

    let next = draft
    if (value.place || value.coordinates) {
      const locations = captureLocations(value, now, locale)
      next = updateItem(next, { locations }, next.revision, new Date(now), owner.actorId)
    }

    if (value.file) {
      const reference = await createBrowserAudioReference(value.file, draft.id)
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

    if ((value.mode === 'listening' || value.mode === 'both') && value.note) {
      const location = next.locations.find((candidate) => candidate.role === 'listening')
      const asset = next.audioAssets[0]
      const record: ListeningRecord = {
        id: createStableId(),
        itemId: draft.id,
        target: asset ? { type: 'asset', assetId: asset.id } : { type: 'item' },
        authorIdentityId: owner.actorId,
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

    const chosenActivity = value.activityId
      ? activities.find((candidate) => candidate.id === value.activityId)
      : undefined
    if (chosenActivity) {
      next = applyActivityInheritance(next, chosenActivity, next.revision, new Date(now))
    }

    const saved =
      next.revision === draft.revision ? draft : await repository.save(next, draft.revision)
    setItems(await repository.list())
    setSelectedId(saved.id)
    setOpenItemId(saved.id)
    setSection('library')
    notify(translate(locale, intent === 'draft' ? 'draftSavedLocally' : 'itemCreatedLocally'))
  }

  async function createItemWithNativeAudio(
    value: NewItemFormValue,
    owner: UserProfile,
    intent: 'draft' | 'create',
  ) {
    if (!localLibrary?.saveRecording || !value.file) return
    const candidate = await localLibrary.saveRecording(value.file, value.file.name)
    const result = await localLibrary.importAudio(
      {
        sourcePath: candidate.path,
        workspaceId: workspace.id,
        projectId: value.projectId,
        ...(value.activityId ? { activityId: value.activityId } : {}),
        ownerUserId: owner.id,
        createdByUserId: owner.id,
        recordistActorId: owner.actorId,
        title: value.title,
        language: locale,
        visibility: value.visibility,
        rights: {
          rightsHolder: owner.displayName,
          license: DEFAULT_LICENSE,
          consentStatus: value.rightsAcknowledged ? 'pending' : 'unknown',
          sensitivity: 'normal',
          publicationAllowed: false,
          machineProcessingAllowed: false,
          publicLocationPolicy: value.visibility === 'private' ? 'hidden' : 'blurred',
        },
      },
      () => undefined,
    )
    const nextItems = repository.reload
      ? await repository.reload()
      : (await repository.importSidecar(result.itemSidecar), await repository.list())
    const imported = nextItems.find((item) => item.id === result.itemId)
    if (!imported) throw new Error('The preserved Item could not be reloaded.')

    const now = new Date().toISOString()
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    const enteredDate = safeSituatedDate(value.date, timeZone)

    let next = imported
    if (value.note || value.place || value.coordinates) {
      const locations = captureLocations(value, now, locale)
      next = updateItem(
        next,
        {
          ...(value.note ? { summary: value.note } : {}),
          ...(locations.length ? { locations: [...next.locations, ...locations] } : {}),
        },
        next.revision,
        new Date(now),
        owner.actorId,
      )
    }

    const asset = primaryAudioAsset(next)
    const captureLocation = next.locations.find(
      (candidateLocation) => candidateLocation.role === 'capture',
    )
    if (asset && next.captureEvents.length === 0) {
      next = addCaptureEvent(next, {
        id: createStableId(),
        itemId: next.id,
        assetId: asset.id,
        ...(enteredDate ? { startedAt: enteredDate } : {}),
        ...(captureLocation ? { locationId: captureLocation.id } : {}),
        recordistIdentityIds: [owner.actorId],
        equipment: {},
        customFields: {},
        createdAt: now,
        updatedAt: now,
        revision: 1,
      })
    } else if (next.captureEvents[0] && (captureLocation || enteredDate)) {
      next = updateCaptureEvent(
        next,
        next.captureEvents[0].id,
        {
          ...(captureLocation ? { locationId: captureLocation.id } : {}),
          ...(enteredDate ? { startedAt: enteredDate } : {}),
        },
        next.revision,
        owner.actorId,
        new Date(now),
      )
    }

    if ((value.mode === 'listening' || value.mode === 'both') && value.note) {
      const location = next.locations.find(
        (candidateLocation) => candidateLocation.role === 'listening',
      )
      next = addListeningRecord(next, {
        id: createStableId(),
        itemId: next.id,
        target: asset ? { type: 'asset', assetId: asset.id } : { type: 'item' },
        authorIdentityId: owner.actorId,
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
      })
    }

    const chosenActivity = value.activityId
      ? activities.find((candidateActivity) => candidateActivity.id === value.activityId)
      : undefined
    if (chosenActivity) {
      next = applyActivityInheritance(next, chosenActivity, next.revision, new Date(now))
    }

    if (next !== imported) await repository.save(next, imported.revision)
    setItems(await repository.list())
    setProcessingJobs((await localLibrary.listProcessingJobs().catch(() => [])) ?? [])
    setSelectedId(result.itemId)
    setOpenItemId(result.itemId)
    setSection('library')
    notify(
      translate(
        locale,
        intent === 'draft' ? 'draftSavedAudioPreserved' : 'audioPreservedItemCreated',
      ),
    )
  }

  return {
    switchLibraryFolder,
    refreshAfterLibraryChange,
    createItem,
    createItemWithNativeAudio,
  }
}

export type LibraryActions = ReturnType<typeof useLibraryActions>
