/**
 * Bidirectional adapter between Cesta Item / ListeningRecord / EditRecipe / Location
 * domain aggregates and Auditum Record (auditum/1 v1.0-draft2) bundles.
 */

import {
  assertValidItem,
  assertValidWorkstationNote,
  deriveItemKind,
  isStableId,
  listeningRecordAuthorship,
  normalizeLicense,
  parseLocale,
  transferSummary,
  type AcousticEnvironment,
  type ActorKind,
  type AgentProvenance,
  type Annotation,
  type AudioAsset,
  type AudioAssetRole,
  type CaptureEvent,
  type ContributorRole,
  type EditOperation,
  type EditRecipe,
  type EpistemicStatus,
  type GeoJsonGeometry,
  type Item,
  type ItemContributor,
  type ItemStatus,
  type ListeningRecord,
  type ListeningRecordAuthorship,
  type ListeningStatement,
  type Locale,
  type Location,
  type LocationPrivacy,
  type LocationRole,
  type LocationSource,
  type RecordingCategory,
  type RightsRecord,
  type SituatedDateTime,
  type StableId,
  type Visibility,
  type WorkstationNote,
} from '@cesta/domain'
import {
  geometryBbox,
  publicGridCellForPoint,
  publicLocationFor,
  strictestLocationPrivacy,
} from '@cesta/geospatial'
import type {
  AbsenceKind,
  AnnotationLayer,
  AuditumActor,
  AuditumActorType,
  AuditumBundleInput,
  AuditumDisclosure,
  AuditumLayer,
  CaptureApparatus,
  ClaimBasis,
  ClaimPermissions,
  ConfidenceKind,
  DerivationLayer,
  EmbeddedMediaEntry,
  EncounterEnvironment,
  EncounterLayer,
  EphemeralLocalMediaEntry,
  ExternalMediaEntry,
  MediaBinding,
  MediaEntry,
  MediaRefId,
  ObservationApparatus,
  ObservationLayer,
  ObservationTier,
  ProfileId,
  Projection,
  ReadingConvention,
  Sha256Ref,
  TierEvent,
  TimeBasis,
  UnpackedAuditumLike,
  ValueStatus,
  WithheldOrAbsentMediaEntry,
} from './auditum-types.js'
import {
  computeAuditumDisclosureId,
  computeAuditumLayerId,
  deterministicStableId,
  sha256Hex,
  toAuditumRfc3339,
} from './jcs.js'
import {
  containsCoordinates,
  containsHiddenPlaceText,
  containsSecretMarker,
  containsUnsafeLocator,
  isSafePublicResolverUri,
  isSafePublicScalarString,
  partitionAgentParameters,
  partitionCaptureEquipment,
  sanitizePortableText,
  sanitizePublicFieldText,
} from './safety.js'

export const CESTA_AUDITUM_PROFILE = 'org.sonicfieldlabs.cesta/1' as const
export const AUDITUM_GOVERNANCE_PROFILE = 'auditum.governance/1' as const
export const AUDITUM_PRIVATE_PLACE_AUDIENCE = 'private_place' as const
export const AUDITUM_PRIVATE_LISTENING_AUDIENCE = 'private_listening' as const
export const AUDITUM_OWNER_LOCAL_AUDIENCE = 'owner_local' as const
export const AUDITUM_SPEC_REVISION = '1.0.0-draft.2' as const

export type CestaAudioBytesInput =
  Uint8Array | ReadonlyMap<StableId, Uint8Array> | Readonly<Record<string, Uint8Array>>

export interface CestaToAuditumOptions {
  /**
   * Media packaging mode:
   * - `'embedded'` embeds supplied audio bytes under `media/sha256/<hex>.<ext>` (`projection: 'full'`).
   * - `'sidecar'` or `'external'` emits lightweight external media references with `cas:sha256:` resolvers (`projection: 'thin'`).
   * Defaults to `'embedded'` when `audioBytes` are supplied, otherwise `'sidecar'`.
   */
  mode?: 'embedded' | 'external' | 'sidecar'
  /**
   * Explicit projection override (`'full'`, `'thin'`, or `'absent'`).
   * `'redacted'` is rejected fail-closed; build `'full'` or `'thin'` and project via
   * `@auditum/core`'s `projectAuditum()` so a valid `projection_receipt` layer is emitted.
   */
  projection?: Projection
  /** Extra safe resolver URIs (`https://...` or `cas:sha256:...`) keyed by asset ID or sha256. */
  externalResolvers?: Readonly<Record<string, readonly string[]>>
  /** Optional Workstation Notes to attach as curatorial annotation layers. */
  notes?: readonly WorkstationNote[]
  /** Isolate exact GPS and private place details in `disclosures/` (defaults to `true`). */
  includePrivateLocations?: boolean
  /** Isolate private/non-public listening accounts and non-allowlisted metadata in `disclosures/` (defaults to `true`). */
  includePrivateDisclosures?: boolean
  /** Audience for isolated GPS disclosures (defaults to `'private_place'`). */
  privatePlaceAudience?: string
  /** Audience for isolated non-public listening account disclosures (defaults to `'private_listening'`). */
  privateListeningAudience?: string
  /** Audience for isolated non-allowlisted equipment/agent metadata disclosures (defaults to `'owner_local'`). */
  privateMetadataAudience?: string
  /**
   * Additional listening record visibilities allowed in public `observation` layers
   * alongside `'public'` (for example `['project']` for an internal workspace archive).
   * `'private'` and `'restricted'` records are ALWAYS isolated in `disclosures/`.
   */
  approvedPublicListeningVisibilities?: readonly Visibility[]
  /** Authority identifier for absence records and redaction hints (defaults to `'cesta'`). */
  authority?: string
  /** Include deterministic `AUDITUM.md` summary (defaults to `true`). */
  includeMarkdown?: boolean
  /** Override informational `spec_revision` (defaults to `'1.0.0-draft.2'`). */
  specRevision?: string
  /** Additional advisory profiles to declare alongside `org.sonicfieldlabs.cesta/1`. */
  profiles?: readonly ProfileId[]
  /** Optional display labels for actor IDs (never supply private contact info). */
  actorLabels?: Readonly<Record<string, string>>
  /** Attach `media_bindings` on the encounter layer (defaults to `true`). */
  includeMediaBindings?: boolean
}

export interface AuditumToCestaOptions {
  workspaceId?: StableId
  projectId?: StableId
  ownerUserId?: StableId
  createdByUserId?: StableId
  defaultLanguage?: Locale
  defaultRights?: Partial<RightsRecord>
  mediaUriPrefix?: string
  now?: Date
}

export interface ImportedCestaAuditum {
  item: Item
  notes: WorkstationNote[]
  genesisId: Sha256Ref
  headIds: Sha256Ref[]
  isCestaOrigin: boolean
  mediaBytesByAssetId: Map<StableId, Uint8Array>
  preservedProfiles: ProfileId[]
}

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i
const MEDIA_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u

const ABSENCE_KIND_SET = new Set<AbsenceKind>([
  'refused',
  'not_retained',
  'unavailable',
  'forgotten',
  'non_audio',
])

const ACTOR_TYPE_SET = new Set<AuditumActorType>(['human', 'model', 'sensor', 'ensemble'])

const EPISTEMIC_SET = new Set<EpistemicStatus>([
  'heard',
  'measured',
  'inferred',
  'undetermined',
  'context',
  'response',
])

const ACTOR_KIND_SET = new Set<ActorKind>(['human', 'collective', 'agent', 'hybrid'])

const LOCATION_ROLE_SET = new Set<LocationRole>([
  'capture',
  'listening',
  'activity_route',
  'representative',
  'publication',
  'source_described',
  'other',
])

const LOCATION_PRIVACY_SET = new Set<LocationPrivacy>(['exact', 'blurred', 'area_only', 'hidden'])

const LOCATION_SOURCE_SET = new Set<LocationSource>([
  'manual',
  'device',
  'embedded',
  'inherited',
  'import',
])

const ITEM_STATUS_SET = new Set<ItemStatus>([
  'draft',
  'submitted',
  'reviewed',
  'published',
  'archived',
])

const VISIBILITY_SET = new Set<Visibility>(['private', 'project', 'link', 'public', 'restricted'])

const ASSET_ROLE_SET = new Set<AudioAssetRole>([
  'original',
  'preservation_master',
  'alternate',
  'attachment',
  'edited_derivative',
  'web_preview',
  'channel_preview',
  'excerpt',
  'external_reference',
])

const RECORDING_CATEGORY_SET = new Set<RecordingCategory>([
  'soundscape',
  'bioacoustics',
  'testimony',
  'interview',
  'traditional_music',
  'craft_work',
  'public_space',
  'water_weather',
  'experiment',
  'other',
])

const ACOUSTIC_ENV_SET = new Set<AcousticEnvironment>([
  'natural',
  'rural',
  'urban',
  'indoor',
  'mixed',
])

const CONTRIBUTOR_ROLE_SET = new Set<ContributorRole>([
  'recordist',
  'listener',
  'facilitator',
  'editor',
  'cataloger',
  'researcher',
  'participant',
  'rights_holder',
  'uploader',
  'other',
])

const ANNOTATION_MOTIVATION_SET = new Set<Annotation['motivation']>([
  'describing',
  'classifying',
  'commenting',
  'questioning',
  'linking',
  'measuring',
])

const CLAIM_BASIS_SET = new Set<ClaimBasis>([
  'observed',
  'measured',
  'inferred',
  'interpreted',
  'speculative',
  'uncertain',
  'undetermined',
])

const VALUE_STATUS_SET = new Set<ValueStatus>([
  'known',
  'unknown',
  'withheld',
  'unavailable',
  'not_applicable',
])

const ABSENT_VALUE_STATUS_SET = new Set<ValueStatus>([
  'unknown',
  'withheld',
  'unavailable',
  'not_applicable',
])

const CONFIDENCE_KIND_SET = new Set<ConfidenceKind>([
  'not_provided',
  'uncalibrated_score',
  'calibrated_probability',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function clampString(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength)
}

function safeBasename(filename: string): string {
  const parts = filename.split(/[\\/]/u)
  const base = (parts[parts.length - 1] ?? '').trim()
  const cleaned = base.replace(/[^\p{L}\p{N}._ -]+/gu, '_').trim()
  return cleaned && cleaned !== '.' && cleaned !== '..' ? clampString(cleaned, 180) : 'audio.bin'
}

function sanitizePublicValue(value: unknown, hiddenPlaceTokens?: readonly string[]): unknown {
  if (typeof value === 'string') return sanitizePublicFieldText(value, hiddenPlaceTokens)
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizePublicValue(entry, hiddenPlaceTokens))
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue
      const safeKey = sanitizePublicFieldText(key, hiddenPlaceTokens)
      if (!safeKey) continue
      out[safeKey] = sanitizePublicValue(entry, hiddenPlaceTokens)
    }
    return out
  }
  return value
}

const GENERIC_LOCATION_LABELS = new Set([
  'generalized location',
  'imported disclosure location',
  'unknown location',
])

function collectHiddenLocationTokens(item: Item): string[] {
  const tokens = new Set<string>()
  const addText = (value: string | undefined) => {
    const trimmed = value?.trim()
    if (!trimmed || trimmed.length === 0) return
    if (GENERIC_LOCATION_LABELS.has(trimmed.toLowerCase())) return
    tokens.add(trimmed)
  }
  const addGeometryCoords = (geometry: GeoJsonGeometry | undefined) => {
    if (!geometry) return
    if (geometry.type === 'Point') {
      const [lon, lat] = geometry.coordinates
      for (const coord of [lat, lon]) {
        const text = String(coord)
        if (text.includes('.') && text.length >= 5) tokens.add(text)
      }
    }
  }

  for (const loc of item.locations) {
    const effective = strictestLocationPrivacy(loc.privacy, item.rights.publicLocationPolicy)
    addGeometryCoords(loc.geometry)
    if (effective === 'hidden') {
      addText(loc.label)
      addText(loc.notes)
      addText(loc.municipality)
      addText(loc.administrativeArea)
      continue
    }
    if (effective === 'blurred' || effective === 'area_only') {
      addText(loc.notes)
      const labelTrimmed = loc.label.trim()
      const coarseCandidates = new Set(
        [
          loc.municipality?.trim(),
          loc.administrativeArea?.trim(),
          loc.municipality && loc.administrativeArea
            ? `${loc.municipality.trim()}, ${loc.administrativeArea.trim()}`
            : undefined,
        ]
          .filter((entry): entry is string => Boolean(entry))
          .map((entry) => entry.toLowerCase()),
      )
      if (!coarseCandidates.has(labelTrimmed.toLowerCase())) {
        addText(labelTrimmed)
      }
    }
  }

  return [...tokens]
}

