import 'maplibre-gl/dist/maplibre-gl.css'
import {
  Map as MapLibreMap,
  NavigationControl,
  AttributionControl,
  setWorkerUrl,
  type GeoJSONSource,
} from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'

setWorkerUrl(workerUrl)
import { useEffect, useRef, useState } from 'react'
import type { Locale, SpatialBounds } from '@cesta/domain'
import type { CestaGeoJsonFeatureCollection } from '@cesta/geospatial'
import type { MapProviderConfig } from '../../types.js'
import { translate } from '@cesta/i18n'

export type MapEditMode = 'select' | 'point' | 'zone' | 'route'

export interface MapFocusTarget {
  center: [number, number]
  zoom?: number
  token: number
}

interface MapCanvasProps {
  collection: CestaGeoJsonFeatureCollection
  selectedFeatureId?: string
  editMode: MapEditMode
  draftPositions: [number, number][]
  provider: MapProviderConfig
  locale?: Locale
  focusTarget?: MapFocusTarget
  onBoundsChange: (bounds: SpatialBounds) => void
  onSelect: (itemId: string, locationId: string) => void
  onMapClick: (position: [number, number]) => void
}

const POINT_SOURCE = 'cesta-points'
const GEOMETRY_SOURCE = 'cesta-geometries'
const DRAFT_SOURCE = 'cesta-draft'

