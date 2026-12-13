import { Readable } from 'node:stream'
import Fastify, { type FastifyRequest } from 'fastify'
import {
  openApiDocument,
  fastifyRequestSchemas,
  requestSchemas,
  type AcceptInvitationRequest,
  type AddAttachmentQuery,
  type RenewSessionRequest,
  type RevokeSessionRequest,
  type BulkUpdateItemsRequest,
  type CreateActivityRequest,
  type CreateInvitationRequest,
  type CreateEditRecipeRequest,
  type CreateItemRequest,
  type CreateUploadRequest,
  type CreateWorkshopCodeRequest,
  type JoinPoolRequest,
  type ListItemsQuery,
  type PoolInfo,
  type ReviewItemRequest,
  type ResearchMcpRequest,
  type RevisionRequest,
  type UpdateAttachmentRequest,
  type UpdateProjectTemplateRequest,
  type UpsertPoolItemRequest,
} from '@cesta/api-contract'
import {
  requireStableId,
  DomainInvariantError,
  RevisionConflictError,
  type ItemStatus,
  type LocationRole,
  type StableId,
  type Visibility,
} from '@cesta/domain'
import { canonicalJson, publicItemsCsv, publicLocationsGeoJson } from '@cesta/export'
import { CestaMcpPrototype } from '@cesta/integrations'
import {
  HostedError,
  type HostedItemFilters,
  type HostedWorkflow,
  type Principal,
} from '@cesta/server'
import appPackage from '../package.json' with { type: 'json' }

export interface PoolJoinRateLimit {
  /** Failed join attempts allowed per client address within the window. */
  maxFailures: number
  windowMs: number
}

export interface PublicExportRateLimit {
  /** Public dataset ZIP downloads allowed per client address within the window. */
  maxRequests: number
  windowMs: number
}

export interface BuildServerOptions {
  ready?: () => Promise<boolean>
  recordChecksumFailure?: () => void
  workflow: HostedWorkflow
  researchMcp?: CestaMcpPrototype<Principal>
  logger?: boolean
  /**
   * Public origin of the Cesta web app that participants open (for workshop join links and
   * QR codes). Without it the pool advertises no app address and clients show the code only.
   */
  poolAppOrigin?: string
  poolJoinRateLimit?: PoolJoinRateLimit
  publicExportRateLimit?: PublicExportRateLimit
  /** Proxy hops to trust for the client address (1 behind the bundled Caddy). */
  trustProxyHops?: number
  /**
   * Browser origins allowed to call the API from another origin (for example the desktop app or
   * a Cesta web app served elsewhere). The app served by the bundled Caddy is same-origin and
   * needs no entry. Requests carry bearer tokens, never cookies, so credentials are not allowed.
   */
  corsOrigins?: string[]
  clock?: () => number
}

export const DEFAULT_POOL_JOIN_RATE_LIMIT: PoolJoinRateLimit = {
  maxFailures: 10,
  windowMs: 10 * 60_000,
}

export const DEFAULT_PUBLIC_EXPORT_RATE_LIMIT: PublicExportRateLimit = {
  maxRequests: 30,
  windowMs: 10 * 60_000,
}

const CORS_ALLOWED_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
const CORS_ALLOWED_HEADERS = 'authorization, content-type, if-none-match, if-range, range'
const CORS_EXPOSED_HEADERS = 'content-disposition, content-length, content-range, etag, retry-after'

/** Parses a comma-separated origin list; each entry must be a bare http(s) origin. */
export function parseCorsOrigins(value: string | undefined): string[] {
  if (!value?.trim()) return []
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const url = new URL(entry)
      const custom = url.protocol === 'tauri:'
      if (!custom && url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new Error(`CORS origin ${entry} must be an http(s) or tauri: origin.`)
      }
      const origin = custom ? `${url.protocol}//${url.host}` : url.origin
      if (entry.replace(/\/$/u, '') !== origin) {
        throw new Error(`CORS origin ${entry} must be an origin without a path.`)
      }
      return origin
    })
}

function appOrigin(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined
  const url = new URL(value.trim())
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The pool app origin must be an http:// or https:// URL.')
  }
  return url.origin
}

const MAX_LIMITER_ENTRIES = 10_000

/**
 * Counts events per client address in a fixed window. Workshop joins and auth endpoints count
 * only failures, so a class joining from one address is not blocked while guessing codes/tokens
 * is; public dataset ZIPs count every download. Bounded with periodic expiry pruning and LRU
 * eviction so IP churn cannot cause unbounded memory growth or per-request O(N) scans.
 */
class AddressWindowLimiter {
  private readonly failures = new Map<string, { count: number; resetAt: number }>()
  private nextPruneAt = 0

  constructor(
    private readonly limit: { max: number; windowMs: number },
    private readonly now: () => number,
  ) {}

  retryAfterSeconds(address: string): number | undefined {
    const entry = this.current(address)
    if (!entry || entry.count < this.limit.max) return undefined
    return Math.max(1, Math.ceil((entry.resetAt - this.now()) / 1000))
  }

