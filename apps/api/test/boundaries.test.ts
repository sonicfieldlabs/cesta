import { afterAll, describe, expect, it } from 'vitest'
import { HostedWorkflow, InMemoryHostedStore, MemoryObjectStore } from '@cesta/server'
import { seedProjects, seedWorkspace } from '@cesta/testing'
import { createProductionRuntime } from '../src/runtime.js'
import { buildServer } from '../src/server.js'

const store = new InMemoryHostedStore({ workspace: seedWorkspace, projects: [seedProjects[0]!] })
const server = buildServer({ workflow: new HostedWorkflow(store, new MemoryObjectStore()) })
afterAll(async () => server.close())

const ITEM_ID = 'urn:uuid:019d0000-0000-7000-8000-0000000000aa'

describe('API boundaries', () => {
  it.each([
    ['GET', '/api/v1/projects'],
    ['GET', '/api/v1/activities'],
    ['GET', '/api/v1/items'],
    ['GET', `/api/v1/items/${ITEM_ID}`],
    ['GET', `/api/v1/items/${ITEM_ID}/export`],
    ['GET', `/api/v1/jobs/${ITEM_ID}`],
  ] as const)(
    'refuses %s %s without a session, and with a malformed or unknown one',
    async (method, url) => {
      for (const headers of [
        {},
        { authorization: 'Basic dXNlcjpwYXNz' },
        { authorization: 'Bearer ' },
        { authorization: `Bearer cesta_session_${'0'.repeat(40)}` },
      ]) {
        const response = await server.inject({ method, url, headers })
        expect(response.statusCode).toBe(401)
        const body = response.json() as { error: { code: string; requestId: string } }
        expect(body.error.code).toBeTruthy()
        expect(body.error.requestId).toBeTruthy()
        // An error never echoes the credential it refused.
        expect(response.body).not.toContain('cesta_session_')
      }
    },
  )

  it('answers 404 for a public item that is not published and for unknown routes', async () => {
    const missing = await server.inject({ method: 'GET', url: `/api/v1/public/items/${ITEM_ID}` })
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toMatchObject({ error: { code: expect.any(String) } })
    const unknown = await server.inject({ method: 'GET', url: '/api/v1/nothing-here' })
    expect(unknown.statusCode).toBe(404)
  })

  it('refuses an invitation body that breaks the contract before reaching the workflow', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/invitations/accept',
      payload: { token: 'short', displayName: '', locale: 'fr', extra: true },
    })
    expect(response.statusCode).toBe(400)
  })
})

describe('production runtime configuration', () => {
  const base = { DATABASE_URL: 'postgres://cesta@127.0.0.1:1/none', CESTA_OBJECT_ROOT: '/tmp/x' }
  const offline = { ...base, CESTA_RUN_MIGRATIONS: 'false' }

  it.each([
    [{ CESTA_OBJECT_ROOT: '/tmp/x' }, /DATABASE_URL or PostgreSQL/],
    [{ DATABASE_URL: base.DATABASE_URL }, /CESTA_OBJECT_ROOT is required/],
    [{ ...offline, CESTA_DATABASE_POOL_SIZE: '0' }, /CESTA_DATABASE_POOL_SIZE must be a positive/],
    [
      { ...offline, CESTA_DATABASE_POOL_SIZE: '2.5' },
      /CESTA_DATABASE_POOL_SIZE must be a positive/,
    ],
    [{ ...offline, CESTA_BOOTSTRAP_EMAIL: 'a@example.test' }, /must be configured together/],
    [
      {
        ...offline,
        CESTA_BOOTSTRAP_EMAIL: 'a@example.test',
        CESTA_BOOTSTRAP_INVITE_TOKEN: 'short',
      },
      /at least 32 characters/,
    ],
    [
      {
        ...offline,
        CESTA_BOOTSTRAP_EMAIL: 'a@example.test',
        CESTA_BOOTSTRAP_INVITE_TOKEN: 'x'.repeat(40),
        CESTA_BOOTSTRAP_PROJECT_ID: 'urn:uuid:not-a-v7',
      },
      /UUIDv7 URNs/,
    ],
    [{ ...offline, CESTA_MAX_UPLOAD_BYTES: '-1' }, /CESTA_MAX_UPLOAD_BYTES must be a positive/],
  ] as const)(
    'refuses an invalid environment before touching the database (%#)',
    async (env, message) => {
      await expect(createProductionRuntime(env)).rejects.toThrow(message)
    },
  )

  it('builds a runtime without migrations or bootstrap and closes its pool', async () => {
    const runtime = await createProductionRuntime({ ...offline, CESTA_DATABASE_POOL_SIZE: '3' })
    expect(runtime.pool.options.max).toBe(3)
    expect(runtime.workflow).toBeInstanceOf(HostedWorkflow)
    await runtime.close()
  })
})
