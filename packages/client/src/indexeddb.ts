const DATABASE_VERSION = 1

interface PooledEntry {
  opening: Promise<IDBDatabase>
  factory: IDBFactory
  openFn: IDBFactory['open']
}

const pooledDatabases = new Map<string, PooledEntry>()

/**
 * Reuses a single open IndexedDB connection per `(name, version)` instead of opening and closing
 * on every transaction. Automatically drops and closes the handle on `versionchange` or `close`
 * so schema upgrades and `indexedDB.deleteDatabase` never block.
 */
export function openPooledDatabase(
  name: string,
  version: number,
  onUpgrade: (database: IDBDatabase) => void,
  blockedMessage = 'Another Cesta tab is blocking the local archive upgrade.',
): Promise<IDBDatabase> {
  const key = `${name}@${version}`
  const existing = pooledDatabases.get(key)
  if (
    existing &&
    existing.factory === indexedDB &&
    existing.openFn === indexedDB.open
  ) {
    return existing.opening
  }
  if (existing) {
    pooledDatabases.delete(key)
    void existing.opening.then((db) => db.close()).catch(() => undefined)
  }

  const factory = indexedDB
  const openFn = indexedDB.open
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, version)
    request.onupgradeneeded = () => {
      onUpgrade(request.result)
    }
    request.onsuccess = () => {
      const database = request.result
      const evict = () => {
        if (pooledDatabases.get(key)?.opening === opening) pooledDatabases.delete(key)
      }
      const originalClose = database.close.bind(database)
      database.close = () => {
        evict()
        originalClose()
      }
      database.onversionchange = () => {
        database.close()
      }
      database.onclose = evict
      database.onabort = evict
      resolve(database)
    }
    request.onerror = () => {
      if (pooledDatabases.get(key)?.opening === opening) pooledDatabases.delete(key)
      reject(request.error)
    }
    request.onblocked = () => {
      if (pooledDatabases.get(key)?.opening === opening) pooledDatabases.delete(key)
      reject(new Error(blockedMessage))
    }
  })

  pooledDatabases.set(key, { opening, factory, openFn })
  return opening
}

export async function closePooledDatabase(name?: string): Promise<void> {
  for (const [key, entry] of [...pooledDatabases.entries()]) {
    if (name && !key.startsWith(`${name}@`)) continue
    pooledDatabases.delete(key)
    try {
      const database = await entry.opening
      database.close()
    } catch {
      // Failed open requires no close.
    }
  }
}

export function openArchiveDatabase(name: string): Promise<IDBDatabase> {
  return openPooledDatabase(name, DATABASE_VERSION, (database) => {
    if (!database.objectStoreNames.contains('items'))
      database.createObjectStore('items', { keyPath: 'id' })
    if (!database.objectStoreNames.contains('state'))
      database.createObjectStore('state', { keyPath: 'key' })
  })
}

export function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Local archive transaction aborted.'))
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Local archive transaction failed.'))
  })
}