function extractClaimPermissions(value: unknown): ClaimPermissions | undefined {
  if (!isRecord(value)) return undefined
  const out: ClaimPermissions = {}
  if (typeof value.heard_allowed === 'boolean') out.heard_allowed = value.heard_allowed
  if (typeof value.measured_allowed === 'boolean') out.measured_allowed = value.measured_allowed
  if (typeof value.inferred_allowed === 'boolean') out.inferred_allowed = value.inferred_allowed
  if (typeof value.interpreted_allowed === 'boolean') {
    out.interpreted_allowed = value.interpreted_allowed
  }
  if (typeof value.speculative_allowed === 'boolean') {
    out.speculative_allowed = value.speculative_allowed
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function extensionForAsset(asset: AudioAsset): string {
  const container = asset.container?.toLowerCase().replace(/[^a-z0-9]/gu, '')
  if (container && container.length >= 1 && container.length <= 16) {
    return container
  }
  const mime = asset.mimeType.toLowerCase()
  if (mime.includes('wav')) return 'wav'
  if (mime.includes('flac')) return 'flac'
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3'
  if (mime.includes('ogg') || mime.includes('opus')) return 'ogg'
  if (mime.includes('mp4') || mime.includes('m4a')) return 'm4a'
  return 'bin'
}

function extensionForMime(mime: string): string {
  const lower = mime.toLowerCase()
  if (lower.includes('wav')) return 'wav'
  if (lower.includes('flac')) return 'flac'
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3'
  if (lower.includes('ogg') || lower.includes('opus')) return 'ogg'
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a'
  return 'bin'
}

function epistemicToClaimBasis(
  status: EpistemicStatus,
  authorship: ListeningRecordAuthorship,
): ClaimBasis {
  switch (status) {
    case 'heard':
      return authorship === 'machine' ? 'inferred' : 'observed'
    case 'measured':
      return 'measured'
    case 'inferred':
      return 'inferred'
    case 'undetermined':
      return 'undetermined'
    case 'context':
    case 'response':
      return 'interpreted'
  }
}

function claimBasisToEpistemic(
  basis: ClaimBasis | undefined,
  authorship: ListeningRecordAuthorship,
): EpistemicStatus {
  switch (basis) {
    case 'observed':
      return authorship === 'machine' ? 'inferred' : 'heard'
    case 'measured':
      return 'measured'
    case 'inferred':
      return 'inferred'
    case 'interpreted':
      return 'response'
    case 'speculative':
    case 'uncertain':
    case 'undetermined':
    case undefined:
      return 'undetermined'
  }
}

function serializeSituatedDateSafe(value: SituatedDateTime): Record<string, unknown> {
  return {
    ...(value.local ? { local: value.local } : {}),
    ...(value.timeZone ? { time_zone: value.timeZone } : {}),
    ...(value.utc ? { utc: toAuditumRfc3339(value.utc) } : {}),
    source: value.source,
    confirmed: value.confirmed,
  }
}

function deserializeSituatedDate(value: unknown): SituatedDateTime | undefined {
  if (!isRecord(value)) return undefined
  const validSources = new Set<SituatedDateTime['source']>([
    'user',
    'embedded_bwf',
    'embedded_ixml',
    'embedded_generic',
    'filename',
    'filesystem',
    'inherited',
    'ingest',
  ])
  const source: SituatedDateTime['source'] =
    typeof value.source === 'string' && validSources.has(value.source as SituatedDateTime['source'])
      ? (value.source as SituatedDateTime['source'])
      : 'ingest'
  const confirmed = typeof value.confirmed === 'boolean' ? value.confirmed : false
  return {
    ...(nonEmptyString(value.local) ? { local: nonEmptyString(value.local) } : {}),
    ...(nonEmptyString(value.time_zone) ? { timeZone: nonEmptyString(value.time_zone) } : {}),
    ...(nonEmptyString(value.utc) ? { utc: nonEmptyString(value.utc) } : {}),
    source,
    confirmed,
  }
}

function serializeEditOperation(operation: EditOperation): Record<string, unknown> {
  switch (operation.type) {
    case 'trim':
      return { type: 'trim', start_ms: operation.startMs, end_ms: operation.endMs }
    case 'fade_in':
    case 'fade_out':
      return {
        type: operation.type,
        duration_ms: operation.durationMs,
        curve: operation.curve,
      }
    case 'eq':
      return {
        type: 'eq',
        highpass: {
          enabled: operation.highpass.enabled,
          frequency_hz: operation.highpass.frequencyHz,
        },
        bands: operation.bands.map((band) => ({
          enabled: band.enabled,
          frequency_hz: band.frequencyHz,
          gain_db: band.gainDb,
          q: band.q,
        })),
        lowpass: {
          enabled: operation.lowpass.enabled,
          frequency_hz: operation.lowpass.frequencyHz,
        },
      }
    case 'gain':
      return { type: 'gain', db: operation.db }
    case 'channel_select':
      return { type: 'channel_select', channels: [...operation.channels] }
    case 'mono_downmix':
      return { type: 'mono_downmix', strategy: operation.strategy }
    case 'peak_normalize':
      return { type: 'peak_normalize', target_dbfs: operation.targetDbfs }
    case 'loudness_normalize':
      return {
        type: 'loudness_normalize',
        integrated_lufs: operation.integratedLufs,
        true_peak_dbtp: operation.truePeakDbtp,
        mode: operation.mode,
      }
  }
}

function deserializeEditOperation(value: unknown): EditOperation | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') return undefined
  switch (value.type) {
    case 'trim': {
      const startMs = finiteNumber(value.start_ms)
      const endMs = finiteNumber(value.end_ms)
      if (startMs === undefined || endMs === undefined) return undefined
      return { type: 'trim', startMs, endMs }
    }
    case 'fade_in':
    case 'fade_out': {
      const durationMs = finiteNumber(value.duration_ms)
      const curve = value.curve
      if (durationMs === undefined || (curve !== 'linear' && curve !== 'qsin' && curve !== 'exp')) {
        return undefined
      }
      return { type: value.type, durationMs, curve }
    }
    case 'eq': {
      if (!isRecord(value.highpass) || !isRecord(value.lowpass) || !Array.isArray(value.bands)) {
        return undefined
      }
      const hpFreq = finiteNumber(value.highpass.frequency_hz)
      const lpFreq = finiteNumber(value.lowpass.frequency_hz)
      if (
        typeof value.highpass.enabled !== 'boolean' ||
        hpFreq === undefined ||
        typeof value.lowpass.enabled !== 'boolean' ||
        lpFreq === undefined
      ) {
        return undefined
      }
      const bands = value.bands.flatMap((entry) => {
        if (!isRecord(entry) || typeof entry.enabled !== 'boolean') return []
        const frequencyHz = finiteNumber(entry.frequency_hz)
        const gainDb = finiteNumber(entry.gain_db)
        const q = finiteNumber(entry.q)
        if (frequencyHz === undefined || gainDb === undefined || q === undefined) return []
        return [{ enabled: entry.enabled, frequencyHz, gainDb, q }]
      })
      return {
        type: 'eq',
        highpass: { enabled: value.highpass.enabled, frequencyHz: hpFreq },
        bands,
        lowpass: { enabled: value.lowpass.enabled, frequencyHz: lpFreq },
      }
    }
    case 'gain': {
      const db = finiteNumber(value.db)
      return db === undefined ? undefined : { type: 'gain', db }
    }
    case 'channel_select': {
      if (!Array.isArray(value.channels)) return undefined
      const channels = value.channels.filter(
        (entry): entry is number => typeof entry === 'number' && Number.isInteger(entry),
      )
      return channels.length > 0 ? { type: 'channel_select', channels } : undefined
    }
    case 'mono_downmix': {
      if (value.strategy !== 'average' && value.strategy !== 'left' && value.strategy !== 'right') {
        return undefined
      }
      return { type: 'mono_downmix', strategy: value.strategy }
    }
    case 'peak_normalize': {
      const targetDbfs = finiteNumber(value.target_dbfs)
      return targetDbfs === undefined ? undefined : { type: 'peak_normalize', targetDbfs }
    }
    case 'loudness_normalize': {
      const integratedLufs = finiteNumber(value.integrated_lufs)
      const truePeakDbtp = finiteNumber(value.true_peak_dbtp)
      if (integratedLufs === undefined || truePeakDbtp === undefined || value.mode !== 'two_pass') {
        return undefined
      }
      return { type: 'loudness_normalize', integratedLufs, truePeakDbtp, mode: 'two_pass' }
    }
    default:
      return undefined
  }
}

function orderAssetsForAuditum(assets: readonly AudioAsset[]): AudioAsset[] {
  const rank = (role: AudioAssetRole): number => {
    if (role === 'original') return 0
    if (role === 'preservation_master') return 1
    if (role === 'edited_derivative') return 2
    return 3
  }
  return [...assets].sort((left, right) => {
    const byRank = rank(left.role) - rank(right.role)
    return byRank !== 0 ? byRank : left.id.localeCompare(right.id)
  })
}

function resolveBytesForAsset(
  asset: AudioAsset,
  primaryAssetId: StableId | undefined,
  audioBytes?: CestaAudioBytesInput,
): Uint8Array | undefined {
  if (!audioBytes) return undefined
  if (audioBytes instanceof Uint8Array) {
    return asset.id === primaryAssetId ? audioBytes : undefined
  }
  if (audioBytes instanceof Map) {
    return audioBytes.get(asset.id) ?? audioBytes.get(asset.sha256 as StableId)
  }
  const record = audioBytes as Readonly<Record<string, Uint8Array>>
  return record[asset.id] ?? record[asset.sha256]
}

function formatGridCellSummary(
  geometry: GeoJsonGeometry,
  privacy: 'blurred' | 'area_only',
): string {
  const [west, south, east, north] = geometryBbox(geometry)
  return `grid:${privacy}(${west.toFixed(2)},${south.toFixed(2)}..${east.toFixed(2)},${north.toFixed(2)})`
}

function buildPublicLocationEntry(
  location: Location,
  policy: LocationPrivacy,
): {
  summary: string
  publicLocation: Record<string, unknown>
} | null {
  const effective = strictestLocationPrivacy(location.privacy, policy)
  if (effective === 'hidden') return null

  if (effective === 'exact') {
    const coarseParts = [location.municipality, location.administrativeArea, location.countryCode]
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      .map(sanitizePortableText)
      .filter((part) => part.length > 0)
    const gridGeometry =
      location.geometry?.type === 'Point'
        ? publicGridCellForPoint(location.geometry, 'blurred')
        : location.publicGeometry?.type === 'Polygon' ||
            location.publicGeometry?.type === 'MultiPolygon'
          ? structuredClone(location.publicGeometry)
          : undefined
    const summary =
      coarseParts.length > 0
        ? coarseParts.join(', ')
        : gridGeometry
          ? formatGridCellSummary(gridGeometry, 'blurred')
          : 'Generalized location'
    return {
      summary,
      publicLocation: {
        id: location.id,
        role: location.role,
        label: coarseParts.length > 0 ? coarseParts.join(', ') : 'Generalized location',
        privacy: 'blurred',
        ...(gridGeometry ? { public_geometry: gridGeometry } : {}),
        ...(location.municipality
          ? { municipality: sanitizePortableText(location.municipality) }
          : {}),
        ...(location.administrativeArea
          ? { administrative_area: sanitizePortableText(location.administrativeArea) }
          : {}),
        ...(location.countryCode
          ? { country_code: sanitizePortableText(location.countryCode) }
          : {}),
      },
    }
  }

  const projected = publicLocationFor(location, policy)
  if (!projected) return null
  return {
    summary: formatGridCellSummary(projected.geometry, effective),
    publicLocation: {
      id: location.id,
      role: location.role,
      label: projected.label,
      privacy: projected.privacy,
      public_geometry: projected.geometry,
    },
  }
}

function buildPrivateLocationDisclosure(
  location: Location,
  audience: string,
  authority: string,
): AuditumDisclosure {
  const point = location.geometry?.type === 'Point' ? location.geometry.coordinates : undefined
  return {
    schema: 'auditum.disclosure/1',
    audience,
    category: 'location',
    created_at: toAuditumRfc3339(location.createdAt),
    redaction_hint: {
      absence_kind: 'unavailable',
      subject: `location:${location.id}`,
      attributed_to: authority,
    },
    payload: {
      ...(point ? { longitude: point[0], latitude: point[1] } : {}),
      location_id: location.id,
      role: location.role,
      ...(location.geometry ? { geometry: structuredClone(location.geometry) } : {}),
      ...(location.publicGeometry
        ? { public_geometry: structuredClone(location.publicGeometry) }
        : {}),
      ...(location.bbox ? { bbox: [...location.bbox] } : {}),
      label: location.label,
      ...(location.accuracyM !== undefined ? { accuracy_m: location.accuracyM } : {}),
      ...(location.altitudeM !== undefined ? { altitude_m: location.altitudeM } : {}),
      source: location.source,
      privacy: location.privacy,
      ...(location.municipality ? { municipality: location.municipality } : {}),
      ...(location.administrativeArea ? { administrative_area: location.administrativeArea } : {}),
      ...(location.countryCode ? { country_code: location.countryCode } : {}),
      ...(location.notes ? { notes: location.notes } : {}),
      created_at: toAuditumRfc3339(location.createdAt),
      updated_at: toAuditumRfc3339(location.updatedAt),
    },
    ext: {
      [CESTA_AUDITUM_PROFILE]: {
        kind: 'location',
        location_id: location.id,
        role: location.role,
      },
    },
  }
}

function buildCaptureApparatus(
  publicEquipment: Record<string, unknown>,
  publicFieldContext: string | undefined,
  primaryAsset: AudioAsset | undefined,
  hiddenPlaceTokens: readonly string[],
): CaptureApparatus | undefined {
  const recorder = nonEmptyString(publicEquipment.recorder)
  const rawMicrophones = publicEquipment.microphones ?? publicEquipment.micLabel
  const microphones = Array.isArray(rawMicrophones)
    ? rawMicrophones
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .map((entry) => clampString(sanitizePublicFieldText(entry, hiddenPlaceTokens), 256))
    : nonEmptyString(rawMicrophones)
      ? [
          clampString(
            sanitizePublicFieldText(nonEmptyString(rawMicrophones)!, hiddenPlaceTokens),
            256,
          ),
        ]
      : undefined
  const safeExtractorName = isSafePublicScalarString(primaryAsset?.extractorName, hiddenPlaceTokens)
    ? primaryAsset!.extractorName!.trim()
    : undefined
  const software = nonEmptyString(publicEquipment.software) ?? safeExtractorName
  const splOffsetDb = finiteNumber(publicEquipment.splOffsetDb)

  const noteParts: string[] = []
  if (splOffsetDb !== undefined) {
    const sign = splOffsetDb >= 0 ? '+' : ''
    noteParts.push(`SPL calibration offset: ${sign}${splOffsetDb} dB`)
  }
  if (publicFieldContext?.trim()) {
    noteParts.push(sanitizePublicFieldText(publicFieldContext, hiddenPlaceTokens))
  }

  const apparatus: CaptureApparatus = {
    ...(recorder
      ? { device: clampString(sanitizePublicFieldText(recorder, hiddenPlaceTokens), 256) }
      : {}),
    ...(microphones && microphones.length > 0 ? { microphones } : {}),
    ...(software
      ? { software: clampString(sanitizePublicFieldText(software, hiddenPlaceTokens), 256) }
      : {}),
    ...(primaryAsset?.sampleRateHz !== undefined
      ? { sample_rate_hz: primaryAsset.sampleRateHz }
      : {}),
    ...(primaryAsset?.channels !== undefined ? { channels: primaryAsset.channels } : {}),
    ...(noteParts.length > 0 ? { notes: clampString(noteParts.join('; '), 2048) } : {}),
  }

  return Object.keys(apparatus).length > 0 ? apparatus : undefined
}

function isPublicListeningRecord(
  record: ListeningRecord,
  item: Item,
  options: CestaToAuditumOptions,
): boolean {
  if (item.rights.sensitivity === 'confidential') return false
  if (record.visibility === 'private' || record.visibility === 'restricted') return false
  if (record.visibility === 'public') return true
  const extraAllowed = options.approvedPublicListeningVisibilities ?? []
  return extraAllowed.includes(record.visibility)
}

function sortListeningRecordsTopologically(records: readonly ListeningRecord[]): ListeningRecord[] {
  const byId = new Map(records.map((record) => [record.id, record]))
  const visited = new Set<StableId>()
  const ordered: ListeningRecord[] = []

  const visit = (record: ListeningRecord) => {
    if (visited.has(record.id)) return
    visited.add(record.id)
    if (record.revisesRecordId) {
      const parent = byId.get(record.revisesRecordId)
      if (parent) visit(parent)
    }
    ordered.push(record)
  }

  const sorted = [...records].sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
  )
  for (const record of sorted) {
    visit(record)
  }
  return ordered
}

function sortEditRecipesTopologically(recipes: readonly EditRecipe[]): EditRecipe[] {
  return [...recipes].sort(
    (left, right) =>
      left.familyId.localeCompare(right.familyId) ||
      left.version - right.version ||
      left.id.localeCompare(right.id),
  )
}

function actorForListeningRecord(
  record: ListeningRecord,
  authorship: ListeningRecordAuthorship,
  actorLabels?: Readonly<Record<string, string>>,
  obsMeta?: Record<string, unknown>,
  hiddenPlaceTokens?: readonly string[],
): AuditumActor {
  const preservedListenerType =
    typeof obsMeta?.listener_type === 'string' &&
    ACTOR_TYPE_SET.has(obsMeta.listener_type as AuditumActorType)
      ? (obsMeta.listener_type as AuditumActorType)
      : undefined
  const preservedListenerLabel = nonEmptyString(record.customFields['cesta:auditumListenerLabel'])

  if (authorship === 'machine' || record.actorKind === 'agent') {
    const id = record.agentProvenance?.agentIdentityId ?? record.authorIdentityId
    const label =
      actorLabels?.[id] ??
      preservedListenerLabel ??
      (record.agentProvenance
        ? `${record.agentProvenance.model} (${record.agentProvenance.modelVersion})`
        : undefined)
    const type: AuditumActorType =
      preservedListenerType === 'sensor'
        ? 'sensor'
        : record.actorKind === 'hybrid'
          ? 'ensemble'
          : 'model'
    return {
      type,
      id,
      ...(label
        ? { label: clampString(sanitizePublicFieldText(label, hiddenPlaceTokens), 256) }
        : {}),
    }
  }
  const type: AuditumActorType =
    preservedListenerType === 'human' || preservedListenerType === 'ensemble'
      ? preservedListenerType
      : record.actorKind === 'collective'
        ? 'ensemble'
        : 'human'
  const label = actorLabels?.[record.authorIdentityId] ?? preservedListenerLabel
  return {
    type,
    id: record.authorIdentityId,
    ...(label
      ? { label: clampString(sanitizePublicFieldText(label, hiddenPlaceTokens), 256) }
      : {}),
  }
}

function buildPrivateListeningDisclosure(
  record: ListeningRecord,
  authorship: ListeningRecordAuthorship,
  audience: string,
  authority: string,
): AuditumDisclosure {
  return {
    schema: 'auditum.disclosure/1',
    audience,
    category: 'private_note',
    created_at: toAuditumRfc3339(record.createdAt),
    redaction_hint: {
      absence_kind: 'unavailable',
      subject: `listening_record:${record.id}`,
      attributed_to: authority,
    },
    payload: {
      record_id: record.id,
      item_id: record.itemId,
      author_identity_id: record.authorIdentityId,
      actor_kind: record.actorKind,
      authorship,
      ...(record.revisesRecordId ? { revises_record_id: record.revisesRecordId } : {}),
      ...(record.title ? { title: record.title } : {}),
      body: record.body,
      language: record.language,
      visibility: record.visibility,
      ...(record.method ? { method: record.method } : {}),
      ...(record.context ? { context: record.context } : {}),
      ...(record.listenedAt ? { listened_at: serializeSituatedDateSafe(record.listenedAt) } : {}),
      ...(record.locationId ? { location_id: record.locationId } : {}),
      target: {
        type: record.target.type,
        ...(record.target.assetId ? { asset_id: record.target.assetId } : {}),
        ...(record.target.startMs !== undefined ? { start_ms: record.target.startMs } : {}),
        ...(record.target.endMs !== undefined ? { end_ms: record.target.endMs } : {}),
      },
      ...(record.epistemicSummary ? { epistemic_summary: [...record.epistemicSummary] } : {}),
      ...(record.agentProvenance
        ? {
            agent_provenance: {
              ...(record.agentProvenance.agentIdentityId
                ? { agent_identity_id: record.agentProvenance.agentIdentityId }
                : {}),
              model: record.agentProvenance.model,
              model_version: record.agentProvenance.modelVersion,
              provider_or_runtime: record.agentProvenance.providerOrRuntime,
              harness: record.agentProvenance.harness,
              executed_at: toAuditumRfc3339(record.agentProvenance.executedAt),
              ...(record.agentProvenance.inputAssetSha256
                ? { input_asset_sha256: record.agentProvenance.inputAssetSha256.toLowerCase() }
                : {}),
              ...(record.agentProvenance.parameters
                ? { parameters: structuredClone(record.agentProvenance.parameters) }
                : {}),
              ...(record.agentProvenance.responsibleUserId
                ? { responsible_user_id: record.agentProvenance.responsibleUserId }
                : {}),
              ...(record.agentProvenance.responsiblePolicy
                ? { responsible_policy: record.agentProvenance.responsiblePolicy }
                : {}),
            },
          }
        : {}),
      statements: record.statements.map((statement) => ({
        id: statement.id,
        category: statement.category,
        body: statement.body,
        ...(statement.confidence !== undefined ? { confidence: statement.confidence } : {}),
        ...(statement.startMs !== undefined ? { start_ms: statement.startMs } : {}),
        ...(statement.endMs !== undefined ? { end_ms: statement.endMs } : {}),
      })),
      annotations: record.annotations.map((annotation) => ({
        id: annotation.id,
        target_asset_id: annotation.targetAssetId,
        start_ms: annotation.startMs,
        ...(annotation.endMs !== undefined ? { end_ms: annotation.endMs } : {}),
        body: annotation.body,
        motivation: annotation.motivation,
        epistemic_status: annotation.epistemicStatus,
        ...(annotation.confidence !== undefined ? { confidence: annotation.confidence } : {}),
        tags: [...annotation.tags],
        created_at: toAuditumRfc3339(annotation.createdAt),
        updated_at: toAuditumRfc3339(annotation.updatedAt),
      })),
      ...(record.customFields['cesta:auditumTiers']
        ? { auditum_tiers: structuredClone(record.customFields['cesta:auditumTiers']) }
        : {}),
      ...(record.customFields['cesta:auditumObservationMeta']
        ? {
            auditum_observation_meta: structuredClone(
              record.customFields['cesta:auditumObservationMeta'],
            ),
          }
        : {}),
      created_at: toAuditumRfc3339(record.createdAt),
      updated_at: toAuditumRfc3339(record.updatedAt),
      revision: record.revision,
    },
    ext: {
      [CESTA_AUDITUM_PROFILE]: {
        kind: 'listening_record',
        record_id: record.id,
      },
    },
  }
}

function restorePreservedTiers(
  rawTiers: unknown,
  observedAllowed: boolean,
  timeBasis: TimeBasis,
  mediaDuration: number | undefined,
  hiddenPlaceTokens: readonly string[],
): ObservationTier[] | undefined {
  if (!Array.isArray(rawTiers) || rawTiers.length === 0) return undefined
  const tiers: ObservationTier[] = []

  for (const rawTier of rawTiers) {
    if (!isRecord(rawTier)) continue
    const name = nonEmptyString(rawTier.name)
    if (!name || !Array.isArray(rawTier.events)) continue
    const events: TierEvent[] = []

    for (const rawEvent of rawTier.events) {
      if (!isRecord(rawEvent)) continue
      const label = nonEmptyString(rawEvent.label)
      if (!label) continue

      const valueStatus =
        typeof rawEvent.value_status === 'string' &&
        VALUE_STATUS_SET.has(rawEvent.value_status as ValueStatus)
          ? (rawEvent.value_status as ValueStatus)
          : undefined
      const isAbsentValue = valueStatus !== undefined && ABSENT_VALUE_STATUS_SET.has(valueStatus)
      const rawBasis =
        typeof rawEvent.basis === 'string' && CLAIM_BASIS_SET.has(rawEvent.basis as ClaimBasis)
          ? (rawEvent.basis as ClaimBasis)
          : undefined
      const basis = rawBasis === 'observed' && !observedAllowed ? ('inferred' as const) : rawBasis

      const startMs = finiteNumber(rawEvent.start_ms)
      const endMs = finiteNumber(rawEvent.end_ms)
      const canAnchorMs =
        timeBasis === 'media_offset_ms' &&
        startMs !== undefined &&
        startMs >= 0 &&
        (endMs === undefined || endMs >= startMs) &&
        (mediaDuration === undefined || (endMs ?? startMs) <= mediaDuration)

      const startUtc = nonEmptyString(rawEvent.start_utc)
      const endUtc = nonEmptyString(rawEvent.end_utc)
      const normalizedStartUtc = startUtc ? toAuditumRfc3339(startUtc) : undefined
      const normalizedEndUtc = endUtc ? toAuditumRfc3339(endUtc) : undefined
      const canAnchorUtc = timeBasis === 'utc_iso' && normalizedStartUtc !== undefined
      const canAnchorEndUtc =
        canAnchorUtc &&
        normalizedEndUtc !== undefined &&
        Date.parse(normalizedEndUtc) >= Date.parse(normalizedStartUtc!)

      const confidence = finiteNumber(rawEvent.confidence)
      const confidenceKind =
        typeof rawEvent.confidence_kind === 'string' &&
        CONFIDENCE_KIND_SET.has(rawEvent.confidence_kind as ConfidenceKind)
          ? (rawEvent.confidence_kind as ConfidenceKind)
          : undefined

      const absenceReason = nonEmptyString(rawEvent.absence_reason)
      const unit = nonEmptyString(rawEvent.unit)
      const uncertainty = nonEmptyString(rawEvent.uncertainty)
      const notes = nonEmptyString(rawEvent.notes)

      const event: TierEvent = {
        label: clampString(sanitizePublicFieldText(label, hiddenPlaceTokens), 1024),
        ...(canAnchorMs ? { start_ms: startMs } : {}),
        ...(canAnchorMs && endMs !== undefined ? { end_ms: endMs } : {}),
        ...(canAnchorUtc ? { start_utc: normalizedStartUtc } : {}),
        ...(canAnchorEndUtc ? { end_utc: normalizedEndUtc } : {}),
        ...(!isAbsentValue && Object.hasOwn(rawEvent, 'value') && rawEvent.value !== undefined
          ? { value: sanitizePublicValue(rawEvent.value, hiddenPlaceTokens) }
          : {}),
        ...(valueStatus ? { value_status: valueStatus } : {}),
        ...(unit
          ? { unit: clampString(sanitizePublicFieldText(unit, hiddenPlaceTokens), 64) }
          : {}),
        ...(isAbsentValue
          ? {
              absence_reason: clampString(
                sanitizePublicFieldText(
                  absenceReason ?? `Value is ${valueStatus}.`,
                  hiddenPlaceTokens,
                ),
                1024,
              ),
            }
          : absenceReason
            ? {
                absence_reason: clampString(
                  sanitizePublicFieldText(absenceReason, hiddenPlaceTokens),
                  1024,
                ),
              }
            : {}),
        ...(confidence !== undefined && confidence >= 0 && confidence <= 1 ? { confidence } : {}),
        ...(confidenceKind ? { confidence_kind: confidenceKind } : {}),
        ...(uncertainty
          ? {
              uncertainty: clampString(
                sanitizePublicFieldText(uncertainty, hiddenPlaceTokens),
                1024,
              ),
            }
          : {}),
        ...(basis ? { basis } : {}),
        ...(notes
          ? { notes: clampString(sanitizePublicFieldText(notes, hiddenPlaceTokens), 4096) }
          : {}),
      }
      events.push(event)
    }

    const description = nonEmptyString(rawTier.description)
    tiers.push({
      name: clampString(sanitizePublicFieldText(name, hiddenPlaceTokens), 128),
      ...(description
        ? {
            description: clampString(sanitizePublicFieldText(description, hiddenPlaceTokens), 1024),
          }
        : {}),
      events,
    })
  }

  return tiers.length > 0 ? tiers : undefined
}

