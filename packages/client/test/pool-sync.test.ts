import { beforeEach, describe, expect, it } from 'vitest'
import { createStableId, updateItem, type Item, type Location, type StableId } from '@cesta/domain'
import { serializeItemSidecar } from '@cesta/export'
import {
  hashOpaqueToken,
  HostedWorkflow,
  InMemoryHostedStore,
  MemoryObjectStore,
  type Principal,
} from '@cesta/server'
import { seedProjects, seedWorkspace } from '@cesta/testing'
import {
  HttpPoolSyncTransport,
  PoolRequestError,
  InMemoryItemRepository,
  isFullPoolItem,
  isLocalNetworkHost,
  normalizeServerUrl,
  poolPayloadFor,
  resolvePoolConflict,
  syncItemsWithPool,
  type PoolConnectionConfig,
  type PoolLedger,
  type PoolRemoteRecord,
  type PoolSyncSummary,
  type PoolSyncTransport,
  type UpsertPoolItemRequest,
} from '../src/index.js'

const project = seedProjects[0]!
const LOCAL_WORKSPACE = createStableId(Date.parse('2026-12-01T00:00:00.000Z'))
const LOCAL_PROJECT = createStableId(Date.parse('2026-12-01T00:00:01.000Z'))

/** Over-the-wire copy, as HTTP would deliver it. */
function wire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * The real hosted workflow behind the transport interface, without HTTP. Lists use a page size
 * of 2 so every sync walks several pages.
 */
class WorkflowTransport implements PoolSyncTransport {
  readonly kind = 'custom' as const

  constructor(private readonly workflow: HostedWorkflow) {}

  private principal(config: PoolConnectionConfig): Promise<Principal> {
    return this.workflow.authenticate(`Bearer ${config.sessionToken}`)
  }

  async checkHealth() {
    return { ok: true }
  }
  async getPoolInfo(): Promise<never> {
    throw new Error('not used')
  }
  async joinWithCode(): Promise<never> {
    throw new Error('not used')
  }
  async signInWithInvitation(): Promise<never> {
    throw new Error('not used')
  }
  async createWorkshopCode(): Promise<never> {
    throw new Error('not used')
  }
  async revokeWorkshopCode(): Promise<void> {}
  async disconnect(): Promise<void> {}

  async listRemoteItems(config: PoolConnectionConfig): Promise<PoolRemoteRecord[]> {
    const principal = await this.principal(config)
    const records: PoolRemoteRecord[] = []
    let cursor: string | undefined
    do {
      const page = await this.workflow.listItems(principal, {
        projectId: config.projectId,
        limit: 2,
        ...(cursor ? { cursor } : {}),
      })
      records.push(...wire(page.data))
      cursor = page.nextCursor
    } while (cursor)
    return records
  }

  async upsertItem(
    config: PoolConnectionConfig,
    itemId: StableId,
    payload: Omit<UpsertPoolItemRequest, 'projectId' | 'expectedRevision'>,
    expectedRevision?: number,
  ): Promise<Item> {
    const result = await this.workflow.upsertPoolItem(await this.principal(config), itemId, {
      projectId: config.projectId,
      ...wire(payload),
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    })
    return wire(result.item)
  }
}

interface Device {
  name: string
  repository: InMemoryItemRepository
  config: PoolConnectionConfig
  ledger: PoolLedger
  ownerUserId: StableId
  sync(options?: {
    includePrivate?: boolean
    onReceipt?: (id: StableId, entry: PoolLedger[string]) => void
  }): Promise<PoolSyncSummary>
  items(): Promise<Item[]>
}

let tick = Date.parse('2026-12-07T09:00:00.000Z')
const clock = () => new Date((tick += 1_000))

let store: InMemoryHostedStore
let workflow: HostedWorkflow
let transport: WorkflowTransport
let coordinator: Principal
let coordinatorToken: string
let code: string

