import {
  CESTA_SCHEMA_VERSION,
  isListeningRecordHead,
  transferSummary,
  isLicenseId,
  LICENSE_LABELS,
  licenseLabel,
  normalizeLicense,
  type AudioAsset,
  type GeoJsonGeometry,
  type Item,
  type Locale,
  type LocationPrivacy,
  type LocationRole,
  type MediaAttachmentKind,
  type Project,
  type RightsRecord,
  type StableId,
} from '@cesta/domain'
import { publicLocationFor } from '@cesta/geospatial'
import { canonicalJson, createZip, decodeUtf8, readZip, sha256, utf8 } from './canonical.js'
import { csvCell } from './csv.js'

export const PUBLIC_ASSET_ROLES = ['web_preview', 'excerpt'] as const
export type PublicAssetRole = (typeof PUBLIC_ASSET_ROLES)[number]
const PUBLIC_ASSET_ROLE_SET = new Set<AudioAsset['role']>(PUBLIC_ASSET_ROLES)

export interface PublicAssetProjection {
  id: StableId
  role: PublicAssetRole
  mimeType: string
  fileSizeBytes: number
  sha256: string
  durationMs?: number
  sampleRateHz?: number
  channels?: number
}

export interface PublicLocationProjection {
  id: StableId
  role: LocationRole
  label: string
  privacy: LocationPrivacy
  publicGeometry: GeoJsonGeometry
  municipality?: string
  administrativeArea?: string
  countryCode?: string
}

export interface PublicAttachmentProjection {
  id: StableId
  kind: MediaAttachmentKind
  mimeType: string
  fileSizeBytes: number
  sha256: string
  width?: number
  height?: number
  caption?: string
  altText?: string
  isCover?: boolean
  order: number
}

export interface PublicItemProjection {
  id: StableId
  projectId: StableId
  activityId?: StableId
  title: string
  summary: string
  status: Item['status']
  visibility: Item['visibility']
  derivedKind?: Item['derivedKind']
  language: Locale
  tags: string[]
  recordingCategory?: Item['recordingCategory']
  acousticEnvironment?: Item['acousticEnvironment']
  contributors: Array<{
    actorId: StableId
    roles: Item['contributors'][number]['roles']
  }>
  audioAssets: PublicAssetProjection[]
  attachments?: PublicAttachmentProjection[]
  listeningRecords: Array<{
    id: StableId
    actorKind: Item['listeningRecords'][number]['actorKind']
    title?: string
    body: string
    language: Locale
    visibility: 'public'
    epistemicSummary?: Item['listeningRecords'][number]['epistemicSummary']
    createdAt: string
    updatedAt: string
  }>
  locations: PublicLocationProjection[]
  rights: Pick<
    RightsRecord,
    'license' | 'publicationAllowed' | 'publicLocationPolicy' | 'downloadPolicy'
  > & {
    /** Readable name of a known licence identifier; absent for custom licences. */
    licenseLabel?: { en: string; es: string }
  }
  createdAt: string
  updatedAt: string
  publishedAt?: string
  revision: number
}

export interface PublicProjectProjection {
  id: StableId
  slug: string
  title: Project['title']
  description?: Project['description']
  defaultLanguage: Locale
  updatedAt: string
}

export interface PublicProjectDataset {
  schemaVersion: typeof CESTA_SCHEMA_VERSION
  exportedAt: string
  project: PublicProjectProjection
  items: PublicItemProjection[]
}

export interface StaticPublicDatasetArchive {
  bytes: Uint8Array
  dataset: PublicProjectDataset
  files: Record<string, Uint8Array>
}

interface GeoJsonFeatureCollection {
  type: 'FeatureCollection'
  features: Array<{
    type: 'Feature'
    id: string
    geometry: GeoJsonGeometry
    properties: Record<string, unknown>
  }>
}

export function isPublicAssetRole(role: AudioAsset['role']): role is PublicAssetRole {
  return PUBLIC_ASSET_ROLE_SET.has(role)
}

