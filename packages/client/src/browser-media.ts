import {
  createStableId,
  type AudioAsset,
  type Item,
  type MediaAttachment,
  type MediaAttachmentKind,
  type StableId,
  type Visibility,
} from '@cesta/domain'
import {
  describeStorageFailure,
  reportBrowserStorageError,
  requestPersistentStorage,
} from './browser-storage.js'
import { requestValue, transactionDone } from './indexeddb.js'
import type { MediaSources } from './local-library.js'

const DEFAULT_MEDIA_DB = 'cesta.media.blobs.v1'
const MEDIA_DB_VERSION = 1
const BLOB_STORE = 'blobs'

/** The storage URI scheme for bytes kept in this browser profile's IndexedDB. */
export const BROWSER_MEDIA_URI_SCHEME = 'browser-idb://'
/** Earlier releases wrote this scheme for the same store; it is still read. */
const LEGACY_SESSION_URI_SCHEME = 'browser-session://'

export function browserMediaUri(id: string): string {
  return `${BROWSER_MEDIA_URI_SCHEME}${id}`
}

export function isBrowserMediaUri(storageUri: string | undefined, id: string): boolean {
  return (
    storageUri === `${BROWSER_MEDIA_URI_SCHEME}${id}` ||
    storageUri === `${LEGACY_SESSION_URI_SCHEME}${id}`
  )
}

export interface StoredMediaBlob {
  operationId?: string
  assetId: string
  itemId: string
  blob: Blob
  mimeType: string
  name: string
  savedAt: string
}

interface RegistryEntry {
  operationId?: string
  itemId: string
  /** Created on demand from the stored blob; absent until something asks for it. */
  url?: string
  loading?: Promise<void>
}

const registry = new Map<string, RegistryEntry>()
const listeners = new Set<() => void>()
let registryDatabaseName = DEFAULT_MEDIA_DB
let generation = 0
let hydration: Promise<number> | undefined

function notifyListeners(): void {
  for (const listener of listeners) listener()
}

export function subscribeBrowserAudio(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function canCreateObjectUrl(): boolean {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
}

function revoke(url: string | undefined): void {
  if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url)
  }
}

function openMediaDatabase(databaseName = DEFAULT_MEDIA_DB): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, MEDIA_DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(BLOB_STORE)) {
        const store = database.createObjectStore(BLOB_STORE, { keyPath: 'assetId' })
        store.createIndex('byItem', 'itemId', { unique: false })
      }
    }
    request.onsuccess = () => {
      const database = request.result
      database.onversionchange = () => database.close()
      resolve(database)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () =>
      reject(new Error('Another Cesta tab is blocking the local media store.'))
  })
}

/**
 * Writes one blob durably. Rejects with a `BrowserStorageError` when the browser
 * refuses (quota, blocked storage); callers decide whether to roll back.
 */
export async function persistBrowserAudio(
  itemId: string,
  assetId: string,
  file: Blob,
  databaseName = DEFAULT_MEDIA_DB,
  operationId: string = createStableId(),
): Promise<void> {
  void requestPersistentStorage()
  let database: IDBDatabase | null
  try {
    database = await openMediaDatabase(databaseName)
  } catch (caught) {
    throw describeStorageFailure(caught)
  }
  if (!database) {
    throw describeStorageFailure(new Error('IndexedDB is unavailable in this browser.'))
  }
  try {
    const transaction = database.transaction(BLOB_STORE, 'readwrite')
    const completed = transactionDone(transaction)
    const record: StoredMediaBlob = {
      assetId,
      operationId,
      itemId,
      blob: file,
      mimeType: file.type || 'application/octet-stream',
      name: 'name' in file && typeof file.name === 'string' ? file.name : '',
      savedAt: new Date().toISOString(),
    }
    const store = transaction.objectStore(BLOB_STORE)
    // A single writer transaction arbitrates between tabs. Existing bytes are immutable.
    const previous = await requestValue<StoredMediaBlob | undefined>(store.get(assetId))
    if (previous) throw new Error('Media already stored: ' + assetId)
    store.put(record)
    await completed
  } catch (caught) {
    throw describeStorageFailure(caught)
  } finally {
    database.close()
  }
}

/**
 * Learns which assets this profile holds, without reading their bytes. Object
 * URLs are created later, on demand, when a view asks for a specific asset.
 */
