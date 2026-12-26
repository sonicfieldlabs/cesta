// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  encodeWorkshopJoinUri,
  normalizeServerUrl,
  normalizeWorkshopCode,
  parseWorkshopJoinUri,
  PoolRequestError,
  type PoolSyncTransport,
} from '@cesta/client'
import { createItemDraft, createStableId, type Item } from '@cesta/domain'
import {
  loadPoolConnection,
  loadOrCreateDeviceKey,
  forgetPoolDevice,
  savePoolConnection,
  loadPoolLedger,
  savePoolLedger,
  savePoolReceipt,
} from '../src/features/pool/poolStore.js'
import { encodeQrMatrix, renderQrSvgPath } from '../src/features/pool/qrSvg.js'
import { SharedPoolSection } from '../src/features/pool/SharedPoolSection.js'

const WORKSPACE_ID = createStableId(500)
const PROJECT_ID = createStableId(501)
const USER_ID = createStableId(502)

function makeItem(title: string, visibility: 'private' | 'project'): Item {
  return createItemDraft({
    workspaceId: WORKSPACE_ID,
    projectId: PROJECT_ID,
    ownerUserId: USER_ID,
    createdByUserId: USER_ID,
    title,
    summary: `Summary for ${title}`,
    visibility,
    language: 'en',
    rights: {
      license: 'CC BY 4.0',
      consentStatus: 'not_required',
      sensitivity: 'normal',
      publicationAllowed: visibility === 'project',
      machineProcessingAllowed: false,
      publicLocationPolicy: 'blurred',
    },
  })
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Phase 6 — LAN Shared Pool Transport, URI Codec & Offline QR Encoder', () => {
  it('normalizes pool URLs, workshop codes, and round-trips QR join URIs', () => {
    expect(normalizeServerUrl('https://pool.example.test:8443/')).toBe(
      'https://pool.example.test:8443',
    )
    expect(() => normalizeServerUrl('ftp://invalid.local')).toThrow()
    expect(normalizeWorkshopCode(' cesta-7k4m9p ')).toBe('CESTA-7K4M9P')

    const joinUri = encodeWorkshopJoinUri({
      appOrigin: 'https://cesta.local:8443',
      serverUrl: 'https://pool.example.test:8443/',
      code: 'cesta-7k4m9p',
    })
    const parsed = parseWorkshopJoinUri(joinUri)
    expect(parsed).toEqual({
      serverUrl: 'https://pool.example.test:8443',
      code: 'CESTA-7K4M9P',
    })
  })

  it('generates a deterministic ISO QR matrix and SVG path offline', () => {
    const uri =
      'https://cesta.local:8443/?cestaPool=https%3A%2F%2Fpool.example.test%3A8443&cestaCode=CESTA-7K4M9P'
    const matrix = encodeQrMatrix(uri)
    expect(matrix.version).toBeGreaterThanOrEqual(4)
    expect(matrix.size).toBe(21 + (matrix.version - 1) * 4)
    // Top-left finder pattern corners must be dark
    expect(matrix.modules[0]?.[0]).toBe(true)
    expect(matrix.modules[0]?.[6]).toBe(true)
    expect(matrix.modules[6]?.[0]).toBe(true)
    expect(matrix.modules[3]?.[3]).toBe(true)
    // Separator outside finder must be light
    expect(matrix.modules[0]?.[7]).toBe(false)

    const svg = renderQrSvgPath(matrix, 4)
    expect(svg.viewBoxSize).toBe(matrix.size + 8)
    expect(svg.pathData.startsWith('M')).toBe(true)
  })
})

const LOCAL_PROJECT = createStableId(503)
const OTHER_USER = createStableId(504)
const NOW = new Date('2026-12-07T10:00:00.000Z')

