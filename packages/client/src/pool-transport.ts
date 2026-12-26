import type {
  JoinPoolRequest,
  PoolInfo,
  UpsertPoolItemRequest,
  WorkshopCodeResponse,
} from '@cesta/api-contract'
import type { Item, Locale, StableId } from '@cesta/domain'
import type { PublicItemProjection } from '@cesta/export'

export type { PoolInfo, UpsertPoolItemRequest } from '@cesta/api-contract'

/**
 * What a pool list returns for one Item: the full Item when this participant may read its
 * sensitive fields (its owner, or a staff role), otherwise the public projection, which carries
 * generalized geometry only.
 */
export type PoolRemoteRecord = Item | PublicItemProjection

export function isFullPoolItem(record: PoolRemoteRecord): record is Item {
  return 'ownerUserId' in record
}

export interface PoolConnectionConfig {
  id: string
  label: string
  serverUrl: string
  projectId: StableId
  sessionToken: string
  displayName: string
  role: string
  connectedAt: string
  /** Pool user id of this participant, used to tell its own Items from others'. */
  userId?: StableId
  /** When the session token stops working; the token is dropped after it. */
  expiresAt?: string
  /** Local Project shared with this pool: only its Items are pushed, pulls land in it. */
  localProjectId?: StableId
  libraryKey?: string
  /**
   * Send exact geometry, accuracy, altitude and location notes. Off by default: the pool then
   * receives only the public (generalized) geometry each location already allows.
   */
  shareExactLocations?: boolean
  lastSyncedAt?: string
  /** This device signed in with an invitation and a device key, so it can renew the session. */
  renewable?: boolean
}

export function canWriteToPool(config: PoolConnectionConfig): boolean {
  return (
    !!config.userId &&
    ['administrator', 'coordinator', 'cataloger', 'facilitator', 'contributor'].includes(
      config.role,
    )
  )
}

export interface PoolHealthResult {
  ok: boolean
  service?: string
  mode?: string
  error?: string
}

export interface PoolJoinParams {
  serverUrl: string
  joinCode: string
  displayName: string
  locale: Locale
  /** Random per-device secret; joining again with it keeps the same participant. */
  deviceKey?: string
}

export interface PoolInvitationParams {
  serverUrl: string
  token: string
  displayName: string
  locale: Locale
  /** Random per-device secret; with it this device can renew the session later. */
  deviceKey?: string
}

export interface PoolRenewParams {
  serverUrl: string
  projectId: StableId
  deviceKey: string
}

export interface PoolJoinResult {
  serverUrl: string
  projectId: StableId
  sessionToken: string
  expiresAt: string
  role: string
  displayName: string
  userId?: StableId
  rejoined?: boolean
  renewable?: boolean
}

export type WorkshopCodeResult = WorkshopCodeResponse

/** An HTTP failure from the pool, with the API error code when the server sent one. */
export class PoolRequestError extends Error {
  override readonly name = 'PoolRequestError'

  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message)
  }
}

/**
 * Decoupled Shared Pool transport contract.
 * Cesta defaults to 100% local-first operation; connecting to a LAN or self-hosted
 * pool is strictly opt-in and passes through this transport boundary so alternative
 * transports (HTTP LAN, self-hosted server, or future peer relays) can swap cleanly.
 */
