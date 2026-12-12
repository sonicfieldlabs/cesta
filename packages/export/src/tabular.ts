import {
  isPubliclyEligible,
  normalizeLicense,
  type GeoJsonGeometry,
  type Item,
} from '@cesta/domain'
import { publicLocationFor } from '@cesta/geospatial'
import { csvCell } from './csv.js'

export type LocationExportScope = 'exact' | 'public'

export interface ItemLocationFeatureCollection {
  type: 'FeatureCollection'
  features: Array<{
    type: 'Feature'
    id: string
    geometry: GeoJsonGeometry
    properties: Record<string, unknown>
  }>
}

function captureDate(item: Item): string | undefined {
  const started = item.captureEvents.find((event) => event.startedAt)?.startedAt
  return started?.utc ?? started?.local ?? started?.raw
}

export function projectItemsCsv(items: Item[]): string {
  const header = [
    'id',
    'workspace_id',
    'project_id',
    'activity_id',
    'title',
    'summary',
    'status',
    'visibility',
    'kind',
    'language',
    'tags',
    'capture_date',
    'capture_place',
    'municipality',
    'license',
    'consent_status',
    'rights_holder',
    'published_at',
    'updated_at',
    'asset_sha256',
  ]
  const rows = [...items]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((item) => {
      const captureLocation = item.locations.find((location) => location.role === 'capture')
      return [
        item.id,
        item.workspaceId,
        item.projectId,
        item.activityId,
        item.title,
        item.summary,
        item.status,
        item.visibility,
        item.derivedKind,
        item.language,
        item.tags.join('|'),
        captureDate(item),
        captureLocation?.label,
        captureLocation?.municipality,
        normalizeLicense(item.rights.license),
        item.rights.consentStatus,
        item.rights.rightsHolder,
        item.publishedAt,
        item.updatedAt,
        item.audioAssets.map((asset) => asset.sha256).join('|'),
      ]
        .map(csvCell)
        .join(',')
    })
  return `${[header.join(','), ...rows].join('\r\n')}\r\n`
}

export function projectLocationsGeoJson(
  items: Item[],
  scope: LocationExportScope = 'exact',
): ItemLocationFeatureCollection {
  const features = items
    .filter((item) => scope === 'exact' || isPubliclyEligible(item))
    .sort((left, right) => left.id.localeCompare(right.id))
    .flatMap((item) =>
      item.locations.flatMap((location) => {
        const publicLocation =
          scope === 'public'
            ? publicLocationFor(location, item.rights.publicLocationPolicy)
            : undefined
        const geometry = scope === 'public' ? publicLocation?.geometry : location.geometry
        if (!geometry) return []
        return [
          {
            type: 'Feature' as const,
            id: location.id,
            geometry: structuredClone(geometry),
            properties: {
              item_id: item.id,
              project_id: item.projectId,
              role: location.role,
              label: publicLocation?.label ?? location.label,
              privacy: publicLocation?.privacy ?? location.privacy,
              ...(scope === 'exact' ? { source: location.source } : {}),
              ...(scope === 'exact' && location.accuracyM !== undefined
                ? { accuracy_m: location.accuracyM }
                : {}),
              ...(scope === 'exact' && location.altitudeM !== undefined
                ? { altitude_m: location.altitudeM }
                : {}),
              ...((scope === 'exact' ? location.municipality : publicLocation?.municipality)
                ? {
                    municipality:
                      scope === 'exact' ? location.municipality : publicLocation?.municipality,
                  }
                : {}),
              ...((
                scope === 'exact' ? location.administrativeArea : publicLocation?.administrativeArea
              )
                ? {
                    administrative_area:
                      scope === 'exact'
                        ? location.administrativeArea
                        : publicLocation?.administrativeArea,
                  }
                : {}),
              ...((scope === 'exact' ? location.countryCode : publicLocation?.countryCode)
                ? {
                    country_code:
                      scope === 'exact' ? location.countryCode : publicLocation?.countryCode,
                  }
                : {}),
            },
          },
        ]
      }),
    )
  return { type: 'FeatureCollection', features }
}