function serializePreservedTiers(tiers: readonly ObservationTier[]): ObservationTier[] {
  return tiers.map((tier) => ({
    name: tier.name,
    ...(tier.description ? { description: tier.description } : {}),
    events: tier.events.map((event) => ({
      label: event.label,
      ...(event.start_ms !== undefined ? { start_ms: event.start_ms } : {}),
      ...(event.end_ms !== undefined ? { end_ms: event.end_ms } : {}),
      ...(event.start_utc ? { start_utc: event.start_utc } : {}),
      ...(event.end_utc ? { end_utc: event.end_utc } : {}),
      ...(Object.hasOwn(event, 'value') && event.value !== undefined
        ? { value: structuredClone(event.value) }
        : {}),
      ...(event.value_status ? { value_status: event.value_status } : {}),
      ...(event.unit ? { unit: event.unit } : {}),
      ...(event.absence_reason ? { absence_reason: event.absence_reason } : {}),
      ...(event.confidence !== undefined ? { confidence: event.confidence } : {}),
      ...(event.confidence_kind ? { confidence_kind: event.confidence_kind } : {}),
      ...(event.uncertainty ? { uncertainty: event.uncertainty } : {}),
      ...(event.basis ? { basis: event.basis } : {}),
      ...(event.notes ? { notes: event.notes } : {}),
    })),
  }))
}

/**
 * Convert a Cesta `Item` (sound assets, capture events with SPL/mic calibration,
 * privacy-scoped locations, human/model listening accounts, notes, and
 * non-destructive edit recipes) into an `@auditum/core`-compatible `AuditumBundleInput`.
 */
