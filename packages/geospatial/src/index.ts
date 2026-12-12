import { isPubliclyEligible } from '@cesta/domain'
import type {
  GeoJsonGeometry,
  Item,
  Location,
  LocationPrivacy,
  ProjectTemplate,
  SpatialBounds,
  SpatialGeometryScope,
  SpatialItemQuery,
  StableId,
} from '@cesta/domain'

type Position = [number, number]

function positions(geometry: GeoJsonGeometry): Position[] {
  switch (geometry.type) {
    case 'Point':
      return [geometry.coordinates]
    case 'LineString':
      return geometry.coordinates
    case 'Polygon':
      return geometry.coordinates.flat()
    case 'MultiPolygon':
      return geometry.coordinates.flat(2)
  }
}

export function geometryBbox(geometry: GeoJsonGeometry): [number, number, number, number] {
  const all = positions(geometry)
  if (all.length === 0) throw new Error('Cannot calculate a bounding box for empty geometry.')
  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity
  for (const [longitude, latitude] of all) {
    west = Math.min(west, longitude)
    south = Math.min(south, latitude)
    east = Math.max(east, longitude)
    north = Math.max(north, latitude)
  }
  return [west, south, east, north]
}

/** MapLibre viewports can cross the antimeridian or extend into repeated worlds. */
export function viewportQueryBounds({ west, south, east, north }: SpatialBounds): SpatialBounds[] {
  const span = east >= west ? east - west : (((east - west) % 360) + 360) % 360
  const latitude = { south: Math.max(-90, south), north: Math.min(90, north) }
  if (span >= 360) return [{ ...latitude, west: -180, east: 180 }]
  const start = ((((west + 180) % 360) + 360) % 360) - 180
  const end = start + span
  return end <= 180
    ? [{ ...latitude, west: start, east: end }]
    : [
        { ...latitude, west: start, east: 180 },
        { ...latitude, west: -180, east: end - 360 },
      ]
}

export function boundsIntersect(
  left: SpatialBounds | [number, number, number, number],
  right: SpatialBounds | [number, number, number, number],
): boolean {
  const a: [number, number, number, number] = Array.isArray(left)
    ? left
    : [left.west, left.south, left.east, left.north]
  const b: [number, number, number, number] = Array.isArray(right)
    ? right
    : [right.west, right.south, right.east, right.north]
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]
}

const LOCATION_PRIVACY_RESTRICTIVENESS: Record<LocationPrivacy, number> = {
  exact: 0,
  blurred: 1,
  area_only: 2,
  hidden: 3,
}

/** An Item-level policy can only tighten a location's own privacy, never widen it. */
export function strictestLocationPrivacy(
  privacy: LocationPrivacy,
  policy?: LocationPrivacy,
): LocationPrivacy {
  if (!policy) return privacy
  return LOCATION_PRIVACY_RESTRICTIVENESS[policy] > LOCATION_PRIVACY_RESTRICTIVENESS[privacy]
    ? policy
    : privacy
}

export function publicGeometryFor(
  location: Location,
  policy?: LocationPrivacy,
): GeoJsonGeometry | undefined {
  const privacy = strictestLocationPrivacy(location.privacy, policy)
  if (privacy === 'hidden') return undefined
  if (privacy === 'exact') {
    const geometry = location.geometry ?? location.publicGeometry
    return geometry && structuredClone(geometry)
  }
  // Legacy publicGeometry can be a point or a small polygon centered on the
  // private coordinate. Always derive a fixed world-aligned grid cell for Point
  // assertions so the private point can never be inferred from a centroid.
  if (location.geometry?.type === 'Point') {
    return publicGridCellForPoint(location.geometry, privacy)
  }
  // For non-point or public-only assertions, honor an explicitly reviewed
  // public area (Polygon/MultiPolygon) as long as the Item policy has not
  // tightened the location's own privacy beyond what was reviewed.
  if (
    privacy === location.privacy &&
    (location.publicGeometry?.type === 'Polygon' ||
      location.publicGeometry?.type === 'MultiPolygon')
  ) {
    return structuredClone(location.publicGeometry)
  }
  // There is no safe automatic generalization for an unreviewed route or polygon.
  return undefined
}

export interface PublicLocation {
  geometry: GeoJsonGeometry
  label: string
  privacy: LocationPrivacy
  municipality?: string
  administrativeArea?: string
  countryCode?: string
}

/** Shared public projection for map features, tabular exports and datasets. */
export function publicLocationFor(
  location: Location,
  policy?: LocationPrivacy,
): PublicLocation | undefined {
  const privacy = strictestLocationPrivacy(location.privacy, policy)
  const geometry = publicGeometryFor(location, policy)
  if (!geometry) return undefined
  if (privacy !== 'exact') return { geometry, label: 'Generalized location', privacy }
  return {
    geometry,
    label: location.label,
    privacy,
    ...(location.municipality ? { municipality: location.municipality } : {}),
    ...(location.administrativeArea ? { administrativeArea: location.administrativeArea } : {}),
    ...(location.countryCode ? { countryCode: location.countryCode } : {}),
  }
}

