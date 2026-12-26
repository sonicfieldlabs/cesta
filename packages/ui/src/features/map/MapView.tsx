import { publicPlaceLabel } from '../../public/placeLabel.js'
import { useDraftGuard } from '../../components/draftGuard.js'
import {
  Compass,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  Globe2,
  LockKeyhole,
  MapPin,
  MousePointer2,
  Pentagon,
  Route,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ItemRepository } from '@cesta/client'
import {
  updateItem,
  updateLocationGeometry,
  type GeoJsonGeometry,
  type Item,
  type ProjectTemplate,
  type Locale,
  type Location,
  type LocationPrivacy,
  type LocationRole,
  type SpatialBounds,
  type SpatialGeometryScope,
  type SpatialGeometryType,
  type StableId,
} from '@cesta/domain'
import {
  publicGridCellForPoint,
  geometryBbox,
  geometryIntersectsBounds,
  workingMapFeatures,
  itemsToFeatureCollection,
  publicGeometryFor,
  publicLocationFor,
  viewportQueryBounds,
} from '@cesta/geospatial'
import { translate, type MessageKey } from '@cesta/i18n'
import { StatusLabel } from '../../components/StatusLabel.js'
import type { MapProviderConfig } from '../../types.js'
import type { MapEditMode, MapFocusTarget } from './MapCanvas.js'
import {
  formatCoordinates,
  searchLocalArchivePlaces,
  searchPlacesOnline,
  getPlaceSearchEndpoint,
  type PlaceSearchResult,
} from './placeSearch.js'

const LazyMapCanvas = lazy(() =>
  import('./MapCanvas.js').then((module) => ({ default: module.MapCanvas })),
)

const DEFAULT_PROVIDER: MapProviderConfig = {
  style: 'https://tiles.openfreemap.org/styles/liberty',
  attribution: 'OpenFreeMap · OpenStreetMap contributors',
  initialCenter: [-75.66, 6.08],
  initialZoom: 8.5,
  minZoom: 3,
  maxZoom: 18,
}

const INITIAL_BOUNDS: SpatialBounds = {
  west: -76.25,
  south: 5.35,
  east: -75.05,
  north: 6.75,
}

type RoleFilter = 'all' | LocationRole
type GeometryFilter = 'all' | 'Point' | 'Zone' | 'Route'

interface Selection {
  itemId: StableId
  locationId: StableId
}

interface MapViewProps {
  archiveItems?: Item[]
  intent?: { itemId: StableId; token: number }
  templates?: ProjectTemplate[]
  repository: ItemRepository
  locale: Locale
  onOpen: (id: StableId) => void
  onSave: (item: Item, expectedRevision: number) => Promise<Item>
  provider?: MapProviderConfig
  /** The actor whose edits these are (an actor id, never a user id). */
  actorId: StableId
}

