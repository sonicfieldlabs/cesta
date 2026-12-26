import { useEffect } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { InMemoryItemRepository } from '@cesta/client'
import type { Item, SpatialBounds } from '@cesta/domain'
import { cloneSeedItems, seedIds, seedUsers } from '@cesta/testing'
import { MapView } from '../src/features/map/MapView.js'

const MOCK_BOUNDS: SpatialBounds = {
  west: -76.25,
  south: 5.35,
  east: -75.05,
  north: 6.75,
}

vi.mock('../src/features/map/MapCanvas.js', () => ({
  MapCanvas: ({
    collection,
    editMode,
    onBoundsChange,
    onMapClick,
  }: {
    collection: { features: unknown[] }
    editMode: string
    onBoundsChange: (bounds: SpatialBounds) => void
    onMapClick: (position: [number, number]) => void
  }) => {
    useEffect(() => onBoundsChange(MOCK_BOUNDS), [onBoundsChange])
    return (
      <div role="application" aria-label="Mock spatial map">
        <span>{collection.features.length} map features</span>
        <span>Mode: {editMode}</span>
        <button type="button" onClick={() => onMapClick([-75.7, 6.1])}>
          Place first mock vertex
        </button>
        <button type="button" onClick={() => onMapClick([-75.69, 6.11])}>
          Place second mock vertex
        </button>
        <button type="button" onClick={() => onMapClick([-75.68, 6.1])}>
          Place third mock vertex
        </button>
      </div>
    )
  },
}))

function setup() {
  const repository = new InMemoryItemRepository(cloneSeedItems())
  const save = async (item: Item, expectedRevision: number) =>
    repository.save(item, expectedRevision)
  render(
    <MapView
      repository={repository}
      locale="en"
      onOpen={vi.fn()}
      onSave={save}
      provider={{ style: { version: 8, sources: {}, layers: [] }, offline: true }}
      actorId={seedUsers[0]!.actorId}
    />,
  )
  return repository
}

