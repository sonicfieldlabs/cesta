import {
  assertValidItem,
  assertPreservedItemHistory,
  assertSafeSidecarImport,
  createItemDraft,
  createStableId,
  deriveItemKind,
  RevisionConflictError,
  type AudioAsset,
  type CreateItemInput,
  type Item,
  type ItemSearchQuery,
  type ItemSearchResult,
  type SpatialItemQuery,
  type StableId,
} from '@cesta/domain'
import { deserializeItemSidecar } from '@cesta/export'
import { serializeItemSidecar } from '@cesta/export'
import { protectScoreSources } from './score-links.js'
import { filterItemsBySpatialQuery } from '@cesta/geospatial'
import { openArchiveDatabase, requestValue, transactionDone } from './indexeddb.js'
import type { RevisionedLocalArchiveState } from './local-state.js'
import { conflictingImportId, sidecarContextIssue, storedNotes } from './sidecar-context.js'
import {
  browserMediaUri,
  isBrowserMediaUri,
  registerBrowserAudio,
  releaseItemBrowserAudio,
  withArchiveLock,
} from './browser-media.js'

export interface StorageRecoveryNotice {
  quarantineKey: string
  droppedCount: number
  reason: 'unreadable' | 'invalid_records'
}

/** A stored record that failed validation; kept in place, excluded from the archive. */
export interface QuarantinedRecord {
  id: string
  reason: string
  raw: unknown
}

export interface ItemRepository {
  starterItems?(): Item[]
  list(): Promise<Item[]>
  get(id: StableId): Promise<Item | null>
  search(query: ItemSearchQuery): Promise<ItemSearchResult>
  searchSpatial(query: SpatialItemQuery): Promise<ItemSearchResult>
  createDraft(input: CreateItemInput): Promise<Item>
  save(item: Item, expectedRevision: number): Promise<Item>
  remove(id: StableId, expectedRevision: number): Promise<void>
  importSidecar(value: unknown, expectedArchiveRevision?: number): Promise<Item>
  reset(): Promise<Item[]>
  reload?(): Promise<Item[]>
  subscribe?(listener: () => void): () => void
  /** Set when stored records could not be fully read and were quarantined. */
  recoveryNotice?: StorageRecoveryNotice
  /** Invalid stored records, left untouched in storage so nothing is lost. */
  quarantined?: readonly QuarantinedRecord[]
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function haystack(item: Item): string {
  return [
    item.title,
    item.summary,
    ...item.tags,
    ...item.listeningRecords.map((record) => record.body),
    ...item.locations.map((location) => location.label),
  ]
    .join(' ')
    .toLocaleLowerCase()
}

function matches(item: Item, query: ItemSearchQuery): boolean {
  if (query.text && !haystack(item).includes(query.text.toLocaleLowerCase().trim())) return false
  if (query.projectId && item.projectId !== query.projectId) return false
  if (query.activityId && item.activityId !== query.activityId) return false
  if (query.kind && deriveItemKind(item) !== query.kind) return false
  if (query.status && item.status !== query.status) return false
  if (query.visibility && item.visibility !== query.visibility) return false
  if (query.ownerUserId && item.ownerUserId !== query.ownerUserId) return false
  if (
    query.contributorActorId &&
    !item.contributors.some((contributor) => contributor.actorId === query.contributorActorId)
  ) {
    return false
  }
  if (query.tag && !item.tags.includes(query.tag)) return false
  if (
    query.place &&
    !item.locations.some((location) =>
      location.label.toLocaleLowerCase().includes(query.place!.toLocaleLowerCase()),
    )
  ) {
    return false
  }
  return true
}

export class InMemoryItemRepository implements ItemRepository {
  protected initialItems: Item[]
  protected items: Map<StableId, Item>

  constructor(seedItems: Item[]) {
    this.initialItems = clone(seedItems.map(assertValidItem))
    this.items = new Map(this.initialItems.map((item) => [item.id, clone(item)]))
  }

  async list(): Promise<Item[]> {
    return [...this.items.values()]
      .map(clone)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  }

  async get(id: StableId): Promise<Item | null> {
    const item = this.items.get(id)
    return item ? clone(item) : null
  }