export function MapCanvas({
  collection,
  selectedFeatureId,
  editMode,
  draftPositions,
  provider,
  locale = 'en',
  focusTarget,
  onBoundsChange,
  onSelect,
  onMapClick,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | undefined>(undefined)
  const collectionRef = useRef(collection)
  const selectedFeatureIdRef = useRef(selectedFeatureId)
  const editModeRef = useRef(editMode)
  const onBoundsChangeRef = useRef(onBoundsChange)
  const onSelectRef = useRef(onSelect)
  const onMapClickRef = useRef(onMapClick)
  const [mapError, setMapError] = useState('')

  useEffect(() => {
    collectionRef.current = collection
    selectedFeatureIdRef.current = selectedFeatureId
    editModeRef.current = editMode
    onBoundsChangeRef.current = onBoundsChange
    onSelectRef.current = onSelect
    onMapClickRef.current = onMapClick
  }, [collection, selectedFeatureId, editMode, onBoundsChange, onSelect, onMapClick])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const map = new MapLibreMap({
      container,
      style: provider.style as never,
      center: provider.initialCenter ?? [-75.66, 6.08],
      zoom: provider.initialZoom ?? 8.5,
      minZoom: provider.minZoom ?? 3,
      maxZoom: provider.maxZoom ?? 18,
      ...(provider.maxBounds ? { maxBounds: provider.maxBounds } : {}),
      attributionControl: false,
    })
    mapRef.current = map
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    map.addControl(
      new AttributionControl({
        compact: true,
        ...(provider.attribution ? { customAttribution: provider.attribution } : {}),
      }),
      'bottom-right',
    )

    const reportBounds = () => {
      const bounds = map.getBounds()
      onBoundsChangeRef.current({
        west: bounds.getWest(),
        south: bounds.getSouth(),
        east: bounds.getEast(),
        north: bounds.getNorth(),
      })
    }

    map.on('load', () => {
      addArchiveLayers(map, collectionRef.current, selectedFeatureIdRef.current)
      addDraftLayers(map)
      reportBounds()
    })
    map.on('moveend', reportBounds)
    map.on('error', (event) => {
      const message = event.error?.message ?? 'The configured map style could not be loaded.'
      if (!message.includes('AbortError')) setMapError(message)
    })
    // Clear the basemap error only when the style or a non-archive basemap source loads;
    // local `cesta-*` GeoJSON updates must not hide an unreachable tile provider.
    map.on('data', (event) => {
      const sourceId = 'sourceId' in event ? String(event.sourceId ?? '') : ''
      if (event.dataType === 'style') {
        setMapError('')
      } else if (
        event.dataType === 'source' &&
        'isSourceLoaded' in event &&
        event.isSourceLoaded &&
        !sourceId.startsWith('cesta-')
      ) {
        setMapError('')
      }
    })
    map.on('click', (event) => {
      if (editModeRef.current !== 'select') {
        const { lng, lat } = event.lngLat.wrap()
        onMapClickRef.current([lng, lat])
        return
      }
      const selectableLayers = [
        'cesta-points-unclustered',
        'cesta-routes',
        'cesta-polygons',
      ].filter((layer) => Boolean(map.getLayer(layer)))
      const feature = map.queryRenderedFeatures(event.point, { layers: selectableLayers })[0]
      const itemId = feature?.properties?.['itemId'] as string | undefined
      const locationId = feature?.properties?.['locationId'] as string | undefined
      if (itemId && locationId) onSelectRef.current(itemId, locationId)
    })
    map.on('click', 'cesta-clusters', (event) => {
      if (editModeRef.current !== 'select') return
      const feature = map.queryRenderedFeatures(event.point, { layers: ['cesta-clusters'] })[0]
      const clusterId = Number(feature?.properties?.['cluster_id'])
      const coordinates =
        feature?.geometry.type === 'Point' ? feature.geometry.coordinates : undefined
      const source = map.getSource(POINT_SOURCE) as GeoJSONSource | undefined
      if (!source || !coordinates || !Number.isFinite(clusterId)) return
      void source.getClusterExpansionZoom(clusterId).then((zoom) => {
        map.easeTo({ center: coordinates as [number, number], zoom })
      })
    })

    const syncPaint = () => {
      if (!map.isStyleLoaded()) return
      syncThemePaint(map)
    }
    const observer =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(syncPaint) : undefined
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    const mediaQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : undefined
    mediaQuery?.addEventListener?.('change', syncPaint)

    return () => {
      observer?.disconnect()
      mediaQuery?.removeEventListener?.('change', syncPaint)
      map.remove()
      mapRef.current = undefined
    }
  }, [provider])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (map.isStyleLoaded()) {
      updateArchiveSources(map, collection, selectedFeatureId)
      return
    }
    // The style may still be loading (or transiently report unloaded); the
    // refs always hold the latest data, so re-apply once the map settles
    // instead of silently dropping this update.
    const apply = () =>
      updateArchiveSources(map, collectionRef.current, selectedFeatureIdRef.current)
    map.once('idle', apply)
    return () => {
      map.off('idle', apply)
    }
  }, [collection, selectedFeatureId])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const apply = () => {
      const source = map.getSource(DRAFT_SOURCE) as GeoJSONSource | undefined
      source?.setData(draftCollection(editMode, draftPositions) as never)
    }
    if (map.isStyleLoaded()) {
      apply()
      return
    }
    map.once('idle', apply)
    return () => {
      map.off('idle', apply)
    }
  }, [draftPositions, editMode])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !focusTarget) return
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const targetZoom = focusTarget.zoom ?? Math.max(map.getZoom(), 11)
    if (prefersReducedMotion) {
      map.jumpTo({ center: focusTarget.center, zoom: targetZoom })
    } else {
      map.flyTo({ center: focusTarget.center, zoom: targetZoom, duration: 650 })
    }
  }, [focusTarget])

  return (
    <div className="map-canvas-frame" data-editing={editMode !== 'select'}>
      <div
        ref={containerRef}
        className="maplibre-canvas"
        role="application"
        aria-label={translate(locale, 'interactiveCestaSpatialMap')}
      />
      {mapError && (
        <div className="map-provider-error" role="status">
          <strong>{translate(locale, 'baseMapUnavailable')}</strong>
          <span>{translate(locale, 'cestaGeometryRemainsLocalCheckThe')}</span>
          <button type="button" onClick={() => setMapError('')}>
            {translate(locale, 'dismiss')}
          </button>
        </div>
      )}
      {editMode !== 'select' && (
        <div className="map-edit-hint" role="status">
          {editHint(editMode, draftPositions.length, locale)}
        </div>
      )}
    </div>
  )
}