function transportStub(overrides: Partial<PoolSyncTransport> = {}): PoolSyncTransport {
  return {
    kind: 'http-lan',
    checkHealth: vi.fn().mockResolvedValue({ ok: true, service: 'cesta-api' }),
    getPoolInfo: vi.fn().mockResolvedValue({
      service: 'cesta-api',
      version: '0.1.1',
      mode: 'shared-pool',
      transport: 'http-lan',
      secureContextRecommended: true,
      appOrigin: 'https://pool.example.test:8443',
    }),
    joinWithCode: vi.fn().mockResolvedValue({
      serverUrl: 'https://pool.example.test:8443',
      projectId: PROJECT_ID,
      sessionToken: 'session-contributor',
      expiresAt: '2026-12-07T22:00:00.000Z',
      role: 'contributor',
      displayName: 'Ana',
      userId: USER_ID,
    }),
    signInWithInvitation: vi.fn().mockResolvedValue({
      serverUrl: 'https://pool.example.test:8443',
      projectId: PROJECT_ID,
      sessionToken: 'session-coordinator',
      expiresAt: '2026-12-07T22:00:00.000Z',
      role: 'coordinator',
      displayName: 'Coordinator',
      userId: USER_ID,
    }),
    createWorkshopCode: vi.fn().mockResolvedValue({
      code: 'CESTA-9QR4LM',
      projectId: PROJECT_ID,
      expiresAt: '2026-12-07T18:00:00.000Z',
      maxUses: 40,
    }),
    revokeWorkshopCode: vi.fn().mockResolvedValue(undefined),
    listRemoteItems: vi.fn().mockResolvedValue([]),
    upsertItem: vi.fn(async (_config, _id, payload) => ({ ...makeItem(payload.title, 'project') })),
    disconnect: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

function remoteOf(title: string, id = createStableId(Date.now())): Item {
  return { ...makeItem(title, 'project'), id, ownerUserId: OTHER_USER }
}

const syncContext = { workspaceId: WORKSPACE_ID, ownerUserId: USER_ID, actorId: USER_ID }
const projects = [{ id: LOCAL_PROJECT, title: { en: 'Workshop', es: 'Taller' } }]

describe('Shared Pool section', () => {
  it('isolates device keys by Library and destination and forgets only this Library', () => {
    const key = loadOrCreateDeviceKey('one', 'https://a.test')
    const other = loadOrCreateDeviceKey('two', 'https://a.test')
    expect(key).toBeTruthy()
    expect(key).not.toBe(loadOrCreateDeviceKey('one', 'https://b.test'))
    expect(forgetPoolDevice('one')).toBe(true)
    expect(loadOrCreateDeviceKey('one', 'https://a.test')).not.toBe(key)
    expect(loadOrCreateDeviceKey('two', 'https://a.test')).toBe(other)
  })

  it('joins as a contributor with this device key, hides code issuing, and syncs by id', async () => {
    const remote = remoteOf('Harbor gulls')
    const transport = transportStub({ listRemoteItems: vi.fn().mockResolvedValue([remote]) })
    const onSaveLocalItem = vi.fn(async (item: Item) => item)
    render(
      <SharedPoolSection
        locale="en"
        items={[]}
        projects={projects}
        defaultDisplayName="Ana"
        transport={transport}
        syncContext={syncContext}
        onSaveLocalItem={onSaveLocalItem}
        now={() => NOW}
      />,
    )

    expect(screen.getByText(/Local-only \(offline default\)/i)).toBeInTheDocument()
    expect(screen.getByText(/Private edits stay local/)).toBeInTheDocument()
    expect(transport.checkHealth).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(/Pool server URL/i), {
      target: { value: 'https://pool.example.test:8443' },
    })
    fireEvent.change(screen.getByLabelText(/Workshop join code/i), {
      target: { value: 'CESTA-7K4M9P' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Join shared pool/i }))
    expect(await screen.findByText(/Pool connected/i)).toBeInTheDocument()

    const joinArgs = vi.mocked(transport.joinWithCode).mock.calls[0]![0]
    expect(joinArgs.deviceKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(loadOrCreateDeviceKey(undefined, 'https://pool.example.test:8443')).toBe(
      joinArgs.deviceKey,
    )
    expect(loadPoolConnection(NOW)).toMatchObject({
      userId: USER_ID,
      role: 'contributor',
      sessionToken: 'session-contributor',
    })
    expect(screen.queryByRole('button', { name: /Generate join code/i })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    await waitFor(() => expect(onSaveLocalItem).toHaveBeenCalledTimes(1))
    const [pulled, expectedRevision] = onSaveLocalItem.mock.calls[0]! as unknown as [
      Item,
      number | null,
    ]
    expect(pulled.id).toBe(remote.id)
    expect(pulled.projectId).toBe(LOCAL_PROJECT)
    expect(pulled.customFields).not.toHaveProperty('cesta:poolSourceId')
    expect(expectedRevision).toBeNull()
    expect(await screen.findByText(/Sync complete\. Sent 0 · Received 1/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Disconnect & stay local/i }))
    expect(await screen.findByText(/Local-only \(offline default\)/i)).toBeInTheDocument()
    expect(loadPoolConnection()).toBeNull()
  })

  it('signs a coordinator in with an invitation and builds the QR link from the pool origin', async () => {
    const transport = transportStub()
    render(
      <SharedPoolSection
        locale="en"
        projects={projects}
        defaultDisplayName="Coordinator"
        transport={transport}
        syncContext={syncContext}
        onSaveLocalItem={vi.fn()}
        now={() => NOW}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Coordinator sign-in/i }))
    fireEvent.change(screen.getByLabelText(/Invitation token/i), {
      target: { value: `cesta_invite_${'x'.repeat(40)}` },
    })
    fireEvent.click(screen.getByRole('button', { name: /^Sign in$/i }))
    expect(await screen.findByText(/Pool connected/i)).toBeInTheDocument()
    expect(transport.joinWithCode).not.toHaveBeenCalled()
    expect(transport.signInWithInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ deviceKey: expect.any(String) }),
    )

    fireEvent.click(screen.getByRole('button', { name: /Generate join code & QR/i }))
    expect(await screen.findByText('CESTA-9QR4LM')).toBeInTheDocument()
    expect(
      await screen.findByRole('img', { name: /QR code to join workshop CESTA-9QR4LM/i }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Copy join link/i })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Revoke code/i }))
    expect(await screen.findByText(/Workshop join code revoked/i)).toBeInTheDocument()
    expect(transport.revokeWorkshopCode).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CESTA-9QR4LM', sessionToken: 'session-coordinator' }),
    )
  })

  it('shows the code without a link when the pool has no configured app origin', async () => {
    const transport = transportStub({
      getPoolInfo: vi.fn().mockResolvedValue({
        service: 'cesta-api',
        version: '0.1.1',
        mode: 'shared-pool',
        transport: 'http-lan',
        secureContextRecommended: true,
      }),
    })
    savePoolConnection({
      id: 'pool-1',
      label: 'LAN',
      serverUrl: 'https://pool.example.test:8443',
      projectId: PROJECT_ID,
      sessionToken: 'session-coordinator',
      displayName: 'Coordinator',
      role: 'coordinator',
      userId: USER_ID,
      expiresAt: '2099-01-01T00:00:00.000Z',
      connectedAt: '2026-12-07T09:00:00.000Z',
    })
    render(<SharedPoolSection locale="en" transport={transport} now={() => NOW} />)
    fireEvent.click(screen.getByRole('button', { name: /Generate join code & QR/i }))
    expect(await screen.findByText('CESTA-9QR4LM')).toBeInTheDocument()
    expect(await screen.findByText(/no public app address configured/i)).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /QR code/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Copy join link/i })).toBeNull()
  })

  it('drops an expired token on load and asks to join again', () => {
    savePoolConnection({
      id: 'pool-1',
      label: 'LAN',
      serverUrl: 'https://pool.example.test:8443',
      projectId: PROJECT_ID,
      sessionToken: 'expired-token',
      displayName: 'Ana',
      role: 'contributor',
      expiresAt: '2026-12-01T00:00:00.000Z',
      connectedAt: '2026-11-30T09:00:00.000Z',
    })
    render(<SharedPoolSection locale="en" transport={transportStub()} now={() => NOW} />)
    expect(screen.getAllByText(/pool session has expired/i).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /Join again/i })).toBeInTheDocument()
    expect(screen.getByLabelText(/Pool server URL/i)).toHaveValue('https://pool.example.test:8443')
    expect(window.localStorage.getItem('cesta.pool.connection.v1')).not.toContain('expired-token')
  })

  it('renews an expired coordinator session on a renewable device, and stops when refused', async () => {
    const expired = {
      id: 'pool-1',
      label: 'LAN',
      serverUrl: 'https://pool.example.test:8443',
      projectId: PROJECT_ID,
      sessionToken: 'expired-token',
      displayName: 'Coordinator',
      role: 'coordinator',
      expiresAt: '2026-12-01T00:00:00.000Z',
      connectedAt: '2026-11-30T09:00:00.000Z',
      renewable: true,
    }
    savePoolConnection(expired)
    const renewSession = vi.fn().mockResolvedValue({
      serverUrl: 'https://pool.example.test:8443',
      projectId: PROJECT_ID,
      sessionToken: 'session-renewed',
      expiresAt: '2026-12-07T22:00:00.000Z',
      role: 'coordinator',
      displayName: 'Coordinator',
      renewable: true,
    })
    render(
      <SharedPoolSection locale="en" transport={transportStub({ renewSession })} now={() => NOW} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Sign in again on this device/i }))
    expect(await screen.findByText(/Signed in again for another 12 hours/i)).toBeInTheDocument()
    expect(renewSession).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJECT_ID, deviceKey: expect.any(String) }),
    )
    expect(loadPoolConnection(NOW)).toMatchObject({
      sessionToken: 'session-renewed',
      renewable: true,
    })
    cleanup()

    savePoolConnection(expired)
    const refused = vi
      .fn()
      .mockRejectedValue(new PoolRequestError('Sign in again.', 401, 'renewal_key_invalid'))
    render(
      <SharedPoolSection
        locale="en"
        transport={transportStub({ renewSession: refused })}
        now={() => NOW}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Sign in again on this device/i }))
    expect(await screen.findByText(/Ask a coordinator for a new invitation/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Sign in again on this device/i })).toBeNull()
  })

  it('offers no renewal to a participant who joined with a workshop code', () => {
    savePoolConnection({
      id: 'pool-1',
      label: 'LAN',
      serverUrl: 'https://pool.example.test:8443',
      projectId: PROJECT_ID,
      sessionToken: 'expired-token',
      displayName: 'Ana',
      role: 'contributor',
      expiresAt: '2026-12-01T00:00:00.000Z',
      connectedAt: '2026-11-30T09:00:00.000Z',
    })
    render(
      <SharedPoolSection
        locale="en"
        transport={transportStub({ renewSession: vi.fn() })}
        now={() => NOW}
      />,
    )
    expect(screen.queryByRole('button', { name: /Sign in again on this device/i })).toBeNull()
  })

  it('isolates sync history by Library, local Project, host, remote Project and user', () => {
    const cfg = {
      id: 'x',
      label: 'Synthetic',
      serverUrl: 'https://example.test',
      projectId: PROJECT_ID,
      libraryKey: 'A',
      localProjectId: LOCAL_PROJECT,
      userId: USER_ID,
      role: 'contributor',
      displayName: 'Test',
      sessionToken: 'test',
      connectedAt: NOW.toISOString(),
      shareExactLocations: true,
    }
    savePoolConnection(cfg)
    expect(loadPoolConnection(NOW, 'B')).toBeNull()
    expect(loadPoolConnection(NOW, 'A')?.shareExactLocations).toBe(true)
    const entry = {
      form: 'full' as const,
      base: {
        title: 'x',
        summary: 's',
        language: 'en',
        tags: 't',
        locations: 'l',
        rights: 'r',
        visibility: 'v',
      },
      syncedAt: NOW.toISOString(),
    }
    savePoolLedger(cfg, { example: entry })
    for (const change of [
      { libraryKey: 'B' },
      { userId: createStableId() },
      { serverUrl: 'https://other.test' },
      { projectId: createStableId() },
      { localProjectId: createStableId() },
    ])
      expect(loadPoolLedger({ ...cfg, ...change })).toEqual({})
    expect(loadPoolLedger(cfg)).toEqual({ example: entry })
    const id = createStableId()
    expect(savePoolReceipt(cfg, id, { ...entry, remoteRevision: 2 })).toBe(true)
    expect(loadPoolLedger(cfg)[id]?.remoteRevision).toBe(2)
    expect(loadPoolLedger({ ...cfg, libraryKey: 'B' })).toEqual({})
    expect(savePoolLedger(cfg, loadPoolLedger(cfg))).toBe(true)
    expect(Object.keys(localStorage).some((name) => name.endsWith(id))).toBe(false)
    expect(loadPoolLedger(cfg)[id]?.remoteRevision).toBe(2)
  })
  it('treats a rejected session during sync as expired', async () => {
    savePoolConnection({
      id: 'pool-1',
      label: 'LAN',
      serverUrl: 'https://pool.example.test:8443',
      projectId: PROJECT_ID,
      sessionToken: 'revoked-token',
      localProjectId: LOCAL_PROJECT,
      displayName: 'Ana',
      role: 'contributor',
      userId: USER_ID,
      expiresAt: '2099-01-01T00:00:00.000Z',
      connectedAt: '2026-12-07T09:00:00.000Z',
    })
    const transport = transportStub({
      listRemoteItems: vi
        .fn()
        .mockRejectedValue(new PoolRequestError('The session is invalid.', 401, 'invalid_session')),
    })
    render(
      <SharedPoolSection
        locale="en"
        projects={projects}
        transport={transport}
        syncContext={syncContext}
        onSaveLocalItem={vi.fn()}
        now={() => NOW}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    expect(await screen.findByRole('button', { name: /Join again/i })).toBeInTheDocument()
  })

  it('lists conflicts and applies the pool version only when asked', async () => {
    const id = createStableId(600)
    const local = { ...makeItem('Bells (phone)', 'project'), id, projectId: LOCAL_PROJECT }
    const remote = remoteOf('Bells (pool)', id)
    savePoolConnection({
      id: 'pool-1',
      label: 'LAN',
      serverUrl: 'https://pool.example.test:8443',
      projectId: PROJECT_ID,
      sessionToken: 'session-contributor',
      displayName: 'Ana',
      role: 'contributor',
      userId: USER_ID,
      localProjectId: LOCAL_PROJECT,
      expiresAt: '2099-01-01T00:00:00.000Z',
      connectedAt: '2026-12-07T09:00:00.000Z',
    })
    const onSaveLocalItem = vi.fn(async (item: Item) => item)
    render(
      <SharedPoolSection
        locale="en"
        items={[local]}
        projects={projects}
        transport={transportStub({ listRemoteItems: vi.fn().mockResolvedValue([remote]) })}
        syncContext={syncContext}
        onSaveLocalItem={onSaveLocalItem}
        now={() => NOW}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    const conflicts = await screen.findByTestId('pool-conflicts')
    expect(conflicts).toHaveTextContent('Bells (phone)')
    expect(conflicts).toHaveTextContent('Title')
    expect(onSaveLocalItem).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /Use the pool's version/i }))
    await waitFor(() => expect(onSaveLocalItem).toHaveBeenCalledTimes(1))
    const [saved, revision] = onSaveLocalItem.mock.calls[0]! as unknown as [Item, number]
    expect(saved.title).toBe('Bells (pool)')
    expect(revision).toBe(local.revision)
    await waitFor(() => expect(screen.queryByTestId('pool-conflicts')).toBeNull())
  })

  function connect(role = 'contributor') {
    const config = {
      id: 'review',
      label: 'Synthetic',
      serverUrl: 'https://pool.example.test',
      projectId: PROJECT_ID,
      localProjectId: LOCAL_PROJECT,
      userId: USER_ID,
      sessionToken: 'test-session',
      displayName: 'Ana',
      role,
      connectedAt: NOW.toISOString(),
    }
    savePoolConnection(config)
    return config
  }

  it('shows just the outgoing requests and waits for approval even with a rejected write', async () => {
    connect()
    const active = { ...makeItem('Eligible', 'project'), projectId: LOCAL_PROJECT }
    const archived = {
      ...makeItem('Archive', 'project'),
      projectId: LOCAL_PROJECT,
      status: 'archived' as const,
    }
    const privateItem = { ...makeItem('Secret', 'private'), projectId: LOCAL_PROJECT }
    const matched = { ...makeItem('Matched', 'project'), projectId: LOCAL_PROJECT }
    const transport = transportStub({
      listRemoteItems: vi.fn().mockResolvedValue([{ ...matched, projectId: PROJECT_ID }]),
      upsertItem: vi.fn().mockRejectedValue(new PoolRequestError('Synthetic refusal', 403)),
    })
    const { container } = render(
      <SharedPoolSection
        locale="en"
        items={[active, archived, privateItem, matched]}
        projects={projects}
        transport={transport}
        syncContext={syncContext}
        onSaveLocalItem={vi.fn()}
        now={() => NOW}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    expect(await screen.findByText('Review outgoing Items · 1')).toBeInTheDocument()
    expect(transport.upsertItem).not.toHaveBeenCalled()
    expect(container.querySelectorAll('.pool-review details')).toHaveLength(1)
    expect(container.querySelector('.pool-review pre')).toBeNull()
    fireEvent.click(screen.getByText(/Eligible ·/))
    await waitFor(() => expect(container.querySelector('.pool-review pre')).toBeInTheDocument())
    const preview = JSON.parse(container.querySelector('.pool-review pre')!.textContent!)
    expect(preview).toMatchObject({ projectId: PROJECT_ID, title: active.title, locations: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Skip uploads' }))
    await screen.findByText(/Sync complete/)
    expect(transport.upsertItem).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    fireEvent.click(await screen.findByRole('button', { name: /Send reviewed Items/ }))
    expect(await screen.findByText('Synthetic refusal')).toBeInTheDocument()
    const [config, id, payload] = vi.mocked(transport.upsertItem).mock.calls[0]!
    expect(id).toBe(active.id)
    expect({ projectId: config.projectId, ...payload }).toEqual(preview)
  })

  it('stops an approved batch when another tab turns off exact sharing', async () => {
    const config = connect()
    savePoolConnection({ ...config, shareExactLocations: true })
    const local = { ...makeItem('Review me', 'project'), projectId: LOCAL_PROJECT }
    const transport = transportStub()
    render(
      <SharedPoolSection
        locale="en"
        items={[local]}
        projects={projects}
        transport={transport}
        syncContext={syncContext}
        onSaveLocalItem={vi.fn()}
        now={() => NOW}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    const approve = await screen.findByRole('button', { name: /Send reviewed Items/ })
    savePoolConnection(config)
    fireEvent.click(approve)
    await screen.findByText(/Sync again to review the latest values/)
    expect(transport.upsertItem).not.toHaveBeenCalled()
    expect(loadPoolConnection(NOW)?.shareExactLocations).toBeUndefined()
  })

  it('keeps a viewer read-only even with a local Item and an old receipt', async () => {
    connect('viewer')
    const local = { ...makeItem('Read only', 'project'), projectId: LOCAL_PROJECT }
    const transport = transportStub({
      listRemoteItems: vi
        .fn()
        .mockResolvedValueOnce([{ ...local, projectId: PROJECT_ID }])
        .mockResolvedValue([]),
      withdrawItem: vi.fn(),
    })
    render(
      <SharedPoolSection
        locale="en"
        items={[local]}
        projects={projects}
        transport={transport}
        syncContext={syncContext}
        onSaveLocalItem={vi.fn()}
        now={() => NOW}
      />,
    )
    expect(screen.getByText(/Read-only connection · 0 outgoing/)).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Share exact/ })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    await screen.findByText(/Sync complete/)
    expect(screen.queryByRole('button', { name: /Withdraw Pool copy/ })).toBeNull()
    expect(transport.upsertItem).not.toHaveBeenCalled()
    expect(transport.withdrawItem).not.toHaveBeenCalled()
  })

  it('shows safe side-by-side values, saves mixed choices, and refuses a newer remote revision', async () => {
    connect()
    const location = {
      id: createStableId(),
      label: 'Private label',
      role: 'capture' as const,
      privacy: 'blurred' as const,
      source: 'manual' as const,
      geometry: { type: 'Point' as const, coordinates: [-74.0721, 4.711] as [number, number] },
      notes: 'Sensitive place note',
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    }
    const local = {
      ...makeItem('Local bells', 'project'),
      projectId: LOCAL_PROJECT,
      tags: ['local'],
      locations: [location],
    }
    const remote = {
      ...local,
      projectId: PROJECT_ID,
      title: 'Pool bells',
      tags: ['remote'],
      locations: [],
      rights: { ...local.rights, publicationAllowed: false, notes: 'Internal rights text' },
    }
    const list = vi.fn().mockResolvedValue([remote])
    const save = vi.fn(async (item: Item) => item)
    render(
      <SharedPoolSection
        locale="en"
        items={[local]}
        projects={projects}
        transport={transportStub({ listRemoteItems: list })}
        syncContext={syncContext}
        onSaveLocalItem={save}
        now={() => NOW}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    const card = await screen.findByTestId('pool-conflicts')
    expect(card).toHaveTextContent('Pool bells')
    expect(card).toHaveTextContent('local')
    expect(card).toHaveTextContent('remote')
    expect(card).not.toHaveTextContent(
      /Sensitive place note|Private label|Internal rights text|-74.0721/,
    )
    expect(within(card).getAllByRole('group')).toHaveLength(3)
    list.mockResolvedValueOnce([{ ...remote, revision: remote.revision + 1 }])
    fireEvent.click(within(card).getByRole('button', { name: /Use the pool's version/ }))
    await screen.findByText(/Sync again to review the latest values/)
    expect(save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    const fresh = within(await screen.findByTestId('pool-conflicts'))
    fireEvent.click(
      within(fresh.getByRole('group', { name: 'Title' })).getByRole('radio', { name: /Pool/ }),
    )
    fireEvent.click(
      within(fresh.getByRole('group', { name: 'Tags' })).getByRole('radio', {
        name: /This device/,
      }),
    )
    fireEvent.click(
      within(fresh.getByRole('group', { name: /Rights.*Locations/ })).getByRole('radio', {
        name: /This device/,
      }),
    )
    fireEvent.click(fresh.getByRole('button', { name: 'Apply selected values' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save.mock.calls[0]![0]).toMatchObject({
      title: remote.title,
      tags: local.tags,
      locations: [location],
      rights: local.rights,
    })
  })

  it('recovers a withdrawal after a lost response and restart, preserving the acted-on revision through another sync', async () => {
    const config = connect()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const local = { ...makeItem('Synthetic title', 'project'), projectId: LOCAL_PROJECT }
    const remote = { ...local, projectId: PROJECT_ID, revision: 3 }
    const withdrawn = {
      ...remote,
      revision: 5,
      visibility: 'private',
      rights: { ...remote.rights, publicationAllowed: false },
    }
    const list = vi
      .fn()
      .mockResolvedValueOnce([remote])
      .mockResolvedValueOnce([{ ...remote, revision: 4 }])
      .mockRejectedValueOnce(new PoolRequestError('Offline', 0, 'network'))
      .mockResolvedValue([withdrawn])
    const withdraw = vi
      .fn()
      .mockRejectedValueOnce(new PoolRequestError('Stale', 409))
      .mockRejectedValueOnce(new PoolRequestError('Lost', 0, 'network'))
    const transport = transportStub({ listRemoteItems: list, withdrawItem: withdraw })
    const open = () =>
      render(
        <SharedPoolSection
          locale="en"
          items={[local]}
          projects={projects}
          transport={transport}
          syncContext={syncContext}
          onSaveLocalItem={vi.fn()}
          now={() => NOW}
        />,
      )
    open()
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    const button = await screen.findByRole('button', { name: /Withdraw Pool copy/ })
    const stale = loadPoolLedger(config)
    fireEvent.click(button)
    await screen.findByText(/Withdrawal needs verification/)
    expect(withdraw.mock.calls.map((call) => call[2])).toEqual([3, 4])
    cleanup()
    open()
    expect(
      screen.getByText(/Last known revision 3 · Withdrawal requested against revision 4/),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    expect(await screen.findByText(/Withdrawn · .* · revision 5/)).toBeInTheDocument()
    expect(savePoolLedger(config, stale)).toBe(true)
    cleanup()
    open()
    expect(screen.getByText(/Withdrawn · .* · revision 5/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Withdraw Pool copy/ })).toBeNull()
    expect(loadPoolLedger(config)[local.id]).toMatchObject({
      remoteRevision: 5,
      withdrawal: {
        requestedRevision: 3,
        appliedRevision: 4,
        receipt: { revision: 5 },
      },
    })
    expect(JSON.stringify(loadPoolLedger(config))).not.toContain('Synthetic title')
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    await screen.findByText(/Sync complete/)
    expect(transport.upsertItem).not.toHaveBeenCalled()
    expect(withdraw).toHaveBeenCalledTimes(2)
  })

  it('still withdraws under storage pressure and saves the receipt when space returns', async () => {
    const config = connect()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const item = { ...makeItem('Synthetic quota', 'project'), projectId: LOCAL_PROJECT }
    const remote = { ...item, projectId: PROJECT_ID }
    const list = vi
      .fn()
      .mockResolvedValueOnce([remote])
      .mockResolvedValue([
        {
          ...remote,
          revision: 2,
          visibility: 'private',
          rights: { ...item.rights, publicationAllowed: false },
        },
      ])
    const withdrawItem = vi
      .fn()
      .mockResolvedValue({ id: item.id, revision: 2, withdrawnAt: NOW.toISOString() })
    const transport = transportStub({ listRemoteItems: list, withdrawItem })
    render(
      <SharedPoolSection
        locale="en"
        items={[item]}
        projects={projects}
        transport={transport}
        syncContext={syncContext}
        onSaveLocalItem={vi.fn()}
        now={() => NOW}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    const withdraw = await screen.findByRole('button', { name: /Withdraw Pool copy/ })
    const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Synthetic quota', 'QuotaExceededError')
    })
    fireEvent.click(withdraw)
    expect(await screen.findByText(/Private draft confirmed/)).toBeInTheDocument()
    expect(screen.getByText(/Device storage is unavailable/)).toBeInTheDocument()
    expect(withdrawItem).toHaveBeenCalledTimes(1)
    quota.mockRestore()
    fireEvent.click(screen.getByRole('button', { name: /Sync now/i }))
    await screen.findByText(/Sync complete/)
    expect(transport.upsertItem).not.toHaveBeenCalled()
    expect(loadPoolLedger(config)[item.id]?.withdrawal?.receipt?.revision).toBe(2)
    expect(Object.keys(localStorage).some((key) => key.endsWith(item.id))).toBe(true)
  })

  it('forgetPoolDevice removes pool ledgers and receipts for the target library only', () => {
    const itemA = createStableId(610)
    const itemB = createStableId(611)
    const configA = {
      id: 'pool-a',
      label: 'Pool A',
      serverUrl: 'https://pool.example.test:8443',
      projectId: PROJECT_ID,
      sessionToken: 'token-a',
      displayName: 'Ana',
      role: 'contributor' as const,
      userId: USER_ID,
      localProjectId: LOCAL_PROJECT,
      libraryKey: 'lib-a',
      connectedAt: '2026-12-07T09:00:00.000Z',
    }
    const configB = { ...configA, id: 'pool-b', libraryKey: 'lib-b' }
    const entry = {
      remoteRevision: 2,
      form: 'full' as const,
      syncedAt: '2026-12-07T09:05:00.000Z',
      base: {
        title: '"Water"',
        summary: '""',
        visibility: '"project"',
        language: '"en"',
        tags: '[]',
        rights: '{}',
        locations: '[]',
      },
    }
    savePoolLedger(configA, { [itemA]: entry })
    savePoolReceipt(configA, itemB, entry)
    savePoolLedger(configB, { [itemA]: entry })

    expect(forgetPoolDevice('lib-a')).toBe(true)
    expect(loadPoolLedger(configA)).toEqual({})
    expect(loadPoolLedger(configB)).toEqual({ [itemA]: entry })
  })
})
