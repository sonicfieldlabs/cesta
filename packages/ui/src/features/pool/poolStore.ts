import { normalizeServerUrl } from '@cesta/client'
import type { PoolConnectionConfig, PoolLedger } from '@cesta/client'
import { isStableId, type StableId } from '@cesta/domain'

const POOL_CONNECTION_KEY = 'cesta.pool.connection.v1'
const POOL_DEVICE_KEY = 'cesta.pool.device.v1'
const POOL_LEDGER_PREFIX = 'cesta.pool.ledger.v2.'
// If storage fills up, still allow an urgent withdrawal. Keep the intent in
// memory until it can be journaled, scoped exactly like persistent receipts.
const unsavedWithdrawals = new Map<string, PoolLedger>()
function scoped(key: string, libraryKey?: string) {
  return libraryKey ? key + '.' + encodeURIComponent(libraryKey) : key
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

/** True once the session token is past its expiry; such a token is not kept. */
export function isPoolSessionExpired(config: PoolConnectionConfig, now = new Date()): boolean {
  if (!config.sessionToken) return true
  if (!config.expiresAt) return false
  const expiresAt = Date.parse(config.expiresAt)
  return !Number.isFinite(expiresAt) || expiresAt <= now.getTime()
}

/**
 * Loads the saved pool connection. The browser keeps the session token in localStorage (there
 * is no keychain here); a token past its expiry is removed from storage on load and the
 * connection is returned without it, so the interface asks to join again.
 */
export function loadPoolConnection(
  now = new Date(),
  libraryKey?: string,
): PoolConnectionConfig | null {
  const store = storage()
  if (!store) return null
  try {
    const raw = store.getItem(scoped(POOL_CONNECTION_KEY, libraryKey))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PoolConnectionConfig>
    if (
      typeof parsed.serverUrl !== 'string' ||
      typeof parsed.projectId !== 'string' ||
      typeof parsed.sessionToken !== 'string' ||
      typeof parsed.displayName !== 'string'
    ) {
      return null
    }
    const config: PoolConnectionConfig = {
      id: parsed.id ?? `pool-${Date.now()}`,
      label: parsed.label ?? parsed.serverUrl,
      serverUrl: parsed.serverUrl,
      projectId: parsed.projectId as StableId,
      sessionToken: parsed.sessionToken,
      displayName: parsed.displayName,
      role: parsed.role ?? 'participant',
      connectedAt: parsed.connectedAt ?? new Date().toISOString(),
      ...(parsed.userId ? { userId: parsed.userId } : {}),
      ...(parsed.expiresAt ? { expiresAt: parsed.expiresAt } : {}),
      ...(parsed.localProjectId ? { localProjectId: parsed.localProjectId } : {}),
      ...(libraryKey ? { libraryKey } : {}),
      ...(parsed.userId && parsed.localProjectId && parsed.shareExactLocations
        ? { shareExactLocations: true }
        : {}),
      ...(parsed.lastSyncedAt ? { lastSyncedAt: parsed.lastSyncedAt } : {}),
      ...(parsed.renewable ? { renewable: true } : {}),
    }
    if (config.sessionToken && isPoolSessionExpired(config, now)) {
      const withoutToken = { ...config, sessionToken: '' }
      store.setItem(scoped(POOL_CONNECTION_KEY, libraryKey), JSON.stringify(withoutToken))
      return withoutToken
    }
    return config
  } catch {
    return null
  }
}

export function savePoolConnection(
  config: PoolConnectionConfig | null,
  libraryKey = config?.libraryKey,
): boolean {
  const store = storage()
  if (!store) return false
  try {
    if (!config) store.removeItem(scoped(POOL_CONNECTION_KEY, libraryKey))
    else store.setItem(scoped(POOL_CONNECTION_KEY, libraryKey), JSON.stringify(config))
    return true
  } catch {
    return false
  }
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
}

/**
 * A random secret that identifies this browser profile to a pool, so joining again keeps the
 * same participant instead of creating a new one. Only its hash is stored by the server.
 */
function devicePrefix(libraryKey?: string) {
  return 'cesta.pool.device.v2.' + encodeURIComponent(JSON.stringify(libraryKey ?? null)) + '.'
}

function ledgerBelongsToLibrary(key: string, libraryKey?: string): boolean {
  if (!key.startsWith(POOL_LEDGER_PREFIX)) return false
  const rest = key.slice(POOL_LEDGER_PREFIX.length)
  // Receipt keys append `.<itemId>` (`urn:uuid:...`) after the encoded tuple.
  const dotUrn = rest.indexOf('.urn:uuid:')
  const encodedTuple = dotUrn === -1 ? rest : rest.slice(0, dotUrn)
  try {
    const parsed = JSON.parse(decodeURIComponent(encodedTuple)) as unknown
    if (!Array.isArray(parsed)) return false
    return parsed[0] === (libraryKey ?? null)
  } catch {
    return false
  }
}

export function forgetPoolDevice(libraryKey?: string) {
  for (const key of unsavedWithdrawals.keys()) {
    if (ledgerBelongsToLibrary(key, libraryKey)) unsavedWithdrawals.delete(key)
  }
  const store = storage()
  if (!store) return false
  try {
    store.removeItem(scoped(POOL_CONNECTION_KEY, libraryKey))
    store.removeItem(scoped(POOL_DEVICE_KEY, libraryKey))
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i)
      if (
        key &&
        (key.startsWith(devicePrefix(libraryKey)) || ledgerBelongsToLibrary(key, libraryKey))
      ) {
        store.removeItem(key)
      }
    }
    return true
  } catch {
    return false
  }
}