export async function cestaItemToAuditumBundleInput(
  item: Item,
  audioBytes?: CestaAudioBytesInput,
  options: CestaToAuditumOptions = {},
): Promise<AuditumBundleInput> {
  assertValidItem(item)

  if (options.projection === 'redacted') {
    throw new Error(
      "Direct projection 'redacted' is not allowed in cestaItemToAuditumBundleInput; build a 'full' or 'thin' bundle and project via projectAuditum() so a valid projection_receipt layer is emitted.",
    )
  }

  const authority = options.authority ?? 'cesta'
  const privatePlaceAudience = options.privatePlaceAudience ?? AUDITUM_PRIVATE_PLACE_AUDIENCE
  const privateListeningAudience =
    options.privateListeningAudience ?? AUDITUM_PRIVATE_LISTENING_AUDIENCE
  const privateMetadataAudience = options.privateMetadataAudience ?? AUDITUM_OWNER_LOCAL_AUDIENCE
  const includePrivateLocations = options.includePrivateLocations ?? true
  const includePrivateDisclosures = options.includePrivateDisclosures ?? true
  const hiddenPlaceTokens = collectHiddenLocationTokens(item)
  const orderedAssets = orderAssetsForAuditum(item.audioAssets)
  const primaryAsset = orderedAssets[0]

  if (options.projection === 'thin' && orderedAssets.length === 0) {
    throw new Error("Projection 'thin' requires at least one external Audio Asset.")
  }

  const effectiveMode: 'embedded' | 'external' =
    options.mode === 'sidecar' || options.mode === 'external'
      ? 'external'
      : options.mode === 'embedded'
        ? 'embedded'
        : audioBytes !== undefined
          ? 'embedded'
          : 'external'

  const media: MediaEntry[] = []
  const mediaFiles = new Map<string, Uint8Array>()
  const mediaIdByAssetId = new Map<StableId, MediaRefId>()
  const mediaAssetMap: Record<string, StableId> = {}
  const mediaDurationById = new Map<MediaRefId, number>()
  const mediaBindings: MediaBinding[] = []
  const verifiedByteDigests = new Set<string>()
  const accessibleDigests = new Set<string>()

  // Reserve all preserved absent media IDs first so embedded/external assets never
  // renumber onto an absent descriptor's media_id (for example absent m0 + embedded m1).
  const rawPreservedAbsences = Array.isArray(item.customFields['cesta:auditumAbsences'])
    ? item.customFields['cesta:auditumAbsences']
    : []
  const reservedAbsentMediaIds = new Set<MediaRefId>()
  for (const rawAbsence of rawPreservedAbsences) {
    if (!isRecord(rawAbsence)) continue
    const absenceMediaId = nonEmptyString(rawAbsence.media_id)
    if (absenceMediaId && MEDIA_ID_PATTERN.test(absenceMediaId)) {
      reservedAbsentMediaIds.add(absenceMediaId)
    }
  }

  const rawPreservedMediaIds = isRecord(item.customFields['cesta:auditumMediaIds'])
    ? item.customFields['cesta:auditumMediaIds']
    : {}
  const assignedMediaIds = new Set<MediaRefId>(reservedAbsentMediaIds)
  const reservedAssetMediaId = new Map<StableId, MediaRefId>()
  for (const asset of orderedAssets) {
    const preserved = nonEmptyString(rawPreservedMediaIds[asset.id])
    if (preserved && MEDIA_ID_PATTERN.test(preserved) && !assignedMediaIds.has(preserved)) {
      assignedMediaIds.add(preserved)
      reservedAssetMediaId.set(asset.id, preserved)
    }
  }
  let nextMediaCounter = 0
  const allocateMediaId = (assetId: StableId): MediaRefId => {
    const reserved = reservedAssetMediaId.get(assetId)
    if (reserved) return reserved
    while (assignedMediaIds.has(`m${nextMediaCounter}`)) {
      nextMediaCounter += 1
    }
    const candidate: MediaRefId = `m${nextMediaCounter}`
    nextMediaCounter += 1
    assignedMediaIds.add(candidate)
    return candidate
  }

  for (const asset of orderedAssets) {
    const mediaId = allocateMediaId(asset.id)
    mediaIdByAssetId.set(asset.id, mediaId)
    mediaAssetMap[mediaId] = asset.id
    if (asset.durationMs !== undefined) {
      mediaDurationById.set(mediaId, asset.durationMs)
    }

    const assetSha = asset.sha256.toLowerCase()
    const extPayload: Record<string, unknown> = {
      asset_id: asset.id,
      role: asset.role,
      ...(asset.sourceAssetId ? { source_asset_id: asset.sourceAssetId } : {}),
      ...(asset.editRecipeId ? { edit_recipe_id: asset.editRecipeId } : {}),
      original_filename: safeBasename(asset.originalFilename),
      ...(asset.container ? { container: asset.container } : {}),
      ...(asset.codec ? { codec: asset.codec } : {}),
      ...(asset.bitDepth !== undefined ? { bit_depth: asset.bitDepth } : {}),
      ...(asset.channelLayout ? { channel_layout: asset.channelLayout } : {}),
      ...(asset.embeddedCreatedAt
        ? { embedded_created_at: serializeSituatedDateSafe(asset.embeddedCreatedAt) }
        : {}),
      ingest_status: asset.ingestStatus,
      created_at: toAuditumRfc3339(asset.createdAt),
    }

    const providedBytes = resolveBytesForAsset(asset, primaryAsset?.id, audioBytes)

    if (options.projection === 'absent') {
      media.push({
        id: mediaId,
        status: 'absent',
        absence_kind: 'unavailable',
        attributed_to: authority,
      })
      continue
    }

    if (effectiveMode === 'embedded' && providedBytes !== undefined) {
      const actualSha = await sha256Hex(providedBytes)
      if (actualSha !== assetSha || providedBytes.byteLength !== asset.fileSizeBytes) {
        throw new Error(
          `Audio payload for Asset ${asset.id} does not match recorded size (${asset.fileSizeBytes}) and SHA-256 (${assetSha}).`,
        )
      }
      verifiedByteDigests.add(actualSha)
      accessibleDigests.add(actualSha)
      const ext = extensionForAsset(asset)
      const relPath = `media/sha256/${actualSha}.${ext}`
      mediaFiles.set(relPath, providedBytes)

      const entry: EmbeddedMediaEntry = {
        id: mediaId,
        status: 'embedded',
        sha256: actualSha,
        bytes: providedBytes.byteLength,
        mime: asset.mimeType,
        path: relPath,
        ...(asset.durationMs !== undefined ? { duration_ms: asset.durationMs } : {}),
        ...(asset.sampleRateHz !== undefined ? { sample_rate_hz: asset.sampleRateHz } : {}),
        ...(asset.channels !== undefined ? { channels: asset.channels } : {}),
        ext: { [CESTA_AUDITUM_PROFILE]: extPayload },
      }
      media.push(entry)
      mediaBindings.push({
        media_id: mediaId,
        sha256: actualSha,
        byte_length: providedBytes.byteLength,
        mime_type: asset.mimeType,
      })
    } else {
      if (providedBytes !== undefined) {
        const actualSha = await sha256Hex(providedBytes)
        if (actualSha !== assetSha || providedBytes.byteLength !== asset.fileSizeBytes) {
          throw new Error(
            `Audio payload for Asset ${asset.id} does not match recorded size (${asset.fileSizeBytes}) and SHA-256 (${assetSha}).`,
          )
        }
        verifiedByteDigests.add(actualSha)
      }
      const extraResolvers = [
        ...(options.externalResolvers?.[asset.id] ?? []),
        ...(options.externalResolvers?.[assetSha] ?? []),
      ]
      for (const uri of extraResolvers) {
        if (!isSafePublicResolverUri(uri, assetSha)) {
          throw new Error(`Unsafe external resolver URI for Asset ${asset.id}: ${uri}`)
        }
      }
      const resolvers = [...new Set([`cas:sha256:${assetSha}`, ...extraResolvers])]
      accessibleDigests.add(assetSha)
      const entry: ExternalMediaEntry = {
        id: mediaId,
        status: 'external',
        sha256: assetSha,
        bytes: asset.fileSizeBytes,
        mime: asset.mimeType,
        resolvers,
        ...(asset.durationMs !== undefined ? { duration_ms: asset.durationMs } : {}),
        ...(asset.sampleRateHz !== undefined ? { sample_rate_hz: asset.sampleRateHz } : {}),
        ...(asset.channels !== undefined ? { channels: asset.channels } : {}),
        ext: { [CESTA_AUDITUM_PROFILE]: extPayload },
      }
      media.push(entry)
      mediaBindings.push({
        media_id: mediaId,
        sha256: assetSha,
        byte_length: asset.fileSizeBytes,
        mime_type: asset.mimeType,
      })
    }
  }

  // Restore preserved absent/withheld/ephemeral_local media descriptors (including
  // temporal bounds such as duration_ms) so media_offset_ms observations remain anchored.
  const mediaIdsInManifest = new Set<MediaRefId>(media.map((entry) => entry.id))
  for (const rawAbsence of rawPreservedAbsences) {
    if (!isRecord(rawAbsence)) continue
    const absenceMediaId = nonEmptyString(rawAbsence.media_id)
    if (!absenceMediaId || !MEDIA_ID_PATTERN.test(absenceMediaId)) continue
    if (mediaIdsInManifest.has(absenceMediaId)) continue
    const rawStatus = rawAbsence.status
    if (rawStatus !== 'absent' && rawStatus !== 'withheld' && rawStatus !== 'ephemeral_local') {
      continue
    }
    const absenceKind: AbsenceKind =
      typeof rawAbsence.absence_kind === 'string' &&
      ABSENCE_KIND_SET.has(rawAbsence.absence_kind as AbsenceKind)
        ? (rawAbsence.absence_kind as AbsenceKind)
        : 'unavailable'
    const attributedTo = clampString(
      sanitizePublicFieldText(
        nonEmptyString(rawAbsence.attributed_to) ?? authority,
        hiddenPlaceTokens,
      ) || authority,
      512,
    )
    const durationMs = finiteNumber(rawAbsence.duration_ms)
    const sampleRateHz = finiteNumber(rawAbsence.sample_rate_hz)
    const channels = finiteNumber(rawAbsence.channels)
    const bytes = finiteNumber(rawAbsence.bytes)
    const rawSha = nonEmptyString(rawAbsence.sha256)?.toLowerCase()
    const safeSha =
      rawSha && SHA256_HEX_PATTERN.test(rawSha) && !accessibleDigests.has(rawSha)
        ? rawSha
        : undefined
    const rawMime = nonEmptyString(rawAbsence.mime)
    const safeMime =
      rawMime && rawMime.length >= 3 && rawMime.length <= 255 && !containsUnsafeLocator(rawMime)
        ? rawMime
        : undefined
    const rawNote = nonEmptyString(rawAbsence.note)
    const safeNote = rawNote
      ? clampString(sanitizePublicFieldText(rawNote, hiddenPlaceTokens), 2048)
      : undefined

    const baseAbsentFields = {
      id: absenceMediaId,
      absence_kind: absenceKind,
      attributed_to: attributedTo,
      ...(durationMs !== undefined && durationMs >= 0 ? { duration_ms: durationMs } : {}),
      ...(sampleRateHz !== undefined && sampleRateHz > 0 ? { sample_rate_hz: sampleRateHz } : {}),
      ...(channels !== undefined && Number.isInteger(channels) && channels >= 1
        ? { channels }
        : {}),
      ...(safeSha ? { sha256: safeSha } : {}),
      ...(bytes !== undefined && Number.isSafeInteger(bytes) && bytes >= 0 ? { bytes } : {}),
      ...(safeMime ? { mime: safeMime } : {}),
      ...(safeNote ? { note: safeNote } : {}),
    }

    const absentEntry: EphemeralLocalMediaEntry | WithheldOrAbsentMediaEntry =
      rawStatus === 'ephemeral_local'
        ? { status: 'ephemeral_local', ...baseAbsentFields }
        : { status: rawStatus, ...baseAbsentFields }

    media.push(absentEntry)
    mediaIdsInManifest.add(absenceMediaId)
    if (durationMs !== undefined && durationMs >= 0) {
      mediaDurationById.set(absenceMediaId, durationMs)
    }
  }

  const hasEmbedded = media.some((entry) => entry.status === 'embedded')
  const hasExternal = media.some((entry) => entry.status === 'external')
  const targetProjection: Projection =
    options.projection ?? (!hasEmbedded && hasExternal ? 'thin' : 'full')

  // Partition listening records into public observations vs isolated private disclosures.
  const orderedRecords = sortListeningRecordsTopologically(item.listeningRecords)
  const publicRecords: ListeningRecord[] = []
  const privateRecords: ListeningRecord[] = []
  for (const record of orderedRecords) {
    if (isPublicListeningRecord(record, item, options)) {
      publicRecords.push(record)
    } else {
      privateRecords.push(record)
    }
  }

  const publicListeningLocationIds = new Set(
    publicRecords
      .map((record) => record.locationId)
      .filter((id): id is StableId => id !== undefined),
  )

  const disclosuresById = new Map<Sha256Ref, AuditumDisclosure>()
  const locationDisclosureIdByLocationId = new Map<StableId, Sha256Ref>()
  const encounterDisclosureIds = new Set<Sha256Ref>()
  const publicLocationEntries: Record<string, unknown>[] = []
  const coarseRegions: string[] = []
  const locationById = new Map(item.locations.map((loc) => [loc.id, loc]))

  for (const location of item.locations) {
    const publicLoc = buildPublicLocationEntry(location, item.rights.publicLocationPolicy)
    if (publicLoc) {
      publicLocationEntries.push(publicLoc.publicLocation)
      coarseRegions.push(publicLoc.summary)
    }

    if (includePrivateLocations && targetProjection !== 'absent') {
      const disclosure = buildPrivateLocationDisclosure(location, privatePlaceAudience, authority)
      const computed = await computeAuditumDisclosureId(disclosure)
      disclosuresById.set(computed.id, disclosure)
      locationDisclosureIdByLocationId.set(location.id, computed.id)
      // Attach capture/route/general/private-listening locations to encounter so no
      // disclosure is orphaned; public listening locations attach to their observation.
      if (location.role !== 'listening' || !publicListeningLocationIds.has(location.id)) {
        encounterDisclosureIds.add(computed.id)
      }
    }
  }

  // Isolate non-public listening accounts in Merkle-isolated disclosures referenced by encounter.
  if (includePrivateDisclosures && targetProjection !== 'absent') {
    for (const record of privateRecords) {
      const authorship = listeningRecordAuthorship(record)
      const disclosure = buildPrivateListeningDisclosure(
        record,
        authorship,
        privateListeningAudience,
        authority,
      )
      const computed = await computeAuditumDisclosureId(disclosure)
      disclosuresById.set(computed.id, disclosure)
      encounterDisclosureIds.add(computed.id)
    }
  }

  // Partition CaptureEvent equipment strictly via public allowlist and isolate secrets/hidden place notes.
  const sanitizedCaptureEvents: Record<string, unknown>[] = []
  const publicEquipmentByEventId = new Map<StableId, Record<string, unknown>>()
  const publicFieldContextByEventId = new Map<StableId, string | undefined>()

  for (const event of item.captureEvents) {
    const captureLoc = event.locationId ? locationById.get(event.locationId) : undefined
    const effectiveCapturePrivacy: LocationPrivacy = captureLoc
      ? strictestLocationPrivacy(captureLoc.privacy, item.rights.publicLocationPolicy)
      : item.rights.publicLocationPolicy
    const hidePlaceDetails = effectiveCapturePrivacy === 'hidden'

    const { publicEquipment, privateEquipment } = partitionCaptureEquipment(event.equipment, {
      hiddenPlaceTokens,
    })
    publicEquipmentByEventId.set(event.id, publicEquipment)

    const rawFieldContext = event.fieldContext?.trim()
    const fieldContextIsSensitive =
      Boolean(rawFieldContext) &&
      (hidePlaceDetails ||
        containsSecretMarker(rawFieldContext!) ||
        containsUnsafeLocator(rawFieldContext!) ||
        containsCoordinates(rawFieldContext!) ||
        containsHiddenPlaceText(rawFieldContext!, hiddenPlaceTokens))
    const publicFieldContext =
      rawFieldContext && !fieldContextIsSensitive
        ? sanitizePublicFieldText(rawFieldContext, hiddenPlaceTokens)
        : undefined
    publicFieldContextByEventId.set(event.id, publicFieldContext)

    const hasPrivateCapturePayload =
      Object.keys(privateEquipment).length > 0 ||
      fieldContextIsSensitive ||
      (hidePlaceDetails && Boolean(event.locationId))

    if (hasPrivateCapturePayload && includePrivateDisclosures && targetProjection !== 'absent') {
      const captureDisclosure: AuditumDisclosure = {
        schema: 'auditum.disclosure/1',
        audience: privateMetadataAudience,
        category: 'private_note',
        created_at: toAuditumRfc3339(event.createdAt),
        redaction_hint: {
          absence_kind: 'unavailable',
          subject: `capture_metadata:${event.id}`,
          attributed_to: authority,
        },
        payload: {
          capture_event_id: event.id,
          ...(Object.keys(privateEquipment).length > 0 ? { equipment: privateEquipment } : {}),
          ...(fieldContextIsSensitive && rawFieldContext ? { field_context: rawFieldContext } : {}),
          ...(hidePlaceDetails && event.locationId ? { location_id: event.locationId } : {}),
        },
        ext: {
          [CESTA_AUDITUM_PROFILE]: {
            kind: 'capture_metadata',
            capture_event_id: event.id,
          },
        },
      }
      const computed = await computeAuditumDisclosureId(captureDisclosure)
      disclosuresById.set(computed.id, captureDisclosure)
      encounterDisclosureIds.add(computed.id)
    }

    const splOffsetDb = finiteNumber(publicEquipment.splOffsetDb)
    sanitizedCaptureEvents.push({
      id: event.id,
      asset_id: event.assetId,
      ...(event.startedAt ? { started_at: serializeSituatedDateSafe(event.startedAt) } : {}),
      ...(!hidePlaceDetails && event.locationId ? { location_id: event.locationId } : {}),
      recordist_identity_ids: [...event.recordistIdentityIds],
      equipment: publicEquipment,
      ...(splOffsetDb !== undefined ? { spl_offset_db: splOffsetDb } : {}),
      ...(publicFieldContext ? { field_context: publicFieldContext } : {}),
      created_at: toAuditumRfc3339(event.createdAt),
      updated_at: toAuditumRfc3339(event.updatedAt),
      revision: event.revision,
    })
  }

  const primaryCaptureEvent =
    (primaryAsset
      ? item.captureEvents.find((event) => event.assetId === primaryAsset.id)
      : undefined) ?? item.captureEvents[0]

  const primaryPublicEquipment = primaryCaptureEvent
    ? (publicEquipmentByEventId.get(primaryCaptureEvent.id) ?? {})
    : {}
  const primaryPublicFieldContext = primaryCaptureEvent
    ? publicFieldContextByEventId.get(primaryCaptureEvent.id)
    : undefined

  const environment: EncounterEnvironment = {
    ...(coarseRegions.length > 0
      ? { coarse_region: clampString([...new Set(coarseRegions)].join('; '), 256) }
      : {}),
    ...(item.acousticEnvironment ? { setting: item.acousticEnvironment } : {}),
    ...(primaryPublicFieldContext ? { notes: clampString(primaryPublicFieldContext, 2048) } : {}),
  }

  const captureApparatus = buildCaptureApparatus(
    primaryPublicEquipment,
    primaryPublicFieldContext,
    primaryAsset,
    hiddenPlaceTokens,
  )

  const occurredAt =
    primaryCaptureEvent?.startedAt?.utc ?? primaryAsset?.embeddedCreatedAt?.utc ?? undefined
  const timeZone =
    primaryCaptureEvent?.startedAt?.timeZone ??
    primaryAsset?.embeddedCreatedAt?.timeZone ??
    undefined

  const safeSummary = sanitizePublicFieldText(transferSummary(item), hiddenPlaceTokens)

  const encounterLayer: EncounterLayer = {
    schema: 'auditum.layer/1',
    kind: 'encounter',
    parent_ids: [],
    created_at: toAuditumRfc3339(item.createdAt),
    subject: clampString(
      sanitizePublicFieldText(item.title, hiddenPlaceTokens) || 'Untitled Cesta Item',
      2048,
    ),
    ...(occurredAt ? { occurred_at: toAuditumRfc3339(occurredAt) } : {}),
    ...(timeZone ? { time_zone: clampString(timeZone, 128) } : {}),
    ...(media.length > 0
      ? { media_refs: media.map((entry) => entry.id) }
      : {
          media_absence: {
            absence_kind: 'non_audio',
            subject: 'item audio',
            attributed_to: authority,
            note: 'Listening-only Cesta Item without attached Audio Assets.',
          },
        }),
    ...(options.includeMediaBindings !== false && mediaBindings.length > 0
      ? { media_bindings: mediaBindings }
      : {}),
    ...(captureApparatus ? { capture_apparatus: captureApparatus } : {}),
    ...(Object.keys(environment).length > 0 ? { environment } : {}),
    ...(encounterDisclosureIds.size > 0 ? { disclosures: [...encounterDisclosureIds].sort() } : {}),
    ext: {
      [CESTA_AUDITUM_PROFILE]: {
        item_id: item.id,
        workspace_id: item.workspaceId,
        project_id: item.projectId,
        ...(item.activityId ? { activity_id: item.activityId } : {}),
        owner_user_id: item.ownerUserId,
        created_by_user_id: item.createdByUserId,
        status: item.status,
        visibility: item.visibility,
        language: item.language,
        ...(safeSummary ? { summary: safeSummary } : {}),
        tags: item.tags
          .map((tag) => sanitizePublicFieldText(tag, hiddenPlaceTokens))
          .filter((t) => t.length > 0),
        ...(item.recordingCategory ? { recording_category: item.recordingCategory } : {}),
        ...(item.acousticEnvironment ? { acoustic_environment: item.acousticEnvironment } : {}),
        ...(item.institutionalCode
          ? {
              institutional_code: sanitizePublicFieldText(
                item.institutionalCode,
                hiddenPlaceTokens,
              ),
            }
          : {}),
        contributors: item.contributors.map((contributor) => ({
          actor_id: contributor.actorId,
          ...(contributor.userId ? { user_id: contributor.userId } : {}),
          roles: [...contributor.roles],
        })),
        rights: {
          ...(item.rights.rightsHolder
            ? {
                rights_holder: sanitizePublicFieldText(item.rights.rightsHolder, hiddenPlaceTokens),
              }
            : {}),
          license: normalizeLicense(item.rights.license),
          consent_status: item.rights.consentStatus,
          sensitivity: item.rights.sensitivity,
          publication_allowed: item.rights.publicationAllowed,
          machine_processing_allowed: item.rights.machineProcessingAllowed,
          public_location_policy: item.rights.publicLocationPolicy,
          ...(item.rights.downloadPolicy ? { download_policy: item.rights.downloadPolicy } : {}),
        },
        media_asset_map: mediaAssetMap,
        capture_events: sanitizedCaptureEvents,
        public_locations: publicLocationEntries,
        updated_at: toAuditumRfc3339(item.updatedAt),
        ...(item.publishedAt ? { published_at: toAuditumRfc3339(item.publishedAt) } : {}),
        revision: item.revision,
      },
    },
  }

  const genesisComputed = await computeAuditumLayerId(encounterLayer)
  const genesisId = genesisComputed.id
  const layers: AuditumLayer[] = [encounterLayer]

  // Append-only public Observation layers for approved/public Listening Records only.
  const observationLayerIdByRecordId = new Map<StableId, Sha256Ref>()
  for (const record of publicRecords) {
    const authorship = listeningRecordAuthorship(record)
    const previousLayerId = record.revisesRecordId
      ? observationLayerIdByRecordId.get(record.revisesRecordId)
      : undefined
    const parentIds: Sha256Ref[] = previousLayerId ? [previousLayerId] : [genesisId]

    const obsMeta = isRecord(record.customFields['cesta:auditumObservationMeta'])
      ? record.customFields['cesta:auditumObservationMeta']
      : undefined

    const targetAssetId = record.target.assetId ?? record.annotations[0]?.targetAssetId ?? undefined
    const preservedMediaRef =
      typeof obsMeta?.media_ref === 'string' && mediaIdsInManifest.has(obsMeta.media_ref)
        ? obsMeta.media_ref
        : undefined
    const mediaRef =
      (targetAssetId ? mediaIdByAssetId.get(targetAssetId) : undefined) ?? preservedMediaRef
    const mediaDuration = mediaRef ? mediaDurationById.get(mediaRef) : undefined

    const preservedTimeBasis: TimeBasis | undefined =
      obsMeta?.time_basis === 'media_offset_ms' ||
      obsMeta?.time_basis === 'utc_iso' ||
      obsMeta?.time_basis === 'unanchored'
        ? obsMeta.time_basis
        : undefined

    let timeBasis: TimeBasis
    if (preservedTimeBasis === 'utc_iso') {
      timeBasis = 'utc_iso'
    } else if (preservedTimeBasis === 'media_offset_ms') {
      timeBasis = mediaRef ? 'media_offset_ms' : 'unanchored'
    } else if (preservedTimeBasis === 'unanchored') {
      timeBasis = 'unanchored'
    } else {
      timeBasis = mediaRef ? 'media_offset_ms' : 'unanchored'
    }

    const preservedClaimPermissions = extractClaimPermissions(obsMeta?.claim_permissions)
    const hadExplicitClaimPermissions =
      preservedClaimPermissions !== undefined || obsMeta?.has_claim_permissions === true
    const claimPermissions: ClaimPermissions | undefined = preservedClaimPermissions
      ? preservedClaimPermissions
      : obsMeta && !hadExplicitClaimPermissions
        ? undefined
        : {
            heard_allowed: authorship === 'human',
            measured_allowed: true,
            inferred_allowed: true,
            interpreted_allowed: true,
            speculative_allowed: true,
          }
    const observedAllowed = claimPermissions ? claimPermissions.heard_allowed !== false : true

    const preservedTiers = restorePreservedTiers(
      record.customFields['cesta:auditumTiers'],
      observedAllowed,
      timeBasis,
      mediaDuration,
      hiddenPlaceTokens,
    )

    let tiers: ObservationTier[]
    if (preservedTiers) {
      tiers = preservedTiers
    } else {
      tiers = []
      if (record.statements.length > 0) {
        const events: TierEvent[] = record.statements.map((statement) => {
          const canAnchor =
            timeBasis === 'media_offset_ms' &&
            statement.startMs !== undefined &&
            statement.startMs >= 0 &&
            (statement.endMs === undefined || statement.endMs >= statement.startMs) &&
            (mediaDuration === undefined || (statement.endMs ?? statement.startMs) <= mediaDuration)
          return {
            label: clampString(sanitizePublicFieldText(statement.body, hiddenPlaceTokens), 1024),
            ...(canAnchor ? { start_ms: statement.startMs } : {}),
            ...(canAnchor && statement.endMs !== undefined ? { end_ms: statement.endMs } : {}),
            ...(statement.confidence !== undefined
              ? { confidence: statement.confidence, confidence_kind: 'uncalibrated_score' as const }
              : {}),
            basis: epistemicToClaimBasis(statement.category, authorship),
          }
        })
        tiers.push({ name: 'statements', events })
      }

      if (record.annotations.length > 0) {
        const events: TierEvent[] = record.annotations.map((annotation) => {
          const sameAsset = targetAssetId === annotation.targetAssetId
          const canAnchor =
            timeBasis === 'media_offset_ms' &&
            sameAsset &&
            annotation.startMs >= 0 &&
            (annotation.endMs === undefined || annotation.endMs >= annotation.startMs) &&
            (mediaDuration === undefined ||
              (annotation.endMs ?? annotation.startMs) <= mediaDuration)
          return {
            label: clampString(sanitizePublicFieldText(annotation.body, hiddenPlaceTokens), 1024),
            ...(canAnchor ? { start_ms: annotation.startMs } : {}),
            ...(canAnchor && annotation.endMs !== undefined ? { end_ms: annotation.endMs } : {}),
            ...(annotation.confidence !== undefined
              ? {
                  confidence: annotation.confidence,
                  confidence_kind: 'uncalibrated_score' as const,
                }
              : {}),
            basis: epistemicToClaimBasis(annotation.epistemicStatus, authorship),
            ...(annotation.tags.length > 0
              ? {
                  notes: clampString(
                    `tags: ${annotation.tags
                      .map((tag) => sanitizePublicFieldText(tag, hiddenPlaceTokens))
                      .join(', ')}`,
                    4096,
                  ),
                }
              : {}),
          }
        })
        tiers.push({ name: 'annotations', events })
      }

      if (tiers.length === 0) {
        tiers.push({
          name: 'account',
          events: [
            {
              label: clampString(
                sanitizePublicFieldText(record.title ?? record.body, hiddenPlaceTokens) ||
                  'Observation',
                1024,
              ),
              basis: observedAllowed ? 'observed' : 'inferred',
            },
          ],
        })
      }
    }

    const observationDisclosureIds = new Set<Sha256Ref>()
    const listeningDisclosureId = record.locationId
      ? locationDisclosureIdByLocationId.get(record.locationId)
      : undefined
    if (listeningDisclosureId) {
      observationDisclosureIds.add(listeningDisclosureId)
    }

    let apparatus: ObservationApparatus | undefined
    let publicAgentParams: Record<string, unknown> | undefined
    if (record.agentProvenance) {
      const prov = record.agentProvenance
      apparatus = {
        name: clampString(sanitizePublicFieldText(prov.harness, hiddenPlaceTokens), 256),
        version: clampString(sanitizePublicFieldText(prov.modelVersion, hiddenPlaceTokens), 128),
        provider_id: clampString(
          sanitizePublicFieldText(prov.providerOrRuntime, hiddenPlaceTokens),
          128,
        ),
        model_id: clampString(sanitizePublicFieldText(prov.model, hiddenPlaceTokens), 256),
        ...(prov.inputAssetSha256 && SHA256_HEX_PATTERN.test(prov.inputAssetSha256)
          ? { input_sha256: prov.inputAssetSha256.toLowerCase() }
          : {}),
        ...(prov.responsiblePolicy
          ? {
              notes: clampString(
                sanitizePublicFieldText(prov.responsiblePolicy, hiddenPlaceTokens),
                2048,
              ),
            }
          : {}),
      }

      if (prov.parameters) {
        const partitioned = partitionAgentParameters(prov.parameters, { hiddenPlaceTokens })
        if (Object.keys(partitioned.publicParameters).length > 0) {
          publicAgentParams = partitioned.publicParameters
        }
        if (
          Object.keys(partitioned.privateParameters).length > 0 &&
          includePrivateDisclosures &&
          targetProjection !== 'absent'
        ) {
          const paramDisclosure: AuditumDisclosure = {
            schema: 'auditum.disclosure/1',
            audience: privateMetadataAudience,
            category: 'private_note',
            created_at: toAuditumRfc3339(record.createdAt),
            redaction_hint: {
              absence_kind: 'unavailable',
              subject: `agent_parameters:${record.id}`,
              attributed_to: authority,
            },
            payload: {
              record_id: record.id,
              parameters: partitioned.privateParameters,
            },
            ext: {
              [CESTA_AUDITUM_PROFILE]: {
                kind: 'agent_parameters',
                record_id: record.id,
              },
            },
          }
          const computed = await computeAuditumDisclosureId(paramDisclosure)
          disclosuresById.set(computed.id, paramDisclosure)
          observationDisclosureIds.add(computed.id)
        }
      }
    }

    const targetedAsset = targetAssetId
      ? item.audioAssets.find((asset) => asset.id === targetAssetId)
      : undefined

    // Only assert binding_basis: "verified" when actual audio bytes matching this
    // exact SHA-256 digest were verified in this export call.
    const submittedSha =
      record.agentProvenance?.inputAssetSha256 &&
      SHA256_HEX_PATTERN.test(record.agentProvenance.inputAssetSha256)
        ? record.agentProvenance.inputAssetSha256.toLowerCase()
        : undefined
    const isVerifiedInputBinding =
      submittedSha !== undefined &&
      verifiedByteDigests.has(submittedSha) &&
      (!targetedAsset || targetedAsset.sha256.toLowerCase() === submittedSha)

    const readingConvention =
      isRecord(obsMeta?.reading_convention) &&
      nonEmptyString(obsMeta.reading_convention.id) &&
      nonEmptyString(obsMeta.reading_convention.revision)
        ? ({
            id: clampString(
              sanitizePublicFieldText(obsMeta.reading_convention.id as string, hiddenPlaceTokens),
              128,
            ),
            revision: clampString(
              sanitizePublicFieldText(
                obsMeta.reading_convention.revision as string,
                hiddenPlaceTokens,
              ),
              64,
            ),
          } satisfies ReadingConvention)
        : undefined

    const orientationSha =
      typeof obsMeta?.orientation_sha256 === 'string' &&
      SHA256_HEX_PATTERN.test(obsMeta.orientation_sha256)
        ? obsMeta.orientation_sha256.toLowerCase()
        : undefined

    const limits = Array.isArray(obsMeta?.limits)
      ? obsMeta.limits
          .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
          .map((entry) => clampString(sanitizePublicFieldText(entry, hiddenPlaceTokens), 1024))
      : undefined

    const listeningLoc = record.locationId ? locationById.get(record.locationId) : undefined
    const effectiveListeningPrivacy: LocationPrivacy = listeningLoc
      ? strictestLocationPrivacy(listeningLoc.privacy, item.rights.publicLocationPolicy)
      : item.rights.publicLocationPolicy
    const hideListeningPlaceDetails = effectiveListeningPrivacy === 'hidden'

    const rawRecordContext = record.context?.trim()
    const recordContextIsSensitive =
      Boolean(rawRecordContext) &&
      (hideListeningPlaceDetails ||
        containsSecretMarker(rawRecordContext!) ||
        containsUnsafeLocator(rawRecordContext!) ||
        containsCoordinates(rawRecordContext!) ||
        containsHiddenPlaceText(rawRecordContext!, hiddenPlaceTokens))
    const publicRecordContext =
      rawRecordContext && !recordContextIsSensitive
        ? sanitizePublicFieldText(rawRecordContext, hiddenPlaceTokens)
        : undefined

    if (recordContextIsSensitive && includePrivateDisclosures && targetProjection !== 'absent') {
      const contextDisclosure: AuditumDisclosure = {
        schema: 'auditum.disclosure/1',
        audience: privateMetadataAudience,
        category: 'private_note',
        created_at: toAuditumRfc3339(record.createdAt),
        redaction_hint: {
          absence_kind: 'unavailable',
          subject: `observation_context:${record.id}`,
          attributed_to: authority,
        },
        payload: {
          record_id: record.id,
          context: rawRecordContext!,
        },
        ext: {
          [CESTA_AUDITUM_PROFILE]: {
            kind: 'observation_context',
            record_id: record.id,
          },
        },
      }
      const computed = await computeAuditumDisclosureId(contextDisclosure)
      disclosuresById.set(computed.id, contextDisclosure)
      observationDisclosureIds.add(computed.id)
    }

    const observationLayer: ObservationLayer = {
      schema: 'auditum.layer/1',
      kind: 'observation',
      parent_ids: parentIds,
      created_at: toAuditumRfc3339(record.createdAt),
      listener: actorForListeningRecord(
        record,
        authorship,
        options.actorLabels,
        obsMeta,
        hiddenPlaceTokens,
      ),
      time_basis: timeBasis,
      ...(mediaRef ? { media_ref: mediaRef } : {}),
      ...(apparatus ? { apparatus } : {}),
      ...(record.method
        ? {
            listening_mode: clampString(
              sanitizePublicFieldText(record.method, hiddenPlaceTokens),
              128,
            ),
          }
        : {}),
      ...(readingConvention ? { reading_convention: readingConvention } : {}),
      ...(orientationSha ? { orientation_sha256: orientationSha } : {}),
      target_kind: mediaRef ? 'media' : previousLayerId ? 'layer' : 'media',
      ...(previousLayerId
        ? {
            context_policy: 'informed' as const,
            context_layer_ids: [previousLayerId],
          }
        : {
            context_policy: 'independent' as const,
          }),
      ...(authorship === 'machine' && record.agentProvenance
        ? {
            input_rendition: {
              ...(submittedSha ? { submitted_sha256: submittedSha } : {}),
              binding_basis: isVerifiedInputBinding ? ('verified' as const) : ('unknown' as const),
              representation_form: 'waveform' as const,
              ...(targetedAsset?.sampleRateHz !== undefined
                ? { sample_rate_hz: Math.round(targetedAsset.sampleRateHz) }
                : {}),
              ...(targetedAsset?.channels !== undefined
                ? { channels: targetedAsset.channels }
                : {}),
            },
            telemetry: { status: 'complete' as const },
          }
        : {}),
      ...(claimPermissions ? { claim_permissions: claimPermissions } : {}),
      tiers,
      summary: clampString(sanitizePublicFieldText(record.body, hiddenPlaceTokens), 8192),
      ...(limits && limits.length > 0 ? { limits } : {}),
      ...(observationDisclosureIds.size > 0
        ? { disclosures: [...observationDisclosureIds].sort() }
        : {}),
      ext: {
        [CESTA_AUDITUM_PROFILE]: {
          record_id: record.id,
          item_id: record.itemId,
          author_identity_id: record.authorIdentityId,
          actor_kind: record.actorKind,
          authorship,
          ...(record.revisesRecordId ? { revises_record_id: record.revisesRecordId } : {}),
          ...(record.title
            ? { title: sanitizePublicFieldText(record.title, hiddenPlaceTokens) }
            : {}),
          language: record.language,
          visibility: record.visibility,
          ...(record.method
            ? { method: sanitizePublicFieldText(record.method, hiddenPlaceTokens) }
            : {}),
          ...(publicRecordContext ? { context: publicRecordContext } : {}),
          ...(record.listenedAt
            ? { listened_at: serializeSituatedDateSafe(record.listenedAt) }
            : {}),
          ...(!hideListeningPlaceDetails && record.locationId
            ? { location_id: record.locationId }
            : {}),
          target: {
            type: record.target.type,
            ...(record.target.assetId ? { asset_id: record.target.assetId } : {}),
            ...(record.target.startMs !== undefined ? { start_ms: record.target.startMs } : {}),
            ...(record.target.endMs !== undefined ? { end_ms: record.target.endMs } : {}),
          },
          ...(record.epistemicSummary ? { epistemic_summary: [...record.epistemicSummary] } : {}),
          ...(record.agentProvenance
            ? {
                agent_provenance: {
                  ...(record.agentProvenance.agentIdentityId
                    ? { agent_identity_id: record.agentProvenance.agentIdentityId }
                    : {}),
                  model: sanitizePublicFieldText(record.agentProvenance.model, hiddenPlaceTokens),
                  model_version: sanitizePublicFieldText(
                    record.agentProvenance.modelVersion,
                    hiddenPlaceTokens,
                  ),
                  provider_or_runtime: sanitizePublicFieldText(
                    record.agentProvenance.providerOrRuntime,
                    hiddenPlaceTokens,
                  ),
                  harness: sanitizePublicFieldText(
                    record.agentProvenance.harness,
                    hiddenPlaceTokens,
                  ),
                  executed_at: toAuditumRfc3339(record.agentProvenance.executedAt),
                  ...(record.agentProvenance.inputAssetSha256
                    ? { input_asset_sha256: record.agentProvenance.inputAssetSha256.toLowerCase() }
                    : {}),
                  ...(publicAgentParams ? { parameters: publicAgentParams } : {}),
                  ...(record.agentProvenance.responsibleUserId
                    ? { responsible_user_id: record.agentProvenance.responsibleUserId }
                    : {}),
                  ...(record.agentProvenance.responsiblePolicy
                    ? {
                        responsible_policy: sanitizePublicFieldText(
                          record.agentProvenance.responsiblePolicy,
                          hiddenPlaceTokens,
                        ),
                      }
                    : {}),
                },
              }
            : {}),
          statements: record.statements.map((statement) => ({
            id: statement.id,
            category: statement.category,
            body: sanitizePublicFieldText(statement.body, hiddenPlaceTokens),
            ...(statement.confidence !== undefined ? { confidence: statement.confidence } : {}),
            ...(statement.startMs !== undefined ? { start_ms: statement.startMs } : {}),
            ...(statement.endMs !== undefined ? { end_ms: statement.endMs } : {}),
          })),
          annotations: record.annotations.map((annotation) => ({
            id: annotation.id,
            target_asset_id: annotation.targetAssetId,
            start_ms: annotation.startMs,
            ...(annotation.endMs !== undefined ? { end_ms: annotation.endMs } : {}),
            body: sanitizePublicFieldText(annotation.body, hiddenPlaceTokens),
            motivation: annotation.motivation,
            epistemic_status: annotation.epistemicStatus,
            ...(annotation.confidence !== undefined ? { confidence: annotation.confidence } : {}),
            tags: annotation.tags
              .map((tag) => sanitizePublicFieldText(tag, hiddenPlaceTokens))
              .filter((t) => t.length > 0),
            created_at: toAuditumRfc3339(annotation.createdAt),
            updated_at: toAuditumRfc3339(annotation.updatedAt),
          })),
          updated_at: toAuditumRfc3339(record.updatedAt),
          revision: record.revision,
        },
      },
    }

    const obsComputed = await computeAuditumLayerId(observationLayer)
    observationLayerIdByRecordId.set(record.id, obsComputed.id)
    layers.push(observationLayer)
  }

  // Reversible Derivation layers for non-destructive Cesta Edit Recipes.
  const derivationLayerIdByRecipeId = new Map<StableId, Sha256Ref>()
  for (const recipe of sortEditRecipesTopologically(item.editRecipes ?? [])) {
    const previousLayerId = recipe.previousVersionId
      ? derivationLayerIdByRecipeId.get(recipe.previousVersionId)
      : undefined
    const sourceMediaId = mediaIdByAssetId.get(recipe.sourceAssetId)
    const outputMediaIds = item.audioAssets
      .filter((asset) => asset.editRecipeId === recipe.id)
      .map((asset) => mediaIdByAssetId.get(asset.id))
      .filter((id): id is MediaRefId => id !== undefined)

    const safeRecipeName =
      sanitizePublicFieldText(recipe.name, hiddenPlaceTokens) || `Edit recipe v${recipe.version}`

    const derivationLayer: DerivationLayer = {
      schema: 'auditum.layer/1',
      kind: 'derivation',
      parent_ids: previousLayerId ? [previousLayerId] : [genesisId],
      created_at: toAuditumRfc3339(recipe.createdAt),
      operation: 'cesta.edit_recipe',
      reversibility: 'reversible',
      new_subject: false,
      actor: {
        type: 'human',
        id: recipe.createdByUserId,
        ...(options.actorLabels?.[recipe.createdByUserId]
          ? {
              label: clampString(
                sanitizePublicFieldText(
                  options.actorLabels[recipe.createdByUserId]!,
                  hiddenPlaceTokens,
                ),
                256,
              ),
            }
          : {}),
      },
      ...(sourceMediaId ? { input_media_refs: [sourceMediaId] } : {}),
      ...(outputMediaIds.length > 0 ? { output_media_refs: outputMediaIds } : {}),
      software: { name: 'cesta', version: '0.2.0' },
      parameters: {
        name: safeRecipeName,
        version: recipe.version,
        operations: recipe.operations.map(serializeEditOperation),
        output: {
          container: recipe.output.container,
          ...(recipe.output.codec ? { codec: recipe.output.codec } : {}),
          sample_rate_policy: recipe.output.sampleRatePolicy,
          channel_policy: recipe.output.channelPolicy,
        },
      },
      note: clampString(
        `Non-destructive Cesta edit recipe "${safeRecipeName}" (v${recipe.version}).`,
        4096,
      ),
      ext: {
        [CESTA_AUDITUM_PROFILE]: {
          recipe_id: recipe.id,
          family_id: recipe.familyId,
          item_id: recipe.itemId,
          source_asset_id: recipe.sourceAssetId,
          ...(recipe.previousVersionId ? { previous_version_id: recipe.previousVersionId } : {}),
          version: recipe.version,
          name: safeRecipeName,
          created_by_user_id: recipe.createdByUserId,
        },
      },
    }

    const derivComputed = await computeAuditumLayerId(derivationLayer)
    derivationLayerIdByRecipeId.set(recipe.id, derivComputed.id)
    layers.push(derivationLayer)
  }

  // Curatorial Annotation layer for Item tags / safe summary and optional Workstation Notes.
  const safeTags = item.tags
    .map((tag) => sanitizePublicFieldText(tag, hiddenPlaceTokens))
    .filter((tag) => tag.length > 0)
  if (safeTags.length > 0 || safeSummary.length > 0) {
    const itemAnnotation: AnnotationLayer = {
      schema: 'auditum.layer/1',
      kind: 'annotation',
      parent_ids: [genesisId],
      target_layer_ids: [genesisId],
      created_at: toAuditumRfc3339(item.updatedAt),
      annotation_type: 'curatorial',
      actor: {
        type: 'human',
        id: item.ownerUserId,
        ...(options.actorLabels?.[item.ownerUserId]
          ? {
              label: clampString(
                sanitizePublicFieldText(options.actorLabels[item.ownerUserId]!, hiddenPlaceTokens),
                256,
              ),
            }
          : {}),
      },
      title: clampString(sanitizePublicFieldText(item.title, hiddenPlaceTokens), 512),
      ...(safeTags.length > 0 ? { tags: safeTags } : {}),
      ...(safeSummary ? { note: clampString(safeSummary, 8192) } : {}),
      ext: {
        [CESTA_AUDITUM_PROFILE]: {
          kind: 'item_curation',
          item_id: item.id,
        },
      },
    }
    layers.push(itemAnnotation)
  }

  for (const note of options.notes ?? []) {
    assertValidWorkstationNote(note)
    const safeNoteTitle = note.title
      ? sanitizePublicFieldText(note.title, hiddenPlaceTokens)
      : undefined
    const safeNoteBody = note.body.trim()
      ? sanitizePublicFieldText(note.body, hiddenPlaceTokens)
      : undefined
    const safeNoteTags = note.tags
      .map((tag) => sanitizePublicFieldText(tag, hiddenPlaceTokens))
      .filter((t) => t.length > 0)
    const noteAnnotation: AnnotationLayer = {
      schema: 'auditum.layer/1',
      kind: 'annotation',
      parent_ids: [genesisId],
      target_layer_ids: [genesisId],
      created_at: toAuditumRfc3339(note.createdAt),
      annotation_type: 'curatorial',
      actor: {
        type: 'human',
        id: note.createdByUserId,
        ...(options.actorLabels?.[note.createdByUserId]
          ? {
              label: clampString(
                sanitizePublicFieldText(
                  options.actorLabels[note.createdByUserId]!,
                  hiddenPlaceTokens,
                ),
                256,
              ),
            }
          : {}),
      },
      ...(safeNoteTitle ? { title: clampString(safeNoteTitle, 512) } : {}),
      ...(safeNoteTags.length > 0 ? { tags: safeNoteTags } : {}),
      ...(safeNoteBody ? { note: clampString(safeNoteBody, 8192) } : {}),
      ext: {
        [CESTA_AUDITUM_PROFILE]: {
          kind: 'workstation_note',
          note_id: note.id,
          workspace_id: note.workspaceId,
          ...(note.projectId ? { project_id: note.projectId } : {}),
          language: note.language,
          updated_at: toAuditumRfc3339(note.updatedAt),
          revision: note.revision,
        },
      },
    }
    layers.push(noteAnnotation)
  }

  const disclosures = [...disclosuresById.values()]
  const profileSet = new Set<ProfileId>([CESTA_AUDITUM_PROFILE, ...(options.profiles ?? [])])
  if (disclosures.length > 0) {
    profileSet.add(AUDITUM_GOVERNANCE_PROFILE)
  }

  return {
    specRevision: options.specRevision ?? AUDITUM_SPEC_REVISION,
    profiles: [...profileSet].sort(),
    requiredProfiles: [],
    logicalIds: [item.id],
    projection: targetProjection,
    genesisId,
    media,
    layers,
    ...(disclosures.length > 0 ? { disclosures } : {}),
    ...(mediaFiles.size > 0 ? { mediaFiles } : {}),
    includeMarkdown: options.includeMarkdown ?? true,
  }
}

