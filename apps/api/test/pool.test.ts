import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  HttpPoolSyncTransport,
  InMemoryItemRepository,
  syncItemsWithPool,
  type PoolConnectionConfig,
  type PoolLedger,
  type PoolSyncSummary,
} from '@cesta/client'
import { createStableId, updateItem, type Item, type StableId } from '@cesta/domain'
import { serializeItemSidecar } from '@cesta/export'
import {
  hashOpaqueToken,
  HostedWorkflow,
  InMemoryHostedStore,
  MemoryObjectStore,
} from '@cesta/server'
import { seedProjects, seedWorkspace } from '@cesta/testing'
import { buildServer, type BuildServerOptions } from '../src/server.js'

const project = seedProjects[0]!
const coordinatorToken = `cesta_invite_pool_coordinator_${'c'.repeat(40)}`
const servers: Array<ReturnType<typeof buildServer>> = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
})

function poolServer(options: Omit<BuildServerOptions, 'workflow'> = {}) {
  const store = new InMemoryHostedStore({ workspace: seedWorkspace, projects: [project] })
  store.seedInvitation({
    id: createStableId(Date.parse('2026-12-07T08:00:00.000Z')),
    workspaceId: seedWorkspace.id,
    projectId: project.id,
    email: 'coordinator@example.test',
    role: 'coordinator',
    tokenHash: hashOpaqueToken(coordinatorToken),
    expiresAt: '2099-01-01T00:00:00.000Z',
    createdAt: '2026-12-07T08:00:00.000Z',
  })
  const workflow = new HostedWorkflow(store, new MemoryObjectStore())
  const server = buildServer({ workflow, ...options })
  servers.push(server)
  return { server, workflow }
}