export interface PoolSyncTransport {
  cancelPending?(): void
  withdrawItem?(
    config: PoolConnectionConfig,
    itemId: StableId,
    expectedRevision: number,
  ): Promise<{ id: StableId; revision: number; withdrawnAt: string }>
  readonly kind: 'http-lan' | 'custom'
  checkHealth(serverUrl: string): Promise<PoolHealthResult>
  getPoolInfo(serverUrl: string): Promise<PoolInfo>
  joinWithCode(params: PoolJoinParams): Promise<PoolJoinResult>
  /** Coordinator sign-in: accept an invitation token issued for this Project. */
  signInWithInvitation(params: PoolInvitationParams): Promise<PoolJoinResult>
  /** New session for a device that signed in with an invitation and its device key. */
  renewSession?(params: PoolRenewParams): Promise<PoolJoinResult>
  createWorkshopCode(params: {
    serverUrl: string
    sessionToken: string
    projectId: StableId
    label?: string
    expiresInHours?: number
    maxUses?: number
  }): Promise<WorkshopCodeResult>
  revokeWorkshopCode(params: {
    serverUrl: string
    sessionToken: string
    projectId: StableId
    code: string
  }): Promise<void>
  /** Every Item of the pool Project this participant can read, across all pages. */
  listRemoteItems(config: PoolConnectionConfig, signal?: AbortSignal): Promise<PoolRemoteRecord[]>
  /**
   * Create the Item under its device id, or update it at `expectedRevision`. Returns the
   * stored Item.
   */
  upsertItem(
    config: PoolConnectionConfig,
    itemId: StableId,
    payload: Omit<UpsertPoolItemRequest, 'projectId' | 'expectedRevision'>,
    expectedRevision?: number,
    signal?: AbortSignal,
  ): Promise<Item>
  disconnect(config: PoolConnectionConfig, deviceKey?: string): Promise<void>
}

function ipv4Octets(hostname: string): number[] | undefined {
  const parts = hostname.split('.')
  if (parts.length !== 4) return undefined
  const octets = parts.map((part) => (/^\d{1,3}$/u.test(part) ? Number(part) : Number.NaN))
  return octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)
    ? octets
    : undefined
}

/**
 * True for hosts that are only reachable on this machine or the local network: localhost,
 * `.local` (mDNS) names, and loopback, private and link-local IPv4/IPv6 addresses.
 */
export function isLocalNetworkHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/gu, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  const octets = ipv4Octets(host)
  if (octets) {
    const [a, b] = octets as [number, number, number, number]
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    )
  }
  if (!host.includes(':')) return false
  if (host === '::1') return true
  // fc00::/7 unique local, fe80::/10 link-local.
  return /^f[cd][0-9a-f]{0,2}:/u.test(host) || /^fe[89ab][0-9a-f]?:/u.test(host)
}

/**
 * Normalizes a pool address. `https://` is accepted anywhere; plain `http://` only for
 * localhost and local-network addresses, because a session token sent over the internet in
 * clear text can be read on the way.
 */
export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/u, '')
  if (!trimmed) throw new Error('A server URL is required.')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Enter a valid http:// or https:// pool URL.')
  }
  if (parsed.username || parsed.password || parsed.hash || parsed.search)
    throw new Error('Use a Pool address without credentials, query or fragment.')
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// pool URLs are supported.')
  }
  if (parsed.protocol === 'http:' && !isLocalNetworkHost(parsed.hostname)) {
    throw new Error(
      'Use https:// for this pool. Plain http:// is accepted only on this computer or the local network.',
    )
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/u, '')
}

export function normalizeWorkshopCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/gu, '')
}

export function encodeWorkshopJoinUri(params: {
  appOrigin: string
  serverUrl: string
  code: string
}): string {
  const url = new URL(params.appOrigin)
  url.searchParams.set('cestaPool', normalizeServerUrl(params.serverUrl))
  url.searchParams.set('cestaCode', normalizeWorkshopCode(params.code))
  return url.toString()
}

export function parseWorkshopJoinUri(href: string): { serverUrl: string; code: string } | null {
  try {
    const url = new URL(href)
    const rawPool = url.searchParams.get('cestaPool')
    const rawCode = url.searchParams.get('cestaCode')
    if (!rawPool || !rawCode) return null
    const serverUrl = normalizeServerUrl(rawPool)
    const code = normalizeWorkshopCode(rawCode)
    if (!code) return null
    return { serverUrl, code }
  } catch {
    return null
  }
}

/** Upper bound on list pages, so a server that keeps returning cursors cannot loop forever. */
const MAX_LIST_PAGES = 1_000
const LIST_PAGE_SIZE = 100

interface SessionResponse {
  data?: {
    projectId: StableId
    sessionToken: string
    expiresAt: string
    role: string
    rejoined?: boolean
    renewable?: boolean
    principal?: { userId?: StableId; displayName?: string }
  }
  error?: { code?: string; message?: string }
}

