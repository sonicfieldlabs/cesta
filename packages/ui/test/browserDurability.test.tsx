// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Location, StableId } from '@cesta/domain'
import { seedUsers } from '@cesta/testing'
import {
  buildLocationFromPicker,
  pickerValueFromLocation,
} from '../src/features/map/mapPickerUtils.js'
import { SettingsView } from '../src/features/settings/SettingsView.js'
import {
  prunePendingArchives,
  recoveryCopies,
  recoverPendingArchive,
  storePendingArchive,
} from '../src/features/workstation/pendingArchive.js'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe('Settings: browser storage report', () => {
  it.each([
    ['en', 'Desktop local', 'SQLite · Library files', 'Where your work is stored'],
    ['es', 'Escritorio local', 'SQLite · Archivos de biblioteca', 'Dónde se guarda tu trabajo'],
  ] as const)('identifies the installed desktop store in %s', (locale, runtime, store, heading) => {
    render(
      <SettingsView
        locale={locale}
        onToggleLocale={() => undefined}
        onReset={async () => undefined}
        nativeStorage
        activeLibraryPath="Fixture Library"
      />,
    )
    expect(screen.getByRole('heading', { name: runtime })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument()
    expect(screen.getByText(store)).toBeInTheDocument()
    expect(screen.getByText(/Fixture Library/)).toHaveTextContent(/SQLite/)
    expect(screen.queryByTestId('browser-storage')).toBeNull()
  })

  it('shows persistence and usage, lets the user ask for persistence, and reports a refusal', async () => {
    const user = userEvent.setup()
    const request = vi.fn(async () => false)
    const download = vi.fn()
    render(
      <SettingsView
        locale="en"
        onToggleLocale={() => undefined}
        onReset={async () => undefined}
        browserStorage={{ persisted: false, usageBytes: 1_048_576, quotaBytes: 10_485_760 }}
        onRequestPersistentStorage={request}
        quarantined={[{ id: 'broken', reason: 'items[0].title must be string', raw: {} }]}
        onDownloadQuarantined={download}
      />,
    )
    const article = screen.getByTestId('browser-storage')
    expect(article).toHaveTextContent('The browser may clear this archive when space runs low.')
    expect(article).toHaveTextContent('1 MB')
    expect(article).toHaveTextContent('10 MB')
    await user.click(screen.getByRole('button', { name: 'Request persistent storage' }))
    await waitFor(() => expect(request).toHaveBeenCalledOnce())
    expect(await screen.findByText(/declined persistent storage/)).toBeInTheDocument()

    const quarantine = screen.getByTestId('quarantined-records')
    expect(quarantine).toHaveTextContent('Records set aside')
    await user.click(screen.getByRole('button', { name: 'Download set-aside records (1)' }))
    expect(download).toHaveBeenCalledOnce()
  })

  it('shows a persistent archive without offering the request again', () => {
    render(
      <SettingsView
        locale="en"
        onToggleLocale={() => undefined}
        onReset={async () => undefined}
        browserStorage={{ persisted: true, usageBytes: null, quotaBytes: null }}
        onRequestPersistentStorage={vi.fn(async () => true)}
      />,
    )
    expect(screen.getByTestId('browser-storage')).toHaveTextContent(
      'Protected from automatic eviction.',
    )
    expect(screen.queryByRole('button', { name: 'Request persistent storage' })).toBeNull()
    expect(screen.queryByTestId('quarantined-records')).toBeNull()
  })
})

describe('pending archive recovery entries', () => {
  const value = {
    projects: [],
    activities: [],
    projectTemplates: [],
    attribution: seedUsers[0]!,
    workstation: { notes: [], scores: [] },
  } as unknown as Parameters<typeof storePendingArchive>[3]

  it('prunes entries other tabs left at older revisions and keeps everything else', () => {
    storePendingArchive('scope-a', 'me', 4, value)
    storePendingArchive('scope-a', 'closed-tab', 3, value)
    storePendingArchive('scope-a', 'live-tab', 4, value)
    storePendingArchive('scope-b', 'other-scope', 1, value)
    window.localStorage.setItem('cesta.ui.local-archive.pending.v1.scope-a.damaged', '{not json')

    expect(prunePendingArchives('scope-a', 'me', 4)).toBe(1)

    expect(recoverPendingArchive('scope-a', 'me', 4)).toBeDefined()
    expect(recoverPendingArchive('scope-a', 'closed-tab', 3)).toBeUndefined()
    expect(
      recoveryCopies('scope-a').find((entry) => entry.pending?.writer === 'closed-tab')?.pending,
    ).toMatchObject({ revision: 3, value })
    expect(recoverPendingArchive('scope-a', 'live-tab', 4)).toBeDefined()
    expect(recoverPendingArchive('scope-b', 'other-scope', 1)).toBeDefined()
    expect(window.localStorage.getItem('cesta.ui.local-archive.pending.v1.scope-a.damaged')).toBe(
      '{not json',
    )
  })
})

describe('map picker and stored geometry', () => {
  const lineLocation: Location = {
    id: 'urn:uuid:019c0000-0000-7000-8000-000000000a01' as StableId,
    role: 'capture',
    label: 'Riverbank walk',
    source: 'manual',
    privacy: 'exact',
    createdAt: '2026-08-10T19:00:00.000Z',
    updatedAt: '2026-08-10T19:00:00.000Z',
    geometry: {
      type: 'LineString',
      coordinates: [
        [-75.58, 6.24],
        [-75.57, 6.25],
      ],
    },
  }
  const publicOnlyLocation: Location = {
    id: 'urn:uuid:019c0000-0000-7000-8000-000000000a02' as StableId,
    role: 'listening',
    label: 'Area only',
    source: 'manual',
    privacy: 'area_only',
    createdAt: '2026-08-10T19:00:00.000Z',
    updatedAt: '2026-08-10T19:00:00.000Z',
    publicGeometry: {
      type: 'Polygon',
      coordinates: [
        [
          [-75.6, 6.2],
          [-75.5, 6.2],
          [-75.5, 6.3],
          [-75.6, 6.3],
          [-75.6, 6.2],
        ],
      ],
    },
  }

  it('never seeds the picker from public geometry', () => {
    const publicPoint: Location = {
      ...publicOnlyLocation,
      publicGeometry: { type: 'Point', coordinates: [-75.55, 6.25] },
    }
    const value = pickerValueFromLocation(publicPoint)
    expect(value.latitude).toBeUndefined()
    expect(value.longitude).toBeUndefined()
  })

  it('keeps a public-only location public-only when edited without an exact geometry', () => {
    const value = pickerValueFromLocation(publicOnlyLocation)
    expect(value.shape).toBeUndefined()
    const built = buildLocationFromPicker({ ...value, label: 'Renamed' }, publicOnlyLocation)
    expect(built.geometry).toBeUndefined()
    expect(built.publicGeometry).toEqual(publicOnlyLocation.publicGeometry)
  })

  it('drops a reviewed public zone when its route or area changes', () => {
    const reviewed: Location = {
      ...lineLocation,
      privacy: 'blurred',
      publicGeometry: publicOnlyLocation.publicGeometry!,
    }
    const unchanged = buildLocationFromPicker(pickerValueFromLocation(reviewed), reviewed)
    expect(unchanged.publicGeometry).toEqual(reviewed.publicGeometry)
    const moved = buildLocationFromPicker(
      {
        ...pickerValueFromLocation(reviewed),
        shape: {
          type: 'LineString',
          coordinates: [
            [-75.58, 6.24],
            [-75.56, 6.26],
          ],
        },
      },
      reviewed,
    )
    expect(moved.publicGeometry).toBeUndefined()
    expect(moved.bbox).toEqual([-75.58, 6.24, -75.56, 6.26])
  })
})
