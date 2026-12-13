import appPackage from '../package.json' with { type: 'json' }
import { demoMediaSources } from '@cesta/testing'
import { Channel, convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import {
  derivativeUris,
  isLibraryDerivativeOf,
  libraryAttachmentUri,
  libraryAudioUri,
  resolveBrowserAttachmentUrl,
  resolveBrowserMediaSources,
  type ImportCandidate,
  type IngestProgress,
  type IngestRequest,
  type IngestResult,
  type EditRenderProgress,
  type EditRenderResult,
  type LibraryStatus,
  type LocalProcessingJob,
  type LocalLibraryController,
  type MediaSources,
  type NativeStorageBridge,
  type LocalArchiveState,
  type LocalArchiveStateRepository,
  type RevisionedLocalArchiveState,
  type SavedAttachmentResult,
  type SavedBundleObjectResult,
  type StoredMediaTarget,
  uploadInChunks,
} from '@cesta/client'
import {
  assertValidItem,
  addCaptureEvent,
  attachAudioAsset,
  createItemDraft,
  createStableId,
  updateItem,
  type AudioAsset,
  type CaptureEvent,
  type EditRecipe,
  type Item,
  type MediaAttachment,
  type SpatialItemQuery,
} from '@cesta/domain'
import { serializeItemSidecar, serializeRightsRecord } from '@cesta/export'

interface NativeCommandError {
  code?: string
  message?: string
}

function commandError(value: unknown): Error {
  if (value && typeof value === 'object') {
    const error = value as NativeCommandError
    if (error.message) return new Error(error.message)
  }
  return value instanceof Error ? value : new Error(String(value))
}

async function nativeInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args)
  } catch (caught) {
    throw commandError(caught)
  }
}

export class TauriStorageBridge implements NativeStorageBridge {
  getActiveLibrary(): Promise<LibraryStatus | null> {
    return nativeInvoke('get_active_library')
  }

  readLocalState(expectedLibraryId?: string | null): Promise<RevisionedLocalArchiveState | null> {
    return nativeInvoke('read_local_state', expectedLibraryId ? { expectedLibraryId } : undefined)
  }

  saveLocalState(
    value: LocalArchiveState,
    expectedRevision: number,
    expectedLibraryId: string,
  ): Promise<RevisionedLocalArchiveState> {
    return nativeInvoke('save_local_state', {
      value: { value },
      expectedRevision,
      expectedLibraryId,
    })
  }

  commitProjectBundle(
    items: Item[],
    value: LocalArchiveState,
    expectedRevision: number,
    expectedLibraryId: string,
  ): Promise<RevisionedLocalArchiveState> {
    for (const item of items) assertValidItem(item)
    return nativeInvoke('commit_project_bundle', {
      sidecars: items.map((item) => serializeItemSidecar(item)),
      value: { value },
      expectedRevision,
      expectedLibraryId,
    })
  }

  listItemSidecars(expectedLibraryId?: string): Promise<unknown[]> {
    return nativeInvoke('list_item_sidecars', { expectedLibraryId })
  }

  saveItemSidecar(
    value: unknown,
    expectedRevision?: number,
    expectedLibraryId?: string,
  ): Promise<unknown> {
    return nativeInvoke('save_item_sidecar', {
      sidecar: value,
      expectedLibraryId,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    })
  }

  querySpatialItemSidecars(
    query: SpatialItemQuery,
    expectedLibraryId?: string,
  ): Promise<unknown[]> {
    return nativeInvoke('query_spatial_item_sidecars', { query, expectedLibraryId })
  }
}

export class TauriLocalArchiveStateRepository implements LocalArchiveStateRepository {
  private currentScope: string | null = null
  constructor(private readonly bridge: TauriStorageBridge) {}

  async scopeId(): Promise<string | null> {
    this.currentScope = (await this.bridge.getActiveLibrary())?.manifest.libraryId ?? null
    return this.currentScope
  }

  load(expectedScope?: string | null): Promise<RevisionedLocalArchiveState | null> {
    return this.bridge.readLocalState(expectedScope)
  }