export function createPublicItemProjection(item: Item): PublicItemProjection {
  const publicAttachments: PublicAttachmentProjection[] = (item.attachments ?? [])
    .filter((attachment) => attachment.visibility === 'public')
    .sort((left, right) => left.order - right.order)
    .map((attachment) => ({
      id: attachment.id,
      kind: attachment.kind,
      mimeType: attachment.mimeType,
      fileSizeBytes: attachment.fileSizeBytes,
      sha256: attachment.sha256,
      ...(attachment.width !== undefined ? { width: attachment.width } : {}),
      ...(attachment.height !== undefined ? { height: attachment.height } : {}),
      ...(attachment.caption ? { caption: attachment.caption } : {}),
      ...(attachment.altText ? { altText: attachment.altText } : {}),
      ...(attachment.isCover !== undefined ? { isCover: attachment.isCover } : {}),
      order: attachment.order,
    }))

  return {
    id: item.id,
    projectId: item.projectId,
    ...(item.activityId ? { activityId: item.activityId } : {}),
    title: item.title,
    summary: transferSummary(item),
    status: item.status,
    visibility: item.visibility,
    ...(item.derivedKind ? { derivedKind: item.derivedKind } : {}),
    language: item.language,
    tags: [...item.tags],
    ...(item.recordingCategory ? { recordingCategory: item.recordingCategory } : {}),
    ...(item.acousticEnvironment ? { acousticEnvironment: item.acousticEnvironment } : {}),
    contributors: item.contributors.map((contributor) => ({
      actorId: contributor.actorId,
      roles: [...contributor.roles],
    })),
    audioAssets: item.audioAssets
      .filter((asset): asset is AudioAsset & { role: PublicAssetRole } =>
        Boolean(isPublicAssetRole(asset.role) && asset.ingestStatus === 'ready'),
      )
      .map((asset) => ({
        id: asset.id,
        role: asset.role,
        mimeType: asset.mimeType,
        fileSizeBytes: asset.fileSizeBytes,
        sha256: asset.sha256,
        ...(asset.durationMs !== undefined ? { durationMs: asset.durationMs } : {}),
        ...(asset.sampleRateHz !== undefined ? { sampleRateHz: asset.sampleRateHz } : {}),
        ...(asset.channels !== undefined ? { channels: asset.channels } : {}),
      })),
    ...(publicAttachments.length > 0 ? { attachments: publicAttachments } : {}),
    listeningRecords: item.listeningRecords
      .filter((record): record is typeof record & { visibility: 'public' } =>
        Boolean(record.visibility === 'public' && isListeningRecordHead(item, record.id)),
      )
      .map((record) => ({
        id: record.id,
        actorKind: record.actorKind,
        ...(record.title ? { title: record.title } : {}),
        body: record.body,
        language: record.language,
        visibility: record.visibility,
        ...(record.epistemicSummary ? { epistemicSummary: [...record.epistemicSummary] } : {}),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      })),
    locations: item.locations.flatMap((location) => {
      // The Item's rights-level public-location policy tightens each
      // location's own privacy assertion before anything is published.
      const publicLocation = publicLocationFor(location, item.rights.publicLocationPolicy)
      if (!publicLocation) return []
      return [
        {
          id: location.id,
          role: location.role,
          label: publicLocation.label,
          privacy: publicLocation.privacy,
          publicGeometry: publicLocation.geometry,
          ...(publicLocation.municipality ? { municipality: publicLocation.municipality } : {}),
          ...(publicLocation.administrativeArea
            ? { administrativeArea: publicLocation.administrativeArea }
            : {}),
          ...(publicLocation.countryCode ? { countryCode: publicLocation.countryCode } : {}),
        },
      ]
    }),
    rights: {
      ...publicLicenseFields(item.rights.license),
      publicationAllowed: item.rights.publicationAllowed,
      publicLocationPolicy: item.rights.publicLocationPolicy,
      ...(item.rights.downloadPolicy ? { downloadPolicy: item.rights.downloadPolicy } : {}),
    },
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
    revision: item.revision,
  }
}

export function createPublicProjectProjection(project: Project): PublicProjectProjection {
  return {
    id: project.id,
    slug: project.slug,
    title: structuredClone(project.title),
    ...(project.description ? { description: structuredClone(project.description) } : {}),
    defaultLanguage: project.defaultLanguage,
    updatedAt: project.updatedAt,
  }
}

function assertPublicDataset(dataset: PublicProjectDataset): PublicProjectDataset {
  const ids = new Set<StableId>()
  for (const item of dataset.items) {
    if (
      item.projectId !== dataset.project.id ||
      item.status !== 'published' ||
      item.visibility !== 'public' ||
      !item.rights.publicationAllowed
    ) {
      throw new Error(`Item ${item.id} is not eligible for a public dataset.`)
    }
    if (ids.has(item.id)) throw new Error(`Public dataset repeats Item ${item.id}.`)
    ids.add(item.id)
    if (item.audioAssets.some((asset) => !isPublicAssetRole(asset.role))) {
      throw new Error(`Item ${item.id} contains a non-public Asset derivative.`)
    }
    if (item.listeningRecords.some((record) => record.visibility !== 'public')) {
      throw new Error(`Item ${item.id} contains a non-public Listening Record.`)
    }
  }
  return dataset
}

/** The public licence fields: the normalised identifier, plus its label when it is a known identifier. */
export function publicLicenseFields(
  value: string,
): Pick<PublicItemProjection['rights'], 'license' | 'licenseLabel'> {
  const license = normalizeLicense(value)
  return isLicenseId(license)
    ? { license, licenseLabel: { ...LICENSE_LABELS[license] } }
    : { license }
}