function mapEntries<V>(
  source: ReadonlyMap<Sha256Ref, V> | Readonly<Record<string, V>> | undefined,
): Map<Sha256Ref, V> {
  if (!source) return new Map()
  if (source instanceof Map) return new Map(source)
  return new Map(Object.entries(source) as Array<[Sha256Ref, V]>)
}

function isGeoJsonGeometry(value: unknown): value is GeoJsonGeometry {
  if (!isRecord(value) || typeof value.type !== 'string') return false
  return (
    value.type === 'Point' ||
    value.type === 'LineString' ||
    value.type === 'Polygon' ||
    value.type === 'MultiPolygon'
  )
}

function sortLayerEntriesTopologically(
  layers: Map<Sha256Ref, AuditumLayer>,
): Array<[Sha256Ref, AuditumLayer]> {
  const visited = new Set<Sha256Ref>()
  const result: Array<[Sha256Ref, AuditumLayer]> = []

  const visit = (id: Sha256Ref) => {
    if (visited.has(id)) return
    const layer = layers.get(id)
    if (!layer) return
    visited.add(id)
    for (const parentId of layer.parent_ids) {
      if (layers.has(parentId)) visit(parentId)
    }
    result.push([id, layer])
  }

  const sortedIds = [...layers.keys()].sort((left, right) => {
    const a = layers.get(left)!
    const b = layers.get(right)!
    return a.created_at.localeCompare(b.created_at) || left.localeCompare(right)
  })
  for (const id of sortedIds) visit(id)
  return result
}

