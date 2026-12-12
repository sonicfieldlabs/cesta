import {
  createStableId,
  type GeoJsonGeometry,
  type LineStringGeometry,
  type Location,
  type MultiPolygonGeometry,
  type LocationPrivacy,
  type LocationRole,
  type LocationSource,
  type PointGeometry,
  type PolygonGeometry,
  type SpatialBounds,
} from '@cesta/domain'
import { geometryBbox, publicGridCellForPoint } from '@cesta/geospatial'
import { formatCoordinates, isValidLatLng } from './placeSearch.js'

/** A route or an area: the exact geometries the picker edits besides a point. */
export type MapPickerShape = LineStringGeometry | PolygonGeometry | MultiPolygonGeometry

export interface MapPickerValue {
  label: string
  coordinateText?: Partial<Record<'latitude' | 'longitude', string>>
  drawing?: { mode: 'route' | 'zone'; vertices: [number, number][] }
  capturedAt?: string
  latitude?: number
  longitude?: number
  /** A route or area; when present it is the exact geometry and the point fields are unused. */
  shape?: MapPickerShape
  accuracyM?: number
  altitudeM?: number
  municipality?: string
  administrativeArea?: string
  countryCode?: string
  privacy: LocationPrivacy
  role: LocationRole
  source: LocationSource
}

export function incompletePicker(value: MapPickerValue) {
  if (value.drawing?.vertices.length && !value.shape) return true
  if (
    value.latitude === undefined &&
    value.longitude === undefined &&
    !value.coordinateText?.latitude &&
    !value.coordinateText?.longitude
  )
    return false
  return (
    value.latitude === undefined ||
    value.longitude === undefined ||
    !isValidLatLng(value.latitude, value.longitude)
  )
}

function sameGeometry(a?: GeoJsonGeometry, b?: GeoJsonGeometry): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

function isArea(geometry?: GeoJsonGeometry): geometry is PolygonGeometry | MultiPolygonGeometry {
  return geometry?.type === 'Polygon' || geometry?.type === 'MultiPolygon'
}

/**
 * The public geometry for what the picker holds. Points publish as the fixed grid cell their
 * privacy asks for. A route or area publishes as itself only when it is exact; otherwise only a
 * reviewed public area survives, and only while the exact geometry and the privacy it was reviewed
 * under are unchanged (there is no safe automatic generalization of a route or polygon). A
 * public-only location keeps its public geometry.
 */
function publicGeometryForPicker(
  geometry: GeoJsonGeometry | undefined,
  privacy: LocationPrivacy,
  existing?: Location,
): GeoJsonGeometry | undefined {
  if (privacy === 'hidden') return undefined
  if (!geometry) {
    return existing && !existing.geometry && existing.publicGeometry
      ? structuredClone(existing.publicGeometry)
      : undefined
  }
  if (privacy === 'exact') return structuredClone(geometry)
  if (geometry.type === 'Point') return publicGridCellForPoint(geometry, privacy)
  if (
    existing &&
    sameGeometry(existing.geometry, geometry) &&
    existing.privacy === privacy &&
    isArea(existing.publicGeometry)
  ) {
    return structuredClone(existing.publicGeometry)
  }
  return undefined
}

export function buildLocationFromPicker(
  value: MapPickerValue,
  existing?: Location,
  now = new Date().toISOString(),
): Location {
  const hasPoint =
    value.latitude !== undefined &&
    value.longitude !== undefined &&
    isValidLatLng(value.latitude, value.longitude)
  const point: PointGeometry | undefined = hasPoint
    ? {
        type: 'Point',
        coordinates: [value.longitude!, value.latitude!],
      }
    : undefined
  const geometry: GeoJsonGeometry | undefined = value.shape ? structuredClone(value.shape) : point
  const publicGeometry = publicGeometryForPicker(geometry, value.privacy, existing)
  // A stored bounding box stays while the geometry it describes does; a new route or area gets
  // its own.
  const bbox =
    existing?.bbox && sameGeometry(existing.geometry, geometry)
      ? existing.bbox
      : geometry && geometry.type !== 'Point'
        ? geometryBbox(geometry)
        : undefined

  return {
    id: existing?.id ?? createStableId(),
    role: value.role,
    label:
      value.label.trim() ||
      (point ? formatCoordinates(value.latitude!, value.longitude!) : 'Location'),
    source: value.source,
    privacy: value.privacy,
    ...(geometry ? { geometry } : {}),
    ...(publicGeometry ? { publicGeometry } : {}),
    ...(bbox ? { bbox: [...bbox] as [number, number, number, number] } : {}),
    ...(value.accuracyM !== undefined && Number.isFinite(value.accuracyM)
      ? { accuracyM: value.accuracyM }
      : {}),
    ...(value.altitudeM !== undefined && Number.isFinite(value.altitudeM)
      ? { altitudeM: value.altitudeM }
      : {}),
    ...(value.municipality?.trim() ? { municipality: value.municipality.trim() } : {}),
    ...(value.administrativeArea?.trim()
      ? { administrativeArea: value.administrativeArea.trim() }
      : {}),
    ...(value.countryCode?.trim() ? { countryCode: value.countryCode.trim().toUpperCase() } : {}),
    ...(existing?.notes ? { notes: existing.notes } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
}

export function pickerValueFromLocation(location: Location): MapPickerValue {
  // Only the exact geometry seeds the picker: a public cell centre must never
  // become an exact point by being edited and saved.
  const point = location.geometry?.type === 'Point' ? location.geometry.coordinates : undefined
  const shape =
    location.geometry && location.geometry.type !== 'Point'
      ? structuredClone(location.geometry)
      : undefined

  return {
    label: location.label,
    ...(point ? { longitude: point[0], latitude: point[1] } : {}),
    ...(shape ? { shape } : {}),
    ...(location.accuracyM !== undefined ? { accuracyM: location.accuracyM } : {}),
    ...(location.altitudeM !== undefined ? { altitudeM: location.altitudeM } : {}),
    ...(location.municipality ? { municipality: location.municipality } : {}),
    ...(location.administrativeArea ? { administrativeArea: location.administrativeArea } : {}),
    ...(location.countryCode ? { countryCode: location.countryCode } : {}),
    privacy: location.privacy,
    role: location.role,
    source: location.source,
  }
}

/**
 * The centre of a map view as `[lng, lat]`, rounded to six decimals like a clicked point. A view
 * that crosses the antimeridian reports a west or east edge past ±180, so the longitude is wrapped.
 */
export function boundsCentre(bounds: SpatialBounds): [number, number] {
  const lng = (bounds.west + bounds.east) / 2
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180
  const lat = (bounds.south + bounds.north) / 2
  return [Number(wrapped.toFixed(6)), Number(lat.toFixed(6))]
}
