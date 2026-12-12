// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createItemDraft, createStableId, updateItem } from '@cesta/domain'
import type { PublicItemProjection } from '@cesta/export'
import { MapPicker } from '../src/features/map/MapPicker.js'
import {
  buildLocationFromPicker,
  pickerValueFromLocation,
  type MapPickerValue,
} from '../src/features/map/mapPickerUtils.js'
import {
  parseCoordinateQuery,
  representativePointForGeometry,
  searchLocalArchivePlaces,
  searchPlacesOnline,
} from '../src/features/map/placeSearch.js'
import { publicPlaceLabel } from '../src/public/placeLabel.js'
import { PublicPlayer } from '../src/public/PublicPlayer.js'
import { PublicProjectApp } from '../src/public/PublicProjectApp.js'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Phase 5 — Place Search (offline coordinates, local archive, opt-in online)', () => {
  it('parses decimal, geo URI, and DMS coordinate queries offline', () => {
    const decimal = parseCoordinateQuery('6.2442, -75.5812')
    expect(decimal?.latitude).toBeCloseTo(6.2442, 4)
    expect(decimal?.longitude).toBeCloseTo(-75.5812, 4)
    expect(decimal?.source).toBe('coordinates')

    const geoUri = parseCoordinateQuery('geo:-33.8688,151.2093')
    expect(geoUri?.latitude).toBeCloseTo(-33.8688, 4)
    expect(geoUri?.longitude).toBeCloseTo(151.2093, 4)

    const dms = parseCoordinateQuery('6°14\'39"N 75°34\'52"W')
    expect(dms?.latitude).toBeCloseTo(6.244167, 4)
    expect(dms?.longitude).toBeCloseTo(-75.581111, 4)

    expect(parseCoordinateQuery('95.0, 200.0')).toBeNull()
    expect(parseCoordinateQuery('not a coordinate')).toBeNull()
  })

  it('searches local archive locations without making any network calls', () => {
    const base = createItemDraft({
      workspaceId: createStableId(1),
      projectId: createStableId(2),
      ownerUserId: createStableId(3),
      createdByUserId: createStableId(3),
      title: 'Morning river bank',
      summary: 'Water and birds',
      visibility: 'private',
      language: 'en',
      rights: {
        license: 'CC BY 4.0',
        consentStatus: 'not_required',
        sensitivity: 'normal',
        publicationAllowed: true,
        machineProcessingAllowed: false,
        publicLocationPolicy: 'blurred',
      },
    })
    const item = updateItem(
      base,
      {
        locations: [
          buildLocationFromPicker({
            label: 'Río Cauca Overlook',
            municipality: 'Santa Fe',
            latitude: 6.556,
            longitude: -75.828,
            privacy: 'blurred',
            role: 'capture',
            source: 'manual',
          }),
        ],
      },
      base.revision,
      new Date(),
      createStableId(),
    )

    const results = searchLocalArchivePlaces([item], 'cauca')
    expect(results).toHaveLength(1)
    expect(results[0]?.label).toBe('Río Cauca Overlook')
    expect(results[0]?.source).toBe('archive')
    expect(results[0]?.municipality).toBe('Santa Fe')
  })

  it('normalizes explicit opt-in online Nominatim responses', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => [
        {
          place_id: 42,
          display_name: 'Valdivia, Los Ríos, Chile',
          lat: '-39.8142',
          lon: '-73.2459',
          boundingbox: ['-39.9', '-39.7', '-73.3', '-73.1'],
          address: {
            city: 'Valdivia',
            state: 'Los Ríos',
            country_code: 'cl',
          },
        },
      ],
    }))

    const results = await searchPlacesOnline({
      query: 'Valdivia',
      fetchImpl: fetchMock as unknown as typeof fetch,
      language: 'es',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      label: 'Valdivia, Los Ríos, Chile',
      municipality: 'Valdivia',
      administrativeArea: 'Los Ríos',
      countryCode: 'CL',
      source: 'online',
    })
  })
})