/**
 * A stored public projection as it is served: the licence as an identifier with its label.
 * Projections stored before identifiers are normalised on read, never rewritten in storage.
 */
export function normalizedPublicItem<T extends Pick<PublicItemProjection, 'rights'>>(item: T): T {
  return { ...item, rights: { ...item.rights, ...publicLicenseFields(item.rights.license) } }
}

export function createPublicProjectDataset(
  project: Project,
  items: PublicItemProjection[],
  exportedAt = new Date().toISOString(),
): PublicProjectDataset {
  return assertPublicDataset({
    schemaVersion: CESTA_SCHEMA_VERSION,
    exportedAt,
    project: createPublicProjectProjection(project),
    items: [...items]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((item) => normalizedPublicItem(item)),
  })
}

export function publicItemsCsv(items: PublicItemProjection[]): string {
  const header = [
    'id',
    'project_id',
    'activity_id',
    'title',
    'summary',
    'kind',
    'language',
    'tags',
    'license',
    'license_label',
    'published_at',
    'updated_at',
  ]
  const rows = [...items]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((item) =>
      [
        item.id,
        item.projectId,
        item.activityId,
        item.title,
        item.summary,
        item.derivedKind,
        item.language,
        item.tags.join('|'),
        normalizeLicense(item.rights.license),
        licenseLabel(item.rights.license, item.language),
        item.publishedAt,
        item.updatedAt,
      ]
        .map(csvCell)
        .join(','),
    )
  return `${[header.join(','), ...rows].join('\r\n')}\r\n`
}

export function publicLocationsGeoJson(items: PublicItemProjection[]): GeoJsonFeatureCollection {
  const features = [...items]
    .sort((left, right) => left.id.localeCompare(right.id))
    .flatMap((item) =>
      item.locations.map((location) => ({
        type: 'Feature' as const,
        id: location.id,
        geometry: structuredClone(location.publicGeometry),
        properties: {
          item_id: item.id,
          project_id: item.projectId,
          role: location.role,
          label: location.label,
          privacy: location.privacy,
          ...(location.municipality ? { municipality: location.municipality } : {}),
          ...(location.administrativeArea
            ? { administrative_area: location.administrativeArea }
            : {}),
          ...(location.countryCode ? { country_code: location.countryCode } : {}),
        },
      })),
    )
  return { type: 'FeatureCollection', features }
}

async function checksumManifest(files: Record<string, Uint8Array>): Promise<string> {
  const paths = Object.keys(files).sort()
  const digests = await Promise.all(paths.map((path) => sha256(files[path]!)))
  return `${paths.map((path, index) => `${digests[index]}  ${path}`).join('\n')}\n`
}

export async function createStaticPublicDatasetArchive(
  dataset: PublicProjectDataset,
): Promise<StaticPublicDatasetArchive> {
  assertPublicDataset(dataset)
  const files: Record<string, Uint8Array> = {
    'cesta-public-dataset.json': utf8(canonicalJson(dataset)),
    'items.csv': utf8(publicItemsCsv(dataset.items)),
    'locations.geojson': utf8(canonicalJson(publicLocationsGeoJson(dataset.items))),
  }
  files.SHA256SUMS = utf8(await checksumManifest(files))
  return { bytes: await createZip(files), dataset: structuredClone(dataset), files }
}

export async function verifyStaticPublicDatasetArchive(
  archive: Uint8Array,
): Promise<PublicProjectDataset> {
  const files = await readZip(archive)
  const checksumFile = files.SHA256SUMS
  const datasetFile = files['cesta-public-dataset.json']
  if (!checksumFile || !datasetFile) throw new Error('Public dataset archive is incomplete.')
  const expectedPaths = new Set<string>()
  for (const line of decodeUtf8(checksumFile).trimEnd().split('\n')) {
    const match = /^([a-f0-9]{64}) {2}(.+)$/u.exec(line)
    if (!match) throw new Error('Public dataset checksum manifest is invalid.')
    const [, expected, path] = match
    if (!expected || !path || expectedPaths.has(path)) {
      throw new Error('Public dataset checksum manifest contains a duplicate entry.')
    }
    const data = files[path]
    if (!data || (await sha256(data)) !== expected) {
      throw new Error(`Public dataset checksum failed for ${path}.`)
    }
    expectedPaths.add(path)
  }
  const allowed = new Set([...expectedPaths, 'SHA256SUMS'])
  if (Object.keys(files).some((path) => !allowed.has(path))) {
    throw new Error('Public dataset archive contains an unmanifested file.')
  }
  const dataset = JSON.parse(decodeUtf8(datasetFile)) as PublicProjectDataset
  return assertPublicDataset(dataset)
}
