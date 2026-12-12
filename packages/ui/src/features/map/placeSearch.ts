import { blockedConnection } from '../../connectionPolicy.js'
import { parseLocale, type Item } from '@cesta/domain'

export interface PlaceSearchResult {
  id: string
  label: string
  latitude: number
  longitude: number
  source: 'archive' | 'coordinates' | 'online'
  municipality?: string
  administrativeArea?: string
  countryCode?: string
  bbox?: [number, number, number, number]
}

export interface OnlinePlaceSearchOptions {
  query: string
  endpoint?: string
  limit?: number
  language?: string
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

export const DEFAULT_NOMINATIM_ENDPOINT = 'https://nominatim.openstreetmap.org/search'

const PLACE_SEARCH_ENDPOINT_KEY = 'cesta.map.placeSearchEndpoint.v1'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * A place-search endpoint Cesta will call: an absolute `https:` URL (plain `http:` only on this
 * computer), without credentials. Returns the normalised URL, or null when it is not usable.
 */
export function validatePlaceSearchEndpoint(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  const local = LOOPBACK_HOSTS.has(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null
  if (url.username || url.password || url.hash) return null
  return url.toString()
}

/** The configured endpoint when it is valid, otherwise the public Nominatim service. */
export function getPlaceSearchEndpoint(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(PLACE_SEARCH_ENDPOINT_KEY)
      const valid = saved ? validatePlaceSearchEndpoint(saved) : null
      if (valid) return valid
    }
  } catch {
    // Ignore storage restrictions.
  }
  return DEFAULT_NOMINATIM_ENDPOINT
}

/**
 * Stores a self-hosted endpoint, or clears the setting when `endpoint` is empty. Returns false and
 * stores nothing when the endpoint is not valid.
 */
export function setPlaceSearchEndpoint(endpoint: string): boolean {
  const trimmed = endpoint.trim()
  const valid = trimmed ? validatePlaceSearchEndpoint(trimmed) : ''
  if (valid === null) return false
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (valid) {
        window.localStorage.setItem(PLACE_SEARCH_ENDPOINT_KEY, valid)
      } else {
        window.localStorage.removeItem(PLACE_SEARCH_ENDPOINT_KEY)
      }
    }
  } catch {
    return false
  }
  return true
}

const NUMBER = String.raw`[+-]?\d+(?:\.\d+)?`

const DMS_VALUE = String.raw`(\d{1,3}(?:\.\d+)?)\s*[°º:\s]\s*(?:(\d{1,2}(?:\.\d+)?)\s*['′’:\s]?\s*)?(?:(\d{1,2}(?:\.\d+)?)\s*(?:["″”]|'')?\s*)?`

/** DMS components with the hemisphere after the value (`6°14'39"N`) or before it (`N 6 14 39`). */
const DMS_TRAILING = new RegExp(String.raw`${DMS_VALUE}([NSEW])`, 'gi')
const DMS_LEADING = new RegExp(String.raw`([NSEW])\s*${DMS_VALUE}`, 'gi')

/**
 * Parses coordinates typed into place search, offline. Without labels the order is latitude then
 * longitude; to give longitude first, label it (`lng -75.58 lat 6.24`). Examples:
 *  - "6.2442, -75.5812" and "6.2442 -75.5812"
 *  - "geo:6.2442,-75.5812"
 *  - "lng=-75.5812, lat=6.2442" or "lon -75.5812 lat 6.2442"
 *  - "6°14'39\"N 75°34'52\"W", "6°14'39.5\"N 75°34'52\"W", "N 6 14 39 W 75 34 52"
 */
export function parseCoordinateQuery(raw: string): PlaceSearchResult | null {
  const input = raw.trim()
  if (!input) return null

  const geoMatch = new RegExp(String.raw`^geo:\s*(${NUMBER})\s*,\s*(${NUMBER})`, 'i').exec(input)
  if (geoMatch) return coordinateResult(Number(geoMatch[1]), Number(geoMatch[2]))

  // Labelled values, in either order: "lat 6.24 lng -75.58", "lon=-75.58; lat=6.24".
  const labelled = new RegExp(
    String.raw`^(lat(?:itude)?|lng|lon(?:gitude)?)\s*[:=]?\s*(${NUMBER})\s*[,;\s/]\s*(lat(?:itude)?|lng|lon(?:gitude)?)\s*[:=]?\s*(${NUMBER})$`,
    'i',
  ).exec(input)
  if (labelled) {
    const firstIsLat = labelled[1]!.toLowerCase().startsWith('lat')
    const secondIsLat = labelled[3]!.toLowerCase().startsWith('lat')
    if (firstIsLat === secondIsLat) return null
    const first = Number(labelled[2])
    const second = Number(labelled[4])
    return firstIsLat ? coordinateResult(first, second) : coordinateResult(second, first)
  }

  // Unlabelled decimal pair: latitude first.
  const decimal = new RegExp(String.raw`^(${NUMBER})\s*[,\s;/]\s*(${NUMBER})$`).exec(input)
  if (decimal) return coordinateResult(Number(decimal[1]), Number(decimal[2]))

  if (/[NSEW]/i.test(input)) return parseDms(input)
  return null
}