describe('Phase 5 — MapPicker & Location Privacy Geometry', () => {
  it('computes public grid cells for blurred/area_only and hides publicGeometry for hidden', () => {
    const blurred = buildLocationFromPicker({
      label: 'Cloud Forest Trail',
      latitude: 6.2442,
      longitude: -75.5812,
      privacy: 'blurred',
      role: 'capture',
      source: 'manual',
    })
    expect(blurred.geometry?.type).toBe('Point')
    expect(blurred.publicGeometry?.type).toBe('Polygon')

    const hidden = buildLocationFromPicker({
      label: 'Private Courtyard',
      latitude: 6.2442,
      longitude: -75.5812,
      privacy: 'hidden',
      role: 'listening',
      source: 'manual',
    })
    expect(hidden.geometry?.type).toBe('Point')
    expect(hidden.publicGeometry).toBeUndefined()

    const roundTrip = pickerValueFromLocation(blurred)
    expect(roundTrip.latitude).toBeCloseTo(6.2442, 4)
    expect(roundTrip.longitude).toBeCloseTo(-75.5812, 4)
    expect(representativePointForGeometry(blurred.publicGeometry)).not.toBeNull()
  })

  it('resolves offline coordinates on type without network and queries online only on explicit click', async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      json: async () => [
        {
          place_id: 99,
          display_name: 'Lisbon, Portugal',
          lat: '38.7223',
          lon: '-9.1393',
          address: { city: 'Lisbon', country_code: 'pt' },
        },
      ],
    }))
    vi.stubGlobal('fetch', fetchSpy)

    const onChange = vi.fn()
    const initial: MapPickerValue = {
      label: '',
      privacy: 'blurred',
      role: 'capture',
      source: 'manual',
    }

    render(<MapPicker value={initial} locale="en" showMapPreview={false} onChange={onChange} />)

    const searchInput = screen.getByLabelText(/Search place or coordinates/i)
    fireEvent.change(searchInput, { target: { value: '6.2442, -75.5812' } })

    // Zero automatic network traffic while typing
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('listbox')).toBeInTheDocument()

    // Clicking the local coordinate suggestion applies it immediately
    fireEvent.click(screen.getByRole('button', { name: /6\.24420° N/i }))
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        latitude: 6.2442,
        longitude: -75.5812,
      }),
    )

    // Explicit online search
    fireEvent.change(searchInput, { target: { value: 'Lisbon' } })
    expect(fetchSpy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Search online/i }))

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    })
    expect(await screen.findByText('Lisbon, Portugal')).toBeInTheDocument()
  })
})

