import {
  Crosshair,
  Globe2,
  LocateFixed,
  MapPin,
  Search,
  ShieldCheck,
  Trash2,
  Undo2,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { Item, Locale, LocationPrivacy, LocationRole } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import {
  geometryBbox,
  publicGridCellForPoint,
  type CestaGeoJsonFeatureCollection,
} from '@cesta/geospatial'
import type { MapProviderConfig } from '../../types.js'
import type { MapFocusTarget } from './MapCanvas.js'
import { boundsCentre, type MapPickerShape, type MapPickerValue } from './mapPickerUtils.js'
import {
  formatCoordinates,
  isValidLatLng,
  searchLocalArchivePlaces,
  searchPlacesOnline,
  getPlaceSearchEndpoint,
  type PlaceSearchResult,
} from './placeSearch.js'

const PICKER_MODES = [
  ['point', 'mapPickerPoint'],
  ['route', 'mapPickerRoute'],
  ['zone', 'mapPickerArea'],
] as const

const LazyMapCanvas = lazy(() =>
  import('./MapCanvas.js').then((module) => ({ default: module.MapCanvas })),
)

const DEFAULT_PICKER_PROVIDER: MapProviderConfig = {
  style: 'https://tiles.openfreemap.org/styles/liberty',
  attribution: 'OpenFreeMap · OpenStreetMap contributors',
  initialCenter: [-75.66, 6.08],
  initialZoom: 8.5,
  minZoom: 2,
  maxZoom: 18,
}

export interface MapPickerProps {
  value: MapPickerValue
  locale: Locale
  archiveItems?: readonly Item[]
  provider?: MapProviderConfig
  showRoleSelector?: boolean
  showPrivacySelector?: boolean
  showMapPreview?: boolean
  /** The location being edited has a public geometry and no exact one. */
  publicOnly?: boolean
  onChange: (next: MapPickerValue) => void
}

type PickerMode = 'point' | 'route' | 'zone'

function modeForShape(shape?: MapPickerShape): PickerMode {
  if (shape?.type === 'LineString') return 'route'
  if (shape) return 'zone'
  return 'point'
}

/** The vertices the picker can keep editing: a route's points or a single area's outer ring. */
function draftForShape(shape?: MapPickerShape): [number, number][] {
  if (shape?.type === 'LineString') return shape.coordinates.map(([lng, lat]) => [lng, lat])
  if (shape?.type === 'Polygon') {
    const ring = shape.coordinates[0] ?? []
    return ring.slice(0, -1).map(([lng, lat]) => [lng, lat])
  }
  return []
}

function shapeFromDraft(mode: PickerMode, draft: [number, number][]): MapPickerShape | undefined {
  if (mode === 'route' && draft.length >= 2) return { type: 'LineString', coordinates: draft }
  if (mode === 'zone' && draft.length >= 3) {
    return { type: 'Polygon', coordinates: [[...draft, draft[0]!]] }
  }
  return undefined
}

function shapePointCount(shape: MapPickerShape): number {
  if (shape.type === 'LineString') return shape.coordinates.length
  const rings = shape.type === 'Polygon' ? shape.coordinates : shape.coordinates.flat()
  return rings.reduce((sum, ring) => sum + Math.max(0, ring.length - 1), 0)
}

export function MapPicker({
  value,
  locale,
  archiveItems = [],
  provider = DEFAULT_PICKER_PROVIDER,
  showRoleSelector = true,
  showPrivacySelector = true,
  showMapPreview = true,
  publicOnly = false,
  onChange,
}: MapPickerProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [onlineResults, setOnlineResults] = useState<PlaceSearchResult[]>([])
  const [searchingOnline, setSearchingOnline] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [locatingGps, setLocatingGps] = useState(false)
  const [focusTarget, setFocusTarget] = useState<MapFocusTarget>()
  const [viewCentre, setViewCentre] = useState<[number, number] | null>(null)
  const [mode, setMode] = useState<PickerMode>(
    () => value.drawing?.mode ?? modeForShape(value.shape),
  )
  const [draft, setDraft] = useState<[number, number][]>(
    () => value.drawing?.vertices ?? draftForShape(value.shape),
  )
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [])

  const localResults = useMemo(
    () => (searchQuery.trim() ? searchLocalArchivePlaces(archiveItems, searchQuery, 5) : []),
    [archiveItems, searchQuery],
  )

  const combinedResults = useMemo(() => {
    const seen = new Set(localResults.map((entry) => entry.id))
    return [...localResults, ...onlineResults.filter((entry) => !seen.has(entry.id))]
  }, [localResults, onlineResults])

  const hasValidPoint =
    value.latitude !== undefined &&
    value.longitude !== undefined &&
    isValidLatLng(value.latitude, value.longitude)

  const previewCollection = useMemo<CestaGeoJsonFeatureCollection>(() => {
    if (value.shape?.type === 'MultiPolygon' && draft.length === 0) {
      return {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'picker:shape',
            geometry: value.shape,
            properties: {
              itemId: 'urn:uuid:019c0000-0000-7000-8000-000000000000',
              locationId: 'urn:uuid:019c0000-0000-7000-8000-000000000003',
              title: value.label || 'Selected area',
              label: value.label || 'Selected area',
              role: value.role,
              privacy: value.privacy,
              source: value.source,
              scope: 'exact',
            },
          },
        ],
      }
    }
    if (mode !== 'point' || !hasValidPoint) {
      return { type: 'FeatureCollection', features: [] }
    }
    const point = {
      type: 'Point' as const,
      coordinates: [value.longitude!, value.latitude!] as [number, number],
    }
    const features: CestaGeoJsonFeatureCollection['features'] = [
      {
        type: 'Feature',
        id: 'picker:exact',
        geometry: point,
        properties: {
          itemId: 'urn:uuid:019c0000-0000-7000-8000-000000000000',
          locationId: 'urn:uuid:019c0000-0000-7000-8000-000000000001',
          title: value.label || 'Selected point',
          label: value.label || formatCoordinates(value.latitude!, value.longitude!),
          role: value.role,
          privacy: value.privacy,
          source: value.source,
          scope: 'exact',
        },
      },
    ]

    if (value.privacy === 'blurred' || value.privacy === 'area_only') {
      const publicCell = publicGridCellForPoint(point, value.privacy)
      features.push({
        type: 'Feature',
        id: 'picker:public-cell',
        geometry: publicCell,
        properties: {
          itemId: 'urn:uuid:019c0000-0000-7000-8000-000000000000',
          locationId: 'urn:uuid:019c0000-0000-7000-8000-000000000002',
          title: value.label || 'Public grid area',
          label: value.label || 'Public grid area',
          role: value.role,
          privacy: value.privacy,
          source: value.source,
          scope: 'public',
        },
      })
    }

    return { type: 'FeatureCollection', features }
  }, [hasValidPoint, value, mode, draft.length])

  // Only the shape or point the picker opened with centres the map; clicking or typing must not
  // recreate `effectiveProvider` and tear down MapLibre's WebGL context.
  const [initialPoint] = useState<[number, number] | undefined>(() =>
    hasValidPoint ? [value.longitude!, value.latitude!] : undefined,
  )
  const [shapeCenter] = useState<[number, number] | undefined>(() => {
    if (!value.shape) return undefined
    const [west, south, east, north] = geometryBbox(value.shape)
    return [(west + east) / 2, (south + north) / 2]
  })

  const effectiveProvider = useMemo<MapProviderConfig>(
    () => ({
      ...provider,
      initialCenter: initialPoint ?? shapeCenter ?? provider.initialCenter ?? [-75.66, 6.08],
      initialZoom: initialPoint || shapeCenter ? 12 : (provider.initialZoom ?? 8.5),
    }),
    [provider, initialPoint, shapeCenter],
  )

  function changeMode(next: PickerMode) {
    if (next === mode) return
    setMode(next)
    setDraft([])
    if (next === 'point') {
      onChange({ ...value, drawing: undefined, shape: undefined })
    } else {
      onChange({
        ...value,
        drawing: { mode: next, vertices: [] },
        coordinateText: undefined,
        shape: undefined,
        latitude: undefined,
        longitude: undefined,
        accuracyM: undefined,
      })
    }
  }

  function changeDraft(next: [number, number][]) {
    setDraft(next)
    const shape = shapeFromDraft(mode, next)
    onChange({
      ...value,
      shape,
      drawing: mode === 'point' ? undefined : { mode, vertices: next },
      coordinateText: undefined,
      latitude: undefined,
      longitude: undefined,
      accuracyM: undefined,
      source: 'manual',
    })
  }

  /** Places the point, or adds a route or area vertex, at `[lng, lat]` (a click or the centre). */
  function placeAt([lng, lat]: [number, number]) {
    if (mode !== 'point') {
      changeDraft([...draft, [Number(lng.toFixed(6)), Number(lat.toFixed(6))]])
      return
    }
    onChange({
      ...value,
      coordinateText: undefined,
      accuracyM: undefined,
      capturedAt: undefined,
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lng.toFixed(6)),
      source: 'manual',
    })
  }

  function moveModeFocus(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0
    if (step === 0) return
    event.preventDefault()
    const next = (index + step + PICKER_MODES.length) % PICKER_MODES.length
    changeMode(PICKER_MODES[next]![0])
    const group = event.currentTarget.parentElement
    group?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus()
  }

  function applyPlaceResult(result: PlaceSearchResult) {
    if (mode === 'point') {
      onChange({
        ...value,
        label: value.label.trim() && result.source === 'coordinates' ? value.label : result.label,
        coordinateText: undefined,
        accuracyM: undefined,
        capturedAt: undefined,
        latitude: Number(result.latitude.toFixed(6)),
        longitude: Number(result.longitude.toFixed(6)),
        ...(result.municipality ? { municipality: result.municipality } : {}),
        ...(result.administrativeArea ? { administrativeArea: result.administrativeArea } : {}),
        ...(result.countryCode ? { countryCode: result.countryCode } : {}),
        source: 'manual',
      })
    } else {
      onChange({
        ...value,
        label: value.label.trim() ? value.label : result.label,
        ...(result.municipality ? { municipality: result.municipality } : {}),
        ...(result.administrativeArea ? { administrativeArea: result.administrativeArea } : {}),
        ...(result.countryCode ? { countryCode: result.countryCode } : {}),
      })
    }
    setFocusTarget({
      center: [result.longitude, result.latitude],
      zoom: result.source === 'online' ? 12 : 13,
      token: Date.now(),
    })
    setOnlineResults([])
    setSearchQuery('')
    setSearchError('')
  }

  async function runOnlineLookup() {
    const trimmed = searchQuery.trim()
    if (!trimmed) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setSearchingOnline(true)
    setSearchError('')
    try {
      const results = await searchPlacesOnline({
        query: trimmed,
        language: locale,
        signal: controller.signal,
      })
      if (!mountedRef.current) return
      setOnlineResults(results)
      if (results.length === 0) {
        setSearchError(translate(locale, 'noPlacesMatchedThatSearch'))
      }
    } catch (caught) {
      if (!mountedRef.current || controller.signal.aborted) return
      setSearchError(
        caught instanceof Error ? caught.message : translate(locale, 'placeLookupFailed'),
      )
    } finally {
      if (mountedRef.current) setSearchingOnline(false)
    }
  }

  function detectGps() {
    if (!navigator.geolocation) {
      setSearchError(translate(locale, 'geolocationIsUnavailableOnThisDevice'))
      return
    }
    setLocatingGps(true)
    setSearchError('')
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!mountedRef.current) return
        if (!isValidLatLng(coords.latitude, coords.longitude)) {
          setLocatingGps(false)
          return
        }
        onChange({
          ...value,
          coordinateText: undefined,
          altitudeM: coords.altitude ?? undefined,
          latitude: Number(coords.latitude.toFixed(6)),
          longitude: Number(coords.longitude.toFixed(6)),
          accuracyM: Math.round(coords.accuracy),
          source: 'device',
        })
        setFocusTarget({
          center: [coords.longitude, coords.latitude],
          zoom: 14,
          token: Date.now(),
        })
        setLocatingGps(false)
      },
      () => {
        if (!mountedRef.current) return
        setSearchError(translate(locale, 'deviceLocationPermissionWasDeniedOr'))
        setLocatingGps(false)
      },
      { enableHighAccuracy: false, timeout: 8_000 },
    )
  }

  function handleNumericCoordChange(field: 'latitude' | 'longitude', raw: string) {
    const parsed = Number(raw)
    const next = {
      ...value,
      coordinateText: { ...value.coordinateText, [field]: raw },
      [field]: raw.trim() && Number.isFinite(parsed) ? parsed : undefined,
      source: 'manual' as const,
      ...(value.source === 'device' ? { accuracyM: undefined, capturedAt: undefined } : {}),
    }
    onChange(next)
    if (
      next.latitude !== undefined &&
      next.longitude !== undefined &&
      isValidLatLng(next.latitude, next.longitude)
    ) {
      setFocusTarget({
        center: [next.longitude, next.latitude],
        zoom: 12,
        token: Date.now(),
      })
    }
  }

  return (
    <div className="map-picker">
      <div className="map-picker__search-row">
        <label className="map-picker__search-input">
          <Search aria-hidden="true" />
          <span className="sr-only">{translate(locale, 'searchPlaceOrCoordinates')}</span>
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => {
              setSearchQuery(event.target.value)
              setSearchError('')
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && localResults[0]) {
                event.preventDefault()
                applyPlaceResult(localResults[0])
              }
            }}
            placeholder={translate(locale, 'placeSearchPlaceholder')}
          />
        </label>
        <button
          className="button button--quiet"
          type="button"
          disabled={!searchQuery.trim() || searchingOnline}
          onClick={() => void runOnlineLookup()}
        >
          <Globe2 aria-hidden="true" />
          {searchingOnline ? translate(locale, 'searching') : translate(locale, 'searchOnline')}
        </button>
        <button
          className="button button--quiet"
          type="button"
          disabled={locatingGps}
          onClick={detectGps}
        >
          <LocateFixed aria-hidden="true" />
          {locatingGps ? translate(locale, 'locating') : translate(locale, 'useGps')}
        </button>
      </div>

      <p className="map-picker__privacy-note">
        <ShieldCheck aria-hidden="true" />
        {translate(locale, 'savedPlacesAndCoordinatesWorkOffline')}{' '}
        {translate(locale, 'placeSearchDestination', {
          origin: new URL(getPlaceSearchEndpoint()).origin,
        })}
      </p>

      {searchError && (
        <p className="map-picker__error" role="alert">
          {searchError}
        </p>
      )}

      {combinedResults.length > 0 && (
        <ul
          className="map-picker__results"
          role="listbox"
          aria-label={translate(locale, 'placeSearchResults')}
        >
          {combinedResults.map((result) => (
            <li key={result.id}>
              <button type="button" onClick={() => applyPlaceResult(result)}>
                <MapPin aria-hidden="true" />
                <span>
                  <strong>{result.label}</strong>
                  <small>
                    {result.source === 'archive'
                      ? translate(locale, 'localArchive')
                      : result.source === 'coordinates'
                        ? translate(locale, 'coordinates')
                        : translate(locale, 'openstreetmap')}{' '}
                    · {formatCoordinates(result.latitude, result.longitude)}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div
        className="map-picker__modes"
        role="radiogroup"
        aria-label={translate(locale, 'mapPickerGeometry')}
      >
        {PICKER_MODES.map(([option, key], index) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={mode === option}
            tabIndex={mode === option ? 0 : -1}
            onKeyDown={(event) => moveModeFocus(event, index)}
            className="button button--quiet"
            data-selected={mode === option}
            onClick={() => changeMode(option)}
          >
            {translate(locale, key)}
          </button>
        ))}
      </div>

      {mode !== 'point' && (
        <div className="map-picker__shape-tools">
          <p>{translate(locale, 'mapPickerShapeHint')}</p>
          {value.shape?.type === 'MultiPolygon' && draft.length === 0 && (
            <p>{translate(locale, 'mapPickerMultiAreaNote')}</p>
          )}
          {value.privacy !== 'exact' && value.privacy !== 'hidden' && (
            <p>{translate(locale, 'mapPickerShapePublicNote')}</p>
          )}
          <button
            className="text-button"
            type="button"
            disabled={draft.length === 0}
            onClick={() => changeDraft(draft.slice(0, -1))}
          >
            <Undo2 aria-hidden="true" />
            {translate(locale, 'mapPickerUndoPoint')}
          </button>
          <button
            className="text-button"
            type="button"
            disabled={draft.length === 0 && !value.shape}
            onClick={() => changeDraft([])}
          >
            <Trash2 aria-hidden="true" />
            {translate(locale, 'mapPickerClearShape')}
          </button>
        </div>
      )}

      {mode === 'point' && !hasValidPoint && publicOnly && (
        <p className="map-picker__privacy-note">{translate(locale, 'mapPickerPublicOnlyNote')}</p>
      )}

      {showMapPreview && (
        <div className="map-picker__canvas">
          <Suspense
            fallback={
              <div className="map-picker__fallback">{translate(locale, 'loadingMapPicker')}</div>
            }
          >
            <LazyMapCanvas
              collection={previewCollection}
              selectedFeatureId={
                mode === 'point' && hasValidPoint
                  ? 'picker:exact'
                  : previewCollection.features.length > 0
                    ? 'picker:shape'
                    : undefined
              }
              editMode={mode}
              draftPositions={mode === 'point' ? [] : draft}
              provider={effectiveProvider}
              locale={locale}
              focusTarget={focusTarget}
              onBoundsChange={(bounds) => setViewCentre(boundsCentre(bounds))}
              onSelect={() => undefined}
              onMapClick={placeAt}
            />
          </Suspense>
          <span className="map-picker__crosshair" aria-hidden="true" />
        </div>
      )}

      {showMapPreview && (
        <div className="map-picker__keyboard">
          <p>{translate(locale, 'mapPickerKeyboardHint')}</p>
          <button
            className="text-button"
            type="button"
            disabled={!viewCentre}
            onClick={() => viewCentre && placeAt(viewCentre)}
          >
            <Crosshair aria-hidden="true" />
            {translate(
              locale,
              mode === 'point' ? 'mapPickerPlaceAtCentre' : 'mapPickerAddAtCentre',
            )}
          </button>
        </div>
      )}

      <div className="map-picker__fields">
        <label className="map-picker__field">
          <span>{translate(locale, 'placeLabel')}</span>
          <input
            type="text"
            value={value.label}
            onChange={(event) => onChange({ ...value, label: event.target.value })}
            placeholder={translate(locale, 'eGRiverOverlook')}
          />
        </label>
        <label className="map-picker__field">
          <span>{translate(locale, 'municipalityCity')}</span>
          <input
            type="text"
            value={value.municipality ?? ''}
            onChange={(event) => onChange({ ...value, municipality: event.target.value })}
            placeholder={translate(locale, 'optional')}
          />
        </label>
        {mode === 'point' && (
          <>
            <label className="map-picker__field">
              <span>{translate(locale, 'latitude')}</span>
              <input
                type="text"
                inputMode="decimal"
                value={value.coordinateText?.latitude ?? value.latitude ?? ''}
                onChange={(event) => handleNumericCoordChange('latitude', event.target.value)}
              />
            </label>
            <label className="map-picker__field">
              <span>{translate(locale, 'longitude')}</span>
              <input
                type="text"
                inputMode="decimal"
                value={value.coordinateText?.longitude ?? value.longitude ?? ''}
                onChange={(event) => handleNumericCoordChange('longitude', event.target.value)}
              />
            </label>
          </>
        )}
        <label className="map-picker__field">
          <span>{translate(locale, 'mapPickerAltitude')}</span>
          <input
            type="number"
            step="any"
            inputMode="decimal"
            value={value.altitudeM ?? ''}
            onChange={(event) => {
              const raw = event.target.value.trim()
              const parsed = Number(raw)
              if (raw && !Number.isFinite(parsed)) return
              onChange({ ...value, altitudeM: raw ? parsed : undefined })
            }}
          />
        </label>
        {showRoleSelector && (
          <label className="map-picker__field">
            <span>{translate(locale, 'locationRole')}</span>
            <select
              value={value.role}
              onChange={(event) => onChange({ ...value, role: event.target.value as LocationRole })}
            >
              <option value="capture">{translate(locale, 'capture')}</option>
              <option value="listening">{translate(locale, 'listening')}</option>
              <option value="representative">{translate(locale, 'representative')}</option>
              <option value="publication">{translate(locale, 'publication')}</option>
              <option value="source_described">{translate(locale, 'sourceDescribed')}</option>
              <option value="other">{translate(locale, 'other')}</option>
            </select>
          </label>
        )}
        {showPrivacySelector && (
          <label className="map-picker__field">
            <span>{translate(locale, 'publicPrivacy')}</span>
            <select
              value={value.privacy}
              onChange={(event) =>
                onChange({ ...value, privacy: event.target.value as LocationPrivacy })
              }
            >
              <option value="hidden">{translate(locale, 'hiddenPublicly')}</option>
              <option value="area_only">{translate(locale, 'broadAreaOnly10Km')}</option>
              <option value="blurred">{translate(locale, 'blurred1Km')}</option>
              <option value="exact">{translate(locale, 'exactPoint')}</option>
            </select>
          </label>
        )}
      </div>

      <footer className="map-picker__summary">
        <span>
          {value.shape
            ? `${translate(
                locale,
                value.shape.type === 'LineString'
                  ? 'mapPickerRouteSummary'
                  : 'mapPickerAreaSummary',
              ).replace(
                '{count}',
                String(shapePointCount(value.shape)),
              )} · ${privacyPreviewLabel(value.privacy, locale)}`
            : hasValidPoint
              ? `${formatCoordinates(value.latitude!, value.longitude!)} · ${privacyPreviewLabel(value.privacy, locale)}`
              : translate(locale, 'noCoordinatesPinnedYet')}
        </span>
        {mode === 'point' && hasValidPoint && (
          <button
            className="text-button"
            type="button"
            onClick={() =>
              onChange({
                ...value,
                latitude: undefined,
                longitude: undefined,
                accuracyM: undefined,
              })
            }
          >
            <Trash2 aria-hidden="true" />
            {translate(locale, 'clearCoordinates')}
          </button>
        )}
      </footer>
    </div>
  )
}

function privacyPreviewLabel(privacy: LocationPrivacy, locale: Locale): string {
  switch (privacy) {
    case 'exact':
      return translate(locale, 'publicExactPoint')
    case 'blurred':
      return translate(locale, 'publicBlurredGridCell')
    case 'area_only':
      return translate(locale, 'publicBroadAreaCell')
    case 'hidden':
      return translate(locale, 'publicHidden')
  }
}
