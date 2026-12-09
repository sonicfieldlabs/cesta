import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_NOMINATIM_ENDPOINT,
  getPlaceSearchEndpoint,
  parseCoordinateQuery,
  searchPlacesOnline,
  setPlaceSearchEndpoint,
  validatePlaceSearchEndpoint,
} from '../src/features/map/placeSearch.js'

function point(query: string) {
  const result = parseCoordinateQuery(query)
  return result ? [Number(result.latitude.toFixed(5)), Number(result.longitude.toFixed(5))] : null
}

describe('coordinate queries', () => {
  it('reads unlabelled decimal pairs as latitude, longitude', () => {
    expect(point('6.2442, -75.5812')).toEqual([6.2442, -75.5812])
    expect(point('6.2442 -75.5812')).toEqual([6.2442, -75.5812])
    expect(point('geo:6.2442,-75.5812')).toEqual([6.2442, -75.5812])
    // Not swapped silently: a longitude first is read as a latitude, or refused out of range.
    expect(point('-75.5812, 6.2442')).toEqual([-75.5812, 6.2442])
    expect(point('-175.5812, 6.2442')).toBeNull()
  })

  it('accepts labelled values in either order', () => {
    expect(point('lng -75.5812 lat 6.2442')).toEqual([6.2442, -75.5812])
    expect(point('lon=-75.5812; lat=6.2442')).toEqual([6.2442, -75.5812])
    expect(point('latitude: 6.2442, longitude: -75.5812')).toEqual([6.2442, -75.5812])
    expect(point('lat 6.2442 lat -75.5812')).toBeNull()
  })

  it('reads degrees, minutes and seconds, integer or decimal', () => {
    expect(point('6°14\'39"N 75°34\'52"W')).toEqual([6.24417, -75.58111])
    expect(point('6°14\'39.5"N 75°34\'52"W')).toEqual([6.24431, -75.58111])
    expect(point('6°14′39″N, 75°34′52″W')).toEqual([6.24417, -75.58111])
    expect(point('N 6 14 39 W 75 34 52')).toEqual([6.24417, -75.58111])
    expect(point("6°14.65'N 75°34.87'W")).toEqual([6.24417, -75.58117])
    expect(point("33°51'S 151°12'E")).toEqual([-33.85, 151.2])
  })

  it('rejects out-of-range or duplicated components', () => {
    expect(point('6°61\'00"N 75°34\'52"W')).toBeNull()
    expect(point('6°14\'39"N 7°34\'52"N')).toBeNull()
    expect(point('95, 10')).toBeNull()
  })
})

describe('place search endpoint', () => {
  afterEach(() => window.localStorage.clear())

  it('accepts https URLs and plain http only on this computer', () => {
    expect(validatePlaceSearchEndpoint('https://geo.example.org/search')).toBe(
      'https://geo.example.org/search',
    )
    expect(validatePlaceSearchEndpoint('http://localhost:8080/search')).toBe(
      'http://localhost:8080/search',
    )
    expect(validatePlaceSearchEndpoint('http://geo.example.org/search')).toBeNull()
    expect(validatePlaceSearchEndpoint('https://user:secret@geo.example.org/')).toBeNull()
    expect(validatePlaceSearchEndpoint('javascript:alert(1)')).toBeNull()
    expect(validatePlaceSearchEndpoint('not a url')).toBeNull()
  })

  it('stores only valid endpoints and falls back to Nominatim', () => {
    expect(setPlaceSearchEndpoint('ftp://geo.example.org')).toBe(false)
    expect(getPlaceSearchEndpoint()).toBe(DEFAULT_NOMINATIM_ENDPOINT)
    expect(setPlaceSearchEndpoint('https://geo.example.org/search')).toBe(true)
    expect(getPlaceSearchEndpoint()).toBe('https://geo.example.org/search')
    window.localStorage.setItem('cesta.map.placeSearchEndpoint.v1', 'http://evil.example')
    expect(getPlaceSearchEndpoint()).toBe(DEFAULT_NOMINATIM_ENDPOINT)
    expect(setPlaceSearchEndpoint('')).toBe(true)
    expect(getPlaceSearchEndpoint()).toBe(DEFAULT_NOMINATIM_ENDPOINT)
  })

  it('refuses to query an invalid endpoint', async () => {
    await expect(
      searchPlacesOnline({ query: 'Medellín', endpoint: 'http://geo.example.org/search' }),
    ).rejects.toThrow(/not a valid https URL/)
  })
})