describe('Phase 5 — PublicPlayer & PublicProjectApp UX Polish', () => {
  const itemOne: PublicItemProjection = {
    id: 'urn:uuid:019c0000-0000-7000-8000-000000000301',
    projectId: 'urn:uuid:019c0000-0000-7000-8000-000000000300',
    title: 'Harbor foghorns at dawn',
    summary: 'Low-frequency brass tones drifting over calm water.',
    status: 'published',
    visibility: 'public',
    language: 'en',
    tags: ['harbor', 'fog'],
    contributors: [],
    audioAssets: [
      {
        id: 'urn:uuid:019c0000-0000-7000-8000-000000000302',
        role: 'web_preview',
        mimeType: 'audio/ogg',
        fileSizeBytes: 1200,
        sha256: 'b'.repeat(64),
      },
    ],
    listeningRecords: [
      {
        id: 'urn:uuid:019c0000-0000-7000-8000-000000000303',
        actorKind: 'human',
        title: 'Dockside note',
        body: 'Two distinct horn intervals answered across the channel.',
        language: 'en',
        visibility: 'public',
        createdAt: '2026-08-10T00:00:00.000Z',
        updatedAt: '2026-08-10T00:00:00.000Z',
      },
    ],
    locations: [],
    rights: {
      license: 'CC BY 4.0',
      publicationAllowed: true,
      publicLocationPolicy: 'hidden',
    },
    createdAt: '2026-08-10T00:00:00.000Z',
    updatedAt: '2026-08-10T00:00:00.000Z',
    publishedAt: '2026-08-10T00:00:00.000Z',
    revision: 1,
  }

  const itemTwo: PublicItemProjection = {
    ...itemOne,
    id: 'urn:uuid:019c0000-0000-7000-8000-000000000311',
    title: 'Pine wind on ridge',
    summary: 'Sustained gust through conifers.',
    tags: ['wind', 'forest'],
    audioAssets: [
      {
        ...itemOne.audioAssets[0]!,
        id: 'urn:uuid:019c0000-0000-7000-8000-000000000312',
      },
    ],
    listeningRecords: [],
  }

  it('offers selectable credit and every listening without playable media or clipboard permission', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) },
    })
    render(
      <PublicPlayer
        item={{
          ...itemOne,
          audioAssets: [],
          listeningRecords: [
            ...itemOne.listeningRecords,
            ...[itemTwo, itemOne].map((entry, i) => ({
              ...itemOne.listeningRecords[0]!,
              id: entry.id,
              body: 'More ' + i,
            })),
          ],
        }}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Copy citation/i }))
    expect((await screen.findByRole<HTMLTextAreaElement>('textbox')).value).toContain(
      'Harbor foghorns',
    )
    fireEvent.click(screen.getByRole('button', { name: /Show all listening/i }))
    expect(screen.getByText(/More 1/)).toBeInTheDocument()
  })
  it('localizes protected locations without translating authored exact labels', () => {
    expect(publicPlaceLabel({ privacy: 'area_only', label: 'Generalized location' }, 'es')).toBe(
      'Área pública generalizada',
    )
    expect(publicPlaceLabel({ privacy: 'exact', label: 'Harbour' }, 'es')).toBe('Harbour')
  })
  it('exposes playback speed controls, tags, listening notes, and citation copy on PublicPlayer', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const { container } = render(
      <PublicPlayer item={itemOne} assetUrl={(id) => `/safe/${id}`} locale="en" />,
    )

    expect(screen.getByText('#harbor')).toBeInTheDocument()
    expect(screen.getByText(/Two distinct horn intervals/i)).toBeInTheDocument()

    const speedBtn = screen.getByRole('button', { name: '1.25×' })
    fireEvent.click(speedBtn)
    expect(speedBtn).toHaveAttribute('aria-pressed', 'true')
    expect(container.querySelector('audio')?.playbackRate).toBe(1.25)

    fireEvent.click(screen.getByRole('button', { name: /Copy citation/i }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1)
    })
    expect(writeText.mock.calls[0]?.[0]).toContain('Harbor foghorns at dawn')
  })

  it('filters published recordings by tag/search and steps through catalog with Prev/Next', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          data: {
            project: {
              title: { en: 'Coastal Soundscapes', es: 'Paisajes Costeros' },
              description: { en: 'Public collection', es: 'Colección pública' },
              defaultLanguage: 'en',
              slug: 'coastal-soundscapes',
            },
            items: [itemOne, itemTwo],
          },
        }),
      })),
    )

    render(<PublicProjectApp projectId={itemOne.projectId} apiBaseUrl="/api/v1" />)

    expect(await screen.findByRole('heading', { name: 'Coastal Soundscapes' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Harbor foghorns at dawn' })).toBeInTheDocument()

    // Step to next recording
    fireEvent.click(screen.getByRole('button', { name: /Next recording/i }))
    expect(screen.getByRole('heading', { name: 'Pine wind on ridge' })).toBeInTheDocument()

    // Filter by tag chip
    fireEvent.click(screen.getByRole('button', { name: '#harbor' }))
    expect(screen.getByText('1 of 2 published recordings')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Harbor foghorns at dawn' })).toBeInTheDocument()
  })
})