function featureData(
  collection: CestaGeoJsonFeatureCollection,
  selectedFeatureId?: string,
  type?: 'points' | 'geometries',
) {
  return {
    type: 'FeatureCollection' as const,
    features: collection.features
      .filter((feature) =>
        type === 'points' ? feature.geometry.type === 'Point' : feature.geometry.type !== 'Point',
      )
      .map((feature) => ({
        ...feature,
        properties: { ...feature.properties, selected: feature.id === selectedFeatureId },
      })),
  }
}

/* The map paints outside the stylesheet, so resolve the oída tokens from the
   document at layer-build time; this keeps the WebGL layers in step with the
   active light or dark theme instead of hardcoding one palette. */
function token(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function mapInk(): string {
  return token('--ink', '#1d1d1b')
}

function mapSoft(): string {
  return token('--soft', '#b7b7b0')
}

function mapWarn(): string {
  return token('--warn', '#a9762f')
}

function mapSurface(): string {
  return token('--bg', '#f6f6f4')
}

function addArchiveLayers(
  map: MapLibreMap,
  collection: CestaGeoJsonFeatureCollection,
  selectedFeatureId?: string,
) {
  map.addSource(POINT_SOURCE, {
    type: 'geojson',
    data: featureData(collection, selectedFeatureId, 'points') as never,
    cluster: true,
    clusterMaxZoom: 13,
    clusterRadius: 42,
  })
  map.addSource(GEOMETRY_SOURCE, {
    type: 'geojson',
    data: featureData(collection, selectedFeatureId, 'geometries') as never,
  })
  map.addLayer({
    id: 'cesta-polygons',
    type: 'fill',
    source: GEOMETRY_SOURCE,
    filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
    paint: {
      'fill-color': ['case', ['get', 'selected'], mapInk(), mapSoft()],
      'fill-opacity': ['case', ['get', 'selected'], 0.28, 0.2],
    },
  })
  map.addLayer({
    id: 'cesta-polygon-outlines',
    type: 'line',
    source: GEOMETRY_SOURCE,
    filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
    paint: {
      'line-color': mapInk(),
      'line-width': ['case', ['get', 'selected'], 2.5, 1.4],
      'line-dasharray': [3, 2],
    },
  })
  map.addLayer({
    id: 'cesta-routes',
    type: 'line',
    source: GEOMETRY_SOURCE,
    filter: ['==', ['geometry-type'], 'LineString'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': mapWarn(),
      'line-width': ['case', ['get', 'selected'], 5, 3],
      'line-opacity': 0.88,
    },
  })
  map.addLayer({
    id: 'cesta-clusters',
    type: 'circle',
    source: POINT_SOURCE,
    filter: ['has', 'point_count'],
    paint: {
      'circle-color': mapInk(),
      'circle-radius': ['step', ['get', 'point_count'], 17, 10, 21, 30, 26],
      'circle-stroke-color': mapSurface(),
      'circle-stroke-width': 2,
    },
  })
  map.addLayer({
    id: 'cesta-cluster-count',
    type: 'symbol',
    source: POINT_SOURCE,
    filter: ['has', 'point_count'],
    layout: {
      'text-field': ['get', 'point_count_abbreviated'],
      'text-size': 11,
      'text-font': ['Noto Sans Regular'],
    },
    paint: { 'text-color': mapSurface() },
  })
  map.addLayer({
    id: 'cesta-points-unclustered',
    type: 'circle',
    source: POINT_SOURCE,
    filter: ['!', ['has', 'point_count']],
    paint: {
      'circle-color': ['case', ['get', 'selected'], mapInk(), mapSurface()],
      'circle-radius': ['case', ['get', 'selected'], 9, 7],
      'circle-stroke-color': mapInk(),
      'circle-stroke-width': 2,
    },
  })
}

function addDraftLayers(map: MapLibreMap) {
  map.addSource(DRAFT_SOURCE, {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  })
  map.addLayer({
    id: 'cesta-draft-fill',
    type: 'fill',
    source: DRAFT_SOURCE,
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': mapWarn(), 'fill-opacity': 0.2 },
  })
  map.addLayer({
    id: 'cesta-draft-line',
    type: 'line',
    source: DRAFT_SOURCE,
    filter: ['in', ['geometry-type'], ['literal', ['LineString', 'Polygon']]],
    paint: { 'line-color': mapWarn(), 'line-width': 3, 'line-dasharray': [2, 1] },
  })
  map.addLayer({
    id: 'cesta-draft-points',
    type: 'circle',
    source: DRAFT_SOURCE,
    filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-color': mapWarn(),
      'circle-radius': 5,
      'circle-stroke-color': mapSurface(),
      'circle-stroke-width': 2,
    },
  })
}