export function geometryForScope(
  location: Location,
  scope: SpatialGeometryScope,
  policy?: LocationPrivacy,
): GeoJsonGeometry | undefined {
  return scope === 'exact'
    ? structuredClone(location.geometry)
    : publicGeometryFor(location, policy)
}

/**
 * Bounds with west > east cross the antimeridian (for example 170 to -170); they are tested as
 * the two windows on either side of it.
 */
export function geometryIntersectsBounds(
  geometry: GeoJsonGeometry,
  bounds: SpatialBounds,
): boolean {
  if (bounds.west > bounds.east) {
    return viewportQueryBounds(bounds).some((window) => geometryIntersectsBounds(geometry, window))
  }
  if (!boundsIntersect(geometryBbox(geometry), bounds)) return false
  if (geometry.type === 'Point') return pointInBounds(geometry.coordinates, bounds)
  if (geometry.type === 'LineString') return pathIntersectsBounds(geometry.coordinates, bounds)
  if (geometry.type === 'Polygon') return polygonIntersectsBounds(geometry.coordinates, bounds)
  return geometry.coordinates.some((polygon) => polygonIntersectsBounds(polygon, bounds))
}

function pointInBounds([longitude, latitude]: Position, bounds: SpatialBounds): boolean {
  return (
    longitude >= bounds.west &&
    longitude <= bounds.east &&
    latitude >= bounds.south &&
    latitude <= bounds.north
  )
}

function rectangleEdges(bounds: SpatialBounds): Array<[Position, Position]> {
  const southWest: Position = [bounds.west, bounds.south]
  const northWest: Position = [bounds.west, bounds.north]
  const northEast: Position = [bounds.east, bounds.north]
  const southEast: Position = [bounds.east, bounds.south]
  return [
    [southWest, northWest],
    [northWest, northEast],
    [northEast, southEast],
    [southEast, southWest],
  ]
}

function cross(a: Position, b: Position, c: Position): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

function pointOnSegment(point: Position, start: Position, end: Position): boolean {
  const epsilon = 1e-10
  return (
    Math.abs(cross(start, end, point)) <= epsilon &&
    point[0] >= Math.min(start[0], end[0]) - epsilon &&
    point[0] <= Math.max(start[0], end[0]) + epsilon &&
    point[1] >= Math.min(start[1], end[1]) - epsilon &&
    point[1] <= Math.max(start[1], end[1]) + epsilon
  )
}

function segmentsIntersect(a: Position, b: Position, c: Position, d: Position): boolean {
  const epsilon = 1e-10
  const abC = cross(a, b, c)
  const abD = cross(a, b, d)
  const cdA = cross(c, d, a)
  const cdB = cross(c, d, b)
  if (Math.abs(abC) <= epsilon && pointOnSegment(c, a, b)) return true
  if (Math.abs(abD) <= epsilon && pointOnSegment(d, a, b)) return true
  if (Math.abs(cdA) <= epsilon && pointOnSegment(a, c, d)) return true
  if (Math.abs(cdB) <= epsilon && pointOnSegment(b, c, d)) return true
  return abC > 0 !== abD > 0 && cdA > 0 !== cdB > 0
}

function pathIntersectsBounds(path: Position[], bounds: SpatialBounds): boolean {
  if (path.some((point) => pointInBounds(point, bounds))) return true
  const edges = rectangleEdges(bounds)
  return path
    .slice(1)
    .some((point, index) =>
      edges.some(([start, end]) => segmentsIntersect(path[index]!, point, start, end)),
    )
}

function pointInRing(point: Position, ring: Position[]): boolean {
  let inside = false
  for (let current = 0, previous = ring.length - 1; current < ring.length; previous = current++) {
    const a = ring[current]!
    const b = ring[previous]!
    if (pointOnSegment(point, a, b)) return true
    const crossesLatitude = a[1] > point[1] !== b[1] > point[1]
    if (crossesLatitude && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside
    }
  }
  return inside
}

function pointInPolygon(point: Position, polygon: Position[][]): boolean {
  const [outer, ...holes] = polygon
  if (!outer || !pointInRing(point, outer)) return false
  return !holes.some((hole) => {
    const onBoundary = hole.some((end, index) =>
      pointOnSegment(point, hole[index - 1] ?? hole.at(-1)!, end),
    )
    return !onBoundary && pointInRing(point, hole)
  })
}

function polygonIntersectsBounds(polygon: Position[][], bounds: SpatialBounds): boolean {
  if (polygon.some((ring) => pathIntersectsBounds(ring, bounds))) return true
  return rectangleEdges(bounds).some(([corner]) => pointInPolygon(corner, polygon))
}