  record(address: string): void {
    const now = this.now()
    const entry = this.current(address)
    if (entry) {
      entry.count += 1
      // Refresh Map insertion order so active keys are not evicted first.
      this.failures.delete(address)
      this.failures.set(address, entry)
    } else {
      if (this.failures.size >= MAX_LIMITER_ENTRIES) {
        if (now >= this.nextPruneAt) this.prune(now)
        while (this.failures.size >= MAX_LIMITER_ENTRIES) {
          const oldest = this.failures.keys().next().value
          if (oldest === undefined) break
          this.failures.delete(oldest)
        }
      }
      this.failures.set(address, { count: 1, resetAt: now + this.limit.windowMs })
    }
    if (now >= this.nextPruneAt && this.failures.size > 0) {
      this.prune(now)
    }
  }

  private current(address: string) {
    const entry = this.failures.get(address)
    if (entry && entry.resetAt <= this.now()) {
      this.failures.delete(address)
      return undefined
    }
    return entry
  }

  private prune(now: number): void {
    this.nextPruneAt = now + Math.max(1_000, Math.min(60_000, Math.floor(this.limit.windowMs / 2)))
    for (const [address, entry] of this.failures) {
      if (entry.resetAt <= now) this.failures.delete(address)
    }
  }
}

/** RFC 9110 §13.1.2 weak comparison supporting `*`, comma-separated lists, and `W/` tags. */
function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false
  const normalize = (tag: string) => tag.trim().replace(/^W\//u, '')
  const target = normalize(etag)
  return header
    .split(',')
    .map((part) => part.trim())
    .some((candidate) => candidate === '*' || normalize(candidate) === target)
}

function safeDownloadSlug(value: string): string {
  return (
    value
      .replace(/[^a-zA-Z0-9._-]+/gu, '-')
      .replace(/^-+|-+$/gu, '')
      .slice(0, 100) || 'project'
  )
}

function asBody<T>(value: unknown): T {
  return value as T
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function validationDetails(error: unknown): unknown | undefined {
  if (typeof error !== 'object' || error === null || !('validation' in error)) return undefined
  return error.validation
}

function parseId(value: string): StableId {
  try {
    return requireStableId(value)
  } catch {
    throw new HostedError(400, 'invalid_id', 'A UUIDv7 URN is required.')
  }
}

function parseLimit(value: string | undefined): number {
  if (value === undefined) return 50
  const limit = Number(value)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new HostedError(400, 'invalid_limit', 'The page limit must be between 1 and 100.')
  }
  return limit
}

function parseStatus(value: string | undefined): ItemStatus | undefined {
  if (value === undefined) return undefined
  if (!['draft', 'submitted', 'reviewed', 'published', 'archived'].includes(value)) {
    throw new HostedError(400, 'invalid_status', 'The Item status filter is invalid.')
  }
  return value as ItemStatus
}

function parseVisibility(value: string | undefined): Visibility | undefined {
  if (value === undefined) return undefined
  if (!['private', 'project', 'link', 'public', 'restricted'].includes(value)) {
    throw new HostedError(400, 'invalid_visibility', 'The visibility filter is invalid.')
  }
  return value as Visibility
}

function parseLocationRole(value: string | undefined): LocationRole | undefined {
  if (value === undefined) return undefined
  if (
    ![
      'capture',
      'listening',
      'activity_route',
      'representative',
      'publication',
      'source_described',
      'other',
    ].includes(value)
  ) {
    throw new HostedError(400, 'invalid_location_role', 'The location-role filter is invalid.')
  }
  return value as LocationRole
}

function parseDateFilter(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined
  if (!Number.isFinite(Date.parse(value))) {
    throw new HostedError(400, 'invalid_date_filter', `${field} must be an ISO date-time.`)
  }
  return value
}

function parseBounds(value: string | undefined): HostedItemFilters['bounds'] {
  if (!value) return undefined
  const values = value.split(',').map(Number)
  if (
    values.length !== 4 ||
    values.some((entry) => !Number.isFinite(entry)) ||
    values[0]! < -180 ||
    values[2]! > 180 ||
    values[1]! < -90 ||
    values[3]! > 90 ||
    values[0]! > 180 ||
    values[2]! < -180 ||
    values[1]! > values[3]!
  ) {
    throw new HostedError(400, 'invalid_bbox', 'bbox must be west,south,east,north in WGS84.')
  }
  // west > east is a viewport that crosses the antimeridian, for example 170,-20,-170,-10.
  return { west: values[0]!, south: values[1]!, east: values[2]!, north: values[3]! }
}

async function principalFor(
  workflow: HostedWorkflow,
  request: Pick<FastifyRequest, 'headers'>,
): Promise<Principal> {
  return workflow.authenticate(request.headers.authorization)
}