export class HttpPoolSyncTransport implements PoolSyncTransport {
  readonly kind = 'http-lan' as const
  private readonly pending = new Set<AbortController>()

  constructor(
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
    private readonly deadlineMs = 20000,
  ) {}

  cancelPending() {
    for (const controller of this.pending) controller.abort()
  }

  private async request(url: string, init: RequestInit) {
    const controller = new AbortController()
    this.pending.add(controller)
    const externalSignal = init.signal
    const onExternalAbort = () => controller.abort()
    if (externalSignal?.aborted) {
      controller.abort()
    } else if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.deadlineMs)
    try {
      if (controller.signal.aborted) {
        throw new PoolRequestError('Pool request cancelled.', 0, 'cancelled')
      }
      const stopped = new Promise<never>((_, reject) =>
        controller.signal.addEventListener(
          'abort',
          () =>
            reject(
              new PoolRequestError(
                timedOut ? 'The Pool request timed out.' : 'Pool request cancelled.',
                0,
                timedOut ? 'timeout' : 'cancelled',
              ),
            ),
          { once: true },
        ),
      )
      const read = async () => {
        const response = await this.fetchImpl(url, {
          ...init,
          redirect: 'error',
          credentials: 'omit',
          signal: controller.signal,
        })
        const body: unknown = await response.json().catch(() => null)
        return { status: response.status, ok: response.ok, body: body ?? {} }
      }
      return await Promise.race([stopped, read()])
    } catch (error) {
      if (error instanceof PoolRequestError) throw error
      throw new PoolRequestError(
        'Pool unavailable. Check the server address, connection and allowed origins.',
        0,
        'network',
      )
    } finally {
      clearTimeout(timer)
      externalSignal?.removeEventListener('abort', onExternalAbort)
      this.pending.delete(controller)
    }
  }

  async checkHealth(serverUrl: string): Promise<PoolHealthResult> {
    try {
      const base = normalizeServerUrl(serverUrl)
      const response = await this.request(`${base}/api/v1/health`, {
        headers: { accept: 'application/json' },
      })
      if (!response.ok) {
        return { ok: false, error: `Server responded with HTTP ${response.status}.` }
      }
      const data = response.body as { status?: string; service?: string; mode?: string }
      return {
        ok: data.status === 'ok' && data.service === 'cesta-api',
        ...(data.service ? { service: data.service } : {}),
        ...(data.mode ? { mode: data.mode } : {}),
      }
    } catch (caught) {
      return {
        ok: false,
        error: caught instanceof Error ? caught.message : 'Unable to reach pool server.',
      }
    }
  }

  async getPoolInfo(serverUrl: string): Promise<PoolInfo> {
    const base = normalizeServerUrl(serverUrl)
    const response = await this.request(`${base}/api/v1/pool/info`, {
      headers: { accept: 'application/json' },
    })
    if (!response.ok) {
      throw new PoolRequestError(
        `Could not read pool information (HTTP ${response.status}).`,
        response.status,
      )
    }
    const info = response.body as PoolInfo
    if (
      info.service !== 'cesta-api' ||
      info.mode !== 'shared-pool' ||
      info.transport !== 'http-lan'
    )
      throw new PoolRequestError('This address is not a Cesta Shared Pool.', 0, 'wrong_destination')
    return info
  }

  async joinWithCode(params: PoolJoinParams): Promise<PoolJoinResult> {
    const base = normalizeServerUrl(params.serverUrl)
    const code = normalizeWorkshopCode(params.joinCode)
    if (!code) throw new Error('Enter a workshop join code.')
    const displayName = params.displayName.trim()
    if (!displayName) throw new Error('Enter a display name before joining the pool.')
    const request: JoinPoolRequest = {
      code,
      displayName,
      locale: params.locale,
      ...(params.deviceKey ? { deviceKey: params.deviceKey } : {}),
    }
    return this.session(base, '/api/v1/pool/join', request, displayName, 'Could not join pool')
  }

  async signInWithInvitation(params: PoolInvitationParams): Promise<PoolJoinResult> {
    const base = normalizeServerUrl(params.serverUrl)
    const token = params.token.trim()
    if (!token) throw new Error('Enter the invitation token.')
    const displayName = params.displayName.trim()
    if (!displayName) throw new Error('Enter a display name before signing in.')
    return this.session(
      base,
      '/api/v1/auth/invitations/accept',
      {
        token,
        displayName,
        locale: params.locale,
        ...(params.deviceKey ? { deviceKey: params.deviceKey } : {}),
      },
      displayName,
      'Could not sign in',
    )
  }

  async renewSession(params: PoolRenewParams): Promise<PoolJoinResult> {
    const base = normalizeServerUrl(params.serverUrl)
    return this.session(
      base,
      '/api/v1/auth/sessions/renew',
      { projectId: params.projectId, deviceKey: params.deviceKey },
      '',
      'Could not sign in again',
    )
  }

  private async session(
    base: string,
    path: string,
    body: unknown,
    displayName: string,
    failure: string,
  ): Promise<PoolJoinResult> {
    // Confirm that this endpoint speaks the Pool protocol before sending a secret.
    await this.getPoolInfo(base)
    const response = await this.request(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
    const parsed = response.body as SessionResponse
    if (
      !response.ok ||
      !parsed.data?.sessionToken ||
      !parsed.data.projectId ||
      !Number.isFinite(Date.parse(parsed.data.expiresAt))
    ) {
      throw new PoolRequestError(
        parsed.error?.message ?? `${failure} (HTTP ${response.status}).`,
        response.status,
        parsed.error?.code,
      )
    }
    return {
      serverUrl: base,
      projectId: parsed.data.projectId,
      sessionToken: parsed.data.sessionToken,
      expiresAt: parsed.data.expiresAt,
      role: parsed.data.role,
      displayName: parsed.data.principal?.displayName ?? displayName,
      ...(parsed.data.renewable !== undefined ? { renewable: parsed.data.renewable } : {}),
      ...(parsed.data.principal?.userId ? { userId: parsed.data.principal.userId } : {}),
      ...(parsed.data.rejoined !== undefined ? { rejoined: parsed.data.rejoined } : {}),
    }
  }

  async createWorkshopCode(params: {
    serverUrl: string
    sessionToken: string
    projectId: StableId
    label?: string
    expiresInHours?: number
    maxUses?: number
  }): Promise<WorkshopCodeResult> {
    const base = normalizeServerUrl(params.serverUrl)
    const response = await this.request(
      `${base}/api/v1/projects/${encodeURIComponent(params.projectId)}/workshop-codes`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${params.sessionToken}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          ...(params.label ? { label: params.label } : {}),
          ...(params.expiresInHours ? { expiresInHours: params.expiresInHours } : {}),
          ...(params.maxUses ? { maxUses: params.maxUses } : {}),
        }),
      },
    )
    const body = response.body as {
      data?: WorkshopCodeResult
      error?: { code?: string; message?: string }
    }
    if (!response.ok || !body.data) {
      throw new PoolRequestError(
        body.error?.message ?? `Could not create workshop code (HTTP ${response.status}).`,
        response.status,
        body.error?.code,
      )
    }
    return body.data
  }

  async revokeWorkshopCode(params: {
    serverUrl: string
    sessionToken: string
    projectId: StableId
    code: string
  }): Promise<void> {
    const base = normalizeServerUrl(params.serverUrl)
    const code = normalizeWorkshopCode(params.code)
    const response = await this.request(
      `${base}/api/v1/projects/${encodeURIComponent(params.projectId)}/workshop-codes/${encodeURIComponent(code)}`,
      {
        method: 'DELETE',
        headers: {
          authorization: `Bearer ${params.sessionToken}`,
        },
      },
    )
    if (!response.ok && response.status !== 404) {
      throw new PoolRequestError(
        `Could not revoke workshop code (HTTP ${response.status}).`,
        response.status,
      )
    }
  }

  async listRemoteItems(
    config: PoolConnectionConfig,
    signal?: AbortSignal,
  ): Promise<PoolRemoteRecord[]> {
    const base = normalizeServerUrl(config.serverUrl)
    const records: PoolRemoteRecord[] = []
    const seenCursors = new Set<string>()
    let cursor: string | undefined
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const url = new URL(`${base}/api/v1/items`)
      url.searchParams.set('projectId', config.projectId)
      url.searchParams.set('limit', String(LIST_PAGE_SIZE))
      if (cursor) url.searchParams.set('cursor', cursor)
      const response = await this.request(url.toString(), {
        headers: {
          authorization: `Bearer ${config.sessionToken}`,
          accept: 'application/json',
        },
        ...(signal ? { signal } : {}),
      })
      const body = response.body as {
        data?: PoolRemoteRecord[]
        nextCursor?: string
        error?: { code?: string; message?: string }
      }
      if (!response.ok) {
        throw new PoolRequestError(
          body.error?.message ?? `Could not fetch pool items (HTTP ${response.status}).`,
          response.status,
          body.error?.code,
        )
      }
      if (
        !Array.isArray(body.data) ||
        body.data.some((record) => !record?.id || record.projectId !== config.projectId)
      )
        throw new PoolRequestError('Invalid or mismatched Pool project.', 0, 'wrong_destination')
      records.push(...body.data)
      if (!body.nextCursor) return records
      if (seenCursors.has(body.nextCursor)) {
        throw new Error('The pool returned the same page twice; the list is incomplete.')
      }
      seenCursors.add(body.nextCursor)
      cursor = body.nextCursor
    }
    throw new Error(`The pool list did not end within ${MAX_LIST_PAGES} pages.`)
  }

  async withdrawItem(config: PoolConnectionConfig, itemId: StableId, expectedRevision: number) {
    if (!canWriteToPool(config)) throw new PoolRequestError('Read-only Pool connection.', 403)
    const response = await this.request(
      normalizeServerUrl(config.serverUrl) +
        '/api/v1/pool/items/' +
        encodeURIComponent(itemId) +
        '/withdrawal',
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + config.sessionToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ projectId: config.projectId, expectedRevision }),
      },
    )
    const body = response.body as {
      data?: { id: StableId; revision: number; withdrawnAt: string }
    }
    if (!response.ok || body.data?.id !== itemId)
      throw new PoolRequestError('Withdrawal failed.', response.status)
    return body.data
  }

  async upsertItem(
    config: PoolConnectionConfig,
    itemId: StableId,
    payload: Omit<UpsertPoolItemRequest, 'projectId' | 'expectedRevision'>,
    expectedRevision?: number,
    signal?: AbortSignal,
  ): Promise<Item> {
    if (!canWriteToPool(config) || payload.visibility === 'private')
      throw new PoolRequestError('This Item cannot be uploaded to the Pool.', 403)
    const base = normalizeServerUrl(config.serverUrl)
    const request: UpsertPoolItemRequest = {
      projectId: config.projectId,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      ...payload,
    }
    const response = await this.request(`${base}/api/v1/pool/items/${encodeURIComponent(itemId)}`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${config.sessionToken}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(request),
      ...(signal ? { signal } : {}),
    })
    const body = response.body as {
      data?: Item
      error?: { code?: string; message?: string }
    }
    if (!response.ok || body.data?.id !== itemId || body.data.projectId !== config.projectId) {
      throw new PoolRequestError(
        body.error?.message ?? `Could not push "${payload.title}" (HTTP ${response.status}).`,
        response.status,
        body.error?.code,
      )
    }
    return body.data
  }

  async disconnect(config: PoolConnectionConfig, deviceKey?: string): Promise<void> {
    const base = normalizeServerUrl(config.serverUrl)
    // A renewable device also retires its key, so leaving the pool cannot be undone by renewal.
    const revokeKey = Boolean(config.renewable && deviceKey)
    const response = await this.request(`${base}/api/v1/auth/session`, {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${config.sessionToken}`,
        ...(revokeKey ? { 'content-type': 'application/json' } : {}),
      },
      ...(revokeKey ? { body: JSON.stringify({ projectId: config.projectId, deviceKey }) } : {}),
    })
    if (!response.ok)
      throw new PoolRequestError('Remote sign-out was not confirmed.', response.status)
  }
}