async function acceptCoordinator() {
  const token = `cesta_invite_coordinator_${'p'.repeat(40)}`
  store.seedInvitation({
    id: createStableId(tick),
    workspaceId: seedWorkspace.id,
    projectId: project.id,
    email: 'coordinator@example.test',
    role: 'coordinator',
    tokenHash: hashOpaqueToken(token),
    expiresAt: '2026-12-14T00:00:00.000Z',
    createdAt: '2026-12-07T00:00:00.000Z',
  })
  const accepted = await workflow.acceptInvitation(token, 'Coordinator', 'en')
  return accepted
}

function makeDevice(
  name: string,
  session: { sessionToken: string; role: string; principal: Principal; expiresAt: string },
  extra: Partial<PoolConnectionConfig> = {},
): Device {
  const repository = new InMemoryItemRepository([])
  const ownerUserId = createStableId(clock().getTime())
  const device: Device = {
    name,
    repository,
    ownerUserId,
    ledger: {},
    config: {
      id: `pool-${name}`,
      label: name,
      serverUrl: 'https://pool.example.test',
      projectId: project.id,
      sessionToken: session.sessionToken,
      displayName: name,
      role: session.role,
      userId: session.principal.userId,
      expiresAt: session.expiresAt,
      localProjectId: LOCAL_PROJECT,
      connectedAt: '2026-12-07T09:00:00.000Z',
      ...extra,
    },
    async sync(options = {}) {
      const summary = await syncItemsWithPool({
        transport,
        config: device.config,
        localItems: await repository.list(),
        ledger: device.ledger,
        context: {
          localProjectId: LOCAL_PROJECT,
          workspaceId: LOCAL_WORKSPACE,
          ownerUserId,
          actorId: ownerUserId,
        },
        saveLocalItem: (item, expectedRevision) =>
          expectedRevision === null
            ? repository.importSidecar(serializeItemSidecar(item))
            : repository.save(item, expectedRevision),
        now: clock,
        ...options,
      })
      device.ledger = summary.ledger
      return summary
    },
    items: () => repository.list(),
  }
  return device
}

async function joinDevice(name: string, extra: Partial<PoolConnectionConfig> = {}) {
  const joined = await workflow.joinWorkshop({
    code,
    displayName: name,
    locale: 'en',
    deviceKey: `${name.toLowerCase()}-device-key-${'k'.repeat(32)}`,
  })
  return makeDevice(name, joined, extra)
}

