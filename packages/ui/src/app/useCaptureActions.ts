import { createBrowserAudioReference, releaseBrowserAudio } from '@cesta/client'
import {
  addCaptureEvent,
  addListeningRecord,
  attachAudioAsset,
  createStableId,
  DEFAULT_LICENSE,
  situatedNow,
  updateItem,
  type Item,
  type ListeningRecord,
  type StableId,
} from '@cesta/domain'
import { serializeItemSidecar } from '@cesta/export'
import { translate } from '@cesta/i18n'
import { captureLocations } from '../features/create/location.js'
import { primaryAudioAsset } from '../utils.js'
import type { FieldTakeSavePayload } from '../features/recorder/FieldRecorderView.js'
import { takeEquipment } from '../features/recorder/takeCapture.js'
import { buildBirdnetListeningRecord } from '../features/bioacoustics/birdnetLogic.js'
import { buildExerciseListeningRecord } from '../features/study/exerciseRecord.js'
import type { ExerciseResponsePayload } from '../features/study/studyTypes.js'
import type { ArchiveCore } from './useArchiveCore.js'
import type { LocalArchivePersistence } from './useLocalArchivePersistence.js'
import type { SettingsActions } from './useSettingsActions.js'
import type { BundleActions } from './useBundleActions.js'
import type { ItemActions } from './useItemActions.js'