  async search(query: ItemSearchQuery): Promise<ItemSearchResult> {
    const items = [...this.items.values()]
      .filter((item) => matches(item, query))
      .map(clone)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    return { items, total: items.length }
  }

  async searchSpatial(query: SpatialItemQuery): Promise<ItemSearchResult> {
    const items = filterItemsBySpatialQuery(await this.list(), query)
    return { items, total: items.length }
  }

  async createDraft(input: CreateItemInput): Promise<Item> {
    const item = createItemDraft(input)
    this.items.set(item.id, clone(item))
    return clone(item)
  }

  async save(item: Item, expectedRevision: number): Promise<Item> {
    const current = this.items.get(item.id)
    if (!current) throw new Error(`Cannot save unknown Item ${item.id}.`)
    if (current.revision !== expectedRevision) {
      throw new RevisionConflictError(expectedRevision, current.revision)
    }
    if (item.revision <= expectedRevision) {
      throw new Error('A saved Item must advance its revision.')
    }
    const valid = assertValidItem(item)
    assertPreservedItemHistory(current, valid)
    this.items.set(valid.id, clone(valid))
    return clone(valid)
  }

  async remove(id: StableId, expectedRevision: number): Promise<void> {
    const current = this.items.get(id)
    if (!current || current.revision !== expectedRevision)
      throw new RevisionConflictError(expectedRevision, current?.revision ?? 0)
    this.items.delete(id)
  }

  async importSidecar(value: unknown): Promise<Item> {
    const item = await deserializeItemSidecar(value)
    assertSafeSidecarImport(this.items.get(item.id), item)
    this.items.set(item.id, clone(item))
    return clone(item)
  }

  async reset(): Promise<Item[]> {
    this.items = new Map(this.initialItems.map((item) => [item.id, clone(item)]))
    return this.list()
  }
}

function quarantineRaw(storage: Storage, storageKey: string, raw: string): string | undefined {
  const quarantineKey = `${storageKey}.quarantine`
  try {
    storage.setItem(quarantineKey, raw)
    return quarantineKey
  } catch {
    return undefined
  }
}

function readStoredItems(
  storage: Storage | undefined,
  storageKey: string,
  fallback: Item[],
): { items: Item[]; recovery?: StorageRecoveryNotice } {
  if (!storage) return { items: fallback }
  let raw: string | null
  try {
    raw = storage.getItem(storageKey)
  } catch {
    return { items: fallback }
  }
  if (!raw) return { items: fallback }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = undefined
  }
  if (!Array.isArray(parsed)) {
    // Keep the unreadable payload: the next mutation persists over this key
    // and would otherwise destroy the only copy of the user's archive.
    const quarantineKey = quarantineRaw(storage, storageKey, raw)
    return {
      items: fallback,
      ...(quarantineKey
        ? { recovery: { quarantineKey, droppedCount: 0, reason: 'unreadable' as const } }
        : {}),
    }
  }
  // One invalid stored record must not discard every other Item.
  const items: Item[] = []
  let droppedCount = 0
  for (const value of parsed) {
    try {
      items.push(assertValidItem(value as Item))
    } catch {
      droppedCount += 1
    }
  }
  if (droppedCount === 0) return { items }
  const quarantineKey = quarantineRaw(storage, storageKey, raw)
  return {
    items: items.length > 0 ? items : fallback,
    ...(quarantineKey
      ? { recovery: { quarantineKey, droppedCount, reason: 'invalid_records' as const } }
      : {}),
  }
}

export class BrowserItemRepository extends InMemoryItemRepository {
  private readonly storage?: Storage
  recoveryNotice?: StorageRecoveryNotice

  constructor(
    private readonly storageKey: string,
    seedItems: Item[],
    storage = browserStorage(),
  ) {
    const stored = readStoredItems(storage, storageKey, seedItems)
    super(stored.items)
    this.storage = storage
    this.recoveryNotice = stored.recovery
    this.initialItems = clone(seedItems.map((item) => assertValidItem(item)))
  }

  private async persist() {
    if (!this.storage) return
    this.storage.setItem(this.storageKey, JSON.stringify(await this.list()))
  }

