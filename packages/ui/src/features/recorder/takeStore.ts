import { describeStorageFailure, requestPersistentStorage } from '@cesta/client'
import { createRandomUuid } from '../../utils.js'
import type { LevelStatsSummary } from './levels.js'
import type { FieldMarker } from './recorderEngine.js'

/**
 * Crash-safe storage for takes in progress. Every PCM chunk the worklet flushes
 * is written here as it arrives, so a tab crash, a closed page or a low-memory
 * kill keeps everything up to the last chunk. A take stays until the Item it
 * became is saved (or the user discards it), so a reload during review is safe.
 */

const TAKE_DB = 'cesta.recorder.takes.v1'
const TAKE_CHANNEL = 'cesta.recorder.takes.v1'
const TAKE_DB_VERSION = 1

function notifyTakeStoreChanged(): void {
  if (typeof BroadcastChannel === 'undefined') return
  try {
    const channel = new BroadcastChannel(TAKE_CHANNEL)
    channel.postMessage({ type: 'changed', at: Date.now() })
    channel.close()
  } catch {
    // BroadcastChannel can be restricted in sandboxed/private contexts.
  }
}

export function subscribeTakeStore(listener: () => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined
  try {
    const channel = new BroadcastChannel(TAKE_CHANNEL)
    channel.onmessage = () => listener()
    return () => {
      channel.onmessage = null
      channel.close()
    }
  } catch {
    return () => undefined
  }
}
const TAKES = 'takes'
const CHUNKS = 'chunks'

export type StoredTakeStatus = 'recording' | 'stopped'

export interface TakeReview {
  title: string
  notes: string
  projectId: string
  activityId: string
  coordinates: { lat: number; lng: number; accuracyM?: number } | null
}
export interface StoredTake {
  review?: TakeReview
  generation?: number
  writer?: string
  expires?: number
  webLock?: boolean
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
    try {
      const result = await run(transaction)
      await completed
      return result
    } catch (error) {
      try {
        transaction.abort()
      } catch {
        /* already settled */
      }
      await completed.catch(() => undefined)
      throw error
    }
  } catch (caught) {
    throw describeStorageFailure(caught)
  } finally {
    database.close()
  }
}

const LEASE_MS = 30_000
function lockName(id: string) {
  return 'cesta.take.' + id
}
function busy() {
  return new Error('Take is active or has changed. Refresh recovery.')
}
type TakePatch = Partial<
  Pick<StoredTake, 'status' | 'markers' | 'splOffsetDb' | 'levelStats' | 'review'>
>
export interface TakeLease {
  id: string
  append(index: number, frames: number, data: ArrayBuffer): Promise<void>
  update(patch: TakePatch): Promise<void>
  release(): Promise<void>
  remove(): Promise<void>
}

// A suspended document retains its Web Lock even if its heartbeat timer stalls.
// On platforms without Web Locks the renewable IDB lease fences previous writers.
async function reserve(id: string) {
  if (!navigator.locks?.request) return undefined
  return new Promise<() => void>((resolve, reject) => {
    void navigator.locks
      .request(lockName(id), { ifAvailable: true }, (lock) => {
        if (!lock) {
          reject(busy())
          return
        }
        return new Promise<void>((release) => resolve(release))
      })
      .catch(reject)
  })
}

