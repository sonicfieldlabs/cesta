import {
  DESKTOP_ATTACHMENT_MAX_BYTES,
  detectAttachmentKind,
  type EditRenderProgress,
  type IngestResult,
} from '@cesta/client'
import {
  applyActivityInheritance,
  applyBulkMetadata,
  addCaptureEvent,
  attachAudioAsset,
  createStableId,
  transitionItemWithTemplate,
  updateItem,
  type Activity,
  type Item,
  type MediaAttachment,
  type BulkMetadataChanges,
  type StableId,
} from '@cesta/domain'
import { deserializeItemSidecar, stringifyItemSidecar } from '@cesta/export'
import { translate } from '@cesta/i18n'
import { primaryAudioAsset, projectName } from '../utils.js'
import { playbackStore, type QueueTrack } from '../playback/playbackStore.js'
import { withCaptureDetails, type CaptureDetails } from '../features/recorder/takeCapture.js'
import { triggerDownload } from '../cestaAppHelpers.js'
import { attributionForExport } from '../features/attribution/store.js'
import type { ArchiveCore } from './useArchiveCore.js'
import type { LocalArchivePersistence } from './useLocalArchivePersistence.js'
import type { SettingsActions } from './useSettingsActions.js'
import type { BundleActions } from './useBundleActions.js'