  private async persistMutation<T>(mutation: () => Promise<T>): Promise<T> {
    const previousItems = new Map(
      [...this.items.entries()].map(([id, item]) => [id, clone(item)] as const),
    )
    try {
      const result = await mutation()
      await this.persist()
      return result
    } catch (caught) {
      // A failed browser write must not leave the repository ahead of durable state.
      this.items = previousItems
      throw caught
    }
  }

  override async createDraft(input: CreateItemInput): Promise<Item> {
    return this.persistMutation(() => super.createDraft(input))
  }

  override async save(item: Item, expectedRevision: number): Promise<Item> {
    return this.persistMutation(() => super.save(item, expectedRevision))
  }

  override async remove(id: StableId, expectedRevision: number): Promise<void> {
    await this.persistMutation(() => super.remove(id, expectedRevision))
  }

  override async importSidecar(value: unknown): Promise<Item> {
    return this.persistMutation(() => super.importSidecar(value))
  }

  override async reset(): Promise<Item[]> {
    return this.persistMutation(() => super.reset())
  }
}

/** The production browser repository uses one IndexedDB write transaction per mutation. */
export class IndexedDbItemRepository implements ItemRepository {
  private readonly channel?: BroadcastChannel
  private readonly listeners = new Set<() => void>()
  private initialization?: Promise<void>
  private validCache: Promise<Item[]> | null = null
  recoveryNotice?: StorageRecoveryNotice
  quarantined: QuarantinedRecord[] = []

  constructor(
    private readonly databaseName: string,
    private readonly legacyStorageKey: string,
    private readonly seedItems: Item[],
    private readonly storage = browserStorage(),
  ) {
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`${databaseName}:items`)
      this.channel.onmessage = () => {
        this.validCache = null
        this.listeners.forEach((listener) => listener())
      }
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  dispose(): void {
    this.listeners.clear()
    this.validCache = null
    this.channel?.close()
  }

  private async initialize(): Promise<void> {
    this.initialization ??= this.initializeOnce().catch((caught: unknown) => {
      this.initialization = undefined
      throw caught
    })
    await this.initialization
  }

  private async initializeOnce(): Promise<void> {
    const database = await openArchiveDatabase(this.databaseName)
    const transaction = database.transaction(['items', 'state'], 'readwrite')
    const completed = transactionDone(transaction)
    try {
      const state = transaction.objectStore('state')
      const marker = await requestValue(state.get('items-initialized'))
      if (!marker) {
        const stored = readStoredItems(this.storage, this.legacyStorageKey, this.seedItems)
        this.recoveryNotice = stored.recovery
        const items = transaction.objectStore('items')
        for (const item of stored.items) items.put(clone(assertValidItem(item)))
        state.put({ key: 'items-initialized', migratedAt: new Date().toISOString() })
      }
      await completed
    } catch (caught) {
      try {
        transaction.abort()
      } catch {
        /* Already committed or aborted. */
      }
      void completed.catch(() => undefined)
      throw caught
    }
  }

  private async write<T>(
    operation: (store: IDBObjectStore) => Promise<T>,
    stores = ['items'],
  ): Promise<T> {
    await this.initialize()
    const database = await openArchiveDatabase(this.databaseName)
    const transaction = database.transaction(stores, 'readwrite')
    const completed = transactionDone(transaction)
    try {
      const result = await operation(transaction.objectStore('items'))
      await completed
      this.validCache = null
      this.channel?.postMessage('changed')
      return result
    } catch (caught) {
      try {
        transaction.abort()
      } catch {
        /* Already committed or aborted. */
      }
      void completed.catch(() => undefined)
      throw caught
    }
  }

  private async readAllRaw(): Promise<Item[]> {
    await this.initialize()
    const database = await openArchiveDatabase(this.databaseName)
    const transaction = database.transaction('items', 'readonly')
    const completed = transactionDone(transaction)
    const items = await requestValue<Item[]>(transaction.objectStore('items').getAll())
    await completed
    return items
  }

