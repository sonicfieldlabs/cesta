const DATABASE_VERSION = 1

export function openArchiveDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, DATABASE_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains('items'))
        database.createObjectStore('items', { keyPath: 'id' })
      if (!database.objectStoreNames.contains('state'))
        database.createObjectStore('state', { keyPath: 'key' })
    }
    request.onsuccess = () => {
      const database = request.result
      database.onversionchange = () => database.close()
      resolve(database)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () =>
      reject(new Error('Another Cesta tab is blocking the local archive upgrade.'))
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
