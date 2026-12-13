import type {
  AudioAsset,
  EditRecipe,
  Item,
  Locale,
  MediaAttachment,
  RightsRecord,
  StableId,
} from '@cesta/domain'
import type { LibraryStatus } from './repository.js'

export type IngestStage =
  | 'selected'
  | 'copying'
  | 'hashing'
  | 'inspecting'
  | 'metadata_ready'
  | 'generating_preview'
  | 'generating_visuals'
  | 'ready'
  | 'failed'

export interface ImportCandidate {
  sha256?: string
  libraryId?: string
  path: string
  name: string
  sizeBytes: number
}

export interface IngestProgress {
  jobId: string
  stage: IngestStage
  completedSteps: number
  totalSteps: number
  percent: number
  message: string
  warnings: string[]
}

export interface IngestRequest {
  target?: { libraryId: string; assetId: StableId; sidecar: unknown; expectedRevision?: number }
  sourcePath: string
  workspaceId: StableId
  projectId: StableId
  activityId?: StableId
  ownerUserId: StableId
  createdByUserId: StableId
  /** The recordist's actor id (never a user id); also the actor of the import's changes. */
  recordistActorId: StableId
  title?: string
  language: Locale
  visibility: Item['visibility']
  rights: RightsRecord
}

export interface ArtifactRecord {
  id: string
  kind: string
  relativeUri: string
  absolutePath: string
  mimeType: string
  sha256: string
  fileSizeBytes: number
  toolName: string
  toolVersion: string
}

export interface IngestResult {
  itemId: StableId
  assetId: StableId
  itemSidecar: unknown
  sidecarPath: string
  originalPath: string
  originalSha256: string
  artifacts: ArtifactRecord[]
  job: {
    id: string
    state: string
    stage: IngestStage
    progressPercent: number
    errorCode?: string
    errorMessage?: string
  }
  warnings: string[]
}

export interface LocalProcessingJob {
  id: string
  state: string
  stage: IngestStage
  progressPercent: number
  attemptCount: number
  errorCode?: string
  errorMessage?: string
  warnings: string[]
  createdAt: string
  startedAt?: string
  completedAt?: string
  sourceName?: string
  retryOfJobId?: string
}

export interface BatchIngestProgress {
  candidate: ImportCandidate
  fileIndex: number
  fileCount: number
  progress: IngestProgress
  overallPercent: number
}

export interface BatchIngestFailure {
  candidate: ImportCandidate
  message: string
}

export interface BatchIngestResult {
  imported: IngestResult[]
  failures: BatchIngestFailure[]
}

export interface MediaSources {
  audioUrl?: string
  waveformUrl?: string
  spectrogramUrl?: string
  peaksUrl?: string
}

export interface EditRenderProgress {
  recipeId: StableId
  stage: 'queued' | 'verifying_source' | 'analyzing' | 'rendering' | 'validating' | 'ready'
  percent: number
  message: string
}

export interface EditRenderResult {
  itemId: StableId
  recipeId: StableId
  sourceAssetId: StableId
  assetId: StableId
  itemSidecar: unknown
  outputPath: string
  sourceSha256: string
  outputSha256: string
  toolVersions: Record<string, string>
}

export interface SavedAttachmentResult {
  storageUri: string
  sha256: string
  fileSizeBytes: number
  originalFilename: string
}

export type StoredMediaTarget =
  { kind: 'asset'; asset: AudioAsset } | { kind: 'attachment'; attachment: MediaAttachment }

export interface SavedBundleObjectResult {
  storageUri: string
  sha256: string
  fileSizeBytes: number
}

export interface LocalLibraryController {
  mode: 'native' | 'preview'
  getStatus(): Promise<LibraryStatus | null>
  chooseLibraryFolder(): Promise<LibraryStatus | null>
  chooseAudioFile(): Promise<ImportCandidate | null>
  chooseAudioFolder(): Promise<ImportCandidate[] | null>
  listProcessingJobs(): Promise<LocalProcessingJob[]>
  /**
   * Stages audio without a filesystem path (a microphone recording, or a picked File) so
   * `importAudio` can preserve it from a real path. Sent in chunks, not as one copy.
   */
  saveRecording?(data: Blob, filename: string): Promise<ImportCandidate>
  /**
   * Preserves a non-audio attachment (photo, sketch, document, or video) in the
   * Library's content-addressed object store. Sent in chunks, not as one copy.
   */
  saveAttachment?(data: Blob, filename: string): Promise<SavedAttachmentResult>
  /** Read-only inventory of content-addressed originals, including unlinked files. */
  inventoryObjects?(
    expectedLibraryId: string,
  ): Promise<{ storageUri: string; sha256: string; sizeBytes: number }[]>
  /**
   * Stores a file from a complete Project bundle in the content-addressed object store. The
   * Library refuses bytes whose SHA-256 differs from the checksum the bundle recorded.
   */
  saveBundleObject?(data: Blob, extension: string, sha256: string): Promise<SavedBundleObjectResult>
  /**
   * Reads the stored bytes of an Asset or attachment of `item` from the Library, for a complete
   * Project bundle; null when the Library does not hold that record's own file.
   */
  readStoredMedia?(item: Item, target: StoredMediaTarget): Promise<Blob | null>
  importAudio(
    request: IngestRequest,
    onProgress: (progress: IngestProgress) => void,
  ): Promise<IngestResult>
  retryProcessingJob(
    jobId: string,
    onProgress: (progress: IngestProgress) => void,
  ): Promise<IngestResult>
  renderEditRecipe(
    item: Item,
    recipeId: EditRecipe['id'],
    onProgress: (progress: EditRenderProgress) => void,
  ): Promise<EditRenderResult>
  resolveMediaSources(item: Item, asset: AudioAsset): MediaSources
  resolveAttachmentUrl?(item: Pick<Item, 'id'>, attachment: MediaAttachment): string | undefined
}

export async function importAudioBatch(
  controller: Pick<LocalLibraryController, 'importAudio'>,
  entries: Array<{ candidate: ImportCandidate; request: IngestRequest }>,
  onProgress: (progress: BatchIngestProgress) => void,
): Promise<BatchIngestResult> {
  const imported: IngestResult[] = []
  const failures: BatchIngestFailure[] = []
  for (const [index, entry] of entries.entries()) {
    try {
      imported.push(
        await controller.importAudio(entry.request, (progress) => {
          const fileProgress = Math.max(0, Math.min(100, progress.percent)) / 100
          onProgress({
            candidate: entry.candidate,
            fileIndex: index,
            fileCount: entries.length,
            progress,
            overallPercent: ((index + fileProgress) / entries.length) * 100,
          })
        }),
      )
    } catch (error) {
      failures.push({
        candidate: entry.candidate,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { imported, failures }
}

export function derivativeUris(item: Item, assetId?: StableId): Record<string, string> {
  const value = item.customFields['cesta:derivatives']
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  if (assetId) {
    const byAsset = (value as Record<string, unknown>).byAsset
    if (byAsset && typeof byAsset === 'object' && !Array.isArray(byAsset)) {
      const perAsset = (byAsset as Record<string, unknown>)[assetId]
      if (perAsset && typeof perAsset === 'object' && !Array.isArray(perAsset)) {
        return Object.fromEntries(
          Object.entries(perAsset).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      }
      return {}
    }
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  )
}
