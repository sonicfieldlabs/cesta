import { useState } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Item, Location, StableId } from '@cesta/domain'
import { cloneSeedItems, seedActivities, seedProjects, seedUsers } from '@cesta/testing'
import { ItemEditor } from '../src/features/item/ItemEditor.js'
import { MapPicker } from '../src/features/map/MapPicker.js'
import type { MapPickerValue } from '../src/features/map/mapPickerUtils.js'

vi.mock('../src/features/map/MapCanvas.js', () => ({
  MapCanvas: ({
    editMode,
    draftPositions,
    onMapClick,
  }: {
    editMode: string
    draftPositions: [number, number][]
    onMapClick: (position: [number, number]) => void
  }) => (
    <div role="application" aria-label="Mock picker map">
      <span>Mode: {editMode}</span>
      <span>{draftPositions.length} draft points</span>
      <button type="button" onClick={() => onMapClick([-75.7, 6.1])}>
        Mock vertex A
      </button>
      <button type="button" onClick={() => onMapClick([-75.69, 6.11])}>
        Mock vertex B
      </button>
      <button type="button" onClick={() => onMapClick([-75.68, 6.1])}>
        Mock vertex C
      </button>
    </div>
  ),
}))

afterEach(cleanup)

const route: Location = {
  id: 'urn:uuid:019c0000-0000-7000-8000-000000000b01' as StableId,
  role: 'capture',
  label: 'Riverbank walk',
  source: 'manual',
  privacy: 'exact',
  altitudeM: 1480,
  bbox: [-75.58, 6.24, -75.57, 6.25],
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

function PickerHarness({ onValue }: { onValue: (value: MapPickerValue) => void }) {
  const [value, setValue] = useState<MapPickerValue>({
    label: 'Pond',
    privacy: 'exact',
    role: 'capture',
    source: 'manual',
    latitude: 6.2,
    longitude: -75.6,
  })
  return (
    <MapPicker
      value={value}
      locale="en"
      onChange={(next) => {
        setValue(next)
        onValue(next)
      }}
    />
  )
}

describe('map picker routes and areas', () => {
  it('draws an area vertex by vertex and undoes it', async () => {
    const user = userEvent.setup()
    const values: MapPickerValue[] = []
    render(<PickerHarness onValue={(value) => values.push(value)} />)

    await user.click(screen.getByRole('radio', { name: 'Area' }))
    expect(await screen.findByText('Mode: zone')).toBeInTheDocument()
    expect(values.at(-1)?.latitude).toBeUndefined()
    await user.click(screen.getByRole('button', { name: 'Mock vertex A' }))
    await user.click(screen.getByRole('button', { name: 'Mock vertex B' }))
    expect(values.at(-1)?.shape).toBeUndefined()
    await user.click(screen.getByRole('button', { name: 'Mock vertex C' }))
    expect(values.at(-1)?.shape).toEqual({
      type: 'Polygon',
      coordinates: [
        [
          [-75.7, 6.1],
          [-75.69, 6.11],
          [-75.68, 6.1],
          [-75.7, 6.1],
        ],
      ],
    })
    expect(screen.getByText('Area with 3 points · Public: exact point')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Undo last point' }))
    expect(values.at(-1)?.shape).toBeUndefined()
    expect(screen.getByText('2 draft points')).toBeInTheDocument()
  })

  it('edits a stored route in the Item editor and keeps its geometry, bbox and altitude', async () => {
    const user = userEvent.setup()
    const base = cloneSeedItems()[0]!
    // Keep the seed locations: its capture event points at one of them.
    const item: Item = { ...base, locations: [...base.locations, route] }
    const onSave = vi.fn(async (next: Item) => next)
    render(
      <ItemEditor
        item={item}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
        currentUser={seedUsers[0]!}
        locale="en"
        mediaBaseUrl="/demo"
        onBack={vi.fn()}
        onSave={onSave}
        onSubmit={vi.fn(async (next) => next)}
        onExport={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('tab', { name: 'Map' }))
    await user.click(screen.getAllByRole('button', { name: 'Edit on map' }).at(-1)!)
    expect(screen.getByRole('radio', { name: 'Route' })).toHaveAttribute('aria-checked', 'true')
    expect(await screen.findByText('2 draft points')).toBeInTheDocument()
    const label = screen.getByRole('textbox', { name: 'Place label' })
    await user.clear(label)
    await user.type(label, 'Upper path')
    await user.click(screen.getByRole('button', { name: 'Save location' }))
    await waitFor(() => expect(onSave).toHaveBeenCalled())

    const saved = onSave.mock.calls.at(-1)![0]
    const location = saved.locations.find((candidate) => candidate.id === route.id)!
    expect(location.label).toBe('Upper path')
    expect(location.geometry).toEqual(route.geometry)
    expect(location.publicGeometry).toEqual(route.geometry)
    expect(location.altitudeM).toBe(1480)
    expect(location.bbox).toEqual(route.bbox)
    expect(saved.provenance['/locations']?.actorId).toBe(seedUsers[0]!.actorId)
  })
})