  /**
   * One unreadable record must not take the whole archive down: invalid records
   * stay where they are, are listed in `quarantined`, and are excluded here.
   */
  private partition(raw: unknown[]): Item[] {
    const valid: Item[] = []
    const quarantined: QuarantinedRecord[] = []
    for (const value of raw) {
      try {
        // getAll already returns a fresh structured clone for this transaction.
        valid.push(assertValidItem(value as Item))
      } catch (caught) {
        const id =
          value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string'
            ? (value as { id: string }).id
            : 'unknown'
        quarantined.push({
          id,
          reason: caught instanceof Error ? caught.message : String(caught),
          raw: value,
        })
      }
    }
    this.quarantined = quarantined
    if (quarantined.length > 0) {
      this.recoveryNotice = {
        quarantineKey: `${this.databaseName}/items`,
        droppedCount: quarantined.length,
        reason: 'invalid_records',
      }
    }
    return valid
  }

  // Keep a private snapshot only for queries. Library already holds the full list.
  // Concurrent viewport requests share the same read and only copy matching Items.
  private readAllValid(): Promise<Item[]> {
    if (!this.validCache) {
      const read = this.readAllRaw().then((raw) => this.partition(raw))
      this.validCache = read
      void read.catch(() => {
        if (this.validCache === read) this.validCache = null
      })
    }
    return this.validCache
  }

  async list(): Promise<Item[]> {
    this.validCache = null
    const items = this.partition(await this.readAllRaw())
    return items.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  }

  reload(): Promise<Item[]> {
    return this.list()
  }

  async get(id: StableId): Promise<Item | null> {
    await this.initialize()
    const database = await openArchiveDatabase(this.databaseName)
    const transaction = database.transaction('items', 'readonly')
    const completed = transactionDone(transaction)
    const value = await requestValue<Item | undefined>(transaction.objectStore('items').get(id))
    await completed
    if (!value) return null
    try {
      return clone(assertValidItem(value))
    } catch (caught) {
      // Quarantine a single corrupt stored record instead of crashing the caller.
      if (!this.quarantined.some((entry) => entry.id === id)) {
        this.quarantined = [
          ...this.quarantined,
          {
            id,
            reason: caught instanceof Error ? caught.message : String(caught),
            raw: value,
          },
        ]
      }
      this.recoveryNotice = {
        quarantineKey: `${this.databaseName}/items`,
        droppedCount: this.quarantined.length,
        reason: 'invalid_records',
      }
      return null
    }
  }

  async search(query: ItemSearchQuery): Promise<ItemSearchResult> {
    const items = await this.readAllValid()
    const matched = items
      .filter((item) => matches(item, query))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    return { items: matched.map(clone), total: matched.length }
  }

