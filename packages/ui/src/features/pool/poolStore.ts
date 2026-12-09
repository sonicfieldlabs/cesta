import type { PoolConnectionConfig, PoolLedger } from '@cesta/client'
import type { StableId } from '@cesta/domain'

const POOL_CONNECTION_KEY = 'cesta.pool.connection.v1'
const POOL_DEVICE_KEY = 'cesta.pool.device.v1'
const POOL_LEDGER_PREFIX = 'cesta.pool.ledger.v1.'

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
  return Number.isFinite(expiresAt) && expiresAt <= now.getTime()
}

/**
 * Loads the saved pool connection. The browser keeps the session token in localStorage (there
 * is no keychain here); a token past its expiry is removed from storage on load and the
 * connection is returned without it, so the interface asks to join again.
 */
export function loadPoolConnection(now = new Date()): PoolConnectionConfig | null {
  const store = storage()
  if (!store) return null
  try {
    const raw = store.getItem(POOL_CONNECTION_KEY)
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
      ...(parsed.shareExactLocations ? { shareExactLocations: true } : {}),
      ...(parsed.lastSyncedAt ? { lastSyncedAt: parsed.lastSyncedAt } : {}),
      ...(parsed.renewable ? { renewable: true } : {}),
    }
    if (config.sessionToken && isPoolSessionExpired(config, now)) {
      const withoutToken = { ...config, sessionToken: '' }
      store.setItem(POOL_CONNECTION_KEY, JSON.stringify(withoutToken))
      return withoutToken
    }
    return config
  } catch {
    return null
  }
}

export function savePoolConnection(config: PoolConnectionConfig | null): void {
  const store = storage()
  if (!store) return
  try {
    if (!config) store.removeItem(POOL_CONNECTION_KEY)
    else store.setItem(POOL_CONNECTION_KEY, JSON.stringify(config))
  } catch {
    // Ignore storage restrictions.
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
export function loadOrCreateDeviceKey(): string | undefined {
  const store = storage()
  try {
    const existing = store?.getItem(POOL_DEVICE_KEY)
    if (existing && /^[A-Za-z0-9_-]{32,128}$/u.test(existing)) return existing
    if (!globalThis.crypto?.getRandomValues) return undefined
    const key = base64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)))
    store?.setItem(POOL_DEVICE_KEY, key)
    return store ? key : undefined
  } catch {
    return undefined
  }
}

function ledgerKey(config: Pick<PoolConnectionConfig, 'serverUrl' | 'projectId' | 'userId'>) {
  return `${POOL_LEDGER_PREFIX}${encodeURIComponent(
    `${config.serverUrl}|${config.projectId}|${config.userId ?? ''}`,
  )}`
}

/** Per-connection sync state: which Items were agreed with the pool, and as what. */
export function loadPoolLedger(config: PoolConnectionConfig): PoolLedger {
  try {
    const raw = storage()?.getItem(ledgerKey(config))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as PoolLedger) : {}
  } catch {
    return {}
  }
}

export function savePoolLedger(config: PoolConnectionConfig, ledger: PoolLedger): void {
  try {
    storage()?.setItem(ledgerKey(config), JSON.stringify(ledger))
  } catch {
    // A full or blocked storage loses only sync state; the next sync compares field by field.
  }
}