async function deserializeRecordPayloadFromDisclosure(
  discId: Sha256Ref,
  payload: Record<string, unknown>,
  itemId: StableId,
  audioAssets: readonly AudioAsset[],
  assetIds: ReadonlySet<StableId>,
  locationsById: ReadonlyMap<StableId, Location>,
  defaultLanguage: Locale,
  fallbackNowIso: string,
  baseTimestampMs: number,
): Promise<ListeningRecord> {
  const createdAt = nonEmptyString(payload.created_at) ?? fallbackNowIso
  const obsTimestampMs = Date.parse(createdAt) || baseTimestampMs
  const recordId = isStableId(payload.record_id)
    ? payload.record_id
    : await deterministicStableId(`auditum:disc-rec:${discId}`, obsTimestampMs)

  const actorKind: ActorKind =
    typeof payload.actor_kind === 'string' && ACTOR_KIND_SET.has(payload.actor_kind as ActorKind)
      ? (payload.actor_kind as ActorKind)
      : 'human'
  const authorship: ListeningRecordAuthorship =
    payload.authorship === 'human' || payload.authorship === 'machine'
      ? payload.authorship
      : actorKind === 'human' || actorKind === 'collective'
        ? 'human'
        : 'machine'

  const authorIdentityId = isStableId(payload.author_identity_id)
    ? payload.author_identity_id
    : await deterministicStableId(`auditum:disc-author:${discId}`, obsTimestampMs + 1)

  const rawTarget = isRecord(payload.target) ? payload.target : undefined
  const targetAssetId =
    isStableId(rawTarget?.asset_id) && assetIds.has(rawTarget.asset_id)
      ? rawTarget.asset_id
      : undefined
  const startMs = finiteNumber(rawTarget?.start_ms)
  const endMs = finiteNumber(rawTarget?.end_ms)
  const target: ListeningRecord['target'] = targetAssetId
    ? {
        type: startMs !== undefined || endMs !== undefined ? 'fragment' : 'asset',
        assetId: targetAssetId,
        ...(startMs !== undefined ? { startMs: Math.max(0, Math.round(startMs)) } : {}),
        ...(endMs !== undefined ? { endMs: Math.max(0, Math.round(endMs)) } : {}),
      }
    : { type: 'item' }

  let agentProvenance: AgentProvenance | undefined
  if (actorKind === 'agent' || actorKind === 'hybrid') {
    const rawProv = isRecord(payload.agent_provenance) ? payload.agent_provenance : undefined
    agentProvenance = {
      ...(isStableId(rawProv?.agent_identity_id)
        ? { agentIdentityId: rawProv.agent_identity_id }
        : {}),
      model: nonEmptyString(rawProv?.model) ?? 'unknown',
      modelVersion: nonEmptyString(rawProv?.model_version) ?? 'unknown',
      providerOrRuntime: nonEmptyString(rawProv?.provider_or_runtime) ?? 'auditum-import',
      harness: nonEmptyString(rawProv?.harness) ?? 'auditum/1',
      executedAt: nonEmptyString(rawProv?.executed_at) ?? createdAt,
      ...(nonEmptyString(rawProv?.input_asset_sha256) &&
      SHA256_HEX_PATTERN.test(nonEmptyString(rawProv?.input_asset_sha256)!)
        ? { inputAssetSha256: nonEmptyString(rawProv?.input_asset_sha256)!.toLowerCase() }
        : {}),
      ...(isRecord(rawProv?.parameters) ? { parameters: structuredClone(rawProv.parameters) } : {}),
      ...(isStableId(rawProv?.responsible_user_id)
        ? { responsibleUserId: rawProv.responsible_user_id }
        : {}),
      ...(nonEmptyString(rawProv?.responsible_policy)
        ? { responsiblePolicy: nonEmptyString(rawProv?.responsible_policy) }
        : {}),
    }
  }

  const statements: ListeningStatement[] = []
  if (Array.isArray(payload.statements)) {
    for (const [idx, entry] of payload.statements.entries()) {
      if (!isRecord(entry) || !nonEmptyString(entry.body)) continue
      let category: EpistemicStatus =
        typeof entry.category === 'string' && EPISTEMIC_SET.has(entry.category as EpistemicStatus)
          ? (entry.category as EpistemicStatus)
          : 'undetermined'
      if (authorship === 'machine' && category === 'heard') category = 'inferred'
      statements.push({
        id: isStableId(entry.id)
          ? entry.id
          : await deterministicStableId(
              `auditum:disc-stmt:${discId}:${idx}`,
              obsTimestampMs + 20 + idx,
            ),
        category,
        body: nonEmptyString(entry.body)!,
        ...(finiteNumber(entry.confidence) !== undefined
          ? { confidence: finiteNumber(entry.confidence) }
          : {}),
        ...(finiteNumber(entry.start_ms) !== undefined
          ? { startMs: Math.max(0, Math.round(finiteNumber(entry.start_ms)!)) }
          : {}),
        ...(finiteNumber(entry.end_ms) !== undefined
          ? { endMs: Math.max(0, Math.round(finiteNumber(entry.end_ms)!)) }
          : {}),
      })
    }
  }

  const annotations: Annotation[] = []
  if (Array.isArray(payload.annotations)) {
    for (const [idx, entry] of payload.annotations.entries()) {
      if (!isRecord(entry) || !nonEmptyString(entry.body)) continue
      const targetAsset =
        isStableId(entry.target_asset_id) && assetIds.has(entry.target_asset_id)
          ? entry.target_asset_id
          : targetAssetId
      if (!targetAsset) continue
      const asset = audioAssets.find((candidate) => candidate.id === targetAsset)
      const annStart = Math.max(0, Math.round(finiteNumber(entry.start_ms) ?? 0))
      const rawAnnEnd = finiteNumber(entry.end_ms)
      let annEnd = rawAnnEnd !== undefined ? Math.max(annStart, Math.round(rawAnnEnd)) : undefined
      if (asset?.durationMs !== undefined) {
        if (annStart > asset.durationMs) continue
        if (annEnd !== undefined && annEnd > asset.durationMs) annEnd = Math.floor(asset.durationMs)
      }
      let epistemicStatus: EpistemicStatus =
        typeof entry.epistemic_status === 'string' &&
        EPISTEMIC_SET.has(entry.epistemic_status as EpistemicStatus)
          ? (entry.epistemic_status as EpistemicStatus)
          : 'undetermined'
      if (authorship === 'machine' && epistemicStatus === 'heard') epistemicStatus = 'inferred'
      const motivation: Annotation['motivation'] =
        typeof entry.motivation === 'string' &&
        ANNOTATION_MOTIVATION_SET.has(entry.motivation as Annotation['motivation'])
          ? (entry.motivation as Annotation['motivation'])
          : 'describing'
      annotations.push({
        id: isStableId(entry.id)
          ? entry.id
          : await deterministicStableId(
              `auditum:disc-ann:${discId}:${idx}`,
              obsTimestampMs + 60 + idx,
            ),
        listeningRecordId: recordId,
        targetAssetId: targetAsset,
        startMs: annStart,
        ...(annEnd !== undefined ? { endMs: annEnd } : {}),
        body: nonEmptyString(entry.body)!,
        motivation,
        epistemicStatus,
        ...(finiteNumber(entry.confidence) !== undefined
          ? { confidence: finiteNumber(entry.confidence) }
          : {}),
        tags: Array.isArray(entry.tags)
          ? [
              ...new Set(
                entry.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0),
              ),
            ]
          : [],
        createdAt: nonEmptyString(entry.created_at) ?? createdAt,
        updatedAt: nonEmptyString(entry.updated_at) ?? createdAt,
      })
    }
  }

  const rawLocId = isStableId(payload.location_id) ? payload.location_id : undefined
  const listeningLocId =
    rawLocId && locationsById.get(rawLocId)?.role === 'listening' ? rawLocId : undefined
  const visibility: Visibility =
    typeof payload.visibility === 'string' && VISIBILITY_SET.has(payload.visibility as Visibility)
      ? (payload.visibility as Visibility)
      : 'private'
  const rawSummary = Array.isArray(payload.epistemic_summary)
    ? payload.epistemic_summary.filter(
        (entry): entry is EpistemicStatus =>
          typeof entry === 'string' && EPISTEMIC_SET.has(entry as EpistemicStatus),
      )
    : []
  const epistemicSummary = [
    ...new Set(
      rawSummary.map((status) =>
        authorship === 'machine' && status === 'heard' ? 'inferred' : status,
      ),
    ),
  ]

  const listenedAt = deserializeSituatedDate(payload.listened_at)
  const revisesRecordId = isStableId(payload.revises_record_id)
    ? payload.revises_record_id
    : undefined

  return {
    id: recordId,
    itemId,
    target,
    authorIdentityId,
    actorKind,
    authorship,
    ...(revisesRecordId ? { revisesRecordId } : {}),
    ...(nonEmptyString(payload.title) ? { title: nonEmptyString(payload.title) } : {}),
    body: nonEmptyString(payload.body) ?? 'Imported private listening account.',
    language: parseLocale(payload.language, defaultLanguage),
    ...(listenedAt ? { listenedAt } : {}),
    ...(listeningLocId ? { locationId: listeningLocId } : {}),
    ...(nonEmptyString(payload.method) ? { method: nonEmptyString(payload.method) } : {}),
    ...(nonEmptyString(payload.context) ? { context: nonEmptyString(payload.context) } : {}),
    visibility,
    ...(epistemicSummary.length > 0 ? { epistemicSummary } : {}),
    ...(agentProvenance ? { agentProvenance } : {}),
    statements,
    annotations,
    customFields: {
      'cesta:auditumDisclosureId': discId,
      ...(Array.isArray(payload.auditum_tiers)
        ? { 'cesta:auditumTiers': structuredClone(payload.auditum_tiers) }
        : {}),
      ...(isRecord(payload.auditum_observation_meta)
        ? { 'cesta:auditumObservationMeta': structuredClone(payload.auditum_observation_meta) }
        : {}),
    },
    createdAt,
    updatedAt: nonEmptyString(payload.updated_at) ?? createdAt,
    revision:
      typeof payload.revision === 'number' &&
      Number.isSafeInteger(payload.revision) &&
      payload.revision >= 1
        ? payload.revision
        : 1,
  }
}

/**
 * Import a verified Auditum Record (unpacked bundle or manifest + layers + disclosures)
 * into a validated Cesta `Item` aggregate and any extracted `WorkstationNote`s.
 *
 * Works seamlessly for BOTH Cesta-authored (`org.sonicfieldlabs.cesta/1`) records
 * (including redacted projections where private disclosures were stripped) AND
 * third-party non-Cesta `.auditum` records (preserving structured TierEvent fields).
 */