export function filterItemsBySpatialQuery(items: Item[], query: SpatialItemQuery): Item[] {
  const text = query.text?.trim().toLocaleLowerCase()
  const roles = query.roles ? new Set(query.roles) : undefined
  const geometryTypes = query.geometryTypes ? new Set(query.geometryTypes) : undefined
  return items.filter((item) => {
    if (
      text &&
      ![
        item.title,
        item.summary,
        ...item.tags,
        ...item.locations.map((location) =>
          query.scope === 'public'
            ? (publicLocationFor(location, item.rights?.publicLocationPolicy)?.label ?? '')
            : location.label,
        ),
      ]
        .join(' ')
        .toLocaleLowerCase()
        .includes(text)
    ) {
      return false
    }
    return item.locations.some((location) => {
      if (roles && !roles.has(location.role)) return false
      const geometry = geometryForScope(location, query.scope, item.rights?.publicLocationPolicy)
      if (!geometry || (geometryTypes && !geometryTypes.has(geometry.type))) return false
      return geometryIntersectsBounds(geometry, query.bounds)
    })
  })
}

export interface CestaGeoJsonProperties {
  itemId: StableId
  locationId: StableId
  title: string
  label: string
  role: Location['role']
  privacy: Location['privacy']
  source?: Location['source']
  scope: SpatialGeometryScope
}

export interface CestaGeoJsonFeature {
  type: 'Feature'
  id: string
  geometry: GeoJsonGeometry
  properties: CestaGeoJsonProperties
}

export interface CestaGeoJsonFeatureCollection {
  type: 'FeatureCollection'
  features: CestaGeoJsonFeature[]
}

export function itemsToFeatureCollection(
  items: Item[],
  scope: SpatialGeometryScope,
  options: {
    roles?: Location['role'][]
    geometryTypes?: GeoJsonGeometry['type'][]
    templates?: readonly ProjectTemplate[]
  } = {},
): CestaGeoJsonFeatureCollection {
  const templates =
    options.templates &&
    new Map(options.templates.map((template) => [template.projectId, template]))
  return workingMapFeatures(
    items.filter((item) => {
      if (scope === 'exact') return true
      const template = templates?.get(item.projectId)
      return (!templates || !!template) && isPubliclyEligible(item, template)
    }),
    scope,
    options,
  )
}

/** Local preview can include unpublished records. Never serialize this as a shareable export. */
export function workingMapFeatures(
  items: Item[],
  scope: SpatialGeometryScope,
  options: { roles?: Location['role'][]; geometryTypes?: GeoJsonGeometry['type'][] } = {},
): CestaGeoJsonFeatureCollection {
  const roles = options.roles ? new Set(options.roles) : undefined
  const geometryTypes = options.geometryTypes ? new Set(options.geometryTypes) : undefined
  return {
    type: 'FeatureCollection',
    features: items.flatMap((item) =>
      item.locations.flatMap((location) => {
        if (roles && !roles.has(location.role)) return []
        const publicLocation =
          scope === 'public'
            ? publicLocationFor(location, item.rights?.publicLocationPolicy)
            : undefined
        const geometry = scope === 'public' ? publicLocation?.geometry : location.geometry
        if (!geometry || (geometryTypes && !geometryTypes.has(geometry.type))) return []
        return [
          {
            type: 'Feature' as const,
            id: `${item.id}:${location.id}:${scope}`,
            geometry,
            properties: {
              itemId: item.id,
              locationId: location.id,
              title: item.title,
              label: publicLocation?.label ?? location.label,
              role: location.role,
              privacy: publicLocation?.privacy ?? location.privacy,
              ...(scope === 'exact' ? { source: location.source } : {}),
              scope,
            },
          },
        ]
      }),
    ),
  }
}

export function publicGridCellForPoint(
  geometry: Extract<GeoJsonGeometry, { type: 'Point' }>,
  privacy: 'blurred' | 'area_only',
): Extract<GeoJsonGeometry, { type: 'Polygon' }> {
  // Fixed world-aligned cells make every point in a cell publish identically.
  // The latitude span is about 28 km for blurred and 111 km for area_only.
  const latitudeStep = privacy === 'blurred' ? 0.25 : 1
  const [longitude, latitude] = geometry.coordinates
  const latitudeIndex = Math.min(180 / latitudeStep - 1, Math.floor((latitude + 90) / latitudeStep))
  const south = latitudeIndex * latitudeStep - 90
  const north = south + latitudeStep
  const bandCenter = (south + north) / 2
  // Use an integer count of world-aligned longitude cells for this latitude
  // band. Each cell is at least roughly as wide as the latitude band is tall.
  const longitudeCells = Math.max(
    1,
    Math.floor((360 * 111.32 * Math.cos((bandCenter * Math.PI) / 180)) / (latitudeStep * 110)),
  )
  const longitudeStep = 360 / longitudeCells
  const longitudeIndex = Math.min(longitudeCells - 1, Math.floor((longitude + 180) / longitudeStep))
  const west = longitudeIndex * longitudeStep - 180
  const east = longitudeIndex === longitudeCells - 1 ? 180 : west + longitudeStep
  return {
    type: 'Polygon',
    coordinates: [
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
      ],
    ],
  }
}
