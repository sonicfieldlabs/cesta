import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { seedActivities, seedProjects } from '@cesta/testing'
import { CreateItemDialog, type NewItemFormValue } from '../src/features/create/CreateItemDialog.js'
import { captureLocations } from '../src/features/create/location.js'

afterEach(() => vi.unstubAllGlobals())

describe('structured capture location', () => {
  it('keeps device coordinates out of the display label and stores longitude first', () => {
    const value: NewItemFormValue = {
      mode: 'both',
      projectId: seedProjects[0]!.id,
      title: 'Test',
      note: 'Listen',
      date: '2026-09-22T12:00',
      place: 'My chosen label',
      coordinates: {
        latitude: 6.234567,
        longitude: -75.612345,
        accuracyM: 12,
        capturedAt: '2026-09-22T12:00:00.000Z',
      },
      visibility: 'project',
      rightsAcknowledged: true,
    }
    const locations = captureLocations(value, '2026-09-22T12:01:00.000Z')
    expect(locations.map((location) => location.role)).toEqual(['capture', 'listening'])
    for (const location of locations) {
      expect(location.geometry).toEqual({ type: 'Point', coordinates: [-75.612345, 6.234567] })
      expect(location.label).toBe('My chosen label')
      expect(location.source).toBe('device')
      expect(location.accuracyM).toBe(12)
      expect(location.createdAt).toBe(value.coordinates?.capturedAt)
      expect(JSON.stringify(location.publicGeometry)).not.toContain('-75.612345')
    }
    const privateLocation = captureLocations(
      { ...value, visibility: 'private' },
      '2026-09-22T12:01:00.000Z',
    )[0]
    expect(privateLocation?.privacy).toBe('hidden')
    expect(privateLocation?.publicGeometry).toBeUndefined()
    expect(
      captureLocations({ ...value, place: '' }, '2026-09-22T12:01:00.000Z', 'es')[0]?.label,
    ).toBe('Ubicación capturada')

    const hiddenDefault = captureLocations(
      { ...value, locationPrivacy: 'hidden' },
      '2026-09-22T12:01:00.000Z',
    )[0]
    expect(hiddenDefault?.privacy).toBe('hidden')
    expect(hiddenDefault?.publicGeometry).toBeUndefined()

    const areaDefault = captureLocations(
      { ...value, locationPrivacy: 'area_only' },
      '2026-09-22T12:01:00.000Z',
    )[0]
    expect(areaDefault?.privacy).toBe('area_only')
    expect(areaDefault?.publicGeometry?.type).toBe('Polygon')
  })

  it('carries a geolocation result separately from an editable place label', async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined)
    const getCurrentPosition = vi.fn((success: PositionCallback) =>
      success({
        coords: { latitude: 6.234567, longitude: -75.612345, accuracy: 12 },
        timestamp: Date.parse('2026-09-22T12:00:00.000Z'),
      } as GeolocationPosition),
    )
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } })
    render(
      <CreateItemDialog
        projects={seedProjects}
        activities={seedActivities}
        locale="en"
        onClose={() => undefined}
        onCreate={onCreate}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Use current location' }))
    expect(screen.getByText(/Coordinates captured privately/u)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(onCreate).toHaveBeenCalledOnce())
    const value = onCreate.mock.calls[0]![0] as NewItemFormValue
    expect(value.place).toBe('')
    expect(value.coordinates).toEqual({
      latitude: 6.234567,
      longitude: -75.612345,
      accuracyM: 12,
      capturedAt: '2026-09-22T12:00:00.000Z',
    })
  })
})