export async function auditumToCestaItem(
  source: UnpackedAuditumLike,
  options: AuditumToCestaOptions = {},
): Promise<ImportedCestaAuditum> {
  const { manifest } = source
  const layers = mapEntries(source.layers)
  const disclosures = mapEntries(source.disclosures)

  const encounterLayer = layers.get(manifest.genesis_id) as EncounterLayer | undefined
  if (!encounterLayer || encounterLayer.kind !== 'encounter') {
    throw new Error(
      `Auditum record ${manifest.genesis_id} does not contain a readable encounter layer.`,
    )
  }

  const cestaEnc = isRecord(encounterLayer.ext?.[CESTA_AUDITUM_PROFILE])
    ? encounterLayer.ext![CESTA_AUDITUM_PROFILE]!
    : undefined
  const isCestaOrigin = Boolean(cestaEnc && isStableId(cestaEnc.item_id))

  const baseTimestampMs =
    Date.parse(encounterLayer.created_at) || (options.now ?? new Date()).getTime()
  const fallbackNowIso = toAuditumRfc3339(encounterLayer.created_at, options.now)

  const workspaceId =
    options.workspaceId ??
    (isStableId(cestaEnc?.workspace_id)
      ? cestaEnc.workspace_id
      : await deterministicStableId(`auditum:workspace:${manifest.genesis_id}`, baseTimestampMs))
  const projectId =
    options.projectId ??
    (isStableId(cestaEnc?.project_id)
      ? cestaEnc.project_id
      : await deterministicStableId(`auditum:project:${manifest.genesis_id}`, baseTimestampMs + 1))
  const ownerUserId =
    options.ownerUserId ??
    (isStableId(cestaEnc?.owner_user_id)
      ? cestaEnc.owner_user_id
      : await deterministicStableId(`auditum:owner:${manifest.genesis_id}`, baseTimestampMs + 2))
  const createdByUserId =
    options.createdByUserId ??
    (isStableId(cestaEnc?.created_by_user_id) ? cestaEnc.created_by_user_id : ownerUserId)

  const logicalStableId = manifest.logical_ids.find((candidate) => isStableId(candidate))
  const itemId = isStableId(cestaEnc?.item_id)
    ? cestaEnc.item_id
    : (logicalStableId ??
      (await deterministicStableId(`auditum:item:${manifest.genesis_id}`, baseTimestampMs + 3)))

  const language = parseLocale(cestaEnc?.language, options.defaultLanguage ?? 'en')
  const mediaUriPrefix = options.mediaUriPrefix ?? 'auditum://media/'

  // 1. Reconstruct Audio Assets and track embedded bytes.
  const audioAssets: AudioAsset[] = []
  const assetIdByMediaId = new Map<MediaRefId, StableId>()
  const mediaBytesByAssetId = new Map<StableId, Uint8Array>()
  const mediaAbsences: Array<Record<string, unknown>> = []
  const mediaAssetMap = isRecord(cestaEnc?.media_asset_map) ? cestaEnc.media_asset_map : {}

  for (const [index, mediaEntry] of manifest.media.entries()) {
    if (mediaEntry.status !== 'embedded' && mediaEntry.status !== 'external') {
      mediaAbsences.push({
        media_id: mediaEntry.id,
        status: mediaEntry.status,
        absence_kind: mediaEntry.absence_kind,
        attributed_to: mediaEntry.attributed_to,
        ...(mediaEntry.duration_ms !== undefined ? { duration_ms: mediaEntry.duration_ms } : {}),
        ...(mediaEntry.sample_rate_hz !== undefined
          ? { sample_rate_hz: mediaEntry.sample_rate_hz }
          : {}),
        ...(mediaEntry.channels !== undefined ? { channels: mediaEntry.channels } : {}),
        ...(mediaEntry.mime ? { mime: mediaEntry.mime } : {}),
        ...(mediaEntry.bytes !== undefined ? { bytes: mediaEntry.bytes } : {}),
        ...(mediaEntry.sha256 ? { sha256: mediaEntry.sha256 } : {}),
        ...(mediaEntry.note ? { note: mediaEntry.note } : {}),
      })
      continue
    }

    const mediaExt = isRecord(mediaEntry.ext?.[CESTA_AUDITUM_PROFILE])
      ? mediaEntry.ext![CESTA_AUDITUM_PROFILE]!
      : undefined
    const mappedAssetId = mediaExt?.asset_id ?? mediaAssetMap[mediaEntry.id]
    const assetId = isStableId(mappedAssetId)
      ? mappedAssetId
      : await deterministicStableId(
          `auditum:asset:${manifest.genesis_id}:${mediaEntry.id}:${mediaEntry.sha256}`,
          baseTimestampMs + 10 + index,
        )
    assetIdByMediaId.set(mediaEntry.id, assetId)

    const rawRole = mediaExt?.role
    const role: AudioAssetRole =
      typeof rawRole === 'string' && ASSET_ROLE_SET.has(rawRole as AudioAssetRole)
        ? (rawRole as AudioAssetRole)
        : mediaEntry.status === 'external'
          ? 'external_reference'
          : index === 0
            ? 'original'
            : 'alternate'

    const extName = extensionForMime(mediaEntry.mime)
    const originalFilename =
      nonEmptyString(mediaExt?.original_filename) ?? `${mediaEntry.id}.${extName}`
    const storageUri =
      mediaEntry.status === 'embedded'
        ? `${mediaUriPrefix}${mediaEntry.sha256}.${extName}`
        : (mediaEntry.resolvers[0] ?? `cas:sha256:${mediaEntry.sha256}`)

    if (mediaEntry.status === 'embedded' && source.entries) {
      const bytes = source.entries.get(mediaEntry.path)
      if (bytes) mediaBytesByAssetId.set(assetId, bytes)
    }

    const embeddedCreatedAt = deserializeSituatedDate(mediaExt?.embedded_created_at)
    const sourceAssetId = isStableId(mediaExt?.source_asset_id)
      ? mediaExt.source_asset_id
      : undefined
    const editRecipeId = isStableId(mediaExt?.edit_recipe_id) ? mediaExt.edit_recipe_id : undefined

    audioAssets.push({
      id: assetId,
      itemId,
      role,
      ...(sourceAssetId && sourceAssetId !== assetId ? { sourceAssetId } : {}),
      ...(editRecipeId && role === 'edited_derivative' ? { editRecipeId } : {}),
      originalFilename,
      storageUri,
      mimeType: mediaEntry.mime,
      ...(nonEmptyString(mediaExt?.container)
        ? { container: nonEmptyString(mediaExt?.container) }
        : { container: extName }),
      ...(nonEmptyString(mediaExt?.codec) ? { codec: nonEmptyString(mediaExt?.codec) } : {}),
      fileSizeBytes: mediaEntry.bytes,
      sha256: mediaEntry.sha256.toLowerCase(),
      ...(mediaEntry.duration_ms !== undefined ? { durationMs: mediaEntry.duration_ms } : {}),
      ...(mediaEntry.sample_rate_hz !== undefined
        ? { sampleRateHz: mediaEntry.sample_rate_hz }
        : {}),
      ...(finiteNumber(mediaExt?.bit_depth) !== undefined
        ? { bitDepth: finiteNumber(mediaExt?.bit_depth) }
        : {}),
      ...(mediaEntry.channels !== undefined ? { channels: mediaEntry.channels } : {}),
      ...(nonEmptyString(mediaExt?.channel_layout)
        ? { channelLayout: nonEmptyString(mediaExt?.channel_layout) }
        : {}),
      ...(embeddedCreatedAt ? { embeddedCreatedAt } : {}),
      embeddedMetadata: {},
      rawExtraction: {},
      ingestStatus: 'ready',
      createdAt: nonEmptyString(mediaExt?.created_at) ?? fallbackNowIso,
    })
  }

  // 2. Index private_note disclosures (capture_metadata, agent_parameters,
  //    observation_context, listening_record) and reconstruct Locations from location disclosures.
  const locationsById = new Map<StableId, Location>()
  const privateCaptureMetaByEventId = new Map<StableId, Record<string, unknown>>()
  const privateAgentParamsByRecordId = new Map<StableId, Record<string, unknown>>()
  const privateObservationContextByRecordId = new Map<StableId, Record<string, unknown>>()
  const privateListeningDisclosures: Array<[Sha256Ref, Record<string, unknown>]> = []
  let locSeedCounter = 0

  for (const [discId, disclosure] of disclosures.entries()) {
    const discExt = isRecord(disclosure.ext?.[CESTA_AUDITUM_PROFILE])
      ? disclosure.ext![CESTA_AUDITUM_PROFILE]!
      : undefined

    if (disclosure.category === 'private_note' && discExt) {
      if (discExt.kind === 'capture_metadata' && isStableId(disclosure.payload.capture_event_id)) {
        privateCaptureMetaByEventId.set(disclosure.payload.capture_event_id, disclosure.payload)
        continue
      }
      if (
        discExt.kind === 'agent_parameters' &&
        isStableId(disclosure.payload.record_id) &&
        isRecord(disclosure.payload.parameters)
      ) {
        privateAgentParamsByRecordId.set(
          disclosure.payload.record_id,
          disclosure.payload.parameters,
        )
        continue
      }
      if (discExt.kind === 'observation_context' && isStableId(disclosure.payload.record_id)) {
        privateObservationContextByRecordId.set(disclosure.payload.record_id, disclosure.payload)
        continue
      }
      if (discExt.kind === 'listening_record') {
        privateListeningDisclosures.push([discId, disclosure.payload])
        continue
      }
    }

    if (disclosure.category !== 'location') continue
    const payload = disclosure.payload
    locSeedCounter += 1

    const locationId = isStableId(payload.location_id)
      ? payload.location_id
      : await deterministicStableId(
          `auditum:location:${discId}`,
          baseTimestampMs + 100 + locSeedCounter,
        )

    let geometry: GeoJsonGeometry | undefined
    if (isGeoJsonGeometry(payload.geometry)) {
      geometry = structuredClone(payload.geometry)
    } else {
      const lat = finiteNumber(payload.latitude ?? payload.lat)
      const lon = finiteNumber(payload.longitude ?? payload.lon)
      if (lat !== undefined && lon !== undefined) {
        geometry = { type: 'Point', coordinates: [lon, lat] }
      }
    }

    const publicGeometry = isGeoJsonGeometry(payload.public_geometry)
      ? structuredClone(payload.public_geometry)
      : undefined
    const role: LocationRole =
      typeof payload.role === 'string' && LOCATION_ROLE_SET.has(payload.role as LocationRole)
        ? (payload.role as LocationRole)
        : 'capture'
    const privacy: LocationPrivacy =
      typeof payload.privacy === 'string' &&
      LOCATION_PRIVACY_SET.has(payload.privacy as LocationPrivacy)
        ? (payload.privacy as LocationPrivacy)
        : 'hidden'
    const locSource: LocationSource =
      typeof payload.source === 'string' &&
      LOCATION_SOURCE_SET.has(payload.source as LocationSource)
        ? (payload.source as LocationSource)
        : 'import'
    const bbox =
      Array.isArray(payload.bbox) &&
      payload.bbox.length === 4 &&
      payload.bbox.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
        ? ([payload.bbox[0], payload.bbox[1], payload.bbox[2], payload.bbox[3]] as [
            number,
            number,
            number,
            number,
          ])
        : geometry
          ? geometryBbox(geometry)
          : undefined

    locationsById.set(locationId, {
      id: locationId,
      role,
      ...(geometry ? { geometry } : {}),
      ...(publicGeometry ? { publicGeometry } : {}),
      ...(bbox ? { bbox } : {}),
      label: nonEmptyString(payload.label) ?? 'Imported disclosure location',
      ...(finiteNumber(payload.accuracy_m) !== undefined
        ? { accuracyM: finiteNumber(payload.accuracy_m) }
        : {}),
      ...(finiteNumber(payload.altitude_m) !== undefined
        ? { altitudeM: finiteNumber(payload.altitude_m) }
        : {}),
      source: locSource,
      privacy,
      ...(nonEmptyString(payload.municipality)
        ? { municipality: nonEmptyString(payload.municipality) }
        : {}),
      ...(nonEmptyString(payload.administrative_area)
        ? { administrativeArea: nonEmptyString(payload.administrative_area) }
        : {}),
      ...(nonEmptyString(payload.country_code)
        ? { countryCode: nonEmptyString(payload.country_code) }
        : {}),
      ...(nonEmptyString(payload.notes) ? { notes: nonEmptyString(payload.notes) } : {}),
      createdAt: nonEmptyString(payload.created_at) ?? disclosure.created_at ?? fallbackNowIso,
      updatedAt: nonEmptyString(payload.updated_at) ?? disclosure.created_at ?? fallbackNowIso,
    })
  }

  // Fallback to generalized public locations when private disclosures were stripped.
  const publicLocs = Array.isArray(cestaEnc?.public_locations) ? cestaEnc.public_locations : []
  for (const rawLoc of publicLocs) {
    if (!isRecord(rawLoc)) continue
    locSeedCounter += 1
    const locationId = isStableId(rawLoc.id)
      ? rawLoc.id
      : await deterministicStableId(
          `auditum:public-location:${manifest.genesis_id}:${locSeedCounter}`,
          baseTimestampMs + 150 + locSeedCounter,
        )
    if (locationsById.has(locationId)) continue
    const publicGeometry = isGeoJsonGeometry(rawLoc.public_geometry)
      ? structuredClone(rawLoc.public_geometry)
      : undefined
    const role: LocationRole =
      typeof rawLoc.role === 'string' && LOCATION_ROLE_SET.has(rawLoc.role as LocationRole)
        ? (rawLoc.role as LocationRole)
        : 'capture'
    const privacy: LocationPrivacy =
      typeof rawLoc.privacy === 'string' &&
      LOCATION_PRIVACY_SET.has(rawLoc.privacy as LocationPrivacy)
        ? (rawLoc.privacy as LocationPrivacy)
        : 'area_only'
    locationsById.set(locationId, {
      id: locationId,
      role,
      ...(publicGeometry ? { publicGeometry, bbox: geometryBbox(publicGeometry) } : {}),
      label: nonEmptyString(rawLoc.label) ?? 'Generalized location',
      source: 'import',
      privacy: privacy === 'exact' ? 'blurred' : privacy,
      ...(nonEmptyString(rawLoc.municipality)
        ? { municipality: nonEmptyString(rawLoc.municipality) }
        : {}),
      ...(nonEmptyString(rawLoc.administrative_area)
        ? { administrativeArea: nonEmptyString(rawLoc.administrative_area) }
        : {}),
      ...(nonEmptyString(rawLoc.country_code)
        ? { countryCode: nonEmptyString(rawLoc.country_code) }
        : {}),
      createdAt: fallbackNowIso,
      updatedAt: fallbackNowIso,
    })
  }

  if (locationsById.size === 0 && nonEmptyString(encounterLayer.environment?.coarse_region)) {
    const locationId = await deterministicStableId(
      `auditum:coarse-region:${manifest.genesis_id}`,
      baseTimestampMs + 190,
    )
    locationsById.set(locationId, {
      id: locationId,
      role: 'capture',
      label: encounterLayer.environment!.coarse_region!,
      source: 'import',
      privacy: 'area_only',
      createdAt: fallbackNowIso,
      updatedAt: fallbackNowIso,
    })
  }

  const locations = [...locationsById.values()]
  const assetIds = new Set(audioAssets.map((asset) => asset.id))

  // 3. Reconstruct Capture Events (merging private capture_metadata disclosures when present).
  const captureEvents: CaptureEvent[] = []
  const rawCaptureEvents = Array.isArray(cestaEnc?.capture_events) ? cestaEnc.capture_events : []
  for (const [index, entry] of rawCaptureEvents.entries()) {
    if (!isRecord(entry)) continue
    const assetId = isStableId(entry.asset_id) ? entry.asset_id : audioAssets[0]?.id
    if (!assetId || !assetIds.has(assetId)) continue
    const eventId = isStableId(entry.id)
      ? entry.id
      : await deterministicStableId(
          `auditum:capture:${manifest.genesis_id}:${index}`,
          baseTimestampMs + 200 + index,
        )
    const privateMeta = privateCaptureMetaByEventId.get(eventId)
    const rawLocationId = isStableId(entry.location_id)
      ? entry.location_id
      : isStableId(privateMeta?.location_id)
        ? privateMeta.location_id
        : undefined
    const matchedCaptureLoc =
      rawLocationId && locationsById.get(rawLocationId)?.role === 'capture'
        ? rawLocationId
        : undefined
    const recordists = Array.isArray(entry.recordist_identity_ids)
      ? entry.recordist_identity_ids.filter((id): id is StableId => isStableId(id))
      : []
    const equipment: Record<string, unknown> = isRecord(entry.equipment)
      ? structuredClone(entry.equipment)
      : {}
    if (isRecord(privateMeta?.equipment)) {
      for (const [k, v] of Object.entries(privateMeta.equipment)) {
        if (k === 'levelStats' && isRecord(v) && isRecord(equipment.levelStats)) {
          equipment.levelStats = { ...equipment.levelStats, ...structuredClone(v) }
        } else {
          equipment[k] = structuredClone(v)
        }
      }
    }
    if (finiteNumber(entry.spl_offset_db) !== undefined && equipment.splOffsetDb === undefined) {
      equipment.splOffsetDb = finiteNumber(entry.spl_offset_db)
    }
    const fieldContext =
      nonEmptyString(entry.field_context) ?? nonEmptyString(privateMeta?.field_context)
    const startedAt = deserializeSituatedDate(entry.started_at)
    captureEvents.push({
      id: eventId,
      itemId,
      assetId,
      ...(startedAt ? { startedAt } : {}),
      ...(matchedCaptureLoc ? { locationId: matchedCaptureLoc } : {}),
      recordistIdentityIds: recordists.length > 0 ? recordists : [ownerUserId],
      equipment,
      ...(fieldContext ? { fieldContext } : {}),
      customFields: {},
      createdAt: nonEmptyString(entry.created_at) ?? fallbackNowIso,
      updatedAt: nonEmptyString(entry.updated_at) ?? fallbackNowIso,
      revision:
        typeof entry.revision === 'number' &&
        Number.isSafeInteger(entry.revision) &&
        entry.revision >= 1
          ? entry.revision
          : 1,
    })
  }

  if (captureEvents.length === 0 && audioAssets.length > 0 && encounterLayer.capture_apparatus) {
    const app = encounterLayer.capture_apparatus
    const equipment: Record<string, unknown> = {
      ...(app.device ? { recorder: app.device } : {}),
      ...(app.microphones?.length ? { microphones: app.microphones.join(', ') } : {}),
      ...(app.software ? { software: app.software } : {}),
    }
    const captureLoc = locations.find((location) => location.role === 'capture')
    captureEvents.push({
      id: await deterministicStableId(
        `auditum:capture:thirdparty:${manifest.genesis_id}`,
        baseTimestampMs + 250,
      ),
      itemId,
      assetId: audioAssets[0]!.id,
      ...(encounterLayer.occurred_at
        ? {
            startedAt: {
              utc: encounterLayer.occurred_at,
              ...(encounterLayer.time_zone ? { timeZone: encounterLayer.time_zone } : {}),
              source: 'ingest',
              confirmed: false,
            },
          }
        : {}),
      ...(captureLoc ? { locationId: captureLoc.id } : {}),
      recordistIdentityIds: [ownerUserId],
      equipment,
      ...(app.notes ? { fieldContext: app.notes } : {}),
      customFields: {},
      createdAt: fallbackNowIso,
      updatedAt: fallbackNowIso,
      revision: 1,
    })
  }

  // 4. Reconstruct Observation, Derivation, and Annotation layers + private listening disclosures.
  const orderedLayers = sortLayerEntriesTopologically(layers)
  const rawImportedRecords: ListeningRecord[] = []
  const editRecipes: EditRecipe[] = []
  const thirdPartyDerivations: Array<Record<string, unknown>> = []
  const notes: WorkstationNote[] = []
  const tagSet = new Set<string>(
    Array.isArray(cestaEnc?.tags)
      ? cestaEnc.tags.filter(
          (tag): tag is string => typeof tag === 'string' && tag.trim().length > 0,
        )
      : [],
  )

  for (const [discId, payload] of privateListeningDisclosures) {
    rawImportedRecords.push(
      await deserializeRecordPayloadFromDisclosure(
        discId,
        payload,
        itemId,
        audioAssets,
        assetIds,
        locationsById,
        language,
        fallbackNowIso,
        baseTimestampMs,
      ),
    )
  }

  let layerIndex = 0
  for (const [layerId, layer] of orderedLayers) {
    layerIndex += 1
    if (layer.kind === 'observation') {
      const obsExt = isRecord(layer.ext?.[CESTA_AUDITUM_PROFILE])
        ? layer.ext![CESTA_AUDITUM_PROFILE]!
        : undefined
      const obsTimestampMs = Date.parse(layer.created_at) || baseTimestampMs + layerIndex * 10
      const recordId = isStableId(obsExt?.record_id)
        ? obsExt.record_id
        : await deterministicStableId(`auditum:obs:${layerId}`, obsTimestampMs)

      let actorKind: ActorKind
      let authorship: ListeningRecordAuthorship
      if (
        typeof obsExt?.actor_kind === 'string' &&
        ACTOR_KIND_SET.has(obsExt.actor_kind as ActorKind)
      ) {
        actorKind = obsExt.actor_kind as ActorKind
        authorship =
          obsExt.authorship === 'human' || obsExt.authorship === 'machine'
            ? obsExt.authorship
            : actorKind === 'human' || actorKind === 'collective'
              ? 'human'
              : 'machine'
      } else if (layer.listener.type === 'human') {
        actorKind = 'human'
        authorship = 'human'
      } else if (layer.listener.type === 'ensemble') {
        if (layer.claim_permissions?.heard_allowed === true) {
          actorKind = 'collective'
          authorship = 'human'
        } else {
          actorKind = 'hybrid'
          authorship = 'machine'
        }
      } else {
        actorKind = 'agent'
        authorship = 'machine'
      }

      const authorIdentityId = isStableId(obsExt?.author_identity_id)
        ? obsExt.author_identity_id
        : isStableId(layer.listener.id)
          ? layer.listener.id
          : await deterministicStableId(
              `auditum:actor:${layer.listener.type}:${layer.listener.id}`,
              obsTimestampMs + 1,
            )

      const mediaAssetId = layer.media_ref ? assetIdByMediaId.get(layer.media_ref) : undefined
      const extTarget = isRecord(obsExt?.target) ? obsExt.target : undefined
      const extTargetAssetId =
        isStableId(extTarget?.asset_id) && assetIds.has(extTarget.asset_id)
          ? extTarget.asset_id
          : mediaAssetId

      let target: ListeningRecord['target']
      if (extTargetAssetId) {
        const startMs = finiteNumber(extTarget?.start_ms)
        const endMs = finiteNumber(extTarget?.end_ms)
        target = {
          type: startMs !== undefined || endMs !== undefined ? 'fragment' : 'asset',
          assetId: extTargetAssetId,
          ...(startMs !== undefined ? { startMs: Math.max(0, Math.round(startMs)) } : {}),
          ...(endMs !== undefined ? { endMs: Math.max(0, Math.round(endMs)) } : {}),
        }
      } else {
        target = { type: 'item' }
      }

      let agentProvenance: AgentProvenance | undefined
      if (actorKind === 'agent' || actorKind === 'hybrid') {
        const rawProv = isRecord(obsExt?.agent_provenance) ? obsExt.agent_provenance : undefined
        const mergedParams: Record<string, unknown> = {
          ...(isRecord(rawProv?.parameters) ? structuredClone(rawProv.parameters) : {}),
          ...(privateAgentParamsByRecordId.has(recordId)
            ? structuredClone(privateAgentParamsByRecordId.get(recordId)!)
            : {}),
        }
        const model =
          nonEmptyString(rawProv?.model) ??
          nonEmptyString(layer.apparatus?.model_id) ??
          nonEmptyString(layer.listener.label) ??
          layer.listener.id
        const modelVersion =
          nonEmptyString(rawProv?.model_version) ??
          nonEmptyString(layer.apparatus?.revision) ??
          nonEmptyString(layer.apparatus?.version) ??
          'unknown'
        const providerOrRuntime =
          nonEmptyString(rawProv?.provider_or_runtime) ??
          nonEmptyString(layer.apparatus?.provider_id) ??
          nonEmptyString(layer.apparatus?.runtime_backend) ??
          'auditum-import'
        const harness =
          nonEmptyString(rawProv?.harness) ?? nonEmptyString(layer.apparatus?.name) ?? 'auditum/1'
        const executedAt = nonEmptyString(rawProv?.executed_at) ?? layer.created_at
        const inputSha =
          nonEmptyString(rawProv?.input_asset_sha256) ??
          layer.input_rendition?.submitted_sha256 ??
          layer.apparatus?.input_sha256
        agentProvenance = {
          ...(isStableId(rawProv?.agent_identity_id)
            ? { agentIdentityId: rawProv.agent_identity_id }
            : {}),
          model,
          modelVersion,
          providerOrRuntime,
          harness,
          executedAt,
          ...(inputSha && SHA256_HEX_PATTERN.test(inputSha)
            ? { inputAssetSha256: inputSha.toLowerCase() }
            : {}),
          ...(Object.keys(mergedParams).length > 0 ? { parameters: mergedParams } : {}),
          ...(isStableId(rawProv?.responsible_user_id)
            ? { responsibleUserId: rawProv.responsible_user_id }
            : {}),
          ...(nonEmptyString(rawProv?.responsible_policy)
            ? { responsiblePolicy: nonEmptyString(rawProv?.responsible_policy) }
            : nonEmptyString(layer.apparatus?.notes)
              ? { responsiblePolicy: nonEmptyString(layer.apparatus?.notes) }
              : {}),
        }
      }

      const statements: ListeningStatement[] = []
      const annotations: Annotation[] = []

      if (Array.isArray(obsExt?.statements) || Array.isArray(obsExt?.annotations)) {
        const rawStatements = Array.isArray(obsExt?.statements) ? obsExt.statements : []
        for (const [sIndex, entry] of rawStatements.entries()) {
          if (!isRecord(entry) || !nonEmptyString(entry.body)) continue
          const rawCat = entry.category
          let category: EpistemicStatus =
            typeof rawCat === 'string' && EPISTEMIC_SET.has(rawCat as EpistemicStatus)
              ? (rawCat as EpistemicStatus)
              : 'undetermined'
          if (authorship === 'machine' && category === 'heard') category = 'inferred'
          statements.push({
            id: isStableId(entry.id)
              ? entry.id
              : await deterministicStableId(
                  `auditum:stmt:${layerId}:${sIndex}`,
                  obsTimestampMs + 20 + sIndex,
                ),
            category,
            body: nonEmptyString(entry.body)!,
            ...(finiteNumber(entry.confidence) !== undefined
              ? { confidence: finiteNumber(entry.confidence) }
              : {}),
            ...(finiteNumber(entry.start_ms) !== undefined
              ? { startMs: Math.max(0, Math.round(finiteNumber(entry.start_ms)!)) }
              : {}),
            ...(finiteNumber(entry.end_ms) !== undefined
              ? { endMs: Math.max(0, Math.round(finiteNumber(entry.end_ms)!)) }
              : {}),
          })
        }

        const rawAnnotations = Array.isArray(obsExt?.annotations) ? obsExt.annotations : []
        for (const [aIndex, entry] of rawAnnotations.entries()) {
          if (!isRecord(entry) || !nonEmptyString(entry.body)) continue
          const targetAsset =
            isStableId(entry.target_asset_id) && assetIds.has(entry.target_asset_id)
              ? entry.target_asset_id
              : extTargetAssetId
          if (!targetAsset) continue
          const asset = audioAssets.find((candidate) => candidate.id === targetAsset)
          const rawStart = finiteNumber(entry.start_ms) ?? 0
          const startMs = Math.max(0, Math.round(rawStart))
          const rawEnd = finiteNumber(entry.end_ms)
          let endMs = rawEnd !== undefined ? Math.max(startMs, Math.round(rawEnd)) : undefined
          if (asset?.durationMs !== undefined) {
            if (startMs > asset.durationMs) continue
            if (endMs !== undefined && endMs > asset.durationMs)
              endMs = Math.floor(asset.durationMs)
          }
          const rawStatus = entry.epistemic_status
          let epistemicStatus: EpistemicStatus =
            typeof rawStatus === 'string' && EPISTEMIC_SET.has(rawStatus as EpistemicStatus)
              ? (rawStatus as EpistemicStatus)
              : 'undetermined'
          if (authorship === 'machine' && epistemicStatus === 'heard') epistemicStatus = 'inferred'
          const motivation: Annotation['motivation'] =
            typeof entry.motivation === 'string' &&
            ANNOTATION_MOTIVATION_SET.has(entry.motivation as Annotation['motivation'])
              ? (entry.motivation as Annotation['motivation'])
              : 'describing'
          annotations.push({
            id: isStableId(entry.id)
              ? entry.id
              : await deterministicStableId(
                  `auditum:ann:${layerId}:${aIndex}`,
                  obsTimestampMs + 60 + aIndex,
                ),
            listeningRecordId: recordId,
            targetAssetId: targetAsset,
            startMs,
            ...(endMs !== undefined ? { endMs } : {}),
            body: nonEmptyString(entry.body)!,
            motivation,
            epistemicStatus,
            ...(finiteNumber(entry.confidence) !== undefined
              ? { confidence: finiteNumber(entry.confidence) }
              : {}),
            tags: Array.isArray(entry.tags)
              ? [
                  ...new Set(
                    entry.tags.filter(
                      (t): t is string => typeof t === 'string' && t.trim().length > 0,
                    ),
                  ),
                ]
              : [],
            createdAt: nonEmptyString(entry.created_at) ?? layer.created_at,
            updatedAt: nonEmptyString(entry.updated_at) ?? layer.created_at,
          })
        }
      } else {
        // Third-party Auditum observation: convert tiers[].events[] cleanly AND retain full
        // structured tierEvent metadata (value, unit, value_status, absence_reason, etc.).
        let eventCounter = 0
        for (const tier of layer.tiers) {
          for (const event of tier.events) {
            eventCounter += 1
            const status = claimBasisToEpistemic(event.basis, authorship)
            const detailParts: string[] = [event.label]
            if (Object.hasOwn(event, 'value') && event.value !== undefined) {
              const formattedVal =
                typeof event.value === 'string' ||
                typeof event.value === 'number' ||
                typeof event.value === 'boolean'
                  ? String(event.value)
                  : JSON.stringify(event.value)
              detailParts.push(event.unit ? `${formattedVal} ${event.unit}` : formattedVal)
            } else if (event.value_status && ABSENT_VALUE_STATUS_SET.has(event.value_status)) {
              detailParts.push(
                event.absence_reason
                  ? `[${event.value_status}: ${event.absence_reason}]`
                  : `[${event.value_status}]`,
              )
            }
            if (event.notes) detailParts.push(event.notes)
            const textBody = detailParts.join(' — ')

            if (event.start_ms !== undefined && extTargetAssetId) {
              const asset = audioAssets.find((candidate) => candidate.id === extTargetAssetId)
              const startMs = Math.max(0, Math.round(event.start_ms))
              let endMs =
                event.end_ms !== undefined ? Math.max(startMs, Math.round(event.end_ms)) : undefined
              if (asset?.durationMs !== undefined && startMs <= asset.durationMs) {
                if (endMs !== undefined && endMs > asset.durationMs) {
                  endMs = Math.floor(asset.durationMs)
                }
                annotations.push({
                  id: await deterministicStableId(
                    `auditum:tp-ann:${layerId}:${eventCounter}`,
                    obsTimestampMs + 100 + eventCounter,
                  ),
                  listeningRecordId: recordId,
                  targetAssetId: extTargetAssetId,
                  startMs,
                  ...(endMs !== undefined ? { endMs } : {}),
                  body: textBody,
                  motivation: status === 'measured' ? 'measuring' : 'describing',
                  epistemicStatus: status,
                  ...(event.confidence !== undefined ? { confidence: event.confidence } : {}),
                  tags: [tier.name],
                  createdAt: layer.created_at,
                  updatedAt: layer.created_at,
                })
                continue
              }
            }
            statements.push({
              id: await deterministicStableId(
                `auditum:tp-stmt:${layerId}:${eventCounter}`,
                obsTimestampMs + 100 + eventCounter,
              ),
              category: status,
              body: textBody,
              ...(event.confidence !== undefined ? { confidence: event.confidence } : {}),
              ...(event.start_ms !== undefined
                ? { startMs: Math.max(0, Math.round(event.start_ms)) }
                : {}),
              ...(event.end_ms !== undefined
                ? { endMs: Math.max(0, Math.round(event.end_ms)) }
                : {}),
            })
          }
        }
      }

      const privateObsContext = privateObservationContextByRecordId.get(recordId)
      const disclosureListeningLocId = (layer.disclosures ?? [])
        .map((discId) => disclosures.get(discId))
        .filter((d): d is AuditumDisclosure => d !== undefined && d.category === 'location')
        .map((d) => (isStableId(d.payload.location_id) ? d.payload.location_id : undefined))
        .find(
          (id): id is StableId => id !== undefined && locationsById.get(id)?.role === 'listening',
        )
      const rawLocId = isStableId(obsExt?.location_id)
        ? obsExt.location_id
        : disclosureListeningLocId
      const listeningLocId =
        rawLocId && locationsById.get(rawLocId)?.role === 'listening' ? rawLocId : undefined
      const resolvedContext =
        nonEmptyString(obsExt?.context) ?? nonEmptyString(privateObsContext?.context)

      const bodyText =
        nonEmptyString(layer.summary) ??
        statements.map((entry) => entry.body).join(' ') ??
        annotations.map((entry) => entry.body).join(' ')
      const body =
        bodyText && bodyText.trim().length > 0 ? bodyText : 'Imported Auditum observation.'

      const rawSummary = Array.isArray(obsExt?.epistemic_summary)
        ? obsExt.epistemic_summary.filter(
            (entry): entry is EpistemicStatus =>
              typeof entry === 'string' && EPISTEMIC_SET.has(entry as EpistemicStatus),
          )
        : [
            ...new Set([
              ...statements.map((entry) => entry.category),
              ...annotations.map((entry) => entry.epistemicStatus),
            ]),
          ]
      const epistemicSummary = [
        ...new Set(
          rawSummary.map((status) =>
            authorship === 'machine' && status === 'heard' ? 'inferred' : status,
          ),
        ),
      ]

      // Public Auditum ObservationLayers came from public layers, not disclosures, so
      // third-party observations default to 'public' (preserving lossless re-export).
      const visibility: Visibility =
        typeof obsExt?.visibility === 'string' &&
        VISIBILITY_SET.has(obsExt.visibility as Visibility)
          ? (obsExt.visibility as Visibility)
          : 'public'

      const referencesAbsentMedia =
        layer.media_ref !== undefined && !assetIdByMediaId.has(layer.media_ref)

      const hasRichTierFields =
        !obsExt ||
        layer.time_basis === 'utc_iso' ||
        layer.listener.type === 'sensor' ||
        referencesAbsentMedia ||
        (authorship === 'machine' && layer.claim_permissions?.heard_allowed !== false) ||
        layer.tiers.some((tier) =>
          tier.events.some(
            (event) =>
              Object.hasOwn(event, 'value') ||
              event.unit !== undefined ||
              event.value_status !== undefined ||
              event.absence_reason !== undefined ||
              event.confidence_kind !== undefined ||
              event.uncertainty !== undefined ||
              event.start_utc !== undefined ||
              (authorship === 'machine' && event.basis === 'observed'),
          ),
        )

      const observationMeta: Record<string, unknown> = {
        time_basis: layer.time_basis,
        listener_type: layer.listener.type,
        has_claim_permissions: layer.claim_permissions !== undefined,
        ...(layer.claim_permissions
          ? { claim_permissions: structuredClone(layer.claim_permissions) }
          : {}),
        ...(layer.media_ref ? { media_ref: layer.media_ref } : {}),
        ...(layer.reading_convention
          ? { reading_convention: structuredClone(layer.reading_convention) }
          : {}),
        ...(layer.orientation_sha256 ? { orientation_sha256: layer.orientation_sha256 } : {}),
        ...(layer.limits?.length ? { limits: [...layer.limits] } : {}),
      }

      const listenedAt = deserializeSituatedDate(obsExt?.listened_at)
      const revisesRecordId = isStableId(obsExt?.revises_record_id)
        ? obsExt.revises_record_id
        : undefined

      rawImportedRecords.push({
        id: recordId,
        itemId,
        target,
        authorIdentityId,
        actorKind,
        authorship,
        ...(revisesRecordId ? { revisesRecordId } : {}),
        ...(nonEmptyString(obsExt?.title) ? { title: nonEmptyString(obsExt?.title) } : {}),
        body,
        language: parseLocale(obsExt?.language, language),
        ...(listenedAt ? { listenedAt } : {}),
        ...(listeningLocId ? { locationId: listeningLocId } : {}),
        ...((nonEmptyString(obsExt?.method) ?? nonEmptyString(layer.listening_mode))
          ? { method: nonEmptyString(obsExt?.method) ?? nonEmptyString(layer.listening_mode) }
          : {}),
        ...(resolvedContext ? { context: resolvedContext } : {}),
        visibility,
        ...(epistemicSummary.length > 0 ? { epistemicSummary } : {}),
        ...(agentProvenance ? { agentProvenance } : {}),
        statements,
        annotations,
        customFields: {
          'cesta:auditumLayerId': layerId,
          ...(layer.listener.label ? { 'cesta:auditumListenerLabel': layer.listener.label } : {}),
          ...(hasRichTierFields && layer.tiers.length > 0
            ? { 'cesta:auditumTiers': serializePreservedTiers(layer.tiers) }
            : {}),
          ...(hasRichTierFields ? { 'cesta:auditumObservationMeta': observationMeta } : {}),
        },
        createdAt: layer.created_at,
        updatedAt: nonEmptyString(obsExt?.updated_at) ?? layer.created_at,
        revision:
          typeof obsExt?.revision === 'number' &&
          Number.isSafeInteger(obsExt.revision) &&
          obsExt.revision >= 1
            ? obsExt.revision
            : 1,
      })
      continue
    }

    if (layer.kind === 'derivation') {
      const derivExt = isRecord(layer.ext?.[CESTA_AUDITUM_PROFILE])
        ? layer.ext![CESTA_AUDITUM_PROFILE]!
        : undefined
      if (layer.operation === 'cesta.edit_recipe' && isRecord(layer.parameters)) {
        const sourceAssetId =
          isStableId(derivExt?.source_asset_id) && assetIds.has(derivExt.source_asset_id)
            ? derivExt.source_asset_id
            : layer.input_media_refs?.[0]
              ? assetIdByMediaId.get(layer.input_media_refs[0])
              : undefined
        if (sourceAssetId) {
          const params = layer.parameters
          const rawOps = Array.isArray(params.operations) ? params.operations : []
          const operations = rawOps
            .map(deserializeEditOperation)
            .filter((entry): entry is EditOperation => entry !== undefined)
          const rawOut = isRecord(params.output) ? params.output : {}
          const container =
            rawOut.container === 'wav' ||
            rawOut.container === 'flac' ||
            rawOut.container === 'mp3' ||
            rawOut.container === 'm4a' ||
            rawOut.container === 'ogg'
              ? rawOut.container
              : 'wav'
          const sampleRatePolicy =
            rawOut.sample_rate_policy === 'preserve' ||
            rawOut.sample_rate_policy === '44100' ||
            rawOut.sample_rate_policy === '48000' ||
            rawOut.sample_rate_policy === '96000'
              ? rawOut.sample_rate_policy
              : 'preserve'
          const channelPolicy =
            rawOut.channel_policy === 'preserve' ||
            rawOut.channel_policy === 'mono' ||
            rawOut.channel_policy === 'stereo'
              ? rawOut.channel_policy
              : 'preserve'

          const recipeTs = Date.parse(layer.created_at) || baseTimestampMs + layerIndex * 10
          const recipeId = isStableId(derivExt?.recipe_id)
            ? derivExt.recipe_id
            : await deterministicStableId(`auditum:recipe:${layerId}`, recipeTs)
          const previousVersionId =
            isStableId(derivExt?.previous_version_id) &&
            editRecipes.some((candidate) => candidate.id === derivExt.previous_version_id)
              ? derivExt.previous_version_id
              : undefined
          const previous = previousVersionId
            ? editRecipes.find((candidate) => candidate.id === previousVersionId)
            : undefined
          const version = previous ? previous.version + 1 : 1
          const familyId = previous ? previous.familyId : recipeId

          editRecipes.push({
            id: recipeId,
            familyId,
            itemId,
            sourceAssetId: previous ? previous.sourceAssetId : sourceAssetId,
            ...(previous ? { previousVersionId: previous.id } : {}),
            version,
            name:
              nonEmptyString(derivExt?.name) ??
              nonEmptyString(params.name) ??
              `Edit recipe v${version}`,
            operations,
            output: {
              container,
              ...(nonEmptyString(rawOut.codec) ? { codec: nonEmptyString(rawOut.codec) } : {}),
              sampleRatePolicy,
              channelPolicy,
            },
            createdByUserId: isStableId(derivExt?.created_by_user_id)
              ? derivExt.created_by_user_id
              : isStableId(layer.actor?.id)
                ? layer.actor.id
                : ownerUserId,
            createdAt: layer.created_at,
          })
          continue
        }
      }

      thirdPartyDerivations.push({
        layer_id: layerId,
        operation: layer.operation,
        reversibility: layer.reversibility,
        new_subject: layer.new_subject,
        ...(layer.software ? { software: layer.software } : {}),
        ...(layer.note ? { note: layer.note } : {}),
        created_at: layer.created_at,
      })
      continue
    }

    if (layer.kind === 'annotation') {
      const annExt = isRecord(layer.ext?.[CESTA_AUDITUM_PROFILE])
        ? layer.ext![CESTA_AUDITUM_PROFILE]!
        : undefined
      if (annExt?.kind === 'workstation_note') {
        const noteTs = Date.parse(layer.created_at) || baseTimestampMs + layerIndex * 10
        const noteId = isStableId(annExt.note_id)
          ? annExt.note_id
          : await deterministicStableId(`auditum:note:${layerId}`, noteTs)
        const note: WorkstationNote = assertValidWorkstationNote({
          id: noteId,
          workspaceId: isStableId(annExt.workspace_id) ? annExt.workspace_id : workspaceId,
          ...(isStableId(annExt.project_id) ? { projectId: annExt.project_id } : { projectId }),
          ...(layer.title?.trim() ? { title: layer.title.trim() } : {}),
          body: layer.note ?? '',
          language: parseLocale(annExt.language, language),
          tags: [...new Set(layer.tags ?? [])],
          createdByUserId: isStableId(layer.actor?.id) ? layer.actor.id : ownerUserId,
          createdAt: layer.created_at,
          updatedAt: nonEmptyString(annExt.updated_at) ?? layer.created_at,
          revision:
            typeof annExt.revision === 'number' &&
            Number.isSafeInteger(annExt.revision) &&
            annExt.revision >= 1
              ? annExt.revision
              : 1,
        })
        notes.push(note)
        continue
      }

      for (const tag of layer.tags ?? []) {
        if (tag.trim()) tagSet.add(tag.trim())
      }
    }
  }

  // Normalize revision chains across merged public + private listening records.
  const listeningRecords: ListeningRecord[] = []
  const listeningRecordById = new Map<StableId, ListeningRecord>()
  for (const rawRecord of sortListeningRecordsTopologically(rawImportedRecords)) {
    if (listeningRecordById.has(rawRecord.id)) continue
    let revisesRecordId: StableId | undefined
    let revision = 1
    if (rawRecord.revisesRecordId) {
      const previous = listeningRecordById.get(rawRecord.revisesRecordId)
      if (
        previous &&
        listeningRecordAuthorship(rawRecord) === 'human' &&
        listeningRecordAuthorship(previous) === 'human' &&
        previous.authorIdentityId === rawRecord.authorIdentityId &&
        previous.actorKind === rawRecord.actorKind &&
        !listeningRecords.some((candidate) => candidate.revisesRecordId === previous.id)
      ) {
        revisesRecordId = previous.id
        revision = previous.revision + 1
      }
    }
    const normalized: ListeningRecord = {
      ...rawRecord,
      revision,
    }
    if (revisesRecordId) {
      normalized.revisesRecordId = revisesRecordId
    } else {
      delete normalized.revisesRecordId
    }
    listeningRecords.push(normalized)
    listeningRecordById.set(normalized.id, normalized)
  }

  const recipeIds = new Set(editRecipes.map((recipe) => recipe.id))
  for (const asset of audioAssets) {
    if (asset.editRecipeId && !recipeIds.has(asset.editRecipeId)) {
      delete asset.editRecipeId
      if (asset.role === 'edited_derivative') {
        asset.role = 'alternate'
      }
    }
  }

  // 5. Reconstruct Rights, Contributors, and Item aggregate.
  const rawRights = isRecord(cestaEnc?.rights) ? cestaEnc.rights : undefined
  const validConsent = new Set<RightsRecord['consentStatus']>([
    'not_required',
    'pending',
    'granted',
    'restricted',
    'withdrawn',
    'unknown',
  ])
  const validSensitivity = new Set<RightsRecord['sensitivity']>([
    'normal',
    'personal',
    'community',
    'ecological',
    'confidential',
  ])
  const validDownload = new Set<NonNullable<RightsRecord['downloadPolicy']>>([
    'public_original',
    'pool_only',
    'preview_only',
    'none',
  ])

  const rights: RightsRecord = {
    ...(nonEmptyString(rawRights?.rights_holder)
      ? { rightsHolder: nonEmptyString(rawRights?.rights_holder) }
      : options.defaultRights?.rightsHolder
        ? { rightsHolder: options.defaultRights.rightsHolder }
        : {}),
    license: normalizeLicense(
      nonEmptyString(rawRights?.license) ?? options.defaultRights?.license ?? 'all-rights-reserved',
    ),
    consentStatus:
      typeof rawRights?.consent_status === 'string' &&
      validConsent.has(rawRights.consent_status as RightsRecord['consentStatus'])
        ? (rawRights.consent_status as RightsRecord['consentStatus'])
        : (options.defaultRights?.consentStatus ?? 'unknown'),
    sensitivity:
      typeof rawRights?.sensitivity === 'string' &&
      validSensitivity.has(rawRights.sensitivity as RightsRecord['sensitivity'])
        ? (rawRights.sensitivity as RightsRecord['sensitivity'])
        : (options.defaultRights?.sensitivity ?? 'normal'),
    publicationAllowed:
      typeof rawRights?.publication_allowed === 'boolean'
        ? rawRights.publication_allowed
        : (options.defaultRights?.publicationAllowed ?? false),
    machineProcessingAllowed:
      typeof rawRights?.machine_processing_allowed === 'boolean'
        ? rawRights.machine_processing_allowed
        : (options.defaultRights?.machineProcessingAllowed ?? false),
    publicLocationPolicy:
      typeof rawRights?.public_location_policy === 'string' &&
      LOCATION_PRIVACY_SET.has(rawRights.public_location_policy as LocationPrivacy)
        ? (rawRights.public_location_policy as LocationPrivacy)
        : (options.defaultRights?.publicLocationPolicy ?? 'hidden'),
    ...(typeof rawRights?.download_policy === 'string' &&
    validDownload.has(rawRights.download_policy as NonNullable<RightsRecord['downloadPolicy']>)
      ? {
          downloadPolicy: rawRights.download_policy as NonNullable<RightsRecord['downloadPolicy']>,
        }
      : options.defaultRights?.downloadPolicy
        ? { downloadPolicy: options.defaultRights.downloadPolicy }
        : {}),
  }

  const contributors: ItemContributor[] = []
  if (Array.isArray(cestaEnc?.contributors)) {
    for (const entry of cestaEnc.contributors) {
      if (!isRecord(entry) || !isStableId(entry.actor_id) || !Array.isArray(entry.roles)) continue
      const roles = entry.roles.filter(
        (role): role is ContributorRole =>
          typeof role === 'string' && CONTRIBUTOR_ROLE_SET.has(role as ContributorRole),
      )
      if (roles.length === 0) continue
      contributors.push({
        actorId: entry.actor_id,
        ...(isStableId(entry.user_id) ? { userId: entry.user_id } : {}),
        roles,
      })
    }
  }

  const derivedKind = deriveItemKind({ audioAssets, listeningRecords })
  const rawStatus = cestaEnc?.status
  let status: ItemStatus =
    typeof rawStatus === 'string' && ITEM_STATUS_SET.has(rawStatus as ItemStatus)
      ? (rawStatus as ItemStatus)
      : 'draft'
  if (derivedKind === undefined) {
    status = 'draft'
  }

  const visibility: Visibility =
    typeof cestaEnc?.visibility === 'string' &&
    VISIBILITY_SET.has(cestaEnc.visibility as Visibility)
      ? (cestaEnc.visibility as Visibility)
      : 'private'

  const recordingCategory =
    typeof cestaEnc?.recording_category === 'string' &&
    RECORDING_CATEGORY_SET.has(cestaEnc.recording_category as RecordingCategory)
      ? (cestaEnc.recording_category as RecordingCategory)
      : undefined

  const acousticEnvironment =
    typeof cestaEnc?.acoustic_environment === 'string' &&
    ACOUSTIC_ENV_SET.has(cestaEnc.acoustic_environment as AcousticEnvironment)
      ? (cestaEnc.acoustic_environment as AcousticEnvironment)
      : typeof encounterLayer.environment?.setting === 'string' &&
          ACOUSTIC_ENV_SET.has(encounterLayer.environment.setting as AcousticEnvironment)
        ? (encounterLayer.environment.setting as AcousticEnvironment)
        : undefined

  const preservedProfiles = manifest.profiles.filter(
    (profile) => profile !== CESTA_AUDITUM_PROFILE && profile !== AUDITUM_GOVERNANCE_PROFILE,
  )

  const preservedMediaIdsByAssetId: Record<string, MediaRefId> = {}
  for (const [mediaId, assetId] of assetIdByMediaId.entries()) {
    preservedMediaIdsByAssetId[assetId] = mediaId
  }

  const customFields: Record<string, unknown> = {
    'cesta:auditumOrigin': {
      format: manifest.format,
      genesis_id: manifest.genesis_id,
      head_ids: [...manifest.head_ids],
      projection: manifest.projection,
      profiles: [...manifest.profiles],
      logical_ids: [...manifest.logical_ids],
    },
    ...(Object.keys(preservedMediaIdsByAssetId).length > 0
      ? { 'cesta:auditumMediaIds': preservedMediaIdsByAssetId }
      : {}),
    ...(mediaAbsences.length > 0 ? { 'cesta:auditumAbsences': mediaAbsences } : {}),
    ...(thirdPartyDerivations.length > 0
      ? { 'cesta:auditumDerivations': thirdPartyDerivations }
      : {}),
  }

  const item: Item = assertValidItem({
    id: itemId,
    workspaceId,
    projectId,
    ...(isStableId(cestaEnc?.activity_id) ? { activityId: cestaEnc.activity_id } : {}),
    ownerUserId,
    createdByUserId,
    title: encounterLayer.subject,
    summary: nonEmptyString(cestaEnc?.summary) ?? '',
    status,
    visibility,
    ...(derivedKind ? { derivedKind } : {}),
    language,
    tags: [...tagSet],
    ...(recordingCategory ? { recordingCategory } : {}),
    ...(acousticEnvironment ? { acousticEnvironment } : {}),
    ...(nonEmptyString(cestaEnc?.institutional_code)
      ? { institutionalCode: nonEmptyString(cestaEnc?.institutional_code) }
      : {}),
    customFields,
    provenance: {
      '/title': {
        source: 'imported',
        extractor: 'auditum/1',
        updatedAt: fallbackNowIso,
      },
    },
    contributors,
    audioAssets,
    ...(editRecipes.length > 0 ? { editRecipes } : {}),
    captureEvents,
    listeningRecords,
    locations,
    rights,
    createdAt: fallbackNowIso,
    updatedAt: nonEmptyString(cestaEnc?.updated_at) ?? fallbackNowIso,
    ...(nonEmptyString(cestaEnc?.published_at)
      ? { publishedAt: nonEmptyString(cestaEnc?.published_at) }
      : {}),
    revision:
      typeof cestaEnc?.revision === 'number' &&
      Number.isSafeInteger(cestaEnc.revision) &&
      cestaEnc.revision >= 1
        ? cestaEnc.revision
        : 1,
  })

  return {
    item,
    notes,
    genesisId: manifest.genesis_id,
    headIds: [...manifest.head_ids],
    isCestaOrigin,
    mediaBytesByAssetId,
    preservedProfiles,
  }
}