export function MapView({
  archiveItems,
  intent,
  repository,
  templates,
  locale,
  onOpen,
  onSave,
  provider,
  actorId,
}: MapViewProps) {
  const mapProvider = provider ?? DEFAULT_PROVIDER
  const [toolsOpen, setToolsOpen] = useState(false)
  const [resultsOpen, setResultsOpen] = useState(false)
  const [bounds, setBounds] = useState(INITIAL_BOUNDS)
  const [items, setItems] = useState<Item[]>([])
  const [search, setSearch] = useState('')
  const [role, setRole] = useState<RoleFilter>('all')
  const [geometry, setGeometry] = useState<GeometryFilter>('all')
  const [scope, setScope] = useState<SpatialGeometryScope>('exact')
  const target = archiveItems?.find((i) => i.id === intent?.itemId)
  const place = target?.locations.find((loc) => loc.geometry)
  const [selection, setSelection] = useState<Selection | undefined>(() =>
    target && place ? { itemId: target.id, locationId: place.id } : undefined,
  )
  const [editMode, setEditMode] = useState<MapEditMode>('select')
  const [draftPositions, setDraftPositions] = useState<[number, number][]>([])
  const [longitude, setLongitude] = useState('')
  const [latitude, setLatitude] = useState('')
  const [completedQuery, setCompletedQuery] = useState<object | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(intent && !place ? translate(locale, 'missingMapItem') : '')
  const [focusTarget, setFocusTarget] = useState<MapFocusTarget | undefined>(() => {
    if (!place?.geometry || !intent) return undefined
    const [w, s, e, n] = geometryBbox(place.geometry)
    return {
      center: [(w + e) / 2, (s + n) / 2],
      zoom: place.geometry.type === 'Point' ? 13 : 9,
      token: intent.token,
    }
  })
  const [placeJumpOpen, setPlaceJumpOpen] = useState(false)
  const [placeQuery, setPlaceQuery] = useState('')
  const [onlinePlaceResults, setOnlinePlaceResults] = useState<PlaceSearchResult[]>([])
  const [searchingPlaces, setSearchingPlaces] = useState(false)
  const placeJumpRef = useRef<HTMLDivElement | null>(null)
  const placeSearchAbortRef = useRef<AbortController | null>(null)
  const [appliedIntentToken, setAppliedIntentToken] = useState<number | undefined>(intent?.token)

  if (intent && intent.token !== appliedIntentToken) {
    setAppliedIntentToken(intent.token)
    if (target && place?.geometry) {
      setSelection({ itemId: target.id, locationId: place.id })
      const [w, s, e, n] = geometryBbox(place.geometry)
      setFocusTarget({
        center: [(w + e) / 2, (s + n) / 2],
        zoom: place.geometry.type === 'Point' ? 13 : 9,
        token: intent.token,
      })
      setNotice('')
    } else {
      setNotice(translate(locale, 'missingMapItem'))
    }
  }

  useEffect(() => {
    if (!placeJumpOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        placeSearchAbortRef.current?.abort()
        setPlaceJumpOpen(false)
      }
    }
    const onPointerDown = (event: MouseEvent) => {
      if (placeJumpRef.current && !placeJumpRef.current.contains(event.target as Node)) {
        placeSearchAbortRef.current?.abort()
        setPlaceJumpOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [placeJumpOpen])

  useEffect(() => () => placeSearchAbortRef.current?.abort(), [])

  const geometryTypes = useMemo(() => geometryTypesFor(geometry), [geometry])
  const roles = useMemo(() => (role === 'all' ? undefined : [role]), [role])
  const queryBounds = useMemo(() => viewportQueryBounds(bounds), [bounds])
  const drawing = !!draftPositions.length || !!longitude || !!latitude
  useDraftGuard(drawing)
  const abandon = () =>
    !drawing || window.confirm(translate(locale, 'youHaveUnsavedChangesDiscardThem'))
  // Archive updates replace the array. Keep query identity independent of its size.
  const queryKey = useMemo(
    () => ({ archiveItems, queryBounds, scope, roles, geometryTypes, search }),
    [archiveItems, queryBounds, scope, roles, geometryTypes, search],
  )
  const loading = completedQuery !== queryKey

  useEffect(() => {
    let current = true
    const timeout = window.setTimeout(() => {
      void Promise.all(
        queryBounds.map((window) =>
          repository.searchSpatial({
            bounds: window,
            scope,
            ...(roles ? { roles } : {}),
            ...(geometryTypes ? { geometryTypes } : {}),
            ...(search.trim() ? { text: search.trim() } : {}),
          }),
        ),
      )
        .then((results) => {
          if (!current) return
          const matches = new Map<StableId, Item>()
          for (const result of results) {
            for (const item of result.items) matches.set(item.id, item)
          }
          setItems([...matches.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
          setError('')
        })
        .catch((caught: unknown) => {
          if (!current) return
          setItems([])
          setError(
            caught instanceof Error ? caught.message : translate(locale, 'theSpatialQueryFailed'),
          )
        })
        .finally(() => {
          if (current) setCompletedQuery(queryKey)
        })
    }, 120)
    return () => {
      current = false
      window.clearTimeout(timeout)
    }
  }, [repository, queryBounds, scope, search, roles, geometryTypes, locale, queryKey])

  const collection = useMemo(() => {
    const result = workingMapFeatures(items, scope, {
      ...(roles ? { roles } : {}),
      ...(geometryTypes ? { geometryTypes } : {}),
    })
    return {
      ...result,
      features: result.features.filter((feature) =>
        queryBounds.some((window) => geometryIntersectsBounds(feature.geometry, window)),
      ),
    }
  }, [items, scope, roles, geometryTypes, queryBounds])

  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])
  const firstFeatureByItem = useMemo(() => {
    const index = new Map<StableId, (typeof collection.features)[number]>()
    for (const feature of collection.features) {
      if (!index.has(feature.properties.itemId)) index.set(feature.properties.itemId, feature)
    }
    return index
  }, [collection])
  const visibleItems = useMemo(
    () => items.filter((item) => firstFeatureByItem.has(item.id)),
    [items, firstFeatureByItem],
  )

  const visibleSelection = useMemo<Selection | undefined>(() => {
    const stillVisible = collection.features.some(
      (feature) =>
        feature.properties.itemId === selection?.itemId &&
        feature.properties.locationId === selection.locationId,
    )
    if (stillVisible || drawing) return selection
    const first = collection.features[0]
    return first
      ? { itemId: first.properties.itemId, locationId: first.properties.locationId }
      : undefined
  }, [collection, selection, drawing])

  const selectedItem = visibleSelection ? itemById.get(visibleSelection.itemId) : undefined
  const selectedLocation = selectedItem?.locations.find(
    (location) => location.id === visibleSelection?.locationId,
  )
  const selectedFeatureId = collection.features.find(
    (feature) =>
      feature.properties.itemId === visibleSelection?.itemId &&
      feature.properties.locationId === visibleSelection.locationId,
  )?.id

  const resetEdit = useCallback(() => {
    setEditMode('select')
    setDraftPositions([])
    setLatitude('')
    setLongitude('')
  }, [])

  // Panning and zooming must not cancel an in-progress drawing: MapLibre
  // fires moveend constantly, and drawing a long route requires moving the
  // map between vertices.
  const changeBounds = useCallback((nextBounds: SpatialBounds) => {
    setBounds(nextBounds)
  }, [])

  function selectFeature(itemId: string, locationId: string) {
    if (!abandon()) return
    setSelection({ itemId: itemId as StableId, locationId: locationId as StableId })
    setEditMode('select')
    setDraftPositions([])
    setLatitude('')
    setLongitude('')
  }

  function beginEdit(nextMode: Exclude<MapEditMode, 'select'>) {
    if (!selectedLocation) {
      setNotice(translate(locale, 'selectAMappedLocationBeforeEditing'))
      return
    }
    if (scope === 'public' && selectedLocation.privacy !== 'exact') {
      if (selectedLocation.geometry?.type === 'Point') {
        setNotice(translate(locale, 'pointLocationsPublishAsFixedGrid'))
        return
      }
      if (nextMode !== 'zone') {
        setNotice(translate(locale, 'publicGeneralizedGeometryMustBeDrawn'))
        return
      }
    }
    if (!abandon()) return
    if (visibleSelection) setSelection(visibleSelection)
    setLongitude('')
    setLatitude('')
    setEditMode(nextMode)
    setDraftPositions([])
    setNotice(
      scope === 'exact'
        ? translate(locale, 'editingTheInternalExactAssertion')
        : translate(locale, 'editingOnlyThePublicGeometry'),
    )
  }

  function handleMapClick(position: [number, number]) {
    if (editMode === 'select') return
    if (editMode === 'point') {
      void saveGeometry({ type: 'Point', coordinates: position })
      return
    }
    setDraftPositions((current) => [...current, position])
  }

  function addCoordinatePoint() {
    const lon = Number(longitude)
    const lat = Number(latitude)
    if (
      !longitude.trim() ||
      !latitude.trim() ||
      !Number.isFinite(lon) ||
      !Number.isFinite(lat) ||
      lon < -180 ||
      lon > 180 ||
      lat < -90 ||
      lat > 90
    ) {
      setError(translate(locale, 'enterLongitudeFrom180To180'))
      return
    }
    setError('')
    handleMapClick([lon, lat])
    setLongitude('')
    setLatitude('')
  }

  async function saveGeometry(nextGeometry: GeoJsonGeometry) {
    if (!selectedItem || !selectedLocation) return
    try {
      const next = updateLocationGeometry(
        selectedItem,
        selectedLocation.id,
        scope,
        nextGeometry,
        selectedItem.revision,
      )
      const saved = await onSave(next, selectedItem.revision)
      replaceResult(saved)
      setEditMode('select')
      setDraftPositions([])
      setNotice(
        translate(
          locale,
          scope === 'exact' ? 'exactGeometrySavedLocally' : 'publicGeometrySavedLocally',
        ),
      )
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : translate(locale, 'theGeometryCouldNotBeSaved'),
      )
    }
  }

  function finishGeometry() {
    if (editMode === 'route' && draftPositions.length >= 2) {
      void saveGeometry({ type: 'LineString', coordinates: draftPositions })
    }
    if (editMode === 'zone' && draftPositions.length >= 3) {
      void saveGeometry({
        type: 'Polygon',
        coordinates: [[...draftPositions, draftPositions[0]!]],
      })
    }
  }

  async function changePrivacy(privacy: LocationPrivacy) {
    if (!selectedItem || !selectedLocation) return
    const now = new Date().toISOString()
    const locations = selectedItem.locations.map((location) => {
      if (location.id !== selectedLocation.id) return location
      const updated: Location = { ...location, privacy, updatedAt: now }
      if (privacy === 'hidden') {
        delete updated.publicGeometry
      } else {
        const nextPublic = publicGeometryFor(updated)
        if (nextPublic) updated.publicGeometry = nextPublic
        else delete updated.publicGeometry
      }
      return updated
    })
    try {
      const next = updateItem(
        selectedItem,
        { locations },
        selectedItem.revision,
        new Date(),
        actorId,
      )
      const saved = await onSave(next, selectedItem.revision)
      replaceResult(saved)
      setNotice(
        privacy === 'hidden'
          ? translate(locale, 'publicLocationHiddenExactGeometryWas')
          : translate(locale, 'publicLocationPolicyUpdatedExactGeometry'),
      )
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : translate(locale, 'theLocationPolicyCouldNotBe'),
      )
    }
  }

  async function generalizeSelectedPoint() {
    if (!selectedItem || !selectedLocation || selectedLocation.geometry?.type !== 'Point') return
    const publicGeometry = publicGridCellForPoint(selectedLocation.geometry, 'area_only')
    const now = new Date().toISOString()
    const locations = selectedItem.locations.map((location) =>
      location.id === selectedLocation.id
        ? { ...location, publicGeometry, privacy: 'area_only' as const, updatedAt: now }
        : location,
    )
    try {
      const next = updateItem(
        selectedItem,
        { locations },
        selectedItem.revision,
        new Date(),
        actorId,
      )
      const saved = await onSave(next, selectedItem.revision)
      replaceResult(saved)
      setNotice(translate(locale, 'aBroadGridAreaWasCreated'))
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : translate(locale, 'thePublicAreaCouldNotBe'),
      )
    }
  }

  const localPlaceResults = useMemo(
    () => (placeQuery.trim() ? searchLocalArchivePlaces(archiveItems ?? items, placeQuery, 5) : []),
    [archiveItems, items, placeQuery],
  )

  const jumpResults = useMemo(() => {
    const seen = new Set(localPlaceResults.map((entry) => entry.id))
    return [...localPlaceResults, ...onlinePlaceResults.filter((entry) => !seen.has(entry.id))]
  }, [localPlaceResults, onlinePlaceResults])

  async function runMapOnlinePlaceSearch() {
    const trimmed = placeQuery.trim()
    if (!trimmed) return
    placeSearchAbortRef.current?.abort()
    const controller = new AbortController()
    placeSearchAbortRef.current = controller
    setSearchingPlaces(true)
    setError('')
    try {
      const results = await searchPlacesOnline({
        query: trimmed,
        language: locale,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      setOnlinePlaceResults(results)
      if (results.length === 0) {
        setNotice(translate(locale, 'noPlacesFoundForThatSearch'))
      }
    } catch (caught) {
      if (controller.signal.aborted) return
      setError(caught instanceof Error ? caught.message : translate(locale, 'placeSearchFailed'))
    } finally {
      if (placeSearchAbortRef.current === controller) {
        placeSearchAbortRef.current = null
        setSearchingPlaces(false)
      }
    }
  }

  function jumpToPlace(result: PlaceSearchResult) {
    setFocusTarget({
      center: [result.longitude, result.latitude],
      zoom: result.source === 'online' ? 12 : 13,
      token: Date.now(),
    })
    setPlaceJumpOpen(false)
    setPlaceQuery('')
    setOnlinePlaceResults([])
    setNotice(translate(locale, 'centeredMapOnLabel', { label: result.label }))
  }

  function replaceResult(saved: Item) {
    setItems((current) => current.map((item) => (item.id === saved.id ? saved : item)))
  }

  const output = useMemo(() => {
    const exportable = itemsToFeatureCollection(items, scope, { templates })
    const visible = new Set(collection.features.map((feature) => feature.id))
    return {
      ...exportable,
      features: exportable.features.filter((feature) => visible.has(feature.id)),
    }
  }, [items, scope, collection, templates])
  const hasExact =
    scope === 'exact' || output.features.some((feature) => feature.properties.privacy === 'exact')
  const exportNotice = translate(locale, hasExact ? 'mapExactNotice' : 'mapPublicNotice', {
    count: output.features.length,
  })
  function exportGeoJson() {
    if (loading || error || !output.features.length || (hasExact && !window.confirm(exportNotice)))
      return
    const blob = new Blob([`${JSON.stringify(output, null, 2)}\n`], {
      type: 'application/geo+json',
    })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `cesta-${hasExact ? 'private-exact' : 'published'}-viewport.geojson`
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    // Deferred so the browser has started the download before the URL dies.
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
    setNotice(
      translate(
        locale,
        scope === 'exact' ? 'exactGeometriesExported' : 'publicGeometriesExported',
        { count: output.features.length },
      ),
    )
  }

  const filterCount = [search.trim(), role !== 'all', geometry !== 'all'].filter(Boolean).length
  return (
    <section className="map-page-v2" data-tools-open={toolsOpen}>
      <header className="map-page-header">
        <div>
          <span className="eyebrow">{translate(locale, 'situatedArchive')}</span>
          <h1>{translate(locale, 'map')}</h1>
          <p>{translate(locale, 'browseSituatedRecordsWithoutCollapsingExact')}</p>
        </div>
        <div className="map-compact-controls">
          <small>{translate(locale, mapProvider.offline ? 'mapLocalBase' : 'mapOnlineBase')}</small>
          <button
            type="button"
            className="button button--quiet"
            aria-expanded={toolsOpen}
            aria-controls="map-actions map-search map-role map-geometry"
            onClick={() => {
              setPlaceJumpOpen(false)
              setToolsOpen(!toolsOpen)
            }}
          >
            {translate(locale, 'mapTools')}
            {filterCount > 0 && ` (${filterCount})`}
          </button>
        </div>
        <div className="map-header-actions" id="map-actions">
          <div className="map-place-jump" ref={placeJumpRef}>
            <button
              className="button button--quiet"
              type="button"
              aria-expanded={placeJumpOpen}
              onClick={() => setPlaceJumpOpen((open) => !open)}
            >
              <Compass aria-hidden="true" />
              {translate(locale, 'goToPlace')}
            </button>
            {placeJumpOpen && (
              <div
                className="map-place-jump__popover"
                role="dialog"
                aria-label={translate(locale, 'goToPlace')}
              >
                <div className="map-picker__search-row">
                  <label className="map-picker__search-input">
                    <Search aria-hidden="true" />
                    <span className="sr-only">{translate(locale, 'placeOrCoordinates')}</span>
                    <input
                      type="search"
                      value={placeQuery}
                      onChange={(event) => setPlaceQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && localPlaceResults[0]) {
                          event.preventDefault()
                          jumpToPlace(localPlaceResults[0])
                        }
                      }}
                      placeholder={translate(locale, 'placeSearchShortPlaceholder')}
                    />
                  </label>
                  <button
                    className="button button--quiet"
                    type="button"
                    disabled={!placeQuery.trim() || searchingPlaces}
                    onClick={() => void runMapOnlinePlaceSearch()}
                  >
                    <Globe2 aria-hidden="true" />
                    {searchingPlaces ? translate(locale, 'searching') : translate(locale, 'online')}
                  </button>
                </div>
                <small>
                  {translate(locale, 'placeSearchDestination', {
                    origin: new URL(getPlaceSearchEndpoint()).origin,
                  })}
                </small>
                {jumpResults.length > 0 && (
                  <ul className="map-picker__results">
                    {jumpResults.map((result) => (
                      <li key={result.id}>
                        <button type="button" onClick={() => jumpToPlace(result)}>
                          <MapPin aria-hidden="true" />
                          <span>
                            <strong>{result.label}</strong>
                            <small>{formatCoordinates(result.latitude, result.longitude)}</small>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
          <small id="map-export-scope">{exportNotice}</small>
          <button
            className="button button--quiet"
            type="button"
            onClick={exportGeoJson}
            disabled={loading || !!error || !output.features.length}
            aria-describedby="map-export-scope"
          >
            <Download aria-hidden="true" />
            {translate(locale, 'exportGeojson')}
          </button>
          <button
            className="button button--primary"
            type="button"
            disabled={!selectedLocation}
            onClick={() => beginEdit(geometryModeFor(selectedLocation))}
          >
            <Crosshair aria-hidden="true" />
            {translate(locale, 'editLocation')}
          </button>
        </div>
      </header>

      <div className="map-filterbar" role="group" aria-label={translate(locale, 'spatialFilters')}>
        <label className="map-search" id="map-search">
          <Search aria-hidden="true" />
          <span className="sr-only">{translate(locale, 'searchMappedRecords')}</span>
          <input
            value={search}
            type="search"
            placeholder={translate(locale, 'searchRecordsOrPlaces')}
            onChange={(event) => {
              if (!abandon()) return
              setSearch(event.target.value)
              resetEdit()
            }}
          />
        </label>
        <label id="map-role">
          <span className="sr-only">{translate(locale, 'locationRole')}</span>
          <select
            value={role}
            onChange={(event) => {
              if (!abandon()) return
              setRole(event.target.value as RoleFilter)
              resetEdit()
            }}
          >
            <option value="all">{translate(locale, 'allRoles')}</option>
            <option value="capture">{translate(locale, 'capture')}</option>
            <option value="listening">{translate(locale, 'listening')}</option>
            <option value="publication">{translate(locale, 'publication')}</option>
            <option value="activity_route">{translate(locale, 'activityRoute')}</option>
          </select>
        </label>
        <label id="map-geometry">
          <span className="sr-only">{translate(locale, 'geometryType')}</span>
          <select
            value={geometry}
            onChange={(event) => {
              if (!abandon()) return
              setGeometry(event.target.value as GeometryFilter)
              resetEdit()
            }}
          >
            <option value="all">{translate(locale, 'allGeometry')}</option>
            <option value="Point">{translate(locale, 'mapPickerPoint')}</option>
            <option value="Zone">{translate(locale, 'zone')}</option>
            <option value="Route">{translate(locale, 'mapPickerRoute')}</option>
          </select>
        </label>
        <div
          className="map-scope-control"
          role="group"
          aria-label={translate(locale, 'geometryVisibility')}
        >
          <button
            type="button"
            data-selected={scope === 'exact'}
            aria-pressed={scope === 'exact'}
            onClick={() => {
              if (!abandon()) return
              setScope('exact')
              resetEdit()
            }}
          >
            <LockKeyhole aria-hidden="true" />
            {translate(locale, 'internalExact')}
          </button>
          <button
            type="button"
            data-selected={scope === 'public'}
            aria-pressed={scope === 'public'}
            onClick={() => {
              if (!abandon()) return
              setScope('public')
              resetEdit()
            }}
          >
            <Eye aria-hidden="true" />
            {translate(locale, 'publicView')}
          </button>
        </div>
      </div>

      <div className="map-workspace">
        <button
          className="map-results-toggle button button--quiet"
          type="button"
          aria-expanded={resultsOpen}
          onClick={() => setResultsOpen(!resultsOpen)}
        >
          {translate(locale, 'recordsInViewport')} ({visibleItems.length})
        </button>
        <aside
          data-open={resultsOpen}
          className="map-result-rail"
          aria-label={translate(locale, 'recordsInViewport')}
        >
          <div className="map-result-heading">
            <span>{translate(locale, 'recordsInViewport')}</span>
            <strong>{visibleItems.length}</strong>
          </div>
          <div className="map-result-list">
            {visibleItems.map((item) => {
              const feature = firstFeatureByItem.get(item.id)!
              const selected = item.id === visibleSelection?.itemId
              return (
                <button
                  key={item.id}
                  type="button"
                  data-selected={selected}
                  onClick={() => selectFeature(item.id, feature.properties.locationId)}
                >
                  <span className="map-result-kicker">
                    {roleLabel(feature.properties.role, locale)} ·{' '}
                    {geometryLabel(feature.geometry.type, locale)}
                  </span>
                  <strong>{item.title}</strong>
                  <span>
                    {scope === 'public'
                      ? publicPlaceLabel(feature.properties, locale)
                      : feature.properties.label}
                  </span>
                  <span className="map-result-meta">
                    <StatusLabel status={item.status} locale={locale} />
                    <small>{item.updatedAt.slice(0, 10)}</small>
                  </span>
                </button>
              )
            })}
            {!loading && visibleItems.length === 0 && (
              <div className="map-empty-state">
                <MapPin aria-hidden="true" />
                <strong>{translate(locale, 'noMatchingGeometry')}</strong>
                <span>{translate(locale, 'moveTheMapOrChangeThe')}</span>
              </div>
            )}
          </div>
        </aside>

        <div className="map-stage">
          <div
            className="map-draw-toolbar"
            role="toolbar"
            aria-label={translate(locale, 'geometryEditingTools')}
          >
            <button
              type="button"
              aria-label={translate(locale, 'selectGeometry')}
              data-selected={editMode === 'select'}
              onClick={() => {
                if (abandon()) resetEdit()
              }}
            >
              <MousePointer2 aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={translate(locale, 'drawPoint')}
              data-selected={editMode === 'point'}
              onClick={() => beginEdit('point')}
            >
              <MapPin aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={translate(locale, 'drawZone')}
              data-selected={editMode === 'zone'}
              onClick={() => beginEdit('zone')}
            >
              <Pentagon aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={translate(locale, 'drawRoute')}
              data-selected={editMode === 'route'}
              onClick={() => beginEdit('route')}
            >
              <Route aria-hidden="true" />
            </button>
            {editMode !== 'select' && (
              <button
                className="map-cancel-draw"
                type="button"
                aria-label={translate(locale, 'cancelGeometryEdit')}
                onClick={() => {
                  if (abandon()) resetEdit()
                }}
              >
                <X aria-hidden="true" />
              </button>
            )}
          </div>
          {(editMode === 'route' || editMode === 'zone') && (
            <button
              className="map-finish-draw"
              type="button"
              disabled={draftPositions.length < (editMode === 'route' ? 2 : 3)}
              onClick={finishGeometry}
            >
              {translate(locale, editMode === 'route' ? 'finishRoute' : 'finishZone')}
            </button>
          )}
          {editMode !== 'select' && (
            <div className="map-coordinate-entry">
              <strong>{translate(locale, 'addCoordinatesByKeyboard')}</strong>
              <div>
                <label>
                  {translate(locale, 'longitude')}
                  <input
                    type="number"
                    min={-180}
                    max={180}
                    step="any"
                    inputMode="decimal"
                    value={longitude}
                    onChange={(event) => setLongitude(event.target.value)}
                  />
                </label>
                <label>
                  {translate(locale, 'latitude')}
                  <input
                    type="number"
                    min={-90}
                    max={90}
                    step="any"
                    inputMode="decimal"
                    value={latitude}
                    onChange={(event) => setLatitude(event.target.value)}
                  />
                </label>
              </div>
              <button className="button button--quiet" type="button" onClick={addCoordinatePoint}>
                {translate(locale, 'addPoint')}
              </button>
            </div>
          )}
          <Suspense
            fallback={
              <div className="map-loading">{translate(locale, 'loadingLocalGeometry')}</div>
            }
          >
            <LazyMapCanvas
              collection={collection}
              selectedFeatureId={selectedFeatureId}
              editMode={editMode}
              draftPositions={draftPositions}
              provider={mapProvider}
              locale={locale}
              focusTarget={focusTarget}
              onBoundsChange={changeBounds}
              onSelect={selectFeature}
              onMapClick={handleMapClick}
            />
          </Suspense>
          <div className="map-legend" aria-label={translate(locale, 'mapLegend')}>
            <span>
              <i className="legend-point" /> {translate(locale, 'exactPoint')}
            </span>
            <span>
              <i className="legend-area" /> {translate(locale, 'publicArea')}
            </span>
            <span>
              <i className="legend-route" /> {translate(locale, 'mapPickerRoute')}
            </span>
          </div>
        </div>

        <LocationInspector
          item={selectedItem}
          location={selectedLocation}
          scope={scope}
          locale={locale}
          onOpen={onOpen}
          onPrivacy={changePrivacy}
          onGeneralize={generalizeSelectedPoint}
        />
      </div>

      <footer className="map-statusbar">
        <span>
          {loading
            ? translate(locale, 'queryingSpatialIndex')
            : translate(locale, 'visibleItemCountRecordsInViewport', {
                visibleItemCount: visibleItems.length,
              })}
          {' · '}
          {translate(locale, 'sizeGeometryTypes', {
            size: new Set(collection.features.map((feature) => feature.geometry.type)).size,
          })}
        </span>
        <span>
          <ShieldCheck aria-hidden="true" />
          {scope === 'exact'
            ? translate(locale, 'internalGeometrySavedLocally')
            : translate(locale, 'publicGeometryOnly')}
        </span>
      </footer>
      {(notice || error) && (
        <div
          className={`map-notice${error ? ' map-notice--error' : ''}`}
          role={error ? 'alert' : 'status'}
        >
          {error || notice}
          <button
            type="button"
            aria-label={translate(locale, 'dismissMapNotice')}
            onClick={() => {
              setError('')
              setNotice('')
            }}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      )}
    </section>
  )
}

interface LocationInspectorProps {
  item?: Item
  location?: Location
  scope: SpatialGeometryScope
  locale: Locale
  onOpen: (id: StableId) => void
  onPrivacy: (privacy: LocationPrivacy) => void
  onGeneralize: () => void
}

function LocationInspector({
  item,
  location,
  scope,
  locale,
  onOpen,
  onPrivacy,
  onGeneralize,
}: LocationInspectorProps) {
  if (!item || !location) {
    return (
      <aside className="location-inspector">
        <div className="location-inspector-empty">
          <MapPin aria-hidden="true" />
          <strong>{translate(locale, 'selectALocation')}</strong>
          <span>{translate(locale, 'itsExactAndPublicAssertionsRemain')}</span>
        </div>
      </aside>
    )
  }
  const effectivePublicGeometry = publicGeometryFor(location, item.rights.publicLocationPolicy)
  const publicLocation = publicLocationFor(location, item.rights.publicLocationPolicy)
  return (
    <aside className="location-inspector" aria-label={translate(locale, 'selectedLocation')}>
      <header>
        <span className="eyebrow">{translate(locale, 'selectedLocation')}</span>
        <h2>{item.title}</h2>
        <p>
          {roleLabel(location.role, locale)} ·{' '}
          {scope === 'public'
            ? publicLocation
              ? publicPlaceLabel(publicLocation, locale)
              : translate(locale, 'hiddenLocation')
            : location.label}
        </p>
      </header>
      <dl className="location-facts">
        <div>
          <dt>{translate(locale, 'role')}</dt>
          <dd>{roleLabel(location.role, locale)}</dd>
        </div>
        <div>
          <dt>{translate(locale, 'source')}</dt>
          <dd>{scope === 'exact' ? location.source : translate(locale, 'withheldInPublicView')}</dd>
        </div>
        <div>
          <dt>{translate(locale, 'precision')}</dt>
          <dd>
            {scope === 'exact' && location.accuracyM
              ? `±${location.accuracyM} m`
              : translate(locale, 'unspecified')}
          </dd>
        </div>
        <div>
          <dt>{translate(locale, 'viewing')}</dt>
          <dd>
            {scope === 'exact'
              ? translate(locale, 'internalExact')
              : translate(locale, 'publicGeometry')}
          </dd>
        </div>
      </dl>
      <section className="geometry-card geometry-card--exact">
        <div>
          <LockKeyhole aria-hidden="true" />
          <span>{translate(locale, 'exactGeometry')}</span>
        </div>
        <strong>
          {scope === 'exact'
            ? geometrySummary(location.geometry, locale)
            : translate(locale, 'protectedInPublicView')}
        </strong>
        <small>
          {scope === 'exact'
            ? translate(locale, 'restrictedToThisLocalArchive')
            : translate(locale, 'exactCoordinatesAreNotRenderedIn')}
        </small>
      </section>
      <section className="geometry-card geometry-card--public">
        <div>
          {!effectivePublicGeometry ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          <span>{translate(locale, 'publicGeometry')}</span>
        </div>
        <strong>
          {!effectivePublicGeometry
            ? translate(locale, 'hidden')
            : geometrySummary(effectivePublicGeometry, locale)}
        </strong>
        <label>
          <span>{translate(locale, 'publicLocationPolicy')}</span>
          <select
            value={location.privacy}
            onChange={(event) => void onPrivacy(event.target.value as LocationPrivacy)}
          >
            <option value="exact">{translate(locale, 'exact')}</option>
            <option value="blurred">{translate(locale, 'blurred')}</option>
            <option value="area_only">{translate(locale, 'areaOnly')}</option>
            <option value="hidden">{translate(locale, 'hidden')}</option>
          </select>
        </label>
        {location.geometry?.type === 'Point' && (
          <button type="button" onClick={() => void onGeneralize()}>
            {translate(locale, 'generalizeAsBroadGridArea')}
          </button>
        )}
      </section>
      <p className="location-privacy-warning">
        <ShieldCheck aria-hidden="true" />
        {translate(locale, 'changingPublicGeometryNeverChangesThe')}
      </p>
      <button
        className="button button--primary location-open-item"
        type="button"
        onClick={() => onOpen(item.id)}
      >
        {translate(locale, 'mapOpenItem')}
      </button>
    </aside>
  )
}

function geometryTypesFor(filter: GeometryFilter): SpatialGeometryType[] | undefined {
  if (filter === 'Point') return ['Point']
  if (filter === 'Zone') return ['Polygon', 'MultiPolygon']
  if (filter === 'Route') return ['LineString']
  return undefined
}

function geometryModeFor(location?: Location): Exclude<MapEditMode, 'select'> {
  const geometry = location?.geometry
  if (geometry?.type === 'LineString') return 'route'
  if (geometry?.type === 'Polygon' || geometry?.type === 'MultiPolygon') return 'zone'
  return 'point'
}

const ROLE_LABEL_KEYS: Record<LocationRole, MessageKey> = {
  capture: 'locationRoleCapture',
  listening: 'locationRoleListening',
  publication: 'locationRolePublication',
  activity_route: 'locationRoleActivityRoute',
  representative: 'locationRoleRepresentative',
  source_described: 'locationRoleSourceDescribed',
  other: 'locationRoleOther',
}

function roleLabel(role: LocationRole, locale: Locale) {
  return translate(locale, ROLE_LABEL_KEYS[role])
}

function geometryLabel(type: SpatialGeometryType, locale: Locale) {
  if (type === 'LineString') return translate(locale, 'mapPickerRoute')
  if (type === 'Polygon' || type === 'MultiPolygon') return translate(locale, 'zone')
  return translate(locale, 'mapPickerPoint')
}

function geometrySummary(geometry: GeoJsonGeometry | undefined, locale: Locale) {
  if (!geometry) return translate(locale, 'notSet')
  if (geometry.type === 'Point') {
    return `${geometry.coordinates[1].toFixed(5)}, ${geometry.coordinates[0].toFixed(5)}`
  }
  if (geometry.type === 'LineString')
    return translate(locale, 'coordinateCountPointRoute', {
      coordinateCount: geometry.coordinates.length,
    })
  const rings = geometry.type === 'Polygon' ? geometry.coordinates : geometry.coordinates.flat()
  const count = rings.reduce((sum, ring) => sum + ring.length, 0)
  return translate(locale, 'countPointArea', { count })
}