function exactLocation(overrides: Partial<Location> = {}): Location {
  const now = '2026-12-07T08:00:00.000Z'
  return {
    id: createStableId(clock().getTime()),
    role: 'capture',
    label: 'Under the bridge, east bank',
    geometry: { type: 'Point', coordinates: [-74.0721, 4.711] },
    source: 'device',
    privacy: 'blurred',
    accuracyM: 4,
    notes: 'Neighbour asked not to be named.',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

async function addLocalItem(
  device: Device,
  title: string,
  options: { visibility?: Item['visibility']; license?: string; location?: Location } = {},
): Promise<Item> {
  const draft = await device.repository.createDraft({
    workspaceId: LOCAL_WORKSPACE,
    projectId: LOCAL_PROJECT,
    ownerUserId: device.ownerUserId,
    createdByUserId: device.ownerUserId,
    title,
    summary: `${title}, recorded at dusk.`,
    visibility: options.visibility ?? 'project',
    language: 'en',
    rights: {
      license: options.license ?? 'CC-BY-4.0',
      consentStatus: 'not_required',
      sensitivity: 'normal',
      publicationAllowed: false,
      machineProcessingAllowed: false,
      publicLocationPolicy: 'blurred',
    },
  })
  const item = updateItem(
    draft,
    { tags: ['river'], locations: [options.location ?? exactLocation()] },
    draft.revision,
    clock(),
    createStableId(),
  )
  return device.repository.save(item, draft.revision)
}

async function editLocal(device: Device, id: StableId, changes: Parameters<typeof updateItem>[1]) {
  const current = (await device.repository.get(id))!
  return device.repository.save(
    updateItem(current, changes, current.revision, clock(), createStableId()),
    current.revision,
  )
}

async function serverItem(id: StableId): Promise<Item> {
  const view = await workflow.getItem(coordinator, id)
  if (!('ownerUserId' in view)) throw new Error('coordinator should read the full Item')
  return view
}

beforeEach(async () => {
  store = new InMemoryHostedStore({ workspace: seedWorkspace, projects: [project] })
  workflow = new HostedWorkflow(store, new MemoryObjectStore(), { clock })
  transport = new WorkflowTransport(workflow)
  const accepted = await acceptCoordinator()
  coordinator = accepted.principal
  coordinatorToken = accepted.sessionToken
  code = (await workflow.createWorkshopCode(coordinator, project.id)).code
})

describe('Shared Pool sync (decision D4: one id on both sides)', () => {
  it('syncs two devices twice without duplicates, keeping private Items local', async () => {
    const ana = await joinDevice('Ana')
    const ben = await joinDevice('Ben')
    const bells = await addLocalItem(ana, 'Plaza bells')
    await addLocalItem(ana, 'Bedroom test', { visibility: 'private' })
    const wind = await addLocalItem(ben, 'Bridge wind')

    const first = [await ana.sync(), await ben.sync(), await ana.sync(), await ben.sync()]
    expect(first.map((summary) => summary.errors)).toEqual([[], [], [], []])
    expect(first[0]).toMatchObject({ pushed: 1, pulled: 0, skippedPrivate: 1 })
    expect(first[1]).toMatchObject({ pushed: 1, pulled: 1 })
    expect(first[2]).toMatchObject({ pushed: 0, pulled: 1, unchanged: 1, skippedPrivate: 1 })
    expect(first[3]).toMatchObject({ pushed: 0, pulled: 0, unchanged: 2 })

    const second = [await ana.sync(), await ben.sync()]
    for (const summary of second) {
      expect(summary).toMatchObject({ pushed: 0, pulled: 0, conflicts: [], errors: [] })
    }

    const pool = await workflow.listItems(coordinator, { projectId: project.id, limit: 100 })
    expect(pool.data.map((item) => item.id).sort()).toEqual([bells.id, wind.id].sort())
    const anaItems = await ana.items()
    const benItems = await ben.items()
    expect(anaItems.map((item) => item.title).sort()).toEqual([
      'Bedroom test',
      'Bridge wind',
      'Plaza bells',
    ])
    expect(benItems.map((item) => item.title).sort()).toEqual(['Bridge wind', 'Plaza bells'])
    // Same ids everywhere; nothing carries the retired cesta:poolSourceId.
    expect(benItems.find((item) => item.title === 'Plaza bells')!.id).toBe(bells.id)
    expect(anaItems.find((item) => item.title === 'Bridge wind')!.id).toBe(wind.id)
    for (const item of [...anaItems, ...benItems]) {
      expect(item.customFields).not.toHaveProperty('cesta:poolSourceId')
    }
  })

  it('sends only public geometry by default and keeps private visibility when asked to push', async () => {
    const ana = await joinDevice('Ana')
    const ben = await joinDevice('Ben')
    const hidden = exactLocation({ privacy: 'hidden', label: 'Home' })
    const bells = await addLocalItem(ana, 'Plaza bells')
    const garden = await addLocalItem(ana, 'Garden', { location: hidden })
    const diary = await addLocalItem(ana, 'Diary', { visibility: 'private' })

    expect(await ana.sync({ includePrivate: true })).toMatchObject({ pushed: 3, errors: [] })

    const stored = await serverItem(bells.id)
    const location = stored.locations[0]!
    expect(location.geometry).toBeUndefined()
    expect(location.notes).toBeUndefined()
    expect(location.accuracyM).toBeUndefined()
    expect(location.label).toBe('Generalized location')
    expect(location.publicGeometry?.type).toBe('Polygon')
    expect(location.id).toBe((await ana.repository.get(bells.id))!.locations[0]!.id)
    expect((await serverItem(garden.id)).locations).toEqual([])
    expect((await serverItem(diary.id)).visibility).toBe('private')

    await ben.sync()
    const benTitles = (await ben.items()).map((item) => item.title)
    expect(benTitles).toContain('Plaza bells')
    expect(benTitles).not.toContain('Diary')
    const benCopy = (await ben.repository.get(bells.id))!
    expect(benCopy.locations[0]!.geometry).toBeUndefined()
    expect(benCopy.locations[0]!.publicGeometry?.type).toBe('Polygon')

    // Opting in shares the exact point, accuracy and notes on the next sync, including the
    // hidden location: coordinators read exact geometry, the public projection still omits it.
    ana.config = { ...ana.config, shareExactLocations: true }
    expect(await ana.sync()).toMatchObject({
      pushed: 2,
      skippedPrivate: 1,
      errors: [],
      conflicts: [],
    })
    expect((await serverItem(diary.id)).locations[0]?.geometry).toBeUndefined()
    const shared = (await serverItem(bells.id)).locations[0]!
    expect(shared.geometry).toEqual({ type: 'Point', coordinates: [-74.0721, 4.711] })
    expect(shared.notes).toBe('Neighbour asked not to be named.')
    expect((await serverItem(garden.id)).locations[0]!.label).toBe('Home')
    // Ben is a contributor: he still sees the public projection only.
    await ben.sync()
    expect((await ben.repository.get(bells.id))!.locations[0]!.geometry).toBeUndefined()
    expect((await ben.repository.get(garden.id))!.locations).toEqual([])
  })

  it('pulls pool edits, pushes local edits, and asks when both sides changed', async () => {
    const ana = await joinDevice('Ana')
    const ben = await joinDevice('Ben')
    const bells = await addLocalItem(ana, 'Plaza bells')
    await ana.sync()
    await ben.sync()

    await editLocal(ana, bells.id, { title: 'Plaza bells at noon' })
    expect(await ana.sync()).toMatchObject({ pushed: 1, pulled: 0, errors: [] })
    expect((await serverItem(bells.id)).title).toBe('Plaza bells at noon')
    expect(await ben.sync()).toMatchObject({ pulled: 1, errors: [] })
    expect((await ben.repository.get(bells.id))!.title).toBe('Plaza bells at noon')

    // Ben may not edit Ana's Item in the pool: his edit stays on his device.
    await editLocal(ben, bells.id, { tags: ['river', 'bells'] })
    expect(await ben.sync()).toMatchObject({ pushed: 0, keptLocal: 1 })
    expect((await serverItem(bells.id)).tags).toEqual(['river'])

    // The coordinator changes the summary in the pool while Ana changes it on her device.
    const current = await serverItem(bells.id)
    await workflow.upsertPoolItem(coordinator, bells.id, {
      projectId: project.id,
      expectedRevision: current.revision,
      ...poolPayloadFor(current, { shareExactLocations: true }),
      summary: 'Edited by the coordinator.',
    })
    await editLocal(ana, bells.id, { summary: 'Edited on the phone.' })
    const conflicted = await ana.sync()
    expect(conflicted.pushed).toBe(0)
    expect(conflicted.conflicts).toHaveLength(1)
    expect(conflicted.conflicts[0]!.fields).toEqual(['summary'])
    expect((await ana.repository.get(bells.id))!.summary).toBe('Edited on the phone.')
    expect((await serverItem(bells.id)).summary).toBe('Edited by the coordinator.')

    // Keep this device's version: the next sync pushes it.
    const local = (await ana.repository.get(bells.id))!
    const resolved = resolvePoolConflict({
      conflict: conflicted.conflicts[0]!,
      local,
      entry: ana.ledger[bells.id],
      choice: 'local',
      context: {
        localProjectId: LOCAL_PROJECT,
        workspaceId: LOCAL_WORKSPACE,
        ownerUserId: ana.ownerUserId,
        actorId: ana.ownerUserId,
      },
      config: ana.config,
      now: clock(),
    })
    expect(resolved.item).toBeUndefined()
    ana.ledger = { ...ana.ledger, [bells.id]: resolved.entry }
    expect(await ana.sync()).toMatchObject({ pushed: 1, conflicts: [], errors: [] })
    expect((await serverItem(bells.id)).summary).toBe('Edited on the phone.')
  })

  it('takes the pool version of a conflict when the user chooses it', async () => {
    const ana = await joinDevice('Ana')
    const bells = await addLocalItem(ana, 'Plaza bells')
    await ana.sync()
    const current = await serverItem(bells.id)
    await workflow.upsertPoolItem(coordinator, bells.id, {
      projectId: project.id,
      expectedRevision: current.revision,
      ...poolPayloadFor(current, { shareExactLocations: true }),
      title: 'Bells (coordinator)',
    })
    await editLocal(ana, bells.id, { title: 'Bells (phone)' })
    const { conflicts } = await ana.sync()
    const local = (await ana.repository.get(bells.id))!
    const resolved = resolvePoolConflict({
      conflict: conflicts[0]!,
      local,
      entry: ana.ledger[bells.id],
      choice: 'pool',
      context: {
        localProjectId: LOCAL_PROJECT,
        workspaceId: LOCAL_WORKSPACE,
        ownerUserId: ana.ownerUserId,
        actorId: ana.ownerUserId,
      },
      config: ana.config,
      now: clock(),
    })
    await ana.repository.save(resolved.item!, local.revision)
    ana.ledger = { ...ana.ledger, [bells.id]: resolved.entry }
    expect((await ana.repository.get(bells.id))!.title).toBe('Bells (coordinator)')
    expect(await ana.sync()).toMatchObject({ pushed: 0, pulled: 0, unchanged: 1, conflicts: [] })
  })

  it('never drops exact geometry held on the device without asking', async () => {
    const ana = await joinDevice('Ana', { shareExactLocations: true })
    const bells = await addLocalItem(ana, 'Plaza bells')
    await ana.sync()
    const current = await serverItem(bells.id)
    expect(current.locations[0]!.geometry).toBeDefined()
    // The coordinator reduces the location to its public form in the pool.
    await workflow.upsertPoolItem(coordinator, bells.id, {
      projectId: project.id,
      expectedRevision: current.revision,
      ...poolPayloadFor(current, { shareExactLocations: false }),
    })
    const summary = await ana.sync()
    expect(summary.conflicts.map((conflict) => conflict.fields)).toEqual([['locations']])
    expect((await ana.repository.get(bells.id))!.locations[0]!.geometry).toBeDefined()
  })

  it("mirrors other participants' Items for a coordinator without stripping what they shared", async () => {
    const ana = await joinDevice('Ana', { shareExactLocations: true })
    const bells = await addLocalItem(ana, 'Plaza bells')
    await ana.sync()
    const desk = makeDevice('Desk', {
      sessionToken: coordinatorToken,
      role: 'coordinator',
      principal: coordinator,
      expiresAt: '2026-12-08T00:00:00.000Z',
    })
    expect(await desk.sync()).toMatchObject({ pulled: 1, errors: [] })
    expect((await desk.repository.get(bells.id))!.locations[0]!.geometry).toBeDefined()
    expect(await desk.sync()).toMatchObject({ pushed: 0, pulled: 0, unchanged: 1 })

    await editLocal(desk, bells.id, { title: 'Plaza bells (catalogued)' })
    expect(await desk.sync()).toMatchObject({ pushed: 1, errors: [] })
    const stored = await serverItem(bells.id)
    expect(stored.title).toBe('Plaza bells (catalogued)')
    expect(stored.locations[0]!.geometry).toEqual({
      type: 'Point',
      coordinates: [-74.0721, 4.711],
    })
    expect(stored.locations[0]!.notes).toBe('Neighbour asked not to be named.')
  })

  it('normalizes licences on push and pull (D6)', async () => {
    const ana = await joinDevice('Ana')
    const bells = await addLocalItem(ana, 'Plaza bells', { license: 'CC BY 4.0' })
    await ana.sync()
    expect((await serverItem(bells.id)).rights.license).toBe('CC-BY-4.0')
    expect(await ana.sync()).toMatchObject({ pushed: 0, unchanged: 1 })
  })

  it('pulls projections of other participants as local Items with public geometry only', async () => {
    const ana = await joinDevice('Ana')
    const ben = await joinDevice('Ben')
    const bells = await addLocalItem(ana, 'Plaza bells')
    await ana.sync()
    const remote = await transport.listRemoteItems(ben.config)
    expect(remote.every((record) => !isFullPoolItem(record))).toBe(true)
    await ben.sync()
    const copy = (await ben.repository.get(bells.id))!
    expect(copy.projectId).toBe(LOCAL_PROJECT)
    expect(copy.ownerUserId).toBe(ben.ownerUserId)
    expect(copy.rights.license).toBe('CC-BY-4.0')
    expect(await ben.sync()).toMatchObject({ pulled: 0, unchanged: 1 })
  })
})

describe('Shared Pool transport', () => {
  it('accepts http:// only on this computer or the local network', () => {
    expect(normalizeServerUrl('https://pool.example.org/')).toBe('https://pool.example.org')
    expect(normalizeServerUrl('http://localhost:4310')).toBe('http://localhost:4310')
    expect(normalizeServerUrl('http://192.168.1.42:8080')).toBe('http://192.168.1.42:8080')
    expect(normalizeServerUrl('http://10.0.0.5')).toBe('http://10.0.0.5')
    expect(normalizeServerUrl('http://cesta.local:8080')).toBe('http://cesta.local:8080')
    expect(normalizeServerUrl('http://[fd12:3456::1]:8080')).toBe('http://[fd12:3456::1]:8080')
    expect(() => normalizeServerUrl('http://pool.example.org')).toThrow(/https/)
    expect(() => normalizeServerUrl('http://172.32.0.1')).toThrow(/https/)
    expect(() => normalizeServerUrl('http://8.8.8.8')).toThrow(/https/)
    expect(isLocalNetworkHost('172.16.4.2')).toBe(true)
    expect(isLocalNetworkHost('169.254.10.1')).toBe(true)
    expect(isLocalNetworkHost('[::1]')).toBe(true)
    expect(isLocalNetworkHost('fe80::1')).toBe(true)
    expect(isLocalNetworkHost('2001:db8::1')).toBe(false)
  })

  it('reads every page of the pool list and refuses a repeated cursor', async () => {
    const ana = await joinDevice('Ana')
    for (const title of ['One', 'Two', 'Three', 'Four', 'Five']) await addLocalItem(ana, title)
    await ana.sync()
    const principal = await workflow.authenticate(`Bearer ${ana.config.sessionToken}`)
    const requested: string[] = []
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = new URL(String(input))
      requested.push(url.search)
      const page = await workflow.listItems(principal, {
        projectId: project.id,
        // The client asks for 100; the stand-in serves 2 per page to force paging.
        limit: 2,
        ...(url.searchParams.get('cursor')
          ? { cursor: url.searchParams.get('cursor') as StableId }
          : {}),
      })
      return new Response(JSON.stringify(page), { status: 200 })
    }) as typeof fetch
    const http = new HttpPoolSyncTransport(fetchImpl)
    const records = await http.listRemoteItems(ana.config)
    expect(records.map((record) => record.title).sort()).toEqual([
      'Five',
      'Four',
      'One',
      'Three',
      'Two',
    ])
    expect(requested).toHaveLength(3)
    expect(requested.every((search) => search.includes('limit=100'))).toBe(true)

    const repeatedCursor = createStableId(1)
    const looping = new HttpPoolSyncTransport(
      (async () =>
        new Response(JSON.stringify({ data: [], nextCursor: repeatedCursor }), {
          status: 200,
        })) as typeof fetch,
    )
    await expect(looping.listRemoteItems(ana.config)).rejects.toThrow(/same page twice/)
  })

  it('times out through a stalled body and cancels a fetch without replaying it', async () => {
    const blocked = new HttpPoolSyncTransport(async () => new Response(new ReadableStream()), 10)
    await expect(blocked.getPoolInfo('https://pool.test')).rejects.toMatchObject({
      code: 'timeout',
    })
    let calls = 0
    const pending = new HttpPoolSyncTransport(async (_url, options) => {
      expect(options?.redirect).toBe('error')
      calls++
      return new Promise<Response>(() => {})
    })
    const result = pending.joinWithCode({
      serverUrl: 'https://pool.test',
      displayName: 'Ana',
      locale: 'en',
      joinCode: 'CESTA-ABCDEF',
    })
    pending.cancelPending()
    await expect(result).rejects.toMatchObject({ code: 'cancelled' })
    expect(calls).toBe(1)
    const syntheticToken = crypto.randomUUID()
    const wrong = new HttpPoolSyncTransport(async (_url, init) => {
      expect(init?.body).toBeUndefined()
      return new Response('{}')
    })
    await expect(
      wrong.signInWithInvitation({
        serverUrl: 'https://other.test',
        token: syntheticToken,
        displayName: 'Ana',
        locale: 'en',
      }),
    ).rejects.toMatchObject({ code: 'wrong_destination' })
    const withCredentials = new URL('https://pool.test')
    withCredentials.username = 'participant'
    withCredentials.password = syntheticToken
    expect(() => normalizeServerUrl(withCredentials.href)).toThrow()
  })

  it('retains acknowledged receipts when the next commit loses its response and reconciles by id', async () => {
    const ana = await joinDevice('Ana')
    await addLocalItem(ana, 'First')
    await addLocalItem(ana, 'Second')
    const original = transport.upsertItem.bind(transport)
    let calls = 0
    transport.upsertItem = async (...args) => {
      const result = await original(...args)
      if (++calls === 2) throw new PoolRequestError('Disconnected', 0, 'network')
      return result
    }
    await expect(
      ana.sync({
        onReceipt: (id, entry) => {
          ana.ledger[id] = structuredClone(entry)
        },
      }),
    ).rejects.toMatchObject({ code: 'network' })
    expect(Object.keys(ana.ledger)).toHaveLength(1)
    expect((await ana.sync()).pushed).toBe(0)
    expect(calls).toBe(2)
    expect(await transport.listRemoteItems(ana.config)).toHaveLength(2)
    await addLocalItem(ana, 'Third')
    transport.upsertItem = async () => {
      throw new PoolRequestError('Expired', 401)
    }
    await expect(ana.sync()).rejects.toMatchObject({ status: 401 })
  })

  it('sends the device id, the payload and the expected revision on upsert', async () => {
    const sent: Array<{ url: string; method?: string; body: unknown }> = []
    const http = new HttpPoolSyncTransport((async (input: string | URL | Request, init) => {
      sent.push({ url: String(input), method: init?.method, body: JSON.parse(String(init?.body)) })
      return new Response(JSON.stringify({ data: { id: bells.id, projectId: project.id } }), {
        status: 200,
      })
    }) as typeof fetch)
    const ana = await joinDevice('Ana')
    const bells = await addLocalItem(ana, 'Plaza bells')
    await http.upsertItem(
      ana.config,
      bells.id,
      poolPayloadFor(bells, { shareExactLocations: false }),
      3,
    )
    expect(sent[0]!.method).toBe('PUT')
    expect(sent[0]!.url).toBe(
      `https://pool.example.test/api/v1/pool/items/${encodeURIComponent(bells.id)}`,
    )
    expect(sent[0]!.body).toMatchObject({ projectId: project.id, expectedRevision: 3 })
    expect(JSON.stringify(sent[0]!.body)).not.toContain('Neighbour')
  })
})
