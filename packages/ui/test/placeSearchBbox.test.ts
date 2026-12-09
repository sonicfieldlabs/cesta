import { describe, expect, it } from 'vitest'
import { parseNominatimBbox } from '../src/features/map/placeSearch.js'

describe('Nominatim bounding boxes', () => {
  it('reorders [south, north, west, east] into [west, south, east, north]', () => {
    expect(parseNominatimBbox(['5.7', '5.9', '-75.9', '-75.7'])).toEqual([-75.9, 5.7, -75.7, 5.9])
  })

  it('keeps an antimeridian box continuous by moving east past 180', () => {
    expect(parseNominatimBbox(['-20.7', '-12.4', '176.9', '-178.2'])).toEqual([
      176.9, -20.7, 181.8, -12.4,
    ])
  })

  it('refuses inverted latitudes and out-of-range values', () => {
    expect(parseNominatimBbox(['10', '5', '0', '1'])).toBeUndefined()
    expect(parseNominatimBbox(['0', '1', '0', '200'])).toBeUndefined()
  })
})