  async searchSpatial(query: SpatialItemQuery): Promise<ItemSearchResult> {
    const items = await this.readAllValid()
    const matched = filterItemsBySpatialQuery(items, query).sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    )
    return { items: matched.map(clone), total: matched.length }
  }

  createDraft(input: CreateItemInput): Promise<Item> {
    const item = createItemDraft(input)
    return this.write(async (store) => {
      if (await requestValue(store.get(item.id))) throw new Error(`Item ${item.id} already exists.`)
      store.put(clone(item))
      return clone(item)
    })
  }

  save(item: Item, expectedRevision: number): Promise<Item> {
    const valid = clone(assertValidItem(item))
    return this.write(
      async (store) => {
        const current = await requestValue<Item | undefined>(store.get(valid.id))
        if (!current) throw new Error(`Cannot save unknown Item ${valid.id}.`)
        if (current.revision !== expectedRevision)
          throw new RevisionConflictError(expectedRevision, current.revision)
        if (valid.revision <= expectedRevision)
          throw new Error('A saved Item must advance its revision.')
        assertPreservedItemHistory(current, valid)
        await protectScoreSources(store, current, valid)
        store.put(valid)
        return valid
      },
      ['items', 'state'],
    )
  }

  async remove(id: StableId, expectedRevision: number): Promise<void> {
    await withArchiveLock(this.databaseName, async () => {
      const released = await this.write(
        async (store) => {
          const current = await requestValue<Item | undefined>(store.get(id))
          if (!current || current.revision !== expectedRevision)
            throw new RevisionConflictError(expectedRevision, current?.revision ?? 0)
          await protectScoreSources(store, current)
          const archive = await requestValue<RevisionedLocalArchiveState | undefined>(
            store.transaction.objectStore('state').get('archive'),
          )
          const protectedIds = new Set(
            storedNotes(archive?.value.workstation).flatMap(
              (note) => note.attachments?.map((ref) => ref.id) ?? [],
            ),
          )
          store.delete(id)
          return [...current.audioAssets, ...(current.attachments ?? [])]
            .filter((ref) => ref.itemId === id && !protectedIds.has(ref.id))
            .map((ref) => ref.id)
        },
        ['items', 'state'],
      )
      await releaseItemBrowserAudio(id, released)
    })
  }

  async importSidecar(value: unknown, expectedArchiveRevision?: number): Promise<Item> {
    // Decoded before the transaction opens: awaiting the validators inside it would let it close.
    const item = await deserializeItemSidecar(value)
    return this.write(
      async (store) => {
        // Recheck the durable context under the same transaction as the Item write.
        // A standalone Item store has no archive document until first-open migration.
        const archive = await requestValue<RevisionedLocalArchiveState | undefined>(
          store.transaction.objectStore('state').get('archive'),
        )
        if (expectedArchiveRevision !== undefined && archive?.revision !== expectedArchiveRevision)
          throw new RevisionConflictError(expectedArchiveRevision, archive?.revision ?? 0)
        if (archive) {
          const { attribution, projects, activities } = archive.value
          const issue = sidecarContextIssue(item, attribution.workspaceId, projects, activities)
          if (issue) throw new Error(`Invalid sidecar context (${issue}) for Item ${item.id}.`)
        }
        const current = await requestValue<Item | undefined>(store.get(item.id))
        assertSafeSidecarImport(current, item)
        if (!current) {
          // A standalone file supplies no bytes. During a concurrent deletion
          // the separate blob DB can still contain the previous owner's files.
          if (
            expectedArchiveRevision !== undefined &&
            [...item.audioAssets, ...(item.attachments ?? [])].some((ref) =>
              isBrowserMediaUri(ref.storageUri, ref.id),
            )
          )
            throw new Error(
              'The source Item is no longer available. Import the complete Project ZIP.',
            )
          const conflict = conflictingImportId(
            [item],
            await requestValue<Item[]>(store.getAll()),
            storedNotes(archive?.value.workstation),
          )
          if (conflict) throw new Error(`The identifier ${conflict} is already in use.`)
          store.add(clone(item))
        }
        return clone(current ?? item)
      },
      ['items', 'state'],
    )
  }

  starterItems(): Item[] {
    return clone(this.seedItems)
  }
  async reset(): Promise<Item[]> {
    await this.write(async (store) => {
      store.clear()
      for (const item of this.seedItems) store.put(clone(assertValidItem(item)))
    })
    return this.list()
  }
}

function browserStorage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

interface ProbedBrowserAudioMetadata {
  container?: string
  durationMs?: number
  sampleRateHz?: number
  channels?: number
  bitDepth?: number
}

const MAX_BROWSER_DECODE_PROBE_BYTES = 64 * 1024 * 1024

function readAscii4(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  )
}

function inferAudioContainer(filename: string, mimeType: string): string | undefined {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/u)?.[1]
  if (ext === 'wav' || ext === 'wave') return 'wav'
  if (ext === 'flac') return 'flac'
  if (ext === 'mp3') return 'mp3'
  if (ext === 'ogg' || ext === 'oga' || ext === 'opus') return 'ogg'
  if (ext === 'm4a' || ext === 'aac' || ext === 'mp4') return 'm4a'
  if (ext === 'webm') return 'webm'
  if (ext === 'aif' || ext === 'aiff') return 'aiff'
  const lowerMime = mimeType.toLowerCase()
  if (lowerMime.includes('wav')) return 'wav'
  if (lowerMime.includes('flac')) return 'flac'
  if (lowerMime.includes('mpeg') || lowerMime.includes('mp3')) return 'mp3'
  if (lowerMime.includes('ogg') || lowerMime.includes('opus')) return 'ogg'
  if (lowerMime.includes('mp4') || lowerMime.includes('m4a') || lowerMime.includes('aac'))
    return 'm4a'
  if (lowerMime.includes('webm')) return 'webm'
  if (lowerMime.includes('aiff')) return 'aiff'
  return undefined
}

