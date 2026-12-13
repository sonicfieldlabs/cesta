import { publicPlaceLabel } from './placeLabel.js'
import { MapPin, ShieldCheck } from 'lucide-react'
import { lazy, Suspense, useCallback, useMemo, useState } from 'react'
import type { Locale, StableId } from '@cesta/domain'
import type { PublicItemProjection } from '@cesta/export'
import type { CestaGeoJsonFeatureCollection } from '@cesta/geospatial'
import type { MapFocusTarget } from '../features/map/MapCanvas.js'
import { representativePointForGeometry } from '../features/map/placeSearch.js'
import type { MapProviderConfig } from '../types.js'
import { translate } from '@cesta/i18n'

const LazyMapCanvas = lazy(() =>
  import('../features/map/MapCanvas.js').then((module) => ({ default: module.MapCanvas })),
)

const DEFAULT_PUBLIC_PROVIDER: MapProviderConfig = {
  style: 'https://tiles.openfreemap.org/styles/liberty',
  attribution: 'OpenFreeMap · OpenStreetMap contributors',
  initialCenter: [-75.66, 6.08],
  initialZoom: 7.5,
  minZoom: 3,
  maxZoom: 16,
}

const EMPTY_POSITIONS: [number, number][] = []
const NOOP_MAP_CLICK = () => undefined

export interface PublicProjectMapProps {
  items: PublicItemProjection[]
  selectedItemId?: StableId
  provider?: MapProviderConfig
  onSelect?: (itemId: StableId) => void
  locale?: Locale
}

export function PublicProjectMap({
  items,
  selectedItemId,
  provider = DEFAULT_PUBLIC_PROVIDER,
  onSelect,
  locale = 'en',
}: PublicProjectMapProps) {
  // Only the first bounds report matters (the sr-only readiness note);
  // tracking every move re-rendered the embed per pan/zoom frame.
  const [ready, setReady] = useState(false)
  const collection = useMemo<CestaGeoJsonFeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: items.flatMap((item) =>
        item.locations.map((location) => ({
          type: 'Feature' as const,
          id: `${item.id}:${location.id}:public`,
          geometry: structuredClone(location.publicGeometry),
          properties: {
            itemId: item.id,
            locationId: location.id,
            title: item.title,
            label: publicPlaceLabel(location, locale),
            role: location.role,
            privacy: location.privacy,
            source: 'import' as const,
            scope: 'public' as const,
          },
        })),
      ),
    }),
    [items, locale],
  )

  const selectedItem = useMemo(
    () => items.find((item) => item.id === selectedItemId),
    [items, selectedItemId],
  )
  const selectedLocation = selectedItem?.locations[0]

  const selectedFeatureId = collection.features.find(
    (feature) => feature.properties.itemId === selectedItemId,
  )?.id

  const handleBoundsChange = useCallback(() => setReady(true), [])
  const handleSelect = useCallback(
    (itemId: string) => onSelect?.(itemId as StableId),
    [onSelect],
  )

  const focusTarget = useMemo<MapFocusTarget | undefined>(() => {
    if (!selectedLocation) return undefined
    const center = representativePointForGeometry(selectedLocation.publicGeometry)
    if (!center) return undefined
    const zoom = selectedLocation.privacy === 'exact' ? 12 : 10
    const token =
      Array.from(selectedLocation.id).reduce((acc, ch) => acc + ch.charCodeAt(0), 0) +
      Math.round((center[0] + center[1]) * 1000)
    return { center, zoom, token }
  }, [selectedLocation])

  if (collection.features.length === 0) {
    return (
      <div className="public-map public-map--empty">
        {translate(locale, 'noPublicationGeometryIsAvailable')}
      </div>
    )
  }

  return (
    <div className="public-map" aria-label={translate(locale, 'publishedLocations')}>
      <Suspense
        fallback={<div className="map-loading">{translate(locale, 'openingPublicationMap')}</div>}
      >
        <LazyMapCanvas
          collection={collection}
          selectedFeatureId={selectedFeatureId}
          editMode="select"
          draftPositions={EMPTY_POSITIONS}
          provider={provider}
          locale={locale}
          focusTarget={focusTarget}
          onBoundsChange={handleBoundsChange}
          onSelect={handleSelect}
          onMapClick={NOOP_MAP_CLICK}
        />
      </Suspense>
      {selectedItem && selectedLocation && (
        <div className="public-map__overlay" aria-live="polite">
          <strong>{selectedItem.title}</strong>
          <small>
            <MapPin aria-hidden="true" />
            {publicPlaceLabel(selectedLocation, locale)}
          </small>
          <small>
            <ShieldCheck aria-hidden="true" />
            {selectedLocation.privacy === 'exact'
              ? translate(locale, 'exactPublishedPoint')
              : translate(locale, 'generalizedPublicArea')}
          </small>
        </div>
      )}
      {ready && <span className="sr-only">{translate(locale, 'publicMapIsReady')}</span>}
    </div>
  )
}