export function buildServer(options: BuildServerOptions) {
  const workflow = options.workflow
  const researchMcp =
    options.researchMcp ??
    new CestaMcpPrototype<Principal>({
      capabilities: async () => [],
      call: async () => {
        throw new HostedError(
          403,
          'external_processing_disabled',
          'External processing is disabled.',
        )
      },
    })
  const server = Fastify({
    // URLs can include workshop codes and private search queries.
    logger: options.logger
      ? {
          serializers: {
            req: (request: FastifyRequest) => ({
              method: request.method,
              route: request.routeOptions?.url,
            }),
          },
        }
      : false,
    bodyLimit: 1024 * 1024,
    ...(options.trustProxyHops
      ? { trustProxy: (_address: string, hop: number) => hop < options.trustProxyHops! }
      : {}),
  })
  const poolAppOrigin = appOrigin(options.poolAppOrigin)
  const joinLimit = options.poolJoinRateLimit ?? DEFAULT_POOL_JOIN_RATE_LIMIT
  const joinLimiter = new AddressWindowLimiter(
    { max: joinLimit.maxFailures, windowMs: joinLimit.windowMs },
    options.clock ?? Date.now,
  )
  const authLimiter = new AddressWindowLimiter(
    { max: joinLimit.maxFailures, windowMs: joinLimit.windowMs },
    options.clock ?? Date.now,
  )
  const exportLimit = options.publicExportRateLimit ?? DEFAULT_PUBLIC_EXPORT_RATE_LIMIT
  const exportLimiter = new AddressWindowLimiter(
    { max: exportLimit.maxRequests, windowMs: exportLimit.windowMs },
    options.clock ?? Date.now,
  )

  const corsOrigins = new Set(options.corsOrigins ?? [])
  server.addHook('onRequest', async (request, reply) => {
    const origin = singleHeader(request.headers.origin)
    if (!origin || !request.url.startsWith('/api/')) return
    reply.header('vary', 'Origin')
    if (!corsOrigins.has(origin)) {
      if (request.method === 'OPTIONS') return reply.code(403).send()
      return
    }
    reply.header('access-control-allow-origin', origin)
    reply.header('access-control-expose-headers', CORS_EXPOSED_HEADERS)
    if (request.method === 'OPTIONS') {
      return reply
        .code(204)
        .header('access-control-allow-methods', CORS_ALLOWED_METHODS)
        .header('access-control-allow-headers', CORS_ALLOWED_HEADERS)
        .header('access-control-max-age', '600')
        .send()
    }
  })

  server.addContentTypeParser('application/octet-stream', (_request, payload, done) => {
    done(null, payload)
  })

  server.setErrorHandler((error, request, reply) => {
    if (error instanceof HostedError) {
      if (error.code === 'upload_verification_failed') {
        const details = error.details as
          { expectedSha256?: string; receivedSha256?: string } | undefined
        if (details?.expectedSha256 && details.expectedSha256 !== details.receivedSha256)
          options.recordChecksumFailure?.()
      }
      if (
        error.statusCode === 416 &&
        error.details &&
        typeof error.details === 'object' &&
        'size' in error.details
      ) {
        reply.header('content-range', `bytes */${error.details.size}`)
        reply.header('accept-ranges', 'bytes')
      }
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
          requestId: request.id,
        },
      })
    }
    if (error instanceof RevisionConflictError) {
      return reply.code(409).send({
        error: {
          code: 'revision_conflict',
          message: error.message,
          details: { expected: error.expected, actual: error.actual },
          requestId: request.id,
        },
      })
    }
    if (error instanceof DomainInvariantError) {
      return reply.code(409).send({
        error: {
          code: 'readiness_validation_failed',
          message: error.message,
          details: { issues: error.issues },
          requestId: request.id,
        },
      })
    }
    const validation = validationDetails(error)
    if (validation) {
      return reply.code(400).send({
        error: {
          code: 'invalid_request',
          message: 'The request body does not match the API contract.',
          details: validation,
          requestId: request.id,
        },
      })
    }
    if (
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      typeof error.statusCode === 'number' &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    ) {
      return reply.code(error.statusCode).send({
        error: {
          code: 'invalid_request',
          message: 'The request could not be accepted.',
          requestId: request.id,
        },
      })
    }
    request.log.error(error)
    return reply.code(500).send({
      error: {
        code: 'internal_error',
        message: 'The server could not complete the request.',
        requestId: request.id,
      },
    })
  })

  server.get('/', async () => ({
    name: 'Cesta API',
    version: appPackage.version,
  }))

  server.get('/api/v1/health', async () => ({ status: 'ok', service: 'cesta-api' }))
  server.get('/api/v1/ready', async (_request, reply) => {
    const ready = await options.ready?.().catch(() => false)
    return reply
      .header('cache-control', 'no-store')
      .code(ready ? 200 : 503)
      .send({ status: ready ? 'ready' : 'unavailable' })
  })
  server.get('/api/v1/pool/info', async (): Promise<PoolInfo> => ({
    service: 'cesta-api',
    version: appPackage.version,
    mode: 'shared-pool',
    transport: 'http-lan',
    secureContextRecommended: true,
    ...(poolAppOrigin ? { appOrigin: poolAppOrigin } : {}),
  }))
  server.get('/api/v1/openapi.json', async () => openApiDocument)

  server.post<{ Params: { projectId: string }; Body: CreateWorkshopCodeRequest }>(
    '/api/v1/projects/:projectId/workshop-codes',
    { schema: { body: requestSchemas.createWorkshopCode } },
    async (request, reply) => {
      const principal = await principalFor(workflow, request)
      const created = await workflow.createWorkshopCode(
        principal,
        parseId(request.params.projectId),
        asBody<CreateWorkshopCodeRequest>(request.body),
      )
      return reply.code(201).send({ data: created })
    },
  )

  server.delete<{ Params: { projectId: string; code: string } }>(
    '/api/v1/projects/:projectId/workshop-codes/:code',
    async (request, reply) => {
      const principal = await principalFor(workflow, request)
      await workflow.revokeWorkshopCode(
        principal,
        parseId(request.params.projectId),
        request.params.code,
      )
      return reply.code(204).send()
    },
  )

  server.post<{ Body: JoinPoolRequest }>(
    '/api/v1/pool/join',
    { schema: { body: requestSchemas.joinPool } },
    async (request, reply) => {
      const retryAfter = joinLimiter.retryAfterSeconds(request.ip)
      if (retryAfter !== undefined) {
        return reply
          .code(429)
          .header('retry-after', String(retryAfter))
          .send({
            error: {
              code: 'rate_limited',
              message: 'Too many failed join attempts. Try again later.',
              details: { retryAfterSeconds: retryAfter },
              requestId: request.id,
            },
          })
      }
      const body = asBody<JoinPoolRequest>(request.body)
      try {
        const joined = await workflow.joinWorkshop({
          code: body.code,
          displayName: body.displayName,
          ...(body.locale ? { locale: body.locale } : {}),
          ...(body.deviceKey ? { deviceKey: body.deviceKey } : {}),
        })
        return reply.code(201).send({ data: joined })
      } catch (error) {
        if (error instanceof HostedError && error.statusCode < 500) {
          joinLimiter.record(request.ip)
        }
        throw error
      }
    },
  )

  server.post<{
    Params: { itemId: string }
    Body: { projectId: string; expectedRevision: number }
  }>(
    '/api/v1/pool/items/:itemId/withdrawal',
    { schema: { body: requestSchemas.withdrawPoolItem } },
    async (request) => {
      const principal = await principalFor(workflow, request)
      return {
        data: await workflow.withdrawPoolItem(
          principal,
          parseId(request.params.itemId),
          parseId(request.body.projectId),
          request.body.expectedRevision,
        ),
      }
    },
  )
  server.put<{ Params: { itemId: string }; Body: UpsertPoolItemRequest }>(
    '/api/v1/pool/items/:itemId',
    { schema: { body: fastifyRequestSchemas.upsertPoolItem } },
    async (request, reply) => {
      const principal = await principalFor(workflow, request)
      const result = await workflow.upsertPoolItem(
        principal,
        parseId(request.params.itemId),
        asBody<UpsertPoolItemRequest>(request.body),
      )
      return reply.code(result.created ? 201 : 200).send({ data: result.item })
    },
  )

  server.post<{ Body: ResearchMcpRequest }>(
    '/api/v1/research/mcp',
    { schema: { body: requestSchemas.researchMcp } },
    async (request) => {
      const principal = await principalFor(workflow, request)
      return researchMcp.handle(asBody<ResearchMcpRequest>(request.body), principal, request.signal)
    },
  )

  server.post<{ Body: AcceptInvitationRequest }>(
    '/api/v1/auth/invitations/accept',
    { schema: { body: requestSchemas.acceptInvitation } },
    async (request, reply) => {
      const retryAfter = authLimiter.retryAfterSeconds(request.ip)
      if (retryAfter !== undefined) {
        return reply
          .code(429)
          .header('retry-after', String(retryAfter))
          .send({
            error: {
              code: 'rate_limited',
              message: 'Too many failed authentication attempts. Try again later.',
              details: { retryAfterSeconds: retryAfter },
              requestId: request.id,
            },
          })
      }
      const body = asBody<AcceptInvitationRequest>(request.body)
      try {
        const accepted = await workflow.acceptInvitation(
          body.token,
          body.displayName,
          body.locale,
          body.deviceKey,
        )
        return reply.code(201).send({ data: accepted })
      } catch (error) {
        if (error instanceof HostedError && error.statusCode < 500) {
          authLimiter.record(request.ip)
        }
        throw error
      }
    },
  )

  server.post<{ Body: RenewSessionRequest }>(
    '/api/v1/auth/sessions/renew',
    { schema: { body: requestSchemas.renewSession } },
    async (request, reply) => {
      const retryAfter = authLimiter.retryAfterSeconds(request.ip)
      if (retryAfter !== undefined) {
        return reply
          .code(429)
          .header('retry-after', String(retryAfter))
          .send({
            error: {
              code: 'rate_limited',
              message: 'Too many failed authentication attempts. Try again later.',
              details: { retryAfterSeconds: retryAfter },
              requestId: request.id,
            },
          })
      }
      const body = asBody<RenewSessionRequest>(request.body)
      try {
        const renewed = await workflow.renewSession(parseId(body.projectId), body.deviceKey)
        return reply.code(201).send({ data: renewed })
      } catch (error) {
        if (error instanceof HostedError && error.statusCode < 500) {
          authLimiter.record(request.ip)
        }
        throw error
      }
    },
  )

  // The body is optional, so it is checked here rather than by a route schema (which would
  // reject a DELETE without one). The workflow validates the device key's shape.
  server.delete<{ Body: Partial<RevokeSessionRequest> | undefined }>(
    '/api/v1/auth/session',
    async (request, reply) => {
      await principalFor(workflow, request)
      const body = request.body
      if (body !== undefined && body !== null) {
        if (typeof body.projectId !== 'string' || typeof body.deviceKey !== 'string') {
          throw new HostedError(
            400,
            'invalid_request',
            'A sign-out body names projectId and deviceKey.',
          )
        }
      }
      await workflow.revokeSession(
        request.headers.authorization,
        body?.projectId && body.deviceKey
          ? { projectId: parseId(body.projectId), deviceKey: body.deviceKey }
          : undefined,
      )
      return reply.code(204).send()
    },
  )

  server.get('/api/v1/projects', async (request) => {
    const principal = await principalFor(workflow, request)
    const projects = await workflow.listProjects(principal)
    return { data: projects, total: projects.length }
  })

  server.get<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/template',
    async (request) => {
      const principal = await principalFor(workflow, request)
      return {
        data: await workflow.getProjectTemplate(principal, parseId(request.params.projectId)),
      }
    },
  )

  server.patch<{
    Params: { projectId: string }
    Body: UpdateProjectTemplateRequest
  }>(
    '/api/v1/projects/:projectId/template',
    { schema: { body: requestSchemas.updateProjectTemplate } },
    async (request) => {
      const principal = await principalFor(workflow, request)
      return {
        data: await workflow.updateProjectTemplate(
          principal,
          parseId(request.params.projectId),
          asBody<UpdateProjectTemplateRequest>(request.body),
        ),
      }
    },
  )

  server.get<{ Querystring: { projectId?: string } }>('/api/v1/activities', async (request) => {
    const principal = await principalFor(workflow, request)
    if (!request.query.projectId) {
      throw new HostedError(400, 'project_required', 'projectId is required.')
    }
    const activities = await workflow.listActivities(principal, parseId(request.query.projectId))
    return { data: activities, total: activities.length }
  })

  server.post<{ Body: CreateActivityRequest }>(
    '/api/v1/activities',
    { schema: { body: fastifyRequestSchemas.createActivity } },
    async (request, reply) => {
      const principal = await principalFor(workflow, request)
      const activity = await workflow.createActivity(
        principal,
        asBody<CreateActivityRequest>(request.body),
      )
      return reply.code(201).send({ data: activity })
    },
  )

  server.post<{
    Params: { projectId: string }
    Body: CreateInvitationRequest
  }>(
    '/api/v1/projects/:projectId/invitations',
    { schema: { body: requestSchemas.createInvitation } },
    async (request, reply) => {
      const principal = await principalFor(workflow, request)
      const body = asBody<CreateInvitationRequest>(request.body)
      const invitation = await workflow.createInvitation(
        principal,
        parseId(request.params.projectId),
        body.email,
        body.role,
      )
      return reply.code(201).send({ data: invitation })
    },
  )

  server.get<{
    Params: { projectId: string }
    Querystring: { limit?: string; before?: string }
  }>('/api/v1/projects/:projectId/audit-events', async (request) => {
    const principal = await principalFor(workflow, request)
    const rawLimit = request.query.limit
    let limit: number | undefined
    if (rawLimit !== undefined) {
      const parsed = Number(rawLimit)
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1_000) {
        throw new HostedError(400, 'invalid_limit', 'Audit page limit must be between 1 and 1000.')
      }
      limit = parsed
    }
    const before = parseDateFilter(request.query.before, 'before')
    const events = await workflow.listAuditEvents(principal, parseId(request.params.projectId), {
      ...(limit !== undefined ? { limit } : {}),
      ...(before ? { before } : {}),
    })
    return { data: events, total: events.length }
  })

  server.get<{ Querystring: ListItemsQuery }>('/api/v1/items', async (request) => {
    const principal = await principalFor(workflow, request)
    const query = request.query
    const bounds = parseBounds(query.bbox)
    const status = parseStatus(query.status)
    const visibility = parseVisibility(query.visibility)
    const locationRole = parseLocationRole(query.locationRole)
    const updatedFrom = parseDateFilter(query.updatedFrom, 'updatedFrom')
    const updatedTo = parseDateFilter(query.updatedTo, 'updatedTo')
    const filters: HostedItemFilters = {
      projectId: parseId(query.projectId),
      limit: parseLimit(query.limit),
      ...(query.text ? { text: query.text } : {}),
      ...(status ? { status } : {}),
      ...(visibility ? { visibility } : {}),
      ...(query.ownerUserId ? { ownerUserId: parseId(query.ownerUserId) } : {}),
      ...(query.tag ? { tag: query.tag } : {}),
      ...(updatedFrom ? { updatedFrom } : {}),
      ...(updatedTo ? { updatedTo } : {}),
      ...(bounds ? { bounds } : {}),
      ...(locationRole ? { locationRole } : {}),
      ...(query.cursor ? { cursor: parseId(query.cursor) } : {}),
    }
    return workflow.listItems(principal, filters)
  })

  server.post<{ Body: CreateItemRequest }>(
    '/api/v1/items',
    { schema: { body: fastifyRequestSchemas.createItem } },
    async (request, reply) => {
      const principal = await principalFor(workflow, request)
      const item = await workflow.createItem(principal, asBody<CreateItemRequest>(request.body))
      return reply.code(201).send({ data: item })
    },
  )

  server.post<{ Body: BulkUpdateItemsRequest }>(
    '/api/v1/items/bulk-metadata',
    { schema: { body: fastifyRequestSchemas.bulkUpdateItems } },
    async (request) => {
      const principal = await principalFor(workflow, request)
      const items = await workflow.bulkUpdateItems(
        principal,
        asBody<BulkUpdateItemsRequest>(request.body),
      )
      return { data: items, total: items.length }
    },
  )

  server.get<{ Params: { itemId: string } }>('/api/v1/items/:itemId', async (request) => {
    const principal = await principalFor(workflow, request)
    return { data: await workflow.getItem(principal, parseId(request.params.itemId)) }
  })

  server.get<{ Params: { itemId: string } }>('/api/v1/public/items/:itemId', async (request) => ({
    data: await workflow.getPublicItem(parseId(request.params.itemId)),
  }))

  server.get<{ Params: { projectId: string } }>(
    '/api/v1/public/projects/:projectId',
    async (request) => ({
      data: await workflow.getPublicProject(parseId(request.params.projectId)),
    }),
  )

  server.get<{ Params: { projectId: string } }>(
    '/api/v1/public/projects/:projectId/items',
    async (request) => {
      const page = await workflow.getPublicProject(parseId(request.params.projectId))
      return { data: page.items, total: page.items.length }
    },
  )

  server.get<{ Params: { projectId: string } }>(
    '/api/v1/public/projects/:projectId/dataset.json',
    async (request, reply) => {
      const dataset = await workflow.getPublicDataset(parseId(request.params.projectId))
      return reply
        .type('application/json; charset=utf-8')
        .header('cache-control', 'public, no-cache')
        .send(canonicalJson(dataset))
    },
  )

  server.get<{ Params: { projectId: string } }>(
    '/api/v1/public/projects/:projectId/items.csv',
    async (request, reply) => {
      const dataset = await workflow.getPublicDataset(parseId(request.params.projectId))
      return reply
        .type('text/csv; charset=utf-8')
        .header('cache-control', 'public, no-cache')
        .header(
          'content-disposition',
          `attachment; filename="${safeDownloadSlug(dataset.project.slug)}-items.csv"`,
        )
        .send(publicItemsCsv(dataset.items))
    },
  )

  server.get<{ Params: { projectId: string } }>(
    '/api/v1/public/projects/:projectId/locations.geojson',
    async (request, reply) => {
      const dataset = await workflow.getPublicDataset(parseId(request.params.projectId))
      return reply
        .type('application/geo+json; charset=utf-8')
        .header('cache-control', 'public, no-cache')
        .header(
          'content-disposition',
          `attachment; filename="${safeDownloadSlug(dataset.project.slug)}-locations.geojson"`,
        )
        .send(canonicalJson(publicLocationsGeoJson(dataset.items)))
    },
  )

  server.get<{ Params: { projectId: string } }>(
    '/api/v1/public/projects/:projectId/dataset.zip',
    async (request, reply) => {
      const retryAfter = exportLimiter.retryAfterSeconds(request.ip)
      if (retryAfter !== undefined) {
        return reply
          .code(429)
          .header('retry-after', String(retryAfter))
          .send({
            error: {
              code: 'rate_limited',
              message: 'Too many dataset downloads from this address. Try again later.',
              details: { retryAfterSeconds: retryAfter },
              requestId: request.id,
            },
          })
      }
      exportLimiter.record(request.ip)
      const archive = await workflow.exportStaticPublicDataset(parseId(request.params.projectId))
      const etag = `"sha256-${archive.sha256}"`
      if (matchesIfNoneMatch(singleHeader(request.headers['if-none-match']), etag)) {
        return reply
          .code(304)
          .header('etag', etag)
          .header('cache-control', 'public, no-cache')
          .send()
      }
      return reply
        .type('application/zip')
        .header('etag', etag)
        .header('cache-control', 'public, no-cache')
        .header(
          'content-disposition',
          `attachment; filename="${safeDownloadSlug(archive.dataset.project.slug)}-public-dataset.zip"`,
        )
        .send(Buffer.from(archive.bytes))
    },
  )

  server.get<{ Params: { assetId: string } }>(
    '/api/v1/public/assets/:assetId/content',
    async (request, reply) => {
      const conditional = singleHeader(request.headers['if-none-match'])
      const stream = await workflow.streamPublicAsset(
        parseId(request.params.assetId),
        request.headers.range,
        singleHeader(request.headers['if-range']),
        conditional,
      )
      const etag = `"sha256-${stream.access.asset.sha256}"`
      if (matchesIfNoneMatch(conditional, etag)) {
        stream.body.destroy()
        return reply
          .code(304)
          .header('etag', etag)
          .header('cache-control', 'public, no-cache')
          .send()
      }
      reply
        .type(stream.access.asset.mimeType)
        .header(
          'content-length',
          String(
            stream.range
              ? stream.range.end - stream.range.start + 1
              : stream.access.asset.fileSizeBytes,
          ),
        )
        .header('accept-ranges', 'bytes')
        // The bytes are immutable, but publication and consent can change.
        .header('cache-control', 'public, no-cache')
        .header('etag', etag)
        .header('x-content-type-options', 'nosniff')
      if (stream.range)
        reply
          .code(206)
          .header(
            'content-range',
            `bytes ${stream.range.start}-${stream.range.end}/${stream.access.asset.fileSizeBytes}`,
          )
      return reply.send(stream.body)
    },
  )

  server.post<{
    Params: { itemId: string }
    Body: CreateUploadRequest
  }>(
    '/api/v1/items/:itemId/assets/uploads',
    { schema: { body: requestSchemas.createUpload } },
    async (request, reply) => {
      const principal = await principalFor(workflow, request)
      const upload = await workflow.createUpload(
        principal,
        parseId(request.params.itemId),
        asBody<CreateUploadRequest>(request.body),
      )
      return reply.code(201).send({ data: upload })
    },
  )

  server.post<{
    Params: { uploadId: string }
    Querystring: { partNumber?: string }
  }>('/api/v1/uploads/:uploadId/parts', async (request, reply) => {
    const principal = await principalFor(workflow, request)
    if (!(request.body instanceof Readable)) {
      throw new HostedError(
        415,
        'binary_body_required',
        'An application/octet-stream body is required.',
      )
    }
    const partNumber = Number(request.query.partNumber)
    const part = await workflow.uploadPart(
      principal,
      parseId(request.params.uploadId),
      partNumber,
      request.body,
    )
    return reply.code(201).send({ data: part })
  })

  server.post<{ Params: { uploadId: string } }>(
    '/api/v1/uploads/:uploadId/complete',
    async (request) => {
      const principal = await principalFor(workflow, request)
      return { data: await workflow.completeUpload(principal, parseId(request.params.uploadId)) }
    },
  )

  server.post<{ Params: { itemId: string }; Body: RevisionRequest }>(
    '/api/v1/items/:itemId/submit',
    { schema: { body: requestSchemas.revision } },
    async (request) => {
      const principal = await principalFor(workflow, request)
      const body = asBody<RevisionRequest>(request.body)
      return {
        data: await workflow.submitItem(
          principal,
          parseId(request.params.itemId),
          body.expectedRevision,
        ),
      }
    },
  )

  server.post<{ Params: { itemId: string }; Body: ReviewItemRequest }>(
    '/api/v1/items/:itemId/reviews',
    { schema: { body: requestSchemas.reviewItem } },
    async (request) => {
      const principal = await principalFor(workflow, request)
      const body = asBody<ReviewItemRequest>(request.body)
      return {
        data: await workflow.reviewItem(
          principal,
          parseId(request.params.itemId),
          body.expectedRevision,
          body.decision,
          body.note,
        ),
      }
    },
  )

  server.post<{ Params: { itemId: string }; Body: RevisionRequest }>(
    '/api/v1/items/:itemId/publication',
    { schema: { body: requestSchemas.revision } },
    async (request) => {
      const principal = await principalFor(workflow, request)
      const body = asBody<RevisionRequest>(request.body)
      return {
        data: await workflow.publishItem(
          principal,
          parseId(request.params.itemId),
          body.expectedRevision,
        ),
      }
    },
  )

  server.get<{ Params: { itemId: string } }>('/api/v1/items/:itemId/export', async (request) => {
    const principal = await principalFor(workflow, request)
    return workflow.exportItem(principal, parseId(request.params.itemId))
  })

  server.post<{ Params: { itemId: string }; Body: CreateEditRecipeRequest }>(
    '/api/v1/items/:itemId/edit-recipes',
    { schema: { body: requestSchemas.createEditRecipe } },
    async (request) => {
      const principal = await principalFor(workflow, request)
      return {
        data: await workflow.saveEditRecipe(
          principal,
          parseId(request.params.itemId),
          asBody<CreateEditRecipeRequest>(request.body),
        ),
      }
    },
  )

  server.post<{ Params: { itemId: string; recipeId: string } }>(
    '/api/v1/items/:itemId/edit-recipes/:recipeId/render',
    async (request) => {
      const principal = await principalFor(workflow, request)
      return {
        data: await workflow.queueEditRender(
          principal,
          parseId(request.params.itemId),
          parseId(request.params.recipeId),
        ),
      }
    },
  )

  server.get<{ Params: { assetId: string } }>(
    '/api/v1/assets/:assetId/content',
    async (request, reply) => {
      const principal = await principalFor(workflow, request)
      const conditional = singleHeader(request.headers['if-none-match'])
      const stream = await workflow.streamAsset(
        principal,
        parseId(request.params.assetId),
        request.headers.range,
        singleHeader(request.headers['if-range']),
        conditional,
      )
      const etag = `"sha256-${stream.access.asset.sha256}"`
      if (matchesIfNoneMatch(conditional, etag)) {
        stream.body.destroy()
        return reply
          .code(304)
          .header('etag', etag)
          .header('cache-control', 'private, no-store')
          .send()
      }
      reply
        .type(stream.access.asset.mimeType)
        .header(
          'content-length',
          String(
            stream.range
              ? stream.range.end - stream.range.start + 1
              : stream.access.asset.fileSizeBytes,
          ),
        )
        .header('accept-ranges', 'bytes')
        .header('cache-control', 'private, no-store')
        .header('etag', etag)
        .header('x-content-type-options', 'nosniff')
        .header(
          'content-disposition',
          `inline; filename*=UTF-8''${encodeURIComponent(stream.access.asset.originalFilename)}`,
        )
      if (stream.range)
        reply
          .code(206)
          .header(
            'content-range',
            `bytes ${stream.range.start}-${stream.range.end}/${stream.access.asset.fileSizeBytes}`,
          )
      return reply.send(stream.body)
    },
  )

  server.post<{ Params: { itemId: string }; Querystring: AddAttachmentQuery }>(
    '/api/v1/items/:itemId/attachments',
    { schema: { querystring: requestSchemas.addAttachmentQuery } },
    async (request, reply) => {
      const principal = await principalFor(workflow, request)
      if (!(request.body instanceof Readable)) {
        throw new HostedError(
          415,
          'binary_body_required',
          'An application/octet-stream body is required.',
        )
      }
      const query = request.query
      const item = await workflow.addAttachment(
        principal,
        parseId(request.params.itemId),
        {
          expectedRevision: query.expectedRevision,
          filename: query.filename,
          mimeType: query.mimeType,
          ...(query.kind ? { kind: query.kind } : {}),
          ...(query.visibility ? { visibility: query.visibility } : {}),
          ...(query.caption !== undefined ? { caption: query.caption } : {}),
          ...(query.altText !== undefined ? { altText: query.altText } : {}),
          ...(query.isCover !== undefined ? { isCover: query.isCover } : {}),
          ...(query.sha256 ? { sha256: query.sha256 } : {}),
        },
        request.body,
      )
      return reply.code(201).send({ data: item })
    },
  )

  server.patch<{ Params: { itemId: string; attachmentId: string }; Body: UpdateAttachmentRequest }>(
    '/api/v1/items/:itemId/attachments/:attachmentId',
    { schema: { body: requestSchemas.updateAttachment } },
    async (request) => {
      const principal = await principalFor(workflow, request)
      return {
        data: await workflow.updateAttachment(
          principal,
          parseId(request.params.itemId),
          parseId(request.params.attachmentId),
          asBody<UpdateAttachmentRequest>(request.body),
        ),
      }
    },
  )

  server.delete<{
    Params: { itemId: string; attachmentId: string }
    Querystring: { expectedRevision: number }
  }>(
    '/api/v1/items/:itemId/attachments/:attachmentId',
    {
      schema: {
        querystring: {
          type: 'object',
          required: ['expectedRevision'],
          properties: { expectedRevision: { type: 'integer', minimum: 1 } },
        },
      },
    },
    async (request) => {
      const principal = await principalFor(workflow, request)
      return {
        data: await workflow.removeAttachment(
          principal,
          parseId(request.params.itemId),
          parseId(request.params.attachmentId),
          request.query.expectedRevision,
        ),
      }
    },
  )

  server.get<{ Params: { attachmentId: string } }>(
    '/api/v1/attachments/:attachmentId/content',
    async (request, reply) => {
      const principal = await principalFor(workflow, request)
      const stream = await workflow.streamAttachment(
        principal,
        parseId(request.params.attachmentId),
      )
      const etag = `"sha256-${stream.access.attachment.sha256}"`
      if (matchesIfNoneMatch(singleHeader(request.headers['if-none-match']), etag)) {
        stream.body.destroy()
        return reply
          .code(304)
          .header('etag', etag)
          .header('cache-control', 'private, no-store')
          .send()
      }
      const filename = stream.access.attachment.originalFilename ?? 'attachment'
      return reply
        .type(stream.access.attachment.mimeType)
        .header('content-length', String(stream.access.attachment.fileSizeBytes))
        .header('cache-control', 'private, no-store')
        .header('etag', etag)
        .header('x-content-type-options', 'nosniff')
        .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(filename)}`)
        .send(stream.body)
    },
  )

  server.get<{ Params: { attachmentId: string } }>(
    '/api/v1/public/attachments/:attachmentId/content',
    async (request, reply) => {
      const stream = await workflow.streamPublicAttachment(parseId(request.params.attachmentId))
      const etag = `"sha256-${stream.access.attachment.sha256}"`
      if (matchesIfNoneMatch(singleHeader(request.headers['if-none-match']), etag)) {
        stream.body.destroy()
        return reply
          .code(304)
          .header('etag', etag)
          .header('cache-control', 'public, no-cache')
          .send()
      }
      // No filename: the public projection never names the uploaded file.
      return (
        reply
          .type(stream.access.attachment.mimeType)
          .header('content-length', String(stream.access.attachment.fileSizeBytes))
          // The bytes are immutable, but publication and visibility can change.
          .header('cache-control', 'public, no-cache')
          .header('etag', etag)
          .header('x-content-type-options', 'nosniff')
          .header('content-disposition', 'inline')
          .send(stream.body)
      )
    },
  )

  server.get<{ Params: { jobId: string } }>('/api/v1/jobs/:jobId', async (request) => {
    const principal = await principalFor(workflow, request)
    return { data: await workflow.getJob(principal, parseId(request.params.jobId)) }
  })

  server.post<{ Params: { jobId: string } }>('/api/v1/jobs/:jobId/retry', async (request) => {
    const principal = await principalFor(workflow, request)
    return { data: await workflow.retryJob(principal, parseId(request.params.jobId)) }
  })

  return server
}
