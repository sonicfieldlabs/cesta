import { afterAll, describe, expect, it } from 'vitest'
import { HostedWorkflow, InMemoryHostedStore, MemoryObjectStore } from '@cesta/server'
import { seedProjects, seedWorkspace } from '@cesta/testing'
import { buildServer, parseCorsOrigins } from '../src/server.js'

const server = buildServer({
  workflow: new HostedWorkflow(
    new InMemoryHostedStore({ workspace: seedWorkspace, projects: seedProjects }),
    new MemoryObjectStore(),
  ),
  corsOrigins: ['tauri://localhost', 'https://cesta.example'],
})
afterAll(async () => server.close())

describe('API CORS allowlist', () => {
  it('answers preflight only for listed origins', async () => {
    const allowed = await server.inject({
      method: 'OPTIONS',
      url: '/api/v1/pool/info',
      headers: { origin: 'tauri://localhost', 'access-control-request-method': 'GET' },
    })
    expect(allowed.statusCode).toBe(204)
    expect(allowed.headers['access-control-allow-origin']).toBe('tauri://localhost')
    expect(allowed.headers['access-control-allow-headers']).toContain('authorization')
    expect(allowed.headers).not.toHaveProperty('access-control-allow-credentials')

    const refused = await server.inject({
      method: 'OPTIONS',
      url: '/api/v1/pool/info',
      headers: { origin: 'https://elsewhere.example', 'access-control-request-method': 'GET' },
    })
    expect(refused.statusCode).toBe(403)
    expect(refused.headers).not.toHaveProperty('access-control-allow-origin')
  })

  it('labels simple responses for listed origins and leaves others unlabelled', async () => {
    const listed = await server.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'https://cesta.example' },
    })
    expect(listed.headers['access-control-allow-origin']).toBe('https://cesta.example')
    expect(listed.headers.vary).toContain('Origin')
    const other = await server.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'https://elsewhere.example' },
    })
    expect(other.statusCode).toBe(200)
    expect(other.headers).not.toHaveProperty('access-control-allow-origin')
  })

  it('parses the environment list and refuses paths and other schemes', () => {
    expect(parseCorsOrigins(' https://a.example , tauri://localhost/ ')).toEqual([
      'https://a.example',
      'tauri://localhost',
    ])
    expect(parseCorsOrigins(undefined)).toEqual([])
    expect(() => parseCorsOrigins('https://a.example/app')).toThrow(/without a path/)
    expect(() => parseCorsOrigins('ftp://a.example')).toThrow(/http\(s\) or tauri/)
  })
})
