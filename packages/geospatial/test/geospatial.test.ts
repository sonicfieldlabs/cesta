import { describe, expect, it } from 'vitest'
import type { GeoJsonGeometry, Item, Location } from '@cesta/domain'
import {
  filterItemsBySpatialQuery,
  publicGridCellForPoint,
  geometryBbox,
  geometryIntersectsBounds,
  itemsToFeatureCollection,
  publicGeometryFor,
  strictestLocationPrivacy,
  viewportQueryBounds,
} from '../src/index.js'

const location: Location = {
  id: 'urn:uuid:019c0000-0000-7000-8000-000000000001',
  role: 'capture',
  geometry: { type: 'Point', coordinates: [-75.7861, 5.7934] },
  publicGeometry: { type: 'Point', coordinates: [-75.786, 5.793] },
  label: 'Jericó',
  source: 'manual',
  privacy: 'blurred',
  createdAt: '2026-08-09T00:00:00.000Z',
  updatedAt: '2026-08-09T00:00:00.000Z',
}
const exactPoint = location.geometry as Extract<
  NonNullable<Location['geometry']>,
  { type: 'Point' }
>

it('splits wrapped viewports into ordered WGS84 queries', () => {
  expect(viewportQueryBounds({ west: 170, east: 194, south: -15, north: 15 })).toEqual([
    { west: 170, east: 180, south: -15, north: 15 },
    { west: -180, east: -166, south: -15, north: 15 },
  ])
  expect(viewportQueryBounds({ west: 520, east: 550, south: -90, north: 92 })).toEqual([
    { west: 160, east: 180, south: -90, north: 90 },
    { west: -180, east: -170, south: -90, north: 90 },
  ])
  expect(viewportQueryBounds({ west: -190, east: 185, south: -95, north: 95 })).toEqual([
    { west: -180, east: 180, south: -90, north: 90 },
  ])
})

it('treats west > east bounds as a viewport across the antimeridian', () => {
  const pacific = { west: 170, south: -20, east: -170, north: -10 }
  const fiji: GeoJsonGeometry = { type: 'Point', coordinates: [178.4, -18.1] }
  const samoa: GeoJsonGeometry = { type: 'Point', coordinates: [-171.8, -13.8] }
  const jerico: GeoJsonGeometry = { type: 'Point', coordinates: [-75.8, 5.8] }
  expect(geometryIntersectsBounds(fiji, pacific)).toBe(true)
  expect(geometryIntersectsBounds(samoa, pacific)).toBe(true)
  expect(geometryIntersectsBounds(jerico, pacific)).toBe(false)
  expect(viewportQueryBounds(pacific)).toEqual([
    { west: 170, east: 180, south: -20, north: -10 },
    { west: -180, east: -170, south: -20, north: -10 },
  ])
})