export function hydrateBrowserAudioRegistry(databaseName = DEFAULT_MEDIA_DB): Promise<number> {
  if (registryDatabaseName !== databaseName) {
    registryDatabaseName = databaseName
    clearBrowserAudioRegistry()
  }
  if (hydration) return hydration
  const epoch = generation
  const pending = hydrate(databaseName, epoch).finally(() => {
    if (hydration === pending) hydration = undefined
  })
  hydration = pending
  return pending
}
async function hydrate(databaseName: string, epoch: number) {
  const database = await openMediaDatabase(databaseName).catch(() => null)
  if (!database) return 0
  let hydrated = 0
  try {
    const transaction = database.transaction(BLOB_STORE, 'readonly')
    const completed = transactionDone(transaction)
    const index = transaction.objectStore(BLOB_STORE).index('byItem')
    await new Promise<void>((resolve, reject) => {
      const cursor = index.openKeyCursor()
      cursor.onerror = () => reject(cursor.error)
      cursor.onsuccess = () => {
        const current = cursor.result
        if (!current || epoch !== generation) {
          resolve()
          return
        }
        const assetId = String(current.primaryKey)
        const itemId = String(current.key)
        if (assetId && itemId && !registry.has(assetId)) {
          registry.set(assetId, { itemId })
          hydrated += 1
        }
        current.continue()
      }
    })
    await completed
  } finally {
    database.close()
  }
  if (epoch !== generation) return 0
  if (hydrated > 0) notifyListeners()
  return hydrated
}

function ensureObjectUrl(assetId: string): void {
  const entry = registry.get(assetId)
  if (!entry || entry.url || entry.loading || !canCreateObjectUrl()) return
  entry.loading = (async () => {
    const database = await openMediaDatabase(registryDatabaseName)
    if (!database) return
    try {
      const transaction = database.transaction(BLOB_STORE, 'readonly')
      const completed = transactionDone(transaction)
      const record = await requestValue<StoredMediaBlob | undefined>(
        transaction.objectStore(BLOB_STORE).get(assetId),
      )
      await completed
      const live = registry.get(assetId)
      if (!live || live !== entry) return
      if (record?.blob) {
        live.url = URL.createObjectURL(record.blob)
        notifyListeners()
      } else {
        registry.delete(assetId)
      }
    } finally {
      database.close()
    }
  })()
    .catch((caught: unknown) => reportBrowserStorageError(caught))
    .finally(() => {
      const live = registry.get(assetId)
      if (live === entry) live.loading = undefined
    })
}

/**
 * Makes the file playable now and stores it durably. The returned promise
 * settles when the bytes are in IndexedDB; a rejection means they are not, and
 * the caller should release the registration or warn the user.
 */
export function registerBrowserAudio(
  itemId: string,
  assetId: string,
  file: Blob,
  operationId: string = createStableId(),
): Promise<void> {
  const previous = registry.get(assetId)
  if (previous) return Promise.reject(new Error('Media already registered: ' + assetId))
  registry.set(assetId, {
    itemId,
    operationId,
    ...(canCreateObjectUrl() ? { url: URL.createObjectURL(file) } : {}),
  })
  notifyListeners()
  const pending = registry.get(assetId)
  return persistBrowserAudio(itemId, assetId, file, registryDatabaseName, operationId).catch(
    (error) => {
      if (registry.get(assetId) === pending) {
        revoke(pending?.url)
        registry.delete(assetId)
        notifyListeners()
      }
      throw error
    },
  )
}

export function resolveBrowserMediaSources(item: Item, asset: AudioAsset): MediaSources {
  if (asset.itemId !== item.id || !isBrowserMediaUri(asset.storageUri, asset.id)) return {}
  const entry = registry.get(asset.id)
  if (entry?.itemId !== item.id) return {}
  if (entry.url) return { audioUrl: entry.url }
  ensureObjectUrl(asset.id)
  return {}
}

async function deleteStoredBlobs(
  keys: IDBValidKey[],
  databaseName: string,
  itemId: string,
  operationId?: string,
): Promise<boolean> {
  if (keys.length === 0) return false
  const database = await openMediaDatabase(databaseName)
  if (!database) throw new Error('Media storage unavailable.')
  let removed = false
  try {
    const transaction = database.transaction(BLOB_STORE, 'readwrite')
    const completed = transactionDone(transaction)
    const store = transaction.objectStore(BLOB_STORE)
    for (const key of keys) {
      const existing = await requestValue<StoredMediaBlob | undefined>(store.get(key))
      if (existing?.itemId === itemId && (!operationId || existing.operationId === operationId)) {
        store.delete(key)
        removed = true
      }
    }
    await completed
    return removed
  } finally {
    database.close()
  }
}

