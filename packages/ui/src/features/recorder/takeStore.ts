import { describeStorageFailure, requestPersistentStorage } from '@cesta/client'
import type { LevelStatsSummary } from './levels.js'
import type { FieldMarker } from './recorderEngine.js'

/**
 * Crash-safe storage for takes in progress. Every PCM chunk the worklet flushes
 * is written here as it arrives, so a tab crash, a closed page or a low-memory
 * kill keeps everything up to the last chunk. A take stays until the Item it
 * became is saved (or the user discards it), so a reload during review is safe.
 */

const TAKE_DB = 'cesta.recorder.takes.v1'
const TAKE_DB_VERSION = 1
const TAKES = 'takes'
const CHUNKS = 'chunks'

export type StoredTakeStatus = 'recording' | 'stopped'

export interface StoredTake {
  id: string
  startedAt: string
  sampleRate: number
  channels: number
  micLabel: string
  status: StoredTakeStatus
  updatedAt: string
  chunkCount: number
  totalFrames: number
  markers: FieldMarker[]
  splOffsetDb: number | null
  levelStats: LevelStatsSummary | null
}

interface StoredChunk {
  takeId: string
  index: number
  frames: number
  data: ArrayBuffer
}

export function takeStoreAvailable(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openTakeDatabase(databaseName = TAKE_DB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, TAKE_DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(TAKES)) {
        database.createObjectStore(TAKES, { keyPath: 'id' })
      }
      if (!database.objectStoreNames.contains(CHUNKS)) {
        database.createObjectStore(CHUNKS, { keyPath: ['takeId', 'index'] })
      }
    }
    request.onsuccess = () => {
      const database = request.result
      database.onversionchange = () => database.close()
      resolve(database)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Another Cesta tab is blocking the take store.'))
  })
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('Take store aborted.'))
    transaction.onerror = () => reject(transaction.error ?? new Error('Take store failed.'))
  })
}

function value<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function withStore<T>(
  mode: IDBTransactionMode,
  stores: string[],
  run: (transaction: IDBTransaction) => Promise<T>,
  databaseName = TAKE_DB,
): Promise<T> {
  let database: IDBDatabase
  try {
    database = await openTakeDatabase(databaseName)
  } catch (caught) {
    throw describeStorageFailure(caught)
  }
  try {
    const transaction = database.transaction(stores, mode)
    const completed = done(transaction)
    const result = await run(transaction)
    await completed
    return result
  } catch (caught) {
    throw describeStorageFailure(caught)
  } finally {
    database.close()
  }
}

export async function beginStoredTake(
  take: Omit<StoredTake, 'status' | 'updatedAt' | 'chunkCount' | 'totalFrames'>,
  databaseName?: string,
): Promise<void> {
  void requestPersistentStorage()
  const record: StoredTake = {
    ...take,
    status: 'recording',
    updatedAt: new Date().toISOString(),
    chunkCount: 0,
    totalFrames: 0,
  }
  await withStore(
    'readwrite',
    [TAKES],
    async (tx) => void tx.objectStore(TAKES).put(record),
    databaseName,
  )
}

export async function appendStoredChunk(
  takeId: string,
  index: number,
  frames: number,
  data: ArrayBuffer,
  databaseName?: string,
): Promise<void> {
  await withStore(
    'readwrite',
    [TAKES, CHUNKS],
    async (tx) => {
      const takes = tx.objectStore(TAKES)
      const current = await value<StoredTake | undefined>(takes.get(takeId))
      if (!current) throw new Error('The take being recorded is no longer in the store.')
      tx.objectStore(CHUNKS).put({ takeId, index, frames, data } satisfies StoredChunk)
      takes.put({
        ...current,
        chunkCount: Math.max(current.chunkCount, index + 1),
        totalFrames: current.totalFrames + frames,
        updatedAt: new Date().toISOString(),
      } satisfies StoredTake)
    },
    databaseName,
  )
}

export async function updateStoredTake(
  takeId: string,
  patch: Partial<Pick<StoredTake, 'status' | 'markers' | 'splOffsetDb' | 'levelStats'>>,
  databaseName?: string,
): Promise<void> {
  await withStore(
    'readwrite',
    [TAKES],
    async (tx) => {
      const takes = tx.objectStore(TAKES)
      const current = await value<StoredTake | undefined>(takes.get(takeId))
      if (!current) return
      takes.put({ ...current, ...patch, updatedAt: new Date().toISOString() } satisfies StoredTake)
    },
    databaseName,
  )
}

/** Takes with recorded audio that never became an Item, oldest first. */
export async function listRecoverableTakes(databaseName?: string): Promise<StoredTake[]> {
  if (!takeStoreAvailable()) return []
  const takes = await withStore(
    'readonly',
    [TAKES],
    (tx) => value<StoredTake[]>(tx.objectStore(TAKES).getAll()),
    databaseName,
  )
  return takes
    .filter((take) => take.totalFrames > 0)
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
}

export async function readStoredTakeChunks(
  takeId: string,
  databaseName?: string,
): Promise<Int16Array[]> {
  const chunks = await withStore(
    'readonly',
    [CHUNKS],
    (tx) =>
      value<StoredChunk[]>(
        tx.objectStore(CHUNKS).getAll(IDBKeyRange.bound([takeId, 0], [takeId, Infinity])),
      ),
    databaseName,
  )
  return chunks
    .sort((left, right) => left.index - right.index)
    .map((chunk) => new Int16Array(chunk.data))
}

export async function deleteStoredTake(takeId: string, databaseName?: string): Promise<void> {
  if (!takeStoreAvailable()) return
  await withStore(
    'readwrite',
    [TAKES, CHUNKS],
    async (tx) => {
      tx.objectStore(TAKES).delete(takeId)
      tx.objectStore(CHUNKS).delete(IDBKeyRange.bound([takeId, 0], [takeId, Infinity]))
    },
    databaseName,
  )
}

/** Removes takes that recorded nothing (opened, then abandoned before any chunk). */
export async function pruneEmptyStoredTakes(databaseName?: string): Promise<number> {
  if (!takeStoreAvailable()) return 0
  const takes = await withStore(
    'readonly',
    [TAKES],
    (tx) => value<StoredTake[]>(tx.objectStore(TAKES).getAll()),
    databaseName,
  )
  const empty = takes.filter((take) => take.totalFrames === 0)
  for (const take of empty) await deleteStoredTake(take.id, databaseName)
  return empty.length
}
