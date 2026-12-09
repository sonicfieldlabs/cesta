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

interface StoredMediaBlob {
  assetId: string
  itemId: string
  blob: Blob
  mimeType: string
  name: string
  savedAt: string
}

interface RegistryEntry {
  itemId: string
  /** Created on demand from the stored blob; absent until something asks for it. */
  url?: string
  loading?: Promise<void>
}

const registry = new Map<string, RegistryEntry>()
const listeners = new Set<() => void>()
let registryDatabaseName = DEFAULT_MEDIA_DB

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
      itemId,
      blob: file,
      mimeType: file.type || 'application/octet-stream',
      name: 'name' in file && typeof file.name === 'string' ? file.name : '',
      savedAt: new Date().toISOString(),
    }
    transaction.objectStore(BLOB_STORE).put(record)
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
export async function hydrateBrowserAudioRegistry(
  databaseName = DEFAULT_MEDIA_DB,
): Promise<number> {
  registryDatabaseName = databaseName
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
        if (!current) {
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
      if (live) live.loading = undefined
    })
}

/**
 * Makes the file playable now and stores it durably. The returned promise
 * settles when the bytes are in IndexedDB; a rejection means they are not, and
 * the caller should release the registration or warn the user.
 */
export function registerBrowserAudio(itemId: string, assetId: string, file: Blob): Promise<void> {
  const previous = registry.get(assetId)
  revoke(previous?.url)
  registry.set(assetId, {
    itemId,
    ...(canCreateObjectUrl() ? { url: URL.createObjectURL(file) } : {}),
  })
  notifyListeners()
  return persistBrowserAudio(itemId, assetId, file, registryDatabaseName)
}

export function resolveBrowserMediaSources(item: Item, asset: AudioAsset): MediaSources {
  if (asset.itemId !== item.id || !isBrowserMediaUri(asset.storageUri, asset.id)) return {}
  const entry = registry.get(asset.id)
  if (entry?.itemId !== item.id) return {}
  if (entry.url) return { audioUrl: entry.url }
  ensureObjectUrl(asset.id)
  return {}
}

async function deleteStoredBlobs(keys: IDBValidKey[], databaseName: string): Promise<void> {
  if (keys.length === 0) return
  const database = await openMediaDatabase(databaseName)
  if (!database) return
  try {
    const transaction = database.transaction(BLOB_STORE, 'readwrite')
    const completed = transactionDone(transaction)
    const store = transaction.objectStore(BLOB_STORE)
    for (const key of keys) store.delete(key)
    await completed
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
  void deleteStoredBlobs([assetId], databaseName).catch((caught: unknown) =>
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
      await deleteStoredBlobs(keys, databaseName)
    })
    .catch((caught: unknown) => reportBrowserStorageError(caught))
}

export function clearBrowserAudioRegistry(): void {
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
  clearBrowserAudioRegistry()
  const database = await openMediaDatabase(databaseName).catch(() => null)
  if (!database) return
  try {
    const transaction = database.transaction(BLOB_STORE, 'readwrite')
    const completed = transactionDone(transaction)
    transaction.objectStore(BLOB_STORE).clear()
    await completed
  } finally {
    database.close()
  }
}
