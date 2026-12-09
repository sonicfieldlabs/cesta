/**
 * Browser storage durability helpers. The browser profile is a real archive
 * (not a capture front-end), so Cesta asks for persistent storage on the first
 * durable write, reports the answer, and never hides a quota failure.
 */

export interface BrowserStorageReport {
  /** `null` when the Storage API is unavailable. */
  persisted: boolean | null
  usageBytes: number | null
  quotaBytes: number | null
}

type StorageManagerLike = {
  persist?: () => Promise<boolean>
  persisted?: () => Promise<boolean>
  estimate?: () => Promise<{ usage?: number; quota?: number }>
}

function storageManager(): StorageManagerLike | null {
  if (typeof navigator === 'undefined') return null
  const manager = (navigator as unknown as { storage?: StorageManagerLike }).storage
  return manager ?? null
}

let persistRequest: Promise<boolean | null> | undefined

/**
 * Asks the browser to protect this origin's storage from eviction. Memoised:
 * the prompt (where a browser shows one) appears at most once per page load.
 */
export function requestPersistentStorage(
  options: { fresh?: boolean } = {},
): Promise<boolean | null> {
  if (options.fresh) persistRequest = undefined
  persistRequest ??= (async () => {
    const manager = storageManager()
    if (!manager?.persist) return null
    try {
      return await manager.persist()
    } catch {
      return null
    }
  })()
  return persistRequest
}

export async function isStoragePersisted(): Promise<boolean | null> {
  const manager = storageManager()
  if (!manager?.persisted) return null
  try {
    return await manager.persisted()
  } catch {
    return null
  }
}

export async function estimateBrowserStorage(): Promise<{
  usageBytes: number | null
  quotaBytes: number | null
}> {
  const manager = storageManager()
  if (!manager?.estimate) return { usageBytes: null, quotaBytes: null }
  try {
    const estimate = await manager.estimate()
    return {
      usageBytes: typeof estimate.usage === 'number' ? estimate.usage : null,
      quotaBytes: typeof estimate.quota === 'number' ? estimate.quota : null,
    }
  } catch {
    return { usageBytes: null, quotaBytes: null }
  }
}

export async function readBrowserStorageReport(): Promise<BrowserStorageReport> {
  const [persisted, estimate] = await Promise.all([isStoragePersisted(), estimateBrowserStorage()])
  return { persisted, ...estimate }
}

/** Resets the memoised persistence request (tests only). */
export function resetBrowserStorageRequests(): void {
  persistRequest = undefined
}

export function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const named = error as { name?: string; code?: number; message?: string }
  return (
    named.name === 'QuotaExceededError' ||
    named.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    named.code === 22 ||
    named.code === 1014 ||
    /quota/iu.test(named.message ?? '')
  )
}

/** A durable browser write failed; the message says what the user can do. */
export class BrowserStorageError extends Error {
  override readonly name = 'BrowserStorageError'
  constructor(
    message: string,
    override readonly cause: unknown,
    readonly quotaExceeded: boolean,
  ) {
    super(message)
  }
}

export function describeStorageFailure(caught: unknown): BrowserStorageError {
  if (caught instanceof BrowserStorageError) return caught
  const quota = isQuotaExceededError(caught)
  return new BrowserStorageError(
    quota
      ? 'This browser profile has no storage left for the file. Free space or export the archive, then try again.'
      : `The file could not be saved in this browser profile${
          caught instanceof Error && caught.message ? `: ${caught.message}` : '.'
        }`,
    caught,
    quota,
  )
}

const errorListeners = new Set<(error: BrowserStorageError) => void>()

/** Background browser storage failures (releases, lazy loads) are reported here. */
export function subscribeBrowserStorageErrors(
  listener: (error: BrowserStorageError) => void,
): () => void {
  errorListeners.add(listener)
  return () => errorListeners.delete(listener)
}

export function reportBrowserStorageError(caught: unknown): void {
  const error = describeStorageFailure(caught)
  for (const listener of errorListeners) listener(error)
}