  save(
    value: LocalArchiveState,
    expectedRevision: number,
    expectedScope?: string | null,
  ): Promise<RevisionedLocalArchiveState> {
    const scope = expectedScope ?? this.currentScope
    if (!scope) return Promise.reject(new Error('Choose a Library before saving local state.'))
    return this.bridge.saveLocalState(value, expectedRevision, scope)
  }
  commitBundle(
    items: Item[],
    value: LocalArchiveState,
    expectedRevision: number,
    expectedScope?: string | null,
  ): Promise<RevisionedLocalArchiveState> {
    const scope = expectedScope ?? this.currentScope
    if (!scope) return Promise.reject(new Error('Choose a Library before importing a Project.'))
    return this.bridge.commitProjectBundle(items, value, expectedRevision, scope)
  }
}

export class TauriLocalLibraryController implements LocalLibraryController {
  readonly mode = 'native'
  private activeLibraryPath?: string

  constructor(private readonly bridge: TauriStorageBridge) {
    // Warm the active-library path cache; resolveMediaSources is synchronous
    // and would otherwise return empty sources until the first status call.
    void this.getStatus().catch(() => undefined)
  }

  async getStatus(): Promise<LibraryStatus | null> {
    const status = await this.bridge.getActiveLibrary()
    this.activeLibraryPath = status?.path
    return status
  }

  async chooseLibraryFolder(): Promise<LibraryStatus | null> {
    const selection = await open({
      directory: true,
      multiple: false,
      title: 'Choose or create a Cesta Library folder',
    })
    if (typeof selection !== 'string') return null
    const status = await nativeInvoke<LibraryStatus>('initialize_library', { path: selection })
    this.activeLibraryPath = status.path
    return status
  }

  async chooseAudioFile(): Promise<ImportCandidate | null> {
    const selection = await open({
      multiple: false,
      title: 'Choose an audio original',
      filters: [
        {
          name: 'Audio',
          extensions: [
            'wav',
            'bwf',
            'rf64',
            'aif',
            'aiff',
            'flac',
            'mp3',
            'm4a',
            'aac',
            'ogg',
            'opus',
          ],
        },
      ],
    })
    if (typeof selection !== 'string') return null
    return nativeInvoke('get_import_candidate', { path: selection })
  }

  async chooseAudioFolder(): Promise<ImportCandidate[] | null> {
    const selection = await open({
      directory: true,
      multiple: false,
      recursive: true,
      title: 'Choose a recorder folder',
    })
    if (typeof selection !== 'string') return null
    return nativeInvoke('list_import_candidates', { path: selection })
  }

  listProcessingJobs(): Promise<LocalProcessingJob[]> {
    return nativeInvoke('list_ingest_jobs')
  }

  async saveRecording(data: Blob, filename: string): Promise<ImportCandidate> {
    return nativeUpload<ImportCandidate>(data, { kind: 'recording', filename })
  }

  inventoryObjects(expectedLibraryId: string) {
    return nativeInvoke<{ storageUri: string; sha256: string; sizeBytes: number }[]>(
      'inventory_objects',
      { expectedLibraryId },
    )
  }

  async saveAttachment(data: Blob, filename: string): Promise<SavedAttachmentResult> {
    return nativeUpload<SavedAttachmentResult>(data, { kind: 'attachment', filename })
  }

  async saveBundleObject(
    data: Blob,
    extension: string,
    sha256: string,
  ): Promise<SavedBundleObjectResult> {
    return nativeUpload<SavedBundleObjectResult>(data, { kind: 'bundleObject', extension, sha256 })
  }

  async importAudio(
    request: IngestRequest,
    onProgress: (progress: IngestProgress) => void,
  ): Promise<IngestResult> {
    const channel = new Channel<IngestProgress>()
    channel.onmessage = onProgress
    return nativeInvoke('import_audio', {
      request: { ...request, rights: serializeRightsRecord(request.rights) },
      onProgress: channel,
    })
  }

  async retryProcessingJob(
    jobId: string,
    onProgress: (progress: IngestProgress) => void,
  ): Promise<IngestResult> {
    const channel = new Channel<IngestProgress>()
    channel.onmessage = onProgress
    return nativeInvoke('retry_ingest_job', { jobId, onProgress: channel })
  }