export function releaseBrowserAudio(
  itemId: string,
  assetId: string,
  databaseName = registryDatabaseName,
): void {
  const entry = registry.get(assetId)
  if (entry?.itemId === itemId) {
    revoke(entry.url)
    registry.delete(assetId)
    notifyListeners()
  }
  void deleteStoredBlobs([assetId], databaseName, itemId).catch((caught: unknown) =>
    reportBrowserStorageError(caught),
  )
}

export function releaseItemBrowserAudio(itemId: string, databaseName = registryDatabaseName): void {
  let removed = false
  for (const [assetId, entry] of registry.entries()) {
    if (entry.itemId === itemId) {
      revoke(entry.url)
      registry.delete(assetId)
      removed = true
    }
  }
  if (removed) notifyListeners()
  void openMediaDatabase(databaseName)
    .then(async (database) => {
      if (!database) return
      let keys: IDBValidKey[]
      try {
        const transaction = database.transaction(BLOB_STORE, 'readonly')
        const completed = transactionDone(transaction)
        keys = await requestValue<IDBValidKey[]>(
          transaction.objectStore(BLOB_STORE).index('byItem').getAllKeys(itemId),
        )
        await completed
      } finally {
        database.close()
      }
      await deleteStoredBlobs(keys, databaseName, itemId)
    })
    .catch((caught: unknown) => reportBrowserStorageError(caught))
}

export function clearBrowserAudioRegistry(): void {
  generation++
  hydration = undefined
  if (!registry.size) return
  for (const { url } of registry.values()) revoke(url)
  registry.clear()
  notifyListeners()
}

/** Reads one stored blob (for exports); `null` when this profile does not hold it. */
export async function readBrowserMediaBlob(
  assetId: string,
  databaseName = registryDatabaseName,
): Promise<Blob | null> {
  const database = await openMediaDatabase(databaseName)
  if (!database) return null
  try {
    const transaction = database.transaction(BLOB_STORE, 'readonly')
    const completed = transactionDone(transaction)
    const record = await requestValue<StoredMediaBlob | undefined>(
      transaction.objectStore(BLOB_STORE).get(assetId),
    )
    await completed
    return record?.blob ?? null
  } finally {
    database.close()
  }
}

export function detectAttachmentKind(file: Pick<File, 'name' | 'type'>): MediaAttachmentKind {
  const mime = (file.type || '').toLowerCase()
  const lower = file.name.toLowerCase()
  if (mime.startsWith('image/') || /\.(jpe?g|png|webp|gif|avif|heic|heif|svg)$/u.test(lower)) {
    return 'image'
  }
  if (mime.startsWith('video/') || /\.(mp4|webm|mov)$/u.test(lower)) {
    return 'video'
  }
  if (
    mime === 'application/pdf' ||
    mime.startsWith('text/') ||
    /\.(pdf|txt|md|markdown|json|csv)$/u.test(lower)
  ) {
    return 'document'
  }
  return 'other'
}

export function registerBrowserAttachment(
  itemId: string,
  attachmentId: string,
  file: Blob,
): Promise<void> {
  return registerBrowserAudio(itemId, attachmentId, file)
}

export function resolveBrowserAttachmentUrl(
  attachment: Pick<MediaAttachment, 'id' | 'itemId' | 'storageUri'>,
): string | undefined {
  if (!isBrowserMediaUri(attachment.storageUri, attachment.id)) return undefined
  const entry = registry.get(attachment.id)
  if (entry?.itemId !== attachment.itemId) return undefined
  if (entry.url) return entry.url
  ensureObjectUrl(attachment.id)
  return undefined
}

export function releaseBrowserAttachment(
  itemId: string,
  attachmentId: string,
  databaseName = registryDatabaseName,
): void {
  releaseBrowserAudio(itemId, attachmentId, databaseName)
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function readImageDimensions(file: Blob): Promise<{ width?: number; height?: number }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file)
      const dims = { width: bitmap.width, height: bitmap.height }
      bitmap.close?.()
      if (dims.width > 0 && dims.height > 0) return dims
    } catch {
      // Fall through to Image fallback or omit dimensions in headless environments.
    }
  }
  return {}
}