function probeWavAudioMetadata(bytes: ArrayBuffer): ProbedBrowserAudioMetadata | undefined {
  if (bytes.byteLength < 12) return undefined
  const view = new DataView(bytes)
  const riff = readAscii4(view, 0)
  if ((riff !== 'RIFF' && riff !== 'RF64') || readAscii4(view, 8) !== 'WAVE') return undefined
  let offset = 12
  let channels = 0
  let sampleRateHz = 0
  let byteRate = 0
  let blockAlign = 0
  let bitDepth: number | undefined
  let rf64DataSize: number | undefined
  let dataBytes: number | undefined
  while (offset + 8 <= bytes.byteLength) {
    const id = readAscii4(view, offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (riff === 'RF64' && id === 'ds64' && size >= 28 && body + 28 <= bytes.byteLength) {
      rf64DataSize =
        view.getUint32(body + 12, true) * 4_294_967_296 + view.getUint32(body + 8, true)
    } else if (id === 'fmt ' && size >= 16 && body + 16 <= bytes.byteLength) {
      let tag = view.getUint16(body, true)
      channels = view.getUint16(body + 2, true)
      sampleRateHz = view.getUint32(body + 4, true)
      byteRate = view.getUint32(body + 8, true)
      blockAlign = view.getUint16(body + 12, true)
      const bitsPerSample = view.getUint16(body + 14, true)
      if (tag === 0xfffe && size >= 40 && body + 40 <= bytes.byteLength) {
        tag = view.getUint16(body + 24, true)
      }
      if ((tag === 1 || tag === 3) && bitsPerSample > 0) {
        bitDepth = bitsPerSample
      }
    } else if (id === 'data') {
      const remaining = Math.max(0, bytes.byteLength - body)
      const declared =
        riff === 'RF64' && size === 0xffffffff && rf64DataSize !== undefined ? rf64DataSize : size
      dataBytes =
        riff === 'RF64' && size === 0xffffffff && rf64DataSize === undefined
          ? remaining
          : Math.min(declared, remaining)
      if (sampleRateHz > 0) break
    }
    const nextOffset = body + size + (size % 2)
    if (nextOffset <= offset) break
    offset = nextOffset
  }
  if (channels < 1 || sampleRateHz < 1) return undefined
  let durationMs: number | undefined
  if (dataBytes !== undefined) {
    if (blockAlign > 0) {
      durationMs = Math.round((dataBytes / blockAlign / sampleRateHz) * 1000)
    } else if (byteRate > 0) {
      durationMs = Math.round((dataBytes / byteRate) * 1000)
    }
  }
  return {
    container: 'wav',
    ...(durationMs !== undefined && durationMs > 0 ? { durationMs } : {}),
    sampleRateHz,
    channels,
    ...(bitDepth ? { bitDepth } : {}),
  }
}

async function probeBrowserAudioMetadata(
  file: File,
  bytes: ArrayBuffer,
): Promise<ProbedBrowserAudioMetadata> {
  const wav = probeWavAudioMetadata(bytes)
  if (wav) return wav
  const container = inferAudioContainer(file.name, file.type)
  if (typeof AudioContext !== 'undefined' && bytes.byteLength <= MAX_BROWSER_DECODE_PROBE_BYTES) {
    let context: AudioContext | undefined
    try {
      context = new AudioContext()
      const decoded = await context.decodeAudioData(bytes.slice(0))
      const durationMs = Math.round(decoded.duration * 1000)
      return {
        ...(container ? { container } : {}),
        ...(Number.isFinite(durationMs) && durationMs > 0 ? { durationMs } : {}),
        ...(decoded.sampleRate > 0 ? { sampleRateHz: decoded.sampleRate } : {}),
        ...(decoded.numberOfChannels > 0 ? { channels: decoded.numberOfChannels } : {}),
      }
    } catch {
      // Unrecognized/corrupt audio or headless runtime: keep container hint and degrade gracefully.
    } finally {
      await context?.close().catch(() => undefined)
    }
  }
  return container ? { container } : {}
}

/**
 * Stores the file in this browser profile and describes it as an original
 * Asset. Rejects (with a `BrowserStorageError`) when the bytes could not be
 * stored durably; the caller then has no Asset to attach.
 */
export async function createBrowserAudioReference(
  file: File,
  itemId: StableId,
): Promise<AudioAsset> {
  const bytes = await file.arrayBuffer()
  const [digest, probed] = await Promise.all([
    crypto.subtle.digest('SHA-256', bytes),
    probeBrowserAudioMetadata(file, bytes),
  ])
  const now = new Date().toISOString()
  const id = createStableId()
  await registerBrowserAudio(itemId, id, file)
  return {
    id,
    itemId,
    role: 'original',
    originalFilename: file.name,
    storageUri: browserMediaUri(id),
    mimeType: file.type || 'application/octet-stream',
    ...(probed.container ? { container: probed.container } : {}),
    fileSizeBytes: file.size,
    sha256: bytesToHex(new Uint8Array(digest)),
    ...(probed.durationMs !== undefined ? { durationMs: probed.durationMs } : {}),
    ...(probed.sampleRateHz !== undefined ? { sampleRateHz: probed.sampleRateHz } : {}),
    ...(probed.channels !== undefined ? { channels: probed.channels } : {}),
    ...(probed.bitDepth !== undefined ? { bitDepth: probed.bitDepth } : {}),
    embeddedMetadata: {},
    rawExtraction: {
      source: 'browser-file-reference',
      limitation:
        'Stored in this browser profile (IndexedDB). The browser can still clear it; export a complete Project bundle to keep a copy.',
    },
    ingestStatus: 'metadata_only',
    createdAt: now,
  }
}

export interface NativeStorageBridge {
  getActiveLibrary(): Promise<LibraryStatus | null>
  listItemSidecars(expectedLibraryId?: string): Promise<unknown[]>
  saveItemSidecar(
    value: unknown,
    expectedRevision?: number,
    expectedLibraryId?: string,
  ): Promise<unknown>
  querySpatialItemSidecars(query: SpatialItemQuery, expectedLibraryId?: string): Promise<unknown[]>
}

export interface LibraryManifest {
  formatVersion: string
  libraryId: string
  createdAt: string
  updatedAt: string
}

export interface LibraryStatus {
  path: string
  manifest: LibraryManifest
  itemCount: number
  pendingJobCount: number
}

export class NativeItemRepository implements ItemRepository {
  private items = new Map<StableId, Item>()
  private hydrated = false
  private hydrating?: Promise<void>
  private nativeActive = false
  private libraryId: string | null = null

  constructor(
    private readonly bridge: NativeStorageBridge,
    private readonly fallbackItems: Item[],
  ) {}

  private hydrate(): Promise<void> {
    if (this.hydrated) return Promise.resolve()
    if (this.hydrating) return this.hydrating
    const run = (async () => {
      const status = await this.bridge.getActiveLibrary()
      this.nativeActive = status !== null
      this.libraryId = status?.manifest.libraryId ?? null
      const values = status
        ? await this.bridge.listItemSidecars(status.manifest.libraryId)
        : this.fallbackItems
      const items = await Promise.all(
        values.map(async (value) =>
          status ? deserializeItemSidecar(value) : assertValidItem(value as Item),
        ),
      )
      this.items = new Map(items.map((item) => [item.id, clone(item)]))
      this.hydrated = true
    })().finally(() => {
      if (this.hydrating === run) this.hydrating = undefined
    })
    this.hydrating = run
    return run
  }

  private async assertLibraryScope(): Promise<string> {
    const current = await this.bridge.getActiveLibrary()
    if (!this.libraryId || current?.manifest.libraryId !== this.libraryId)
      throw new Error('The active Library changed; reload before saving this Item.')
    return this.libraryId
  }

  async reload(): Promise<Item[]> {
    this.hydrated = false
    await this.hydrate()
    return this.list()
  }

  async list(): Promise<Item[]> {
    await this.hydrate()
    return [...this.items.values()]
      .map(clone)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  }

  async get(id: StableId): Promise<Item | null> {
    await this.hydrate()
    const item = this.items.get(id)
    return item ? clone(item) : null
  }

  async search(query: ItemSearchQuery): Promise<ItemSearchResult> {
    const items = (await this.list()).filter((item) => matches(item, query))
    return { items, total: items.length }
  }

  async searchSpatial(query: SpatialItemQuery): Promise<ItemSearchResult> {
    const status = await this.bridge.getActiveLibrary()
    if (!status) {
      await this.hydrate()
      const items = filterItemsBySpatialQuery([...this.items.values()], query).map(clone)
      return { items, total: items.length }
    }

    // SQLite returns geometry candidates. The shared filter owns text matching,
    // including tags, labels on other locations, and Unicode case handling.
    const nativeQuery = { ...query, text: undefined }
    const candidates = await Promise.all(
      (await this.bridge.querySpatialItemSidecars(nativeQuery, status.manifest.libraryId)).map(
        (value) => deserializeItemSidecar(value),
      ),
    )
    const items = filterItemsBySpatialQuery(candidates, query)
    return { items: items.map(clone), total: items.length }
  }

  async createDraft(input: CreateItemInput): Promise<Item> {
    await this.hydrate()
    const draft = createItemDraft(input)
    if (!this.nativeActive) {
      this.items.set(draft.id, clone(draft))
      return clone(draft)
    }
    const saved = await deserializeItemSidecar(
      await this.bridge.saveItemSidecar(
        serializeItemSidecar(draft),
        undefined,
        await this.assertLibraryScope(),
      ),
    )
    this.items.set(saved.id, clone(saved))
    return clone(saved)
  }

  async save(item: Item, expectedRevision: number): Promise<Item> {
    await this.hydrate()
    const valid = assertValidItem(item)
    const previous = this.items.get(valid.id)
    if (previous) assertPreservedItemHistory(previous, valid)
    if (!this.nativeActive) {
      const current = this.items.get(valid.id)
      if (!current) throw new Error(`Cannot save unknown Item ${valid.id}.`)
      if (current.revision !== expectedRevision) {
        throw new RevisionConflictError(expectedRevision, current.revision)
      }
      if (valid.revision <= expectedRevision)
        throw new Error('A saved Item must advance its revision.')
      this.items.set(valid.id, clone(valid))
      return clone(valid)
    }
    const saved = await deserializeItemSidecar(
      await this.bridge.saveItemSidecar(
        serializeItemSidecar(valid),
        expectedRevision,
        await this.assertLibraryScope(),
      ),
    )
    this.items.set(saved.id, clone(saved))
    return clone(saved)
  }

  async remove(id: StableId, expectedRevision: number): Promise<void> {
    await this.hydrate()
    const current = this.items.get(id)
    if (!current || current.revision !== expectedRevision)
      throw new RevisionConflictError(expectedRevision, current?.revision ?? 0)
    if (!this.nativeActive) {
      this.items.delete(id)
      return
    }
    const now = new Date().toISOString()
    const archived: Item = assertValidItem({
      ...current,
      deletedAt: now,
      updatedAt: now,
      revision: current.revision + 1,
    })
    await this.bridge.saveItemSidecar(
      serializeItemSidecar(archived),
      current.revision,
      await this.assertLibraryScope(),
    )
    this.items.delete(id)
  }

  async importSidecar(value: unknown): Promise<Item> {
    await this.hydrate()
    const incoming = await deserializeItemSidecar(value)
    const current = this.items.get(incoming.id)
    assertSafeSidecarImport(current, incoming)
    if (current && JSON.stringify(current) === JSON.stringify(incoming)) {
      return clone(current)
    }
    if (!this.nativeActive) {
      this.items.set(incoming.id, clone(incoming))
      return clone(incoming)
    }
    const item = await deserializeItemSidecar(
      await this.bridge.saveItemSidecar(
        serializeItemSidecar(incoming),
        undefined,
        await this.assertLibraryScope(),
      ),
    )
    this.items.set(item.id, clone(item))
    return clone(item)
  }

  async reset(): Promise<Item[]> {
    await this.hydrate()
    if (!this.nativeActive) {
      this.items = new Map(
        this.fallbackItems.map((item) => {
          const valid = assertValidItem(item)
          return [valid.id, clone(valid)]
        }),
      )
      return this.list()
    }
    return this.reload()
  }
}