  async renderEditRecipe(
    item: Item,
    recipeId: EditRecipe['id'],
    onProgress: (progress: EditRenderProgress) => void,
  ): Promise<EditRenderResult> {
    const channel = new Channel<EditRenderProgress>()
    channel.onmessage = onProgress
    return nativeInvoke('render_edit_recipe', {
      itemSidecar: serializeItemSidecar(item),
      recipeId,
      expectedRevision: item.revision,
      onProgress: channel,
    })
  }

  resolveMediaSources(item: Item, asset: AudioAsset): MediaSources {
    if (asset.itemId !== item.id) return {}
    const browserSession = resolveBrowserMediaSources(item, asset)
    if (browserSession.audioUrl) return browserSession
    const root = this.activeLibraryPath
    if (!root) return {}
    const originals = item.audioAssets.filter((entry) => entry.role === 'original')
    const soleOriginal = asset.role === 'original' && originals.length === 1
    const perAssetUris = derivativeUris(item, asset.id)
    const legacyUris = soleOriginal ? derivativeUris(item) : {}
    // Derivatives are shown only from this Asset's own derivatives folder.
    const derivative = (key: string): string | undefined => {
      const uri = perAssetUris[key] ?? legacyUris[key]
      return uri && isLibraryDerivativeOf(uri, asset.id)
        ? convertFileSrc(resolveLibraryPath(root, uri))
        : undefined
    }
    const playable = asset.ingestStatus === 'ready' ? libraryAudioUri(item, asset) : undefined
    const preview = derivative('preview')
    const waveformUrl = derivative('waveform_image')
    const spectrogramUrl = derivative('spectrogram')
    const peaksUrl = derivative('waveform_peaks')
    return {
      ...(preview
        ? { audioUrl: preview }
        : playable
          ? { audioUrl: convertFileSrc(resolveLibraryPath(root, playable)) }
          : {}),
      ...(waveformUrl ? { waveformUrl } : {}),
      ...(spectrogramUrl ? { spectrogramUrl } : {}),
      ...(peaksUrl ? { peaksUrl } : {}),
    }
  }

  async readStoredMedia(item: Item, target: StoredMediaTarget): Promise<Blob | null> {
    const root = this.activeLibraryPath ?? (await this.getStatus())?.path
    const uri =
      target.kind === 'asset'
        ? libraryAudioUri(item, target.asset)
        : libraryAttachmentUri(item, target.attachment)
    if (!root || !uri) return null
    // Read through the scoped asset protocol: the same files, and the same per-record identity
    // check, as playback and the attachment gallery.
    const response = await fetch(convertFileSrc(resolveLibraryPath(root, uri)))
    return response.ok ? response.blob() : null
  }

  resolveAttachmentUrl(item: Pick<Item, 'id'>, attachment: MediaAttachment): string | undefined {
    if (attachment.itemId !== item.id) return undefined
    const browserUrl = resolveBrowserAttachmentUrl(attachment)
    if (browserUrl) return browserUrl
    const root = this.activeLibraryPath
    const uri = libraryAttachmentUri(item, attachment)
    if (!root || !uri) return undefined
    return convertFileSrc(resolveLibraryPath(root, uri))
  }
}

type UploadPurpose =
  | { kind: 'recording'; filename: string }
  | { kind: 'attachment'; filename: string }
  | { kind: 'bundleObject'; extension: string; sha256: string }

/** Streams a Blob into the active Library in chunks; the filename travels as JSON, unchanged. */
function nativeUpload<Result>(data: Blob, purpose: UploadPurpose): Promise<Result> {
  return uploadInChunks<Result>(data, {
    begin: (sizeBytes) => nativeInvoke<string>('begin_upload', { request: { purpose, sizeBytes } }),
    append: async (uploadId, chunk) => {
      try {
        return await invoke<number>('append_upload', chunk, {
          headers: { 'x-cesta-upload-id': uploadId },
        })
      } catch (caught) {
        throw commandError(caught)
      }
    },
    finish: (uploadId) => nativeInvoke<Result>('finish_upload', { uploadId }),
    abort: (uploadId) => nativeInvoke('abort_upload', { uploadId }),
  })
}

