# Repository interfaces

The shared UI depends on capability interfaces, not storage details.

```ts
interface ItemRepository {
  list(): Promise<Item[]>
  get(id: StableId): Promise<Item | null>
  search(query: ItemSearchQuery): Promise<ItemSearchResult>
  createDraft(input: CreateItemInput): Promise<Item>
  save(item: Item, expectedRevision: number): Promise<Item>
  remove(id: StableId): Promise<void>
  importSidecar(value: unknown): Promise<Item>
  reset(): Promise<Item[]>
  reload?(): Promise<Item[]>
}

interface LocalLibraryController {
  getStatus(): Promise<LibraryStatus | null>
  chooseLibraryFolder(): Promise<LibraryStatus | null>
  chooseAudioFile(): Promise<ImportCandidate | null>
  chooseAudioFolder(): Promise<ImportCandidate[] | null>
  listProcessingJobs(): Promise<LocalProcessingJob[]>
  importAudio(input: IngestRequest, onProgress: ProgressHandler): Promise<IngestResult>
  retryProcessingJob(jobId: string, onProgress: ProgressHandler): Promise<IngestResult>
  renderEditRecipe(
    itemId: StableId,
    recipeId: StableId,
    onProgress: EditProgressHandler,
  ): Promise<EditRenderResult>
  resolveMediaSources(item: Item, asset: AudioAsset): MediaSources
}

interface ExportService {
  exportItem(id: StableId, format: ExportFormat): Promise<ExportArtifact>
  exportProject(id: StableId, format: ExportFormat): Promise<ExportArtifact>
}

interface HostedStore {
  findSession(tokenHash: string, now: string): Promise<Principal | null>
  getMembership(userId: StableId, projectId: StableId): Promise<ProjectMembership | null>
  getItem(userId: StableId, itemId: StableId): Promise<StoredItemView | null>
  listItems(userId: StableId, filters: HostedItemFilters): Promise<HostedItemPage>
  getProjectTemplate(userId: StableId, projectId: StableId): Promise<ProjectTemplate | null>
  saveProjectTemplate(input: SaveProjectTemplateInput): Promise<ProjectTemplate>
  listActivities(userId: StableId, projectId: StableId): Promise<Activity[]>
  saveActivity(input: SaveActivityInput): Promise<Activity>
  insertItem(
    userId: StableId,
    item: Item,
    projection: ItemProjection,
    audit: AuditEvent,
  ): Promise<Item>
  saveItems(inputs: SaveItemInput[]): Promise<Item[]>
  retryJob(userId: StableId, jobId: StableId, audit: AuditEvent): Promise<HostedJob>
  queueJob(job: HostedJob, audit: AuditEvent): Promise<HostedJob>
  saveWorkerItem(
    item: Item,
    expectedRevision: number,
    projection: ItemProjection,
    job?: Pick<ProcessingJob, 'id' | 'attemptCount'>,
  ): Promise<Item>
  finalizeUpload(input: FinalizeUploadInput): Promise<Item>
  claimNextJob(workerId: string, startedAt: string, types?: JobType[]): Promise<HostedJob | null>
}

interface ObjectStore {
  put(key: string, source: Readable): Promise<ObjectReceipt>
  read(key: string): Promise<Readable>
  promote(temporaryKey: string, immutableKey: string): Promise<ObjectReceipt>
  deleteTemporary(key: string): Promise<void>
}
```

`NativeItemRepository` delegates sidecar persistence and reload to a Tauri bridge. The local
library controller owns selection, ingestion progress, and media URL resolution. The desktop design
preview simulates its native commands. The regular web app instead uses
`IndexedDbItemRepository` and `BrowserLocalArchiveStateRepository` with browser media blobs and
a WAV renderer. Native originals and FFmpeg processing require the installed application.

The batch helper remains controller-agnostic: it imports candidates sequentially so progress can
name one source, retains per-file failures, and continues with the rest of the recorder folder.
Activity inheritance and bulk metadata changes happen through domain operations before repository
save, preserving optimistic revision checks and provenance.

The hosted workflow receives the same kind of capability boundaries. Its in-memory implementation
exists only for deterministic contract and permission tests. The production implementation sets a
transaction-local actor and restricted PostgreSQL role before every operation; route handlers
cannot obtain a raw pool or object-store path. Hosted bulk saves are atomic at the store boundary;
the local repository applies the same changes sequentially because it has no multi-Item transaction
capability in the current interface.

Edit recipe creation and versioning remain domain operations. The local render capability invokes
Tauri without exposing a filesystem path to React. Hosted recipe routes save through the workflow
authorization boundary and queue `render_edit_recipe`; the worker receives only object-store and
restricted aggregate persistence capabilities. Worker writes require an active lease. They cover derived media, the output
receipt and technical metadata without replacing the original bytes.