/** Saving, exporting, importing, submitting, archiving and playing Items, and native attachments. */
export function useItemActions(
  context: ArchiveCore & LocalArchivePersistence & SettingsActions & BundleActions,
) {
  const {
    repository,
    localLibrary,
    mediaResolver,
    localContributor,
    items,
    setItems,
    projects,
    projectTemplates,
    processingJobs,
    setProcessingJobs,
    locale,
    selectedId,
    setSelectedId,
    notify,
    reportError,
    setEditorDirty,
    openItemId,
    setOpenItemId,
  } = context
  async function saveItem(next: Item, expectedRevision: number): Promise<Item> {
    try {
      const saved = await repository.save(next, expectedRevision)
      setItems((current) =>
        current
          .map((item) => (item.id === saved.id ? saved : item))
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
      )
      setSelectedId(saved.id)
      return saved
    } catch (caught) {
      reportError(caught)
      throw caught
    }
  }

  function exportItem(item: Item) {
    try {
      const blob = new Blob(
        [
          stringifyItemSidecar(item, {
            attributionProfiles: [attributionForExport(localContributor)],
          }),
        ],
        { type: 'application/json' },
      )
      const filename = `${
        item.title
          .toLocaleLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'cesta-item'
      }.cesta.json`
      triggerDownload(URL.createObjectURL(blob), filename)
      notify(translate(locale, 'sidecarExported'))
    } catch (caught) {
      reportError(caught)
    }
  }

  async function importSidecar(file: File) {
    try {
      const value = JSON.parse(await file.text()) as unknown
      const imported = await repository.importSidecar(value)
      const nextItems = await repository.list()
      setItems(nextItems)
      setSelectedId(imported.id)
      notify(translate(locale, 'sidecarImportedAndValidated'))
    } catch (caught) {
      reportError(caught)
    }
  }

  async function acceptNativeImport(result: IngestResult, activity?: Activity) {
    await acceptNativeImportBatch([result], activity)
  }

  // One archive reload and one job refresh per batch: reloading per file
  // makes a large recorder-folder import quadratic.
  async function acceptNativeImportBatch(results: IngestResult[], activity?: Activity) {
    try {
      const reloaded = repository.reload ? await repository.reload() : null
      for (const result of results) {
        let imported: Item | null = null
        if (reloaded) {
          imported = reloaded.find((item) => item.id === result.itemId) ?? null
        } else {
          imported = await repository.importSidecar(result.itemSidecar)
        }
        if (activity && imported) {
          const inherited = applyActivityInheritance(imported, activity, imported.revision)
          imported = await repository.save(inherited, imported.revision)
        }
      }
      setItems(await repository.list())
      setProcessingJobs((await localLibrary?.listProcessingJobs().catch(() => [])) ?? [])
      setSelectedId(results.at(-1)?.itemId)
      notify(translate(locale, 'audioPreservedAndImported'))
    } catch (caught) {
      reportError(caught)
      throw caught
    }
  }

  async function submitItem(item: Item): Promise<Item> {
    const template = projectTemplates.find((candidate) => candidate.projectId === item.projectId)
    if (!template) throw new Error('This Project does not have an active metadata template.')
    const next = transitionItemWithTemplate(item, 'submitted', template, item.revision)
    const saved = await saveItem(next, item.revision)
    notify(translate(locale, 'itemReadyForLocalReview'))
    return saved
  }

  async function bulkUpdateItems(ids: StableId[], changes: BulkMetadataChanges) {
    try {
      const actor = localContributor
      if (!actor) throw new Error('A local profile is required for bulk editing.')
      const selected = new Set(ids)
      const prepared = items
        .filter((item) => selected.has(item.id))
        .map((item) => ({
          previous: item,
          next: applyBulkMetadata(item, changes, item.revision, actor.actorId),
        }))
      for (const entry of prepared) {
        await repository.save(entry.next, entry.previous.revision)
      }
      notify(translate(locale, 'preparedCountRecordsUpdated', { preparedCount: prepared.length }))
    } catch (caught) {
      reportError(caught)
      throw caught
    } finally {
      // Some records may have saved before a failure; reflect what committed.
      setItems(await repository.list().catch(() => items))
    }
  }

  async function retryProcessingJob(jobId: string) {
    if (!localLibrary) return
    try {
      const result = await localLibrary.retryProcessingJob(jobId, () => undefined)
      await acceptNativeImport(result)
      setProcessingJobs(await localLibrary.listProcessingJobs())
      notify(translate(locale, 'processingRetryCompleted'))
    } catch (caught) {
      setProcessingJobs(await localLibrary.listProcessingJobs().catch(() => processingJobs))
      reportError(caught)
    }
  }

  async function renderEditRecipe(
    item: Item,
    recipeId: StableId,
    onProgress: (progress: EditRenderProgress) => void,
  ): Promise<Item> {
    if (!localLibrary) throw new Error('Audio rendering is unavailable in this runtime.')
    const result = await localLibrary.renderEditRecipe(item, recipeId, onProgress)
    const nextItems = repository.reload
      ? await repository.reload()
      : (await repository.save(await deserializeItemSidecar(result.itemSidecar), item.revision),
        await repository.list())
    setItems(nextItems)
    const rendered = nextItems.find((candidate) => candidate.id === item.id)
    if (!rendered) throw new Error('The rendered Item could not be reloaded.')
    notify(translate(locale, 'derivativeRenderedAndValidated'))
    return rendered
  }

  async function archiveItem(id: StableId): Promise<void> {
    try {
      await repository.remove(id)
      const nextItems = await repository.list()
      setItems(nextItems)
      setEditorDirty(false)
      if (openItemId === id) setOpenItemId(undefined)
      if (selectedId === id) setSelectedId(nextItems[0]?.id)
      notify(
        translate(
          locale,
          localLibrary?.mode === 'native' ? 'itemArchivedInLibrary' : 'itemDeletedFromBrowser',
        ),
      )
    } catch (caught) {
      reportError(caught)
      throw caught
    }
  }

  /**
   * `capture` carries what the recorder knows and native ingest cannot read from the file: the
   * start time, microphone label, level statistics and SPL offset of a take.
   */
  async function attachNativeAudioToItem(
    target: Item,
    file: File,
    capture?: CaptureDetails,
  ): Promise<Item> {
    if (!localLibrary?.saveRecording) {
      throw new Error('Native audio preservation is unavailable in this runtime.')
    }
    const candidate = await localLibrary.saveRecording(file, file.name)
    const result = await localLibrary.importAudio(
      {
        sourcePath: candidate.path,
        workspaceId: target.workspaceId,
        projectId: target.projectId,
        ...(target.activityId ? { activityId: target.activityId } : {}),
        ownerUserId: target.ownerUserId,
        createdByUserId: localContributor.id,
        recordistActorId: localContributor.actorId,
        title: target.title,
        language: target.language,
        visibility: target.visibility,
        rights: target.rights,
      },
      () => undefined,
    )
    const ingested = await deserializeItemSidecar(result.itemSidecar)
    const preservedAsset = ingested.audioAssets[0]
    if (!preservedAsset) throw new Error('Preserved Audio Asset was missing after ingest.')
    const attachedAsset = { ...preservedAsset, itemId: target.id }
    let next = attachAudioAsset(target, attachedAsset)
    const ingestedCapture = ingested.captureEvents[0]
    const now = new Date().toISOString()
    const captureLocation = next.locations.find((loc) => loc.role === 'capture')
    const baseCapture = ingestedCapture ?? {
      id: createStableId(),
      recordistIdentityIds: [localContributor.actorId],
      equipment: {},
      customFields: {},
      createdAt: now,
      updatedAt: now,
      revision: 1,
    }
    next = addCaptureEvent(next, {
      ...withCaptureDetails(baseCapture, capture),
      itemId: target.id,
      assetId: attachedAsset.id,
      ...(captureLocation && !ingestedCapture?.locationId
        ? { locationId: captureLocation.id }
        : {}),
    })
    if (ingested.customFields['cesta:derivatives'] && !next.customFields['cesta:derivatives']) {
      next = updateItem(
        next,
        {
          customFields: {
            ...next.customFields,
            'cesta:derivatives': ingested.customFields['cesta:derivatives'],
          },
        },
        next.revision,
        new Date(),
        localContributor.actorId,
      )
    }
    const saved = await saveItem(next, target.revision)
    // Archive the temporary ingest shell so the preserved original lives only on target.
    await repository.remove(result.itemId).catch(() => undefined)
    setItems(await repository.list())
    setProcessingJobs((await localLibrary.listProcessingJobs().catch(() => [])) ?? [])
    return saved
  }

  async function attachNativeFileToItem(target: Item, file: File): Promise<MediaAttachment> {
    if (!localLibrary?.saveAttachment) {
      throw new Error('Native attachment preservation is unavailable in this runtime.')
    }
    if (file.size > DESKTOP_ATTACHMENT_MAX_BYTES) {
      throw new Error(translate(locale, 'attachmentTooLarge'))
    }
    const saved = await localLibrary.saveAttachment(file, file.name)
    return {
      id: createStableId(),
      itemId: target.id,
      kind: detectAttachmentKind(file),
      originalFilename: saved.originalFilename,
      storageUri: saved.storageUri,
      mimeType: file.type || 'application/octet-stream',
      fileSizeBytes: saved.fileSizeBytes,
      sha256: saved.sha256,
      order: (target.attachments ?? []).length,
      visibility: target.visibility,
      createdAt: new Date().toISOString(),
    }
  }

  function buildQueueTrack(candidate: Item): QueueTrack | null {
    const asset = primaryAudioAsset(candidate)
    if (!asset) return null
    const resolver = mediaResolver
    const audioUrl = resolver?.(candidate, asset)?.audioUrl
    if (!audioUrl) return null
    return {
      itemId: candidate.id,
      assetId: asset.id,
      title: candidate.title,
      subtitle: projectName(projects, candidate.projectId, locale),
      audioUrl,
      durationMs: asset.durationMs,
      hasLocation: candidate.locations.some((loc) => Boolean(loc.geometry || loc.publicGeometry)),
    }
  }

  function playItemInMiniPlayer(target: Item, candidateItems: Item[] = items): void {
    const track = buildQueueTrack(target)
    if (!track) {
      notify(translate(locale, 'mediaUnavailable'))
      return
    }
    const queue = candidateItems
      .map((candidate) => buildQueueTrack(candidate))
      .filter((entry): entry is QueueTrack => entry !== null)
    playbackStore.playTrack(track, queue.length > 0 ? queue : [track])
  }

  return {
    saveItem,
    exportItem,
    importSidecar,
    acceptNativeImport,
    acceptNativeImportBatch,
    submitItem,
    bulkUpdateItems,
    retryProcessingJob,
    renderEditRecipe,
    archiveItem,
    attachNativeAudioToItem,
    attachNativeFileToItem,
    buildQueueTrack,
    playItemInMiniPlayer,
  }
}

export type ItemActions = ReturnType<typeof useItemActions>