function parseDms(input: string): PlaceSearchResult | null {
  const leading = /^[NSEW]/i.test(input)
  let lat: number | null = null
  let lng: number | null = null
  let consumed = 0
  for (const match of input.matchAll(leading ? DMS_LEADING : DMS_TRAILING)) {
    const [hemisphereRaw, degreesRaw, minutesRaw, secondsRaw] = leading
      ? [match[1], match[2], match[3], match[4]]
      : [match[4], match[1], match[2], match[3]]
    consumed += match[0].replace(/[\s,;]/g, '').length
    const hemisphere = hemisphereRaw!.toUpperCase()
    const degrees = Number(degreesRaw)
    const minutes = minutesRaw ? Number(minutesRaw) : 0
    const seconds = secondsRaw ? Number(secondsRaw) : 0
    if (minutes >= 60 || seconds >= 60) return null
    if ((minutesRaw || secondsRaw) && !Number.isInteger(degrees)) return null
    if (secondsRaw && minutesRaw && !Number.isInteger(minutes)) return null
    const value = degrees + minutes / 60 + seconds / 3600
    const signed = hemisphere === 'S' || hemisphere === 'W' ? -value : value
    if (hemisphere === 'N' || hemisphere === 'S') {
      if (lat !== null) return null
      lat = signed
    } else {
      if (lng !== null) return null
      lng = signed
    }
  }
  // Every character but separators must belong to one of the two components.
  if (consumed !== input.replace(/[\s,;]/g, '').length) return null
  return lat !== null && lng !== null ? coordinateResult(lat, lng) : null
}

function coordinateResult(latitude: number, longitude: number): PlaceSearchResult | null {
  return isValidLatLng(latitude, longitude) ? makeCoordinateResult(latitude, longitude) : null
}

/**
 * Searches existing local archive Items for matching place labels or municipalities
 * with zero network traffic.
 */
export function searchLocalArchivePlaces(
  items: readonly Item[],
  query: string,
  limit = 6,
): PlaceSearchResult[] {
  const normalized = query.trim().toLocaleLowerCase()
  const results: PlaceSearchResult[] = []
  const seenKeys = new Set<string>()

  const coordMatch = parseCoordinateQuery(query)
  if (coordMatch) {
    results.push(coordMatch)
    seenKeys.add(coordMatch.id)
  }

  for (const item of items) {
    for (const location of item.locations) {
      const point = representativePointForGeometry(location.geometry ?? location.publicGeometry)
      if (!point) continue
      const haystack = [
        location.label,
        location.municipality,
        location.administrativeArea,
        item.title,
      ]
        .filter((value): value is string => Boolean(value))
        .join(' ')
        .toLocaleLowerCase()

      if (normalized && !haystack.includes(normalized)) continue

      const key = `${location.label.toLocaleLowerCase()}:${point[1].toFixed(4)}:${point[0].toFixed(4)}`
      if (seenKeys.has(key)) continue
      seenKeys.add(key)

      results.push({
        id: `archive:${location.id}`,
        label: location.label,
        latitude: point[1],
        longitude: point[0],
        source: 'archive',
        ...(location.municipality ? { municipality: location.municipality } : {}),
        ...(location.administrativeArea ? { administrativeArea: location.administrativeArea } : {}),
        ...(location.countryCode ? { countryCode: location.countryCode } : {}),
      })
      if (results.length >= limit) return results
    }
  }

  return results
}

/**
 * Explicit opt-in online place search against Nominatim (or a self-hosted compatible endpoint).
 * Never invoked automatically; must be triggered by an explicit user action.
 */