describe('MapView', () => {
  it('keeps the basemap, layer choice and active filter count available when tools close', async () => {
    const user = userEvent.setup()
    setup()
    const tools = screen.getByRole('button', { name: 'Map tools and filters' })
    expect(tools).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText('Local basemap')).toBeInTheDocument()
    await user.click(tools)
    expect(tools).toHaveAttribute('aria-expanded', 'true')
    await user.selectOptions(screen.getByLabelText('Geometry type'), 'Point')
    await user.click(tools)
    expect(tools).toHaveAttribute('aria-expanded', 'false')
    expect(tools).toHaveTextContent('Map tools and filters (1)')
    await user.click(screen.getByRole('button', { name: 'Public view' }))
    expect(screen.getByRole('button', { name: 'Public view' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await user.click(tools)
    expect(screen.getByLabelText('Geometry type')).toHaveValue('Point')
  })

  it('keeps the result list synchronized with role and geometry filters', async () => {
    const user = userEvent.setup()
    setup()

    const resultRail = await screen.findByRole('complementary', { name: 'Records in viewport' })
    expect(
      await within(resultRail).findByText('Water channel beside the market'),
    ).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Location role'), 'activity_route')
    expect(await within(resultRail).findByText('Roadside insects at dusk')).toBeInTheDocument()
    expect(
      within(resultRail).queryByText('Water channel beside the market'),
    ).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Geometry type'), 'Route')
    expect(await within(resultRail).findByText('Roadside insects at dusk')).toBeInTheDocument()
    expect(await screen.findByText(/1 records in viewport/)).toBeInTheDocument()
  })

  it('generalizes and hides public geometry without changing exact coordinates', async () => {
    const user = userEvent.setup()
    const repository = setup()
    const resultRail = await screen.findByRole('complementary', { name: 'Records in viewport' })
    await within(resultRail).findByText('Water channel beside the market')
    const before = await repository.get(seedIds.itemWater)
    const exactBefore = structuredClone(before?.locations[0]?.geometry)

    expect(screen.getByText('5.79340, -75.78610')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Public view' }))
    expect(await screen.findByText('Protected in public view')).toBeInTheDocument()
    expect(screen.queryByText('5.79340, -75.78610')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Internal exact' }))

    await user.click(screen.getByRole('button', { name: 'Generalize as broad grid area' }))
    expect(await screen.findByText(/broad grid area was created/)).toBeInTheDocument()
    const generalized = await repository.get(seedIds.itemWater)
    expect(generalized?.locations[0]?.geometry).toEqual(exactBefore)
    expect(generalized?.locations[0]?.publicGeometry?.type).toBe('Polygon')

    await user.selectOptions(screen.getByLabelText('Public location policy'), 'hidden')
    expect(await screen.findByText(/Exact geometry was not changed/)).toBeInTheDocument()
    const hidden = await repository.get(seedIds.itemWater)
    expect(hidden?.locations[0]?.geometry).toEqual(exactBefore)
    expect(hidden?.locations[0]?.privacy).toBe('hidden')
  })

  it('edits an exact point without rewriting its public assertion', async () => {
    const user = userEvent.setup()
    const repository = setup()
    const resultRail = await screen.findByRole('complementary', { name: 'Records in viewport' })
    await within(resultRail).findByText('Water channel beside the market')
    const before = await repository.get(seedIds.itemWater)
    const publicBefore = structuredClone(before?.locations[0]?.publicGeometry)

    await user.click(screen.getByRole('button', { name: 'Draw point' }))
    await user.click(screen.getByRole('button', { name: 'Place first mock vertex' }))
    expect(await screen.findByText('Exact geometry saved locally.')).toBeInTheDocument()
    const saved = await repository.get(seedIds.itemWater)
    expect(saved?.locations[0]?.geometry).toEqual({
      type: 'Point',
      coordinates: [-75.7, 6.1],
    })
    expect(saved?.locations[0]?.publicGeometry).toEqual(publicBefore)
  })

  it('allows exact point entry without pointer use and rejects invalid coordinates', async () => {
    const user = userEvent.setup()
    const repository = setup()
    const resultRail = await screen.findByRole('complementary', { name: 'Records in viewport' })
    await within(resultRail).findByText('Water channel beside the market')
    await user.click(screen.getByRole('button', { name: 'Draw point' }))
    await user.type(screen.getByRole('spinbutton', { name: 'Longitude' }), '-190')
    await user.type(screen.getByRole('spinbutton', { name: 'Latitude' }), '6.1')
    await user.click(screen.getByRole('button', { name: 'Add point' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/longitude from/)
    await user.clear(screen.getByRole('spinbutton', { name: 'Longitude' }))
    await user.type(screen.getByRole('spinbutton', { name: 'Longitude' }), '-75.7')
    await user.click(screen.getByRole('button', { name: 'Add point' }))
    expect(await screen.findByText('Exact geometry saved locally.')).toBeInTheDocument()
    const saved = await repository.get(seedIds.itemWater)
    expect(saved?.locations[0]?.geometry).toEqual({
      type: 'Point',
      coordinates: [-75.7, 6.1],
    })
  })

  it('finishes independently drawn route and zone geometries', async () => {
    const user = userEvent.setup()
    const repository = setup()
    const initialResultRail = await screen.findByRole('complementary', {
      name: 'Records in viewport',
    })
    await within(initialResultRail).findByText('Water channel beside the market')

    await user.selectOptions(screen.getByLabelText('Location role'), 'activity_route')
    const resultRail = await screen.findByRole('complementary', { name: 'Records in viewport' })
    await within(resultRail).findByText('Roadside insects at dusk')
    await user.click(screen.getByRole('button', { name: 'Draw route' }))
    await user.click(screen.getByRole('button', { name: 'Place first mock vertex' }))
    await user.click(screen.getByRole('button', { name: 'Place second mock vertex' }))
    await user.click(screen.getByRole('button', { name: 'Finish route' }))
    expect(await screen.findByText('Exact geometry saved locally.')).toBeInTheDocument()
    const routed = await repository.get(seedIds.itemInsects)
    expect(
      routed?.locations.find((location) => location.role === 'activity_route')?.geometry,
    ).toEqual({
      type: 'LineString',
      coordinates: [
        [-75.7, 6.1],
        [-75.69, 6.11],
      ],
    })

    await user.selectOptions(screen.getByLabelText('Location role'), 'capture')
    await within(resultRail).findByText('Water channel beside the market')
    await user.click(within(resultRail).getByText('Water channel beside the market'))
    await user.click(screen.getByRole('button', { name: 'Draw zone' }))
    await user.click(screen.getByRole('button', { name: 'Place first mock vertex' }))
    await user.click(screen.getByRole('button', { name: 'Place second mock vertex' }))
    await user.click(screen.getByRole('button', { name: 'Place third mock vertex' }))
    await user.click(screen.getByRole('button', { name: 'Finish zone' }))
    const zoned = await repository.get(seedIds.itemWater)
    expect(zoned?.locations[0]?.geometry?.type).toBe('Polygon')
  })
})
