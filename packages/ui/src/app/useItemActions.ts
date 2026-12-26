import { mergeItems } from './mergeItems.js'
import {
  DESKTOP_ATTACHMENT_MAX_BYTES,
  detectAttachmentKind,
  isBrowserMediaUri,
  readBrowserMediaBlob,
  type EditRenderProgress,
  type IngestResult,
} from '@cesta/client'
import {
  applyActivityInheritance,
  addCaptureEvent,
  attachAudioAsset,
  createStableId,
  transitionItemWithTemplate,
  type Activity,
  type Item,
  type MediaAttachment,
  type StableId,
} from '@cesta/domain'
import { deserializeItemSidecar, serializeItemSidecar, stringifyItemSidecar } from '@cesta/export'
import { translate } from '@cesta/i18n'
import { commitBatch, type BatchRow } from '../features/inbox/batch.js'
import { primaryAudioAsset, projectName } from '../utils.js'
import { playbackStore, type QueueTrack } from '../playback/playbackStore.js'
import { withCaptureDetails, type CaptureDetails } from '../features/recorder/takeCapture.js'
import { triggerDownload } from '../cestaAppHelpers.js'
import { attributionForExport } from '../features/attribution/store.js'
import { importSidecarFile } from '../features/workstation/sidecarImport.js'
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
      setItems((current) => mergeItems(current, [saved]))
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
      const filename = `private-${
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
      const imported = await importSidecarFile(value, context)
      setItems((current) => mergeItems(current, [imported]))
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
      const changed: Item[] = []
      const byId = new Map(reloaded?.map((item) => [item.id, item]))
      for (const result of results) {
        let imported: Item | null = null
        if (reloaded) {
          imported = byId.get(result.itemId) ?? null
        } else {
          imported = await repository.importSidecar(result.itemSidecar)
        }
        if (activity && imported) {
          const inherited = applyActivityInheritance(imported, activity, imported.revision)
          imported = await repository.save(inherited, imported.revision)
        }
        if (imported) changed.push(imported)
      }
      setItems((current) => mergeItems(reloaded ?? current, changed))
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

  async function bulkUpdateItems(rows: BatchRow[]) {
    const result = await commitBatch(repository, rows)
    // Conflicts and ambiguous failures still require a fresh snapshot.
    if (result.some((row) => row.status === 'failed' || row.status === 'skipped')) {
      await repository.list().then(setItems).catch(reportError)
    } else {
      const saved = result.flatMap((row) => (row.status === 'saved' && row.next ? [row.next] : []))
      setItems((current) => mergeItems(current, saved))
    }
    notify(
      translate(locale, 'preparedCountRecordsUpdated', {
        preparedCount: result.filter((row) => row.status === 'saved').length,
      }),
    )
    return result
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

  async function archiveItem(id: StableId, expectedRevision: number): Promise<void> {
    try {
      await repository.remove(id, expectedRevision)
      setItems((current) => current.filter((item) => item.id !== id))
      setEditorDirty(false)
      if (openItemId === id) setOpenItemId(undefined)
      if (selectedId === id) setSelectedId(items.find((item) => item.id !== id)?.id)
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
    prepareNew?: (item: Item) => Item,
  ): Promise<Item> {
    if (!localLibrary?.saveRecording) {
      throw new Error('Native audio preservation is unavailable in this runtime.')
    }
    const candidate = await localLibrary.saveRecording(file, file.name)
    if (!candidate.sha256 || !candidate.libraryId)
      throw new Error('Update the desktop app to preserve this recording.')
    const now = new Date().toISOString()
    const assetId = createStableId()
    // Reserve the IDs before staging the job. Rust replaces the staged reference with
    // its verified content-addressed object and commits the entire revision once.
    let next = attachAudioAsset(target, {
      id: assetId,
      itemId: target.id,
      role: 'original',
      originalFilename: file.name,
      storageUri: 'staging/' + assetId,
      mimeType: file.type || 'application/octet-stream',
      fileSizeBytes: candidate.sizeBytes,
      sha256: candidate.sha256,
      embeddedMetadata: {},
      rawExtraction: {},
      ingestStatus: 'metadata_only',
      createdAt: now,
    })
    const location = target.locations.find((loc) => loc.role === 'capture')
    next = addCaptureEvent(
      next,
      withCaptureDetails(
        {
          id: createStableId(),
          itemId: target.id,
          assetId,
          recordistIdentityIds: [localContributor.actorId],
          equipment: {},
          ...(location ? { locationId: location.id } : {}),
          customFields: {},
          createdAt: now,
          updatedAt: now,
          revision: 1,
        },
        capture,
      ),
    )
    if (prepareNew) next = prepareNew(next)
    const result = await localLibrary.importAudio(
      {
        sourcePath: candidate.path,
        target: {
          assetId,
          libraryId: candidate.libraryId,
          sidecar: serializeItemSidecar(next),
          ...(!prepareNew ? { expectedRevision: target.revision } : {}),
        },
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
    if (result.itemId !== target.id || result.assetId !== assetId || ingested.id !== target.id)
      throw new Error('Unexpected native ingest result.')
    setItems(repository.reload ? await repository.reload() : await repository.list())
    setProcessingJobs(await localLibrary.listProcessingJobs().catch(() => []))
    return ingested
  }

  async function attachNativeFileToItem(
    target: Pick<Item, 'id' | 'visibility' | 'attachments'>,
    file: File,
  ): Promise<MediaAttachment> {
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
    const resolveSource = async () => {
      if (isBrowserMediaUri(asset.storageUri, asset.id)) {
        const blob = await readBrowserMediaBlob(asset.id)
        if (blob) return blob
      }
      return mediaResolver?.(candidate, asset)?.audioUrl
    }
    return {
      itemId: candidate.id,
      assetId: asset.id,
      title: candidate.title,
      subtitle: projectName(projects, candidate.projectId, locale),
      resolveSource,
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