export function loadOrCreateDeviceKey(
  libraryKey: string | undefined,
  serverUrl: string,
): string | undefined {
  const store = storage()
  try {
    const address = normalizeServerUrl(serverUrl)
    const keyName = devicePrefix(libraryKey) + encodeURIComponent(address)
    const legacyName = scoped(POOL_DEVICE_KEY, libraryKey)
    const legacy = store?.getItem(legacyName)
    const saved = legacy ? loadPoolConnection(new Date(), libraryKey) : null
    if (
      store &&
      legacy &&
      saved &&
      normalizeServerUrl(saved.serverUrl) === address &&
      !store.getItem(keyName)
    ) {
      store.setItem(keyName, legacy)
      store.removeItem(legacyName)
    }
    const existing = store?.getItem(keyName)
    if (existing && /^[A-Za-z0-9_-]{32,128}$/u.test(existing)) return existing
    if (!globalThis.crypto?.getRandomValues) return undefined
    const key = base64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)))
    store?.setItem(keyName, key)
    return store ? key : undefined
  } catch {
    return undefined
  }
}

function ledgerKey(config: PoolConnectionConfig) {
  return `${POOL_LEDGER_PREFIX}${encodeURIComponent(
    JSON.stringify([
      config.libraryKey,
      config.localProjectId,
      config.serverUrl,
      config.projectId,
      config.userId,
    ]),
  )}`
}

export function hasPoolWithdrawal(config: PoolConnectionConfig, id: StableId): boolean {
  if (unsavedWithdrawals.get(ledgerKey(config))?.[id]) return true
  const pending = storage()?.getItem(ledgerKey(config) + '.' + id)
  return !!pending && !!JSON.parse(pending).withdrawal
}

// Journal one acknowledged write at a time. A large sync must not serialize the
// entire growing ledger after every Item. Compact only after a complete save.
export function savePoolReceipt(
  config: PoolConnectionConfig,
  id: StableId,
  entry: PoolLedger[string],
) {
  const scope = ledgerKey(config)
  try {
    const store = storage()
    if (!store) throw new Error('Pool storage unavailable.')
    const key = scope + '.' + id
    const raw = store.getItem(key)
    const previous = raw ? (JSON.parse(raw) as PoolLedger[string]) : undefined
    if (
      previous?.withdrawal &&
      (!entry.withdrawal ||
        (entry.remoteRevision ?? 0) < (previous.remoteRevision ?? 0) ||
        (previous.withdrawal.receipt &&
          !previous.withdrawal.needsReview &&
          !entry.withdrawal.receipt))
    )
      return false
    store.setItem(key, JSON.stringify(entry))
    if (entry.withdrawal) {
      const pending = unsavedWithdrawals.get(scope)
      if (pending) {
        delete pending[id]
        if (Object.keys(pending).length === 0) unsavedWithdrawals.delete(scope)
      }
    }
    return true
  } catch {
    if (entry.withdrawal) {
      const pending = unsavedWithdrawals.get(scope) ?? {}
      pending[id] = entry
      unsavedWithdrawals.set(scope, pending)
    }
    return false
  }
}

/** Per-connection sync state: which Items were agreed with the pool, and as what. */
export function loadPoolLedger(config: PoolConnectionConfig): PoolLedger {
  const key = ledgerKey(config)
  const fallback = unsavedWithdrawals.get(key)
  try {
    const store = storage()
    if (!store) return { ...fallback }
    const raw = store.getItem(key)
    const ledger: PoolLedger = raw ? JSON.parse(raw) : {}
    if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) return { ...fallback }
    for (const name of Object.keys(store)) {
      if (!name.startsWith(key + '.')) continue
      const id = name.slice(key.length + 1)
      if (!isStableId(id)) continue
      const entry = store.getItem(name)
      if (entry) {
        const pending = JSON.parse(entry) as PoolLedger[string]
        if (pending.withdrawal || !ledger[id] || pending.syncedAt >= ledger[id].syncedAt)
          ledger[id] = pending
      }
    }
    return Object.assign(ledger, fallback)
  } catch {
    return { ...fallback }
  }
}

export function savePoolLedger(config: PoolConnectionConfig, ledger: PoolLedger): boolean {
  try {
    const store = storage()
    if (!store) return false
    const key = ledgerKey(config)
    store.setItem(key, JSON.stringify(ledger))
    for (const name of Object.keys(store)) {
      if (!name.startsWith(key + '.')) continue
      const id = name.slice(key.length + 1)
      const pending = store.getItem(name)
      // Retain withdrawals independently of compaction. An older tab can
      // finish syncing later and replace the batch with a stale snapshot.
      if (pending && JSON.parse(pending).withdrawal) continue
      if (
        isStableId(id) &&
        ledger[id] &&
        pending &&
        JSON.parse(pending).syncedAt <= ledger[id].syncedAt
      )
        store.removeItem(name)
    }
    return true
  } catch {
    return false
  }
}