describe('Shared Pool HTTP routes', () => {
  it('advertises the configured app origin and validates bodies against the contract', async () => {
    const { server } = poolServer({ poolAppOrigin: 'https://pool.example.test:8443/ignored/path' })
    const info = await server.inject({ method: 'GET', url: '/api/v1/pool/info' })
    expect(info.json()).toMatchObject({
      mode: 'shared-pool',
      appOrigin: 'https://pool.example.test:8443',
    })

    for (const payload of [
      { code: 'CESTA_!!', displayName: 'Ana' },
      { code: 'CESTA-ABCDEF', displayName: 'A' },
      { code: 'CESTA-ABCDEF', displayName: 'Ana', deviceKey: 'short' },
      { displayName: 'Ana' },
    ]) {
      const invalid = await server.inject({ method: 'POST', url: '/api/v1/pool/join', payload })
      expect(invalid.statusCode).toBe(400)
      expect(invalid.json().error.code).toBe('invalid_request')
    }
    // Unknown properties are dropped by the validator (removeAdditional), never acted on.
    const smuggled = await server.inject({
      method: 'POST',
      url: '/api/v1/pool/join',
      payload: { code: 'CESTA-ABCDEF', displayName: 'Ana', role: 'coordinator' },
    })
    expect(smuggled.statusCode).toBe(404)

    const unconfigured = poolServer().server
    const plain = await unconfigured.inject({ method: 'GET', url: '/api/v1/pool/info' })
    expect(plain.json()).not.toHaveProperty('appOrigin')
  })

  it('renews a coordinator session with the device key and stops after sign-out', async () => {
    const { server } = poolServer()
    const deviceKey = 'coordinator-device-key-'.padEnd(48, 'k')
    const accepted = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/invitations/accept',
      payload: { token: coordinatorToken, displayName: 'Coordinator', locale: 'en', deviceKey },
    })
    expect(accepted.statusCode).toBe(201)
    expect(accepted.json().data).toMatchObject({ role: 'coordinator', renewable: true })

    const renewed = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/sessions/renew',
      payload: { projectId: project.id, deviceKey },
    })
    expect(renewed.statusCode).toBe(201)
    const renewedToken = renewed.json().data.sessionToken as string
    expect(renewedToken).not.toBe(accepted.json().data.sessionToken)
    expect(renewed.json().data).toMatchObject({ role: 'coordinator', projectId: project.id })
    const projects = await server.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${renewedToken}` },
    })
    expect(projects.statusCode).toBe(200)

    const wrongProject = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/sessions/renew',
      payload: { projectId: createStableId(), deviceKey },
    })
    expect(wrongProject.statusCode).toBe(401)
    expect(wrongProject.json().error.code).toBe('renewal_key_invalid')

    const signedOut = await server.inject({
      method: 'DELETE',
      url: '/api/v1/auth/session',
      headers: { authorization: `Bearer ${renewedToken}` },
      payload: { projectId: project.id, deviceKey },
    })
    expect(signedOut.statusCode).toBe(204)
    const afterSignOut = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/sessions/renew',
      payload: { projectId: project.id, deviceKey },
    })
    expect(afterSignOut.statusCode).toBe(401)

    // Signing out without a body still ends only the session.
    const plainSignOut = await server.inject({
      method: 'DELETE',
      url: '/api/v1/auth/session',
      headers: { authorization: `Bearer ${accepted.json().data.sessionToken as string}` },
    })
    expect(plainSignOut.statusCode).toBe(204)
  })

  it('limits failed joins per address but not successful ones', async () => {
    let clock = Date.parse('2026-12-07T09:00:00.000Z')
    const { server } = poolServer({
      poolJoinRateLimit: { maxFailures: 3, windowMs: 60_000 },
      clock: () => clock,
    })
    const coordinator = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/invitations/accept',
      payload: { token: coordinatorToken, displayName: 'Coordinator', locale: 'en' },
    })
    const session = coordinator.json().data.sessionToken as string
    const created = await server.inject({
      method: 'POST',
      url: `/api/v1/projects/${encodeURIComponent(project.id)}/workshop-codes`,
      headers: { authorization: `Bearer ${session}` },
      payload: {},
    })
    const code = created.json().data.code as string

    for (let index = 0; index < 5; index += 1) {
      const ok = await server.inject({
        method: 'POST',
        url: '/api/v1/pool/join',
        payload: { code, displayName: `Participant ${index}` },
      })
      expect(ok.statusCode).toBe(201)
    }
    for (let index = 0; index < 3; index += 1) {
      const wrong = await server.inject({
        method: 'POST',
        url: '/api/v1/pool/join',
        payload: { code: 'CESTA-WRONG2', displayName: 'Guess' },
      })
      expect(wrong.statusCode).toBe(404)
    }
    const limited = await server.inject({
      method: 'POST',
      url: '/api/v1/pool/join',
      payload: { code, displayName: 'Late' },
    })
    expect(limited.statusCode).toBe(429)
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0)
    clock += 60_000
    const after = await server.inject({
      method: 'POST',
      url: '/api/v1/pool/join',
      payload: { code, displayName: 'Late' },
    })
    expect(after.statusCode).toBe(201)
  })

  it('upserts under the client id: 201, then 200 unchanged, then 409 on a stale revision', async () => {
    const { server } = poolServer()
    const coordinator = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/invitations/accept',
      payload: { token: coordinatorToken, displayName: 'Coordinator', locale: 'en' },
    })
    const auth = { authorization: `Bearer ${coordinator.json().data.sessionToken as string}` }
    const itemId = createStableId(Date.parse('2026-12-07T09:30:00.000Z'))
    const body = {
      projectId: project.id,
      title: 'Plaza bells',
      summary: '',
      visibility: 'project',
      language: 'en',
      tags: [],
      locations: [],
      rights: { license: 'CC-BY-4.0' },
    }
    const url = `/api/v1/pool/items/${encodeURIComponent(itemId)}`
    const created = await server.inject({ method: 'PUT', url, headers: auth, payload: body })
    expect(created.statusCode).toBe(201)
    expect(created.json().data.id).toBe(itemId)
    const unchanged = await server.inject({ method: 'PUT', url, headers: auth, payload: body })
    expect(unchanged.statusCode).toBe(200)
    const updated = await server.inject({
      method: 'PUT',
      url,
      headers: auth,
      payload: { ...body, title: 'Bells', expectedRevision: 1 },
    })
    expect(updated.json().data.revision).toBe(2)
    const stale = await server.inject({
      method: 'PUT',
      url,
      headers: auth,
      payload: { ...body, title: 'Stale', expectedRevision: 1 },
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().error.code).toBe('revision_conflict')
  })
})

describe('two devices over HTTP', () => {
  it('sync twice with no duplicates on either device or in the pool', async () => {
    const { server, workflow } = poolServer()
    await server.listen({ host: '127.0.0.1', port: 0 })
    const serverUrl = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}`
    const http = new HttpPoolSyncTransport()

    const coordinator = await http.signInWithInvitation({
      serverUrl,
      token: coordinatorToken,
      displayName: 'Coordinator',
      locale: 'en',
    })
    expect(coordinator.role).toBe('coordinator')
    const { code } = await http.createWorkshopCode({
      serverUrl,
      sessionToken: coordinator.sessionToken,
      projectId: coordinator.projectId,
    })

    const localProjectId = createStableId(Date.parse('2026-12-01T00:00:00.000Z'))
    const workspaceId = createStableId(Date.parse('2026-12-01T00:00:01.000Z'))

    async function device(name: string) {
      const deviceKey = `${name}-${'d'.repeat(40)}`
      const joined = await http.joinWithCode({
        serverUrl,
        joinCode: code,
        displayName: name,
        locale: 'en',
        deviceKey,
      })
      const repository = new InMemoryItemRepository([])
      const ownerUserId = createStableId(Date.now())
      let ledger: PoolLedger = {}
      const config: PoolConnectionConfig = {
        id: name,
        label: name,
        serverUrl,
        projectId: joined.projectId,
        sessionToken: joined.sessionToken,
        displayName: name,
        role: joined.role,
        connectedAt: new Date().toISOString(),
        expiresAt: joined.expiresAt,
        localProjectId,
        ...(joined.userId ? { userId: joined.userId } : {}),
      }
      return {
        joined,
        repository,
        async add(title: string): Promise<Item> {
          const draft = await repository.createDraft({
            workspaceId,
            projectId: localProjectId,
            ownerUserId,
            createdByUserId: ownerUserId,
            title,
            visibility: 'project',
            language: 'en',
            rights: {
              license: 'CC-BY-4.0',
              consentStatus: 'not_required',
              sensitivity: 'normal',
              publicationAllowed: false,
              machineProcessingAllowed: false,
              publicLocationPolicy: 'blurred',
            },
          })
          return repository.save(
            updateItem(draft, { tags: ['workshop'] }, draft.revision, new Date(), createStableId()),
            draft.revision,
          )
        },
        async sync(): Promise<PoolSyncSummary> {
          const summary = await syncItemsWithPool({
            transport: http,
            config,
            localItems: await repository.list(),
            ledger,
            context: { localProjectId, workspaceId, ownerUserId, actorId: ownerUserId },
            saveLocalItem: (item, expectedRevision) =>
              expectedRevision === null
                ? repository.importSidecar(serializeItemSidecar(item))
                : repository.save(item, expectedRevision),
          })
          ledger = summary.ledger
          return summary
        },
      }
    }

    const phone = await device('phone')
    const laptop = await device('laptop')
    const ids: StableId[] = []
    for (const title of ['Market murmur', 'Harbor gulls']) ids.push((await phone.add(title)).id)
    ids.push((await laptop.add('Bridge wind')).id)

    const rounds: PoolSyncSummary[][] = []
    for (let round = 0; round < 3; round += 1) {
      rounds.push([await phone.sync(), await laptop.sync()])
    }
    for (const summary of rounds.flat()) expect(summary.errors).toEqual([])
    expect(rounds[2]!.map((summary) => [summary.pushed, summary.pulled])).toEqual([
      [0, 0],
      [0, 0],
    ])

    for (const repository of [phone.repository, laptop.repository]) {
      const local = await repository.list()
      expect(local.map((item) => item.id).sort()).toEqual([...ids].sort())
    }
    const principal = await workflow.authenticate(`Bearer ${coordinator.sessionToken}`)
    const pool = await workflow.listItems(principal, { projectId: project.id, limit: 100 })
    expect(pool.data.map((item) => item.id).sort()).toEqual([...ids].sort())

    // Joining again from the same device keeps the participant.
    const rejoined = await http.joinWithCode({
      serverUrl,
      joinCode: code,
      displayName: 'phone',
      locale: 'en',
      deviceKey: `phone-${'d'.repeat(40)}`,
    })
    expect(rejoined.rejoined).toBe(true)
    expect(rejoined.userId).toBe(phone.joined.userId)
  })
})