export async function searchPlacesOnline({
  query,
  endpoint = getPlaceSearchEndpoint(),
  limit = 6,
  language = 'en',
  signal,
  fetchImpl = fetch,
}: OnlinePlaceSearchOptions): Promise<PlaceSearchResult[]> {
  const trimmed = query.trim()
  if (!trimmed) return []

  const coordinate = parseCoordinateQuery(trimmed)
  if (coordinate) return [coordinate]

  const valid = validatePlaceSearchEndpoint(endpoint)
  if (!valid) throw new Error('The place search address is not a valid https URL.')
  const blocked = blockedConnection(valid, parseLocale(language))
  if (blocked) throw new Error(blocked)
  const url = new URL(valid)
  url.searchParams.set('format', 'jsonv2')
  url.searchParams.set('addressdetails', '1')
  url.searchParams.set('limit', String(limit))
  url.searchParams.set('q', trimmed)

  const response = await fetchImpl(url.toString(), {
    method: 'GET',
    redirect: 'error',
    credentials: 'omit',
    headers: {
      accept: 'application/json',
      'accept-language': language,
    },
    ...(signal ? { signal } : {}),
  })

  if (!response.ok) {
    throw new Error(`Place search failed with status ${response.status}.`)
  }

  const payload = (await response.json()) as unknown
  if (!Array.isArray(payload)) return []

  const results: PlaceSearchResult[] = []
  for (const raw of payload) {
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as {
      place_id?: string | number
      display_name?: string
      lat?: string | number
      lon?: string | number
      boundingbox?: [string, string, string, string]
      address?: Record<string, string | undefined>
    }
    const lat = Number(entry.lat)
    const lng = Number(entry.lon)
    if (!isValidLatLng(lat, lng) || !entry.display_name) continue

    const addr = entry.address ?? {}
    const municipality = addr.city || addr.town || addr.village || addr.municipality || addr.county
    const administrativeArea = addr.state || addr.region || addr.province
    const countryCode = addr.country_code?.toUpperCase()
    const bbox = parseNominatimBbox(entry.boundingbox)

    results.push({
      id: `online:${entry.place_id ?? `${lat.toFixed(5)},${lng.toFixed(5)}`}`,
      label: entry.display_name,
      latitude: lat,
      longitude: lng,
      source: 'online',
      ...(municipality ? { municipality } : {}),
      ...(administrativeArea ? { administrativeArea } : {}),
      ...(countryCode ? { countryCode } : {}),
      ...(bbox ? { bbox } : {}),
    })
  }

  return results
}

export function representativePointForGeometry(geometry?: {
  type: string
  coordinates: unknown
}): [number, number] | null {
  if (!geometry) return null
  if (geometry.type === 'Point' && Array.isArray(geometry.coordinates)) {
    const [lng, lat] = geometry.coordinates as [number, number]
    return isValidLatLng(lat, lng) ? [lng, lat] : null
  }
  if (geometry.type === 'LineString' && Array.isArray(geometry.coordinates)) {
    const pts = geometry.coordinates as [number, number][]
    if (pts.length === 0) return null
    const mid = pts[Math.floor(pts.length / 2)]
    return mid && isValidLatLng(mid[1], mid[0]) ? mid : null
  }
  if (geometry.type === 'Polygon' && Array.isArray(geometry.coordinates)) {
    const ring = (geometry.coordinates as [number, number][][])[0]
    if (!ring || ring.length === 0) return null
    const sample = ring.length > 1 ? ring.slice(0, -1) : ring
    const sum = sample.reduce((acc, pt) => [acc[0] + pt[0], acc[1] + pt[1]] as [number, number], [
      0, 0,
    ] as [number, number])
    const lng = sum[0] / sample.length
    const lat = sum[1] / sample.length
    return isValidLatLng(lat, lng) ? [lng, lat] : null
  }
  if (geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) {
    const firstPoly = (geometry.coordinates as [number, number][][][])[0]
    if (!firstPoly) return null
    return representativePointForGeometry({ type: 'Polygon', coordinates: firstPoly })
  }
  return null
}

export function formatCoordinates(latitude: number, longitude: number): string {
  const latHemi = latitude >= 0 ? 'N' : 'S'
  const lngHemi = longitude >= 0 ? 'E' : 'W'
  return `${Math.abs(latitude).toFixed(5)}° ${latHemi}, ${Math.abs(longitude).toFixed(5)}° ${lngHemi}`
}

export function isValidLatLng(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  )
}

function makeCoordinateResult(latitude: number, longitude: number): PlaceSearchResult {
  return {
    id: `coord:${latitude.toFixed(6)},${longitude.toFixed(6)}`,
    label: formatCoordinates(latitude, longitude),
    latitude,
    longitude,
    source: 'coordinates',
  }
}

/**
 * Nominatim sends [south, north, west, east]. A box that crosses the antimeridian has west > east;
 * it is returned with east + 360 so [west, south, east, north] stays one continuous range, which
 * MapLibre accepts for fitBounds.
 */
export function parseNominatimBbox(
  raw?: [string, string, string, string],
): [number, number, number, number] | undefined {
  if (!Array.isArray(raw) || raw.length !== 4) return undefined
  const south = Number(raw[0])
  const north = Number(raw[1])
  const west = Number(raw[2])
  const east = Number(raw[3])
  if (!isValidLatLng(south, west) || !isValidLatLng(north, east) || south > north) {
    return undefined
  }
  return [west, south, west > east ? east + 360 : east, north]
}