describe('location privacy', () => {
  it('returns public geometry without mutating the exact assertion', () => {
    const exactBefore = structuredClone(location.geometry)
    expect(publicGeometryFor(location)).toEqual(publicGridCellForPoint(exactPoint, 'blurred'))
    expect(location.geometry).toEqual(exactBefore)
  })

  it('projects exact policy from the exact assertion instead of stale public geometry', () => {
    expect(publicGeometryFor({ ...location, privacy: 'exact' })).toEqual(location.geometry)
  })

  it('lets an Item-level policy tighten but never widen a location privacy', () => {
    expect(strictestLocationPrivacy('blurred', 'hidden')).toBe('hidden')
    expect(strictestLocationPrivacy('hidden', 'exact')).toBe('hidden')
    expect(strictestLocationPrivacy('area_only', undefined)).toBe('area_only')

    expect(publicGeometryFor(location, 'hidden')).toBeUndefined()
    // A policy tightened below exact must not fall back to exact geometry.
    expect(publicGeometryFor({ ...location, privacy: 'exact' }, 'blurred')).toEqual(
      publicGridCellForPoint(exactPoint, 'blurred'),
    )
    const withoutPublic = { ...location, privacy: 'exact' as const }
    delete (withoutPublic as { publicGeometry?: unknown }).publicGeometry
    expect(publicGeometryFor(withoutPublic, 'area_only')).toEqual(
      publicGridCellForPoint(exactPoint, 'area_only'),
    )
    expect(publicGeometryFor(location, 'exact')).toEqual(
      publicGridCellForPoint(exactPoint, 'blurred'),
    )
  })

  it('calculates a GeoJSON bounding box', () => {
    expect(geometryBbox(location.geometry!)).toEqual([-75.7861, 5.7934, -75.7861, 5.7934])
  })

  it('exports only public geometry in public mode', () => {
    const item = {
      title: 'Mapped item',
      status: 'published',
      visibility: 'public',
      rights: { publicationAllowed: true, consentStatus: 'granted', sensitivity: 'normal' },
      locations: [location],
    } as unknown as Item
    expect(itemsToFeatureCollection([item], 'public', { templates: [] }).features).toEqual([])
    const collection = itemsToFeatureCollection([item], 'public')
    expect(collection.features[0]?.geometry).toEqual(publicGridCellForPoint(exactPoint, 'blurred'))
    expect(JSON.stringify(collection)).not.toContain('-75.7861')
  })

  it('never exports hidden geometry to a public collection', () => {
    const item = {
      title: 'Restricted item',
      locations: [{ ...location, privacy: 'hidden' }],
    } as unknown as Item
    expect(itemsToFeatureCollection([item], 'public').features).toEqual([])
  })

  it('honors a separately reviewed public area polygon for non-point and public-only locations', () => {
    const reviewedArea: GeoJsonGeometry = {
      type: 'Polygon',
      coordinates: [
        [
          [-75.8, 5.7],
          [-75.7, 5.7],
          [-75.7, 5.8],
          [-75.8, 5.8],
          [-75.8, 5.7],
        ],
      ],
    }
    const routeWithReviewedPublicArea: Location = {
      ...location,
      role: 'activity_route',
      privacy: 'area_only',
      geometry: {
        type: 'LineString',
        coordinates: [
          [-75.78, 5.72],
          [-75.74, 5.76],
        ],
      },
      publicGeometry: reviewedArea,
    }
    expect(publicGeometryFor(routeWithReviewedPublicArea)).toEqual(reviewedArea)
    expect(publicGeometryFor(routeWithReviewedPublicArea, 'hidden')).toBeUndefined()

    const publicOnlyArea: Location = {
      ...location,
      geometry: undefined,
      privacy: 'area_only',
      publicGeometry: reviewedArea,
    }
    expect(publicGeometryFor(publicOnlyArea)).toEqual(reviewedArea)

    // Tightening a blurred location to area_only via Item policy must not leak
    // a smaller blurred public polygon without re-review.
    expect(
      publicGeometryFor({ ...routeWithReviewedPublicArea, privacy: 'blurred' }, 'area_only'),
    ).toBeUndefined()
  })

  it('filters by viewport, role, geometry type, and geometry scope', () => {
    const item = {
      title: 'Mapped item',
      status: 'published',
      visibility: 'public',
      rights: { publicationAllowed: true, consentStatus: 'granted', sensitivity: 'normal' },
      summary: '',
      tags: [],
      locations: [location],
    } as unknown as Item
    const result = filterItemsBySpatialQuery([item], {
      bounds: { west: -76, south: 5, east: -75, north: 6 },
      scope: 'exact',
      roles: ['capture'],
      geometryTypes: ['Point'],
    })
    expect(result).toEqual([item])
  })

  it('rechecks route and polygon geometry after their bounding boxes match', () => {
    const bounds = { west: 8, south: 8, east: 9, north: 9 }
    expect(
      geometryIntersectsBounds(
        {
          type: 'LineString',
          coordinates: [
            [0, 0],
            [5, 10],
            [10, 0],
          ],
        },
        bounds,
      ),
    ).toBe(false)
    expect(
      geometryIntersectsBounds(
        {
          type: 'Polygon',
          coordinates: [
            [
              [0, 0],
              [10, 0],
              [0, 10],
              [0, 0],
            ],
          ],
        },
        bounds,
      ),
    ).toBe(false)
    expect(
      geometryIntersectsBounds(
        {
          type: 'Polygon',
          coordinates: [
            [
              [0, 0],
              [10, 0],
              [10, 10],
              [0, 10],
              [0, 0],
            ],
          ],
        },
        bounds,
      ),
    ).toBe(true)
  })

  it('generalizes a point to a stable cell without changing the point', () => {
    const exact = structuredClone(location.geometry) as Extract<
      NonNullable<Location['geometry']>,
      { type: 'Point' }
    >
    const publicArea = publicGridCellForPoint(exact, 'blurred')
    expect(publicArea.coordinates[0]).toHaveLength(5)
    expect(publicArea.coordinates[0]?.at(-1)).toEqual(publicArea.coordinates[0]?.[0])
    expect(
      publicGridCellForPoint({ type: 'Point', coordinates: [-75.79, 5.79] }, 'blurred'),
    ).toEqual(publicArea)
    expect(JSON.stringify(publicArea)).not.toContain('-75.7861')
    expect(exact).toEqual(location.geometry)
  })
})

describe('public generalization stays inside WGS84', () => {
  it('wraps longitude across the antimeridian', () => {
    const ring = publicGridCellForPoint({ type: 'Point', coordinates: [179.99, 5.79] }, 'blurred')
      .coordinates[0]!
    for (const [longitude, latitude] of ring) {
      expect(longitude!).toBeGreaterThanOrEqual(-180)
      expect(longitude!).toBeLessThanOrEqual(180)
      expect(latitude!).toBeGreaterThanOrEqual(-90)
      expect(latitude!).toBeLessThanOrEqual(90)
    }
  })

  it('clamps latitude near the pole', () => {
    const ring = publicGridCellForPoint({ type: 'Point', coordinates: [12.0, 89.97] }, 'area_only')
      .coordinates[0]!
    expect(Math.max(...ring.map(([, latitude]) => latitude!))).toBeLessThanOrEqual(90)
  })

  it('keeps cells valid at the world bounds and widens high-latitude cells', () => {
    const corner = publicGridCellForPoint({ type: 'Point', coordinates: [180, 90] }, 'blurred')
    expect(geometryBbox(corner)[2]).toBe(180)
    expect(geometryBbox(corner)[3]).toBe(90)
    expect(geometryBbox(corner)[0]).toBeLessThan(180)
    const polar = publicGridCellForPoint({ type: 'Point', coordinates: [12, 89.8] }, 'blurred')
    const equatorial = publicGridCellForPoint({ type: 'Point', coordinates: [12, 0] }, 'blurred')
    expect(geometryBbox(polar)[2] - geometryBbox(polar)[0]).toBeGreaterThan(
      geometryBbox(equatorial)[2] - geometryBbox(equatorial)[0],
    )
  })
})