/** Saving field recorder takes, exercise responses and Shared Pool Items. */
export function useCaptureActions(
  context: ArchiveCore & LocalArchivePersistence & SettingsActions & BundleActions & ItemActions,
) {
  const {
    repository,
    workspace,
    localLibrary,
    localContributor,
    items,
    setItems,
    projects,
    locale,
    setSelectedId,
    notify,
    setOpenItemId,
    attachNativeAudioToItem,
  } = context
  async function saveFieldRecorderTake(payload: FieldTakeSavePayload): Promise<void> {
    const { take, title, projectId, activityId, notes, coordinates, birdnetAnalysis } = payload
    const now = new Date()
    const timestamp = now.toISOString()
    const project = projects.find((candidate) => candidate.id === projectId)
    const created = await repository.createDraft({
      workspaceId: workspace.id,
      projectId,
      ...(activityId ? { activityId } : {}),
      ownerUserId: localContributor.id,
      createdByUserId: localContributor.id,
      title,
      summary: notes,
      visibility: project?.defaultVisibility ?? 'private',
      language: locale,
      rights: {
        license: DEFAULT_LICENSE,
        consentStatus: 'pending',
        sensitivity: 'normal',
        publicationAllowed: false,
        // Machine processing is a rights decision the person takes in the editor;
        // a recording never grants it by itself.
        machineProcessingAllowed: false,
        publicLocationPolicy: project?.defaultLocationPrivacy ?? 'area_only',
      },
    })

    let browserAssetId: StableId | undefined
    let saved: Item
    try {
      let next = created
      if (coordinates) {
        const locations = captureLocations(
          {
            mode: 'recording',
            title,
            note: notes,
            projectId,
            ...(activityId ? { activityId } : {}),
            date: timestamp,
            place: title,
            coordinates: {
              latitude: coordinates.lat,
              longitude: coordinates.lng,
              accuracyM: coordinates.accuracyM ?? 25,
              capturedAt: timestamp,
            },
            visibility: created.visibility === 'private' ? 'private' : 'project',
            rightsAcknowledged: false,
          },
          timestamp,
          locale,
        )
        next = updateItem(next, { locations }, next.revision, now, localContributor.actorId)
      }

      const appendRecords = (item: Item): Item => {
        let result = item
        const attachedAsset = primaryAudioAsset(result)
        if ((notes || take.markers.length > 0) && attachedAsset) {
          const recordId = createStableId(now.getTime() + 10)
          const listeningRecord: ListeningRecord = {
            id: recordId,
            itemId: result.id,
            target: { type: 'asset', assetId: attachedAsset.id },
            authorIdentityId: localContributor.actorId,
            actorKind: 'human',
            authorship: 'human',
            title: translate(locale, 'fieldCaptureNotes'),
            body:
              notes ||
              translate(locale, 'markerCountFieldMarkersRecordedDuringCapture', {
                markerCount: take.markers.length,
              }),
            language: locale,
            visibility: result.visibility,
            epistemicSummary: ['heard'],
            statements: [],
            annotations: take.markers.map((marker, index) => ({
              id: createStableId(now.getTime() + 20 + index),
              listeningRecordId: recordId,
              targetAssetId: attachedAsset.id,
              startMs: Math.min(
                attachedAsset.durationMs ?? marker.offsetMs,
                Math.max(0, Math.round(marker.offsetMs)),
              ),
              body: marker.label,
              motivation: 'commenting',
              epistemicStatus: 'heard',
              tags: ['field-marker'],
              createdAt: timestamp,
              updatedAt: timestamp,
            })),
            customFields: {},
            createdAt: timestamp,
            updatedAt: timestamp,
            revision: 1,
          }
          result = addListeningRecord(result, listeningRecord, now)
        }
        if (birdnetAnalysis && attachedAsset) {
          const machineRecord = buildBirdnetListeningRecord({
            item: result,
            asset: attachedAsset,
            analysis: birdnetAnalysis,
            responsibleUserId: localContributor.id,
            locale,
            now: new Date(now.getTime() + 100),
          })
          result = addListeningRecord(result, machineRecord, now)
        }
        return result
      }

      // The same take metadata on both runtimes: microphone, level statistics (with their
      // weighting) and the SPL offset in force.
      const equipment = takeEquipment(take)
      if (localLibrary?.mode === 'native' && localLibrary.saveRecording) {
        // The native library persists the audio itself; the metadata lands in one save after it.
        if (next !== created) next = await repository.save(next, created.revision)
        const withAudio = await attachNativeAudioToItem(next, take.file, {
          startedAt: situatedNow(take.startedAt),
          equipment,
        })
        const withRecords = appendRecords(withAudio)
        saved =
          withRecords === withAudio
            ? withAudio
            : await repository.save(withRecords, withAudio.revision)
      } else {
        // Rejects when the bytes could not be stored durably: nothing is saved then.
        const reference = await createBrowserAudioReference(take.file, created.id)
        browserAssetId = reference.id
        const enrichedAsset = {
          ...reference,
          durationMs: take.durationMs,
          sampleRateHz: take.sampleRate,
          channels: take.channels,
          bitDepth: take.mimeType === 'audio/wav' ? 16 : undefined,
        }
        next = attachAudioAsset(next, enrichedAsset, now)
        const captureLocation = next.locations.find((loc) => loc.role === 'capture')
        next = addCaptureEvent(
          next,
          {
            id: createStableId(now.getTime() + 1),
            itemId: next.id,
            assetId: enrichedAsset.id,
            startedAt: situatedNow(take.startedAt),
            ...(captureLocation ? { locationId: captureLocation.id } : {}),
            recordistIdentityIds: [localContributor.actorId],
            equipment,
            customFields: {},
            createdAt: timestamp,
            updatedAt: timestamp,
            revision: 1,
          },
          now,
        )
        next = appendRecords(next)
        // One write: either the whole Item lands or none of it does.
        saved = await repository.save(next, created.revision)
      }
    } catch (caught) {
      // Leave no half-built Item or orphaned bytes behind; the take stays in the recorder.
      if (browserAssetId) releaseBrowserAudio(created.id, browserAssetId)
      await repository.remove(created.id).catch(() => undefined)
      throw caught
    }

    setItems(await repository.list())
    setSelectedId(saved.id)
    setOpenItemId(saved.id)
    notify(translate(locale, 'audioPreservedItemCreated'))
  }

  async function saveExerciseResponse(payload: ExerciseResponsePayload): Promise<void> {
    const now = new Date()
    let target: Item | undefined

    if (payload.targetItemId) {
      target = items.find((candidate) => candidate.id === payload.targetItemId)
    }

    if (!target) {
      const project = projects.find((candidate) => candidate.id === payload.projectId)
      const exerciseTags = [
        'listening-exercise',
        ...payload.exercise.tags.filter((tag) => tag !== 'listening-exercise'),
      ]
      target = await repository.createDraft({
        workspaceId: workspace.id,
        projectId: payload.projectId,
        ownerUserId: localContributor.id,
        createdByUserId: localContributor.id,
        title: payload.title,
        summary: `${payload.exercise.author} (${payload.exercise.year}) — ${payload.exercise.title[locale]}`,
        visibility: project?.defaultVisibility ?? 'private',
        language: locale,
        rights: {
          license: DEFAULT_LICENSE,
          consentStatus: 'not_required',
          sensitivity: 'normal',
          publicationAllowed: false,
          machineProcessingAllowed: false,
          publicLocationPolicy: project?.defaultLocationPrivacy ?? 'area_only',
        },
      })
      target = await repository.save(
        updateItem(target, { tags: exerciseTags }, target.revision, now, localContributor.actorId),
        target.revision,
      )
    }

    const record = buildExerciseListeningRecord({
      item: target,
      payload,
      authorIdentityId: localContributor.actorId,
      locale,
      now,
    })

    const saved = await repository.save(addListeningRecord(target, record, now), target.revision)
    setItems(await repository.list())
    setSelectedId(saved.id)
    setOpenItemId(saved.id)
    notify(translate(locale, 'exerciseListeningResponseSavedToLibrary'))
  }

  /**
   * Stores an Item coming from the Shared Pool. New Items keep the pool's id (decision D4);
   * existing ones are saved at the revision the sync engine read.
   */
  async function savePoolItem(item: Item, expectedRevision: number | null): Promise<Item> {
    const saved =
      expectedRevision === null
        ? await repository.importSidecar(serializeItemSidecar(item))
        : await repository.save(item, expectedRevision)
    setItems(await repository.list())
    return saved
  }

  return {
    saveFieldRecorderTake,
    saveExerciseResponse,
    savePoolItem,
  }
}

export type CaptureActions = ReturnType<typeof useCaptureActions>