export async function createBrowserMediaAttachment(
  file: File,
  itemId: StableId,
  options: {
    kind?: MediaAttachmentKind
    visibility?: Visibility
    order?: number
    isCover?: boolean
    caption?: string
    altText?: string
  } = {},
): Promise<MediaAttachment> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  const id = createStableId()
  const kind = options.kind ?? detectAttachmentKind(file)
  const dims = kind === 'image' || kind === 'sketch' ? await readImageDimensions(file) : {}
  await registerBrowserAttachment(itemId, id, file)
  return {
    id,
    itemId,
    kind,
    originalFilename: file.name,
    storageUri: browserMediaUri(id),
    mimeType: file.type || 'application/octet-stream',
    fileSizeBytes: file.size,
    sha256: bytesToHex(new Uint8Array(digest)),
    ...(dims.width ? { width: dims.width } : {}),
    ...(dims.height ? { height: dims.height } : {}),
    ...(options.caption ? { caption: options.caption } : {}),
    ...(options.altText ? { altText: options.altText } : {}),
    ...(options.isCover ? { isCover: true } : {}),
    order: options.order ?? 0,
    visibility: options.visibility ?? 'project',
    createdAt: new Date().toISOString(),
  }
}

export async function clearPersistedBrowserAudio(
  databaseName = registryDatabaseName,
): Promise<void> {
  const database = await openMediaDatabase(databaseName)
  if (!database) throw new Error('Media storage unavailable.')
  try {
    const transaction = database.transaction(BLOB_STORE, 'readwrite')
    const completed = transactionDone(transaction)
    transaction.objectStore(BLOB_STORE).clear()
    await completed
    clearBrowserAudioRegistry()
  } finally {
    database.close()
  }
}

/** Read-only inventory. Blob handles do not materialize file contents. */
export async function browserMediaInventory(
  databaseName = registryDatabaseName,
): Promise<StoredMediaBlob[]> {
  const db = await openMediaDatabase(databaseName)
  if (!db) throw new Error('Media storage unavailable.')
  try {
    const tx = db.transaction(BLOB_STORE, 'readonly')
    const [rows] = await Promise.all([
      requestValue<StoredMediaBlob[]>(tx.objectStore(BLOB_STORE).getAll()),
      transactionDone(tx),
    ])
    return rows
  } finally {
    db.close()
  }
}

/** A matching import may outlive the writer that staged these bytes. Claim the
 * exact row we verified in one transaction before letting the second import use it. */
export async function retainStoredMedia(row: StoredMediaBlob, databaseName = registryDatabaseName) {
  const db = await openMediaDatabase(databaseName)
  if (!db) throw new Error('Media storage unavailable.')
  try {
    const tx = db.transaction(BLOB_STORE, 'readwrite')
    const completed = transactionDone(tx)
    const store = tx.objectStore(BLOB_STORE)
    const existing = await requestValue<StoredMediaBlob | undefined>(store.get(row.assetId))
    if (
      !existing ||
      existing.itemId !== row.itemId ||
      existing.savedAt !== row.savedAt ||
      existing.operationId !== row.operationId
    ) {
      await completed
      throw new Error('Media changed during import: ' + row.assetId)
    }
    if (existing.operationId) {
      delete existing.operationId
      store.put(existing)
    }
    await completed
    const cached = registry.get(row.assetId)
    if (cached?.itemId === row.itemId) delete cached.operationId
  } finally {
    db.close()
  }
}

export async function removeOwnedMedia(
  itemId: string,
  id: string,
  operationId?: string,
  databaseName = registryDatabaseName,
) {
  if (!(await deleteStoredBlobs([id], databaseName, itemId, operationId))) return
  const current = registry.get(id)
  if (current?.itemId === itemId && (!operationId || current.operationId === operationId)) {
    revoke(current.url)
    registry.delete(id)
    notifyListeners()
  }
}

/** Serialize bulk writes to the profile. IndexedDB still guards individual writes without Web Locks. */
export async function withArchiveLock<T>(scope: string, work: () => Promise<T>): Promise<T> {
  return typeof globalThis.navigator?.locks?.request === 'function'
    ? navigator.locks.request('cesta.archive.' + scope, work)
    : work()
}