async function own(
  initial: StoredTake,
  create: boolean,
  databaseName?: string,
): Promise<TakeLease> {
  const id = initial.id
  const unlock = await reserve(id)
  const writer = createRandomUuid()
  const renewal = () => ({ writer, expires: Date.now() + LEASE_MS, webLock: Boolean(unlock) })
  try {
    await withStore(
      'readwrite',
      [TAKES],
      async (tx) => {
        const store = tx.objectStore(TAKES)
        const current = await value<StoredTake | undefined>(store.get(id))
        if (create) {
          if (current) throw busy()
          store.add({ ...initial, ...renewal() })
        } else {
          if (
            !current ||
            current.updatedAt !== initial.updatedAt ||
            current.writer !== initial.writer ||
            current.generation !== initial.generation ||
            (current.writer && !(current.webLock && unlock) && (current.expires ?? 0) > Date.now())
          )
            throw busy()
          store.put({ ...current, ...renewal(), generation: (current.generation ?? 0) + 1 })
        }
      },
      databaseName,
    )
  } catch (error) {
    unlock?.()
    throw error
  }
  let closed = false
  let pending = Promise.resolve()
  function write(
    change: (take: StoredTake, tx: IDBTransaction) => StoredTake | undefined,
    chunks = false,
  ) {
    if (closed) return Promise.reject(busy())
    const result = pending.then(() =>
      withStore(
        'readwrite',
        chunks ? [TAKES, CHUNKS] : [TAKES],
        async (tx) => {
          const store = tx.objectStore(TAKES)
          const current = await value<StoredTake | undefined>(store.get(id))
          if (!current || current.writer !== writer) throw busy()
          const next = change({ ...current, ...renewal() }, tx)
          if (next) store.put(next)
          else {
            store.delete(id)
            tx.objectStore(CHUNKS).delete(IDBKeyRange.bound([id, 0], [id, Infinity]))
          }
        },
        databaseName,
      ),
    )
    pending = result.catch(() => undefined)
    return result
  }
  const timer = window.setInterval(() => {
    void write((t) => t).catch(() => undefined)
  }, LEASE_MS / 3)
  async function finish(remove: boolean) {
    if (closed) return
    const operation = write((current) => {
      if (remove) return undefined
      delete current.writer
      delete current.expires
      delete current.webLock
      return current
    }, remove)
    closed = true
    window.clearInterval(timer)
    try {
      await operation
    } finally {
      unlock?.()
      notifyTakeStoreChanged()
    }
  }
  notifyTakeStoreChanged()
  return {
    id,
    update: (patch) =>
      write((current) => ({ ...current, ...patch, updatedAt: new Date().toISOString() })),
    append: (index, frames, data) =>
      write((current, tx) => {
        if (
          current.status !== 'recording' ||
          index !== current.chunkCount ||
          !Number.isSafeInteger(frames) ||
          frames <= 0 ||
          frames * current.channels * 2 !== data.byteLength
        )
          throw new Error('Invalid PCM sequence.')
        tx.objectStore(CHUNKS).add({ takeId: id, index, frames, data } satisfies StoredChunk)
        return {
          ...current,
          chunkCount: index + 1,
          totalFrames: current.totalFrames + frames,
          updatedAt: new Date().toISOString(),
        }
      }, true),
    release: () => finish(false),
    remove: () => finish(true),
  }
}

export async function beginStoredTake(
  take: Omit<StoredTake, 'status' | 'updatedAt' | 'chunkCount' | 'totalFrames'>,
  databaseName?: string,
) {
  void requestPersistentStorage()
  return own(
    {
      ...take,
      status: 'recording',
      updatedAt: new Date().toISOString(),
      chunkCount: 0,
      totalFrames: 0,
    },
    true,
    databaseName,
  )
}

export function claimStoredTake(take: StoredTake, databaseName?: string) {
  return own(take, false, databaseName)
}

export async function listStoredTakes(databaseName?: string) {
  if (!takeStoreAvailable()) return []
  return withStore(
    'readonly',
    [TAKES],
    (tx) => value<StoredTake[]>(tx.objectStore(TAKES).getAll()),
    databaseName,
  )
}

export async function scanStoredTakes(databaseName?: string) {
  const takes = await listStoredTakes(databaseName)
  const held = await navigator.locks?.query?.().catch(() => undefined)
  const names = new Set(held?.held?.map((entry) => entry.name))
  const active = (entry: StoredTake) =>
    Boolean(
      entry.writer &&
      (entry.webLock && held ? names.has(lockName(entry.id)) : (entry.expires ?? 0) > Date.now()),
    )
  return {
    active: takes.filter(active).length,
    available: takes
      .filter((t) => !active(t))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
  }
}

export async function listRecoverableTakes(databaseName?: string) {
  return (await scanStoredTakes(databaseName)).available.filter((t) => t.totalFrames > 0)
}

export async function readStoredTakeChunks(
  takeId: string,
  databaseName?: string,
): Promise<Int16Array[]> {
  return withStore(
    'readonly',
    [TAKES, CHUNKS],
    async (tx) => {
      const take = await value<StoredTake | undefined>(tx.objectStore(TAKES).get(takeId))
      if (!take) return []
      const chunks = await value<StoredChunk[]>(
        tx.objectStore(CHUNKS).getAll(IDBKeyRange.bound([takeId, 0], [takeId, Infinity])),
      )
      if (
        chunks.length !== take.chunkCount ||
        chunks.some(
          (chunk, i) =>
            chunk.index !== i || chunk.frames * 2 * take.channels !== chunk.data.byteLength,
        ) ||
        chunks.reduce((n, c) => n + c.frames, 0) !== take.totalFrames
      )
        throw new Error('Incomplete PCM sequence.')
      return chunks.map((chunk) => new Int16Array(chunk.data))
    },
    databaseName,
  )
}

export async function deleteStoredTake(take: StoredTake, databaseName?: string) {
  const lease = await claimStoredTake(take, databaseName)
  await lease.remove()
}

export async function pruneEmptyStoredTakes(databaseName?: string) {
  let removed = 0
  for (const take of (await scanStoredTakes(databaseName)).available) {
    if (take.totalFrames !== 0) continue
    try {
      await deleteStoredTake(take, databaseName)
      removed++
    } catch {
      /* writer resumed or another scanner won */
    }
  }
  return removed
}