function syncThemePaint(map: MapLibreMap) {
  const ink = mapInk()
  const soft = mapSoft()
  const warn = mapWarn()
  const surface = mapSurface()
  if (map.getLayer('cesta-polygons')) {
    map.setPaintProperty('cesta-polygons', 'fill-color', ['case', ['get', 'selected'], ink, soft])
  }
  if (map.getLayer('cesta-polygon-outlines')) {
    map.setPaintProperty('cesta-polygon-outlines', 'line-color', ink)
  }
  if (map.getLayer('cesta-routes')) {
    map.setPaintProperty('cesta-routes', 'line-color', warn)
  }
  if (map.getLayer('cesta-clusters')) {
    map.setPaintProperty('cesta-clusters', 'circle-color', ink)
    map.setPaintProperty('cesta-clusters', 'circle-stroke-color', surface)
  }
  if (map.getLayer('cesta-cluster-count')) {
    map.setPaintProperty('cesta-cluster-count', 'text-color', surface)
  }
  if (map.getLayer('cesta-points-unclustered')) {
    map.setPaintProperty('cesta-points-unclustered', 'circle-color', [
      'case',
      ['get', 'selected'],
      ink,
      surface,
    ])
    map.setPaintProperty('cesta-points-unclustered', 'circle-stroke-color', ink)
  }
  if (map.getLayer('cesta-draft-fill')) {
    map.setPaintProperty('cesta-draft-fill', 'fill-color', warn)
  }
  if (map.getLayer('cesta-draft-line')) {
    map.setPaintProperty('cesta-draft-line', 'line-color', warn)
  }
  if (map.getLayer('cesta-draft-points')) {
    map.setPaintProperty('cesta-draft-points', 'circle-color', warn)
    map.setPaintProperty('cesta-draft-points', 'circle-stroke-color', surface)
  }
}

function updateArchiveSources(
  map: MapLibreMap,
  collection: CestaGeoJsonFeatureCollection,
  selectedFeatureId?: string,
) {
  ;(map.getSource(POINT_SOURCE) as GeoJSONSource | undefined)?.setData(
    featureData(collection, selectedFeatureId, 'points') as never,
  )
  ;(map.getSource(GEOMETRY_SOURCE) as GeoJSONSource | undefined)?.setData(
    featureData(collection, selectedFeatureId, 'geometries') as never,
  )
}

function draftCollection(mode: MapEditMode, positions: [number, number][]) {
  if (positions.length === 0) return { type: 'FeatureCollection', features: [] }
  const points = positions.map((coordinates, index) => ({
    type: 'Feature' as const,
    id: `draft-point-${index}`,
    properties: {},
    geometry: { type: 'Point' as const, coordinates },
  }))
  const path =
    mode === 'zone' && positions.length >= 3
      ? {
          type: 'Feature' as const,
          id: 'draft-path',
          properties: {},
          geometry: {
            type: 'Polygon' as const,
            coordinates: [[...positions, positions[0]!]],
          },
        }
      : positions.length >= 2
        ? {
            type: 'Feature' as const,
            id: 'draft-path',
            properties: {},
            geometry: { type: 'LineString' as const, coordinates: positions },
          }
        : undefined
  return { type: 'FeatureCollection' as const, features: [...points, ...(path ? [path] : [])] }
}

function editHint(mode: Exclude<MapEditMode, 'select'>, count: number, locale: Locale) {
  if (mode === 'point') return translate(locale, 'clickOnceToPlaceThePoint')
  const key =
    mode === 'zone'
      ? count === 1
        ? 'zoneVertexPlaced'
        : 'zoneVerticesPlaced'
      : count === 1
        ? 'routeVertexPlaced'
        : 'routeVerticesPlaced'
  return translate(locale, key, { count })
}