function resolveLibraryPath(root: string, relative: string): string {
  const separator = root.includes('\\') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${separator}${relative.replace(/[\\/]/g, separator)}`
}

const PREVIEW_LIBRARY: LibraryStatus = {
  path: 'Cesta Library',
  manifest: {
    formatVersion: '0.1.0',
    libraryId: 'urn:uuid:0198-0000-7000-8000-000000000001',
    createdAt: '2026-08-09T14:14:31.000Z',
    updatedAt: '2026-08-09T14:14:31.000Z',
  },
  itemCount: 4,
  pendingJobCount: 0,
}

const BWF_SHA256 = '27fff65434a63921a22c0a9b1b1b6782d518d9e560aace979eb73a42e971a11a'

export class BrowserPreviewLocalLibraryController implements LocalLibraryController {
  readonly mode = 'preview'

  async getStatus(): Promise<LibraryStatus> {
    return PREVIEW_LIBRARY
  }

  async chooseLibraryFolder(): Promise<LibraryStatus> {
    return PREVIEW_LIBRARY
  }

  async chooseAudioFile(): Promise<ImportCandidate> {
    return {
      path: '/demo/ANTIOQUIA_001_BWF.wav',
      name: 'ANTIOQUIA_001_BWF.wav',
      sizeBytes: 1_728_766,
    }
  }

  async chooseAudioFolder(): Promise<ImportCandidate[]> {
    return [
      {
        path: '/demo/RECORDER_A/ANTIOQUIA_001_BWF.wav',
        name: 'ANTIOQUIA_001_BWF.wav',
        sizeBytes: 1_728_766,
      },
      {
        path: '/demo/RECORDER_A/ANTIOQUIA_002_BWF.wav',
        name: 'ANTIOQUIA_002_BWF.wav',
        sizeBytes: 2_118_404,
      },
      {
        path: '/demo/RECORDER_A/ANTIOQUIA_003_BWF.wav',
        name: 'ANTIOQUIA_003_BWF.wav',
        sizeBytes: 1_904_122,
      },
    ]
  }

  async listProcessingJobs(): Promise<LocalProcessingJob[]> {
    return []
  }

  async saveRecording(data: Blob, filename: string): Promise<ImportCandidate> {
    return {
      path: `/demo/recordings/${filename}`,
      name: filename,
      sizeBytes: data.size,
    }
  }

  async importAudio(
    request: IngestRequest,
    onProgress: (progress: IngestProgress) => void,
  ): Promise<IngestResult> {
    const jobId = createStableId()
    const stages: Array<[IngestProgress['stage'], number, string, string[]]> = [
      ['selected', 2, 'Audio selected for local import.', []],
      ['copying', 18, 'Copying the original without modification.', []],
      ['hashing', 31, 'Verifying SHA-256 for source and preserved copy.', []],
      ['inspecting', 45, 'Inspecting technical and embedded metadata.', []],
      [
        'metadata_ready',
        56,
        'Technical metadata and raw reports are ready.',
        [
          'MediaInfo is unavailable in this browser preview; ffprobe metadata is represented by the fixture.',
        ],
      ],
      ['generating_preview', 68, 'Generating the streamable listening preview.', []],
      ['generating_visuals', 82, 'Generating waveform peaks and spectrogram.', []],
      ['ready', 100, 'Original, metadata, sidecar, preview, and visuals are ready.', []],
    ]
    const warnings = stages.flatMap((stage) => stage[3])
    for (const [index, stage] of stages.entries()) {
      await new Promise((resolve) => window.setTimeout(resolve, 70))
      onProgress({
        jobId,
        stage: stage[0],
        completedSteps: index + 1,
        totalSteps: 8,
        percent: stage[1],
        message: stage[2],
        warnings: stage[3],
      })
    }

    const now = new Date().toISOString()
    let item = createItemDraft(
      {
        workspaceId: request.workspaceId,
        projectId: request.projectId,
        ...(request.activityId ? { activityId: request.activityId } : {}),
        ownerUserId: request.ownerUserId,
        createdByUserId: request.createdByUserId,
        createdByActorId: request.recordistActorId,
        title: request.title?.trim() || 'ANTIOQUIA 001 BWF',
        visibility: request.visibility,
        language: request.language,
        rights: request.rights,
      },
      new Date(now),
    )
    const asset: AudioAsset = {
      id: createStableId(),
      itemId: item.id,
      role: 'original',
      originalFilename: 'ANTIOQUIA_001_BWF.wav',
      storageUri: `objects/sha256/27/ff/${BWF_SHA256}.wav`,
      mimeType: 'audio/wav',
      container: 'wav',
      codec: 'pcm_s24le',
      fileSizeBytes: 1_728_766,
      sha256: BWF_SHA256,
      durationMs: 6_000,
      sampleRateHz: 48_000,
      bitDepth: 24,
      channels: 2,
      channelLayout: 'stereo',
      embeddedCreatedAt: {
        local: '2026-08-09T09:14:31',
        source: 'embedded_bwf',
        confirmed: false,
        raw: '2026-08-09 09:14:31',
      },
      embeddedMetadata: {
        description: 'Synthetic Cesta BWF ingestion fixture',
        originator: 'Sonic Field Labs',
        originator_reference: 'CESTA-BWF-0001',
      },
      rawExtraction: {
        ffprobe: { tool: 'ffprobe', status: 'complete', version: 'fixture' },
        mediainfo: {
          tool: 'mediainfo',
          status: 'unavailable',
          errorCode: 'tool_unavailable',
          message: 'MediaInfo is not available in the browser preview.',
        },
        warnings,
      },
      extractorName: 'ffprobe',
      extractorVersion: 'fixture',
      ingestStatus: 'ready',
      createdAt: now,
    }
    item = attachAudioAsset(item, asset, new Date(now))
    const capture: CaptureEvent = {
      id: createStableId(),
      itemId: item.id,
      assetId: asset.id,
      startedAt: asset.embeddedCreatedAt,
      recordistIdentityIds: [request.recordistActorId],
      equipment: {},
      customFields: {},
      createdAt: now,
      updatedAt: now,
      revision: 1,
    }
    item = addCaptureEvent(item, capture, new Date(now))
    item = updateItem(
      item,
      {
        customFields: {
          'cesta:derivatives': {
            preview: '/demo/ANTIOQUIA_001_BWF.wav',
            waveform_image: '/demo/water-channel-waveform.png',
            spectrogram: '/demo/water-channel-spectrogram.png',
          },
          'cesta:ingest_warnings': warnings,
        },
      },
      item.revision,
      new Date(now),
      request.recordistActorId,
    )
    const itemSidecar = serializeItemSidecar(item)
    return {
      itemId: item.id,
      assetId: asset.id,
      itemSidecar,
      sidecarPath: `Cesta Library/sidecars/items/${item.id.slice(9)}.json`,
      originalPath: `Cesta Library/${asset.storageUri}`,
      originalSha256: BWF_SHA256,
      artifacts: [
        ['preview', '/demo/ANTIOQUIA_001_BWF.wav', 'audio/wav'],
        ['waveform_image', '/demo/water-channel-waveform.png', 'image/png'],
        ['spectrogram', '/demo/water-channel-spectrogram.png', 'image/png'],
      ].map(([kind, relativeUri, mimeType]) => ({
        id: createStableId(),
        kind: kind!,
        relativeUri: relativeUri!,
        absolutePath: relativeUri!,
        mimeType: mimeType!,
        sha256: BWF_SHA256,
        fileSizeBytes: 0,
        toolName: 'browser-design-preview',
        toolVersion: appPackage.version,
      })),
      job: { id: jobId, state: 'succeeded', stage: 'ready', progressPercent: 100 },
      warnings,
    }
  }

  async retryProcessingJob(
    jobId: string,
    onProgress: (progress: IngestProgress) => void,
  ): Promise<IngestResult> {
    void onProgress
    throw new Error(`Preview processing job ${jobId} is not available for retry.`)
  }

  async renderEditRecipe(
    item: Item,
    recipeId: EditRecipe['id'],
    onProgress: (progress: EditRenderProgress) => void,
  ): Promise<EditRenderResult> {
    const recipe = item.editRecipes?.find((candidate) => candidate.id === recipeId)
    const source = item.audioAssets.find((candidate) => candidate.id === recipe?.sourceAssetId)
    if (!recipe || !source) throw new Error('The selected Edit Recipe or source Asset is missing.')
    for (const [stage, percent, message] of [
      ['queued', 4, 'Render queued without modifying the original.'],
      ['verifying_source', 18, 'Verifying the original checksum.'],
      ['analyzing', 38, 'Preparing the recipe and normalization pass.'],
      ['rendering', 72, 'Rendering a new derivative.'],
      ['validating', 91, 'Hashing and validating the rendered output.'],
      ['ready', 100, 'Edited derivative is ready.'],
    ] as const) {
      await new Promise((resolve) => window.setTimeout(resolve, 60))
      onProgress({ recipeId, stage, percent, message })
    }
    const assetId = createStableId()
    const bytes = new TextEncoder().encode(JSON.stringify(recipe))
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    const outputSha256 = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
    const trim = recipe.operations.find(
      (operation): operation is Extract<EditRecipe['operations'][number], { type: 'trim' }> =>
        operation.type === 'trim',
    )
    const extension = recipe.output.container
    const derivative: AudioAsset = {
      id: assetId,
      itemId: item.id,
      role: 'edited_derivative',
      sourceAssetId: source.id,
      editRecipeId: recipe.id,
      originalFilename: `${recipe.name.toLocaleLowerCase().replace(/[^a-z0-9]+/gu, '-') || 'edit'}-v${recipe.version}.${extension}`,
      storageUri: `/demo/ANTIOQUIA_001_BWF.wav`,
      mimeType: extension === 'wav' ? 'audio/wav' : `audio/${extension}`,
      container: extension,
      codec: recipe.output.codec,
      fileSizeBytes: source.fileSizeBytes,
      sha256: outputSha256,
      durationMs: trim ? trim.endMs - trim.startMs : source.durationMs,
      sampleRateHz: source.sampleRateHz,
      bitDepth: source.bitDepth,
      channels:
        recipe.output.channelPolicy === 'mono'
          ? 1
          : recipe.output.channelPolicy === 'stereo'
            ? 2
            : source.channels,
      embeddedMetadata: {},
      rawExtraction: {
        renderer: 'browser-design-preview',
        recipeId: recipe.id,
        sourceSha256: source.sha256,
      },
      extractorName: 'browser-design-preview',
      extractorVersion: appPackage.version,
      ingestStatus: 'ready',
      createdAt: new Date().toISOString(),
    }
    const rendered = attachAudioAsset(item, derivative)
    return {
      itemId: item.id,
      recipeId,
      sourceAssetId: source.id,
      assetId,
      itemSidecar: serializeItemSidecar(rendered),
      outputPath: derivative.storageUri,
      sourceSha256: source.sha256,
      outputSha256,
      toolVersions: { renderer: `browser-design-preview-${appPackage.version}` },
    }
  }

  resolveMediaSources(item: Item, asset: AudioAsset): MediaSources {
    if (asset.itemId !== item.id) return {}
    const session = resolveBrowserMediaSources(item, asset)
    if (session.audioUrl) return session
    if (asset.storageUri.startsWith('fixture://')) return demoMediaSources(item, asset)
    const uris = derivativeUris(item)
    const soleOriginal =
      asset.role === 'original' &&
      item.audioAssets.filter((entry) => entry.role === 'original').length === 1
    return {
      ...(soleOriginal && uris.preview
        ? { audioUrl: uris.preview }
        : asset.ingestStatus === 'ready'
          ? { audioUrl: asset.storageUri }
          : {}),
      ...(soleOriginal && uris.waveform_image ? { waveformUrl: uris.waveform_image } : {}),
      ...(soleOriginal && uris.spectrogram ? { spectrogramUrl: uris.spectrogram } : {}),
    }
  }
}

export function hasNativeRuntime(): boolean {
  return isTauri()
}
