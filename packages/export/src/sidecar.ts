import {
  assertValidItem,
  CESTA_ITEM_SCHEMA_URL,
  CESTA_SCHEMA_VERSION,
  type AgentProvenance,
  type Annotation,
  type AudioAsset,
  type CaptureEvent,
  type EditOperation,
  type EditRecipe,
  type Item,
  type ListeningRecord,
  type ListeningStatement,
  type Location,
  type MediaAttachment,
  type ProvenanceEntry,
  type RightsRecord,
  type SituatedDateTime,
  type StableId,
  normalizeLicense,
} from '@cesta/domain'
import { validateItemSidecar, type SchemaIssue } from '@cesta/schemas'

export const CESTA_CONTEXT = [
  'https://schema.org',
  'https://www.w3.org/ns/anno.jsonld',
  {
    cesta: 'https://labs.sonicfield.org/ns/cesta/',
    dc: 'http://purl.org/dc/terms/',
  },
] as const

export const CESTA_ATTRIBUTION_PROFILE_KEY = 'cesta:attributionProfiles' as const
export const CESTA_ATTRIBUTION_PROFILE_FORMAT = 'cesta-attribution-profiles@0.1' as const

export interface PortableAttributionProfile {
  userId: StableId
  actorId: StableId
  username?: string
  displayName: string
  organization?: string
  website?: string
}

export interface SerializeItemSidecarOptions {
  attributionProfiles?: readonly PortableAttributionProfile[]
}

export function serializeAttributionProfiles(
  profiles: readonly PortableAttributionProfile[],
): Record<string, unknown> {
  return {
    format: CESTA_ATTRIBUTION_PROFILE_FORMAT,
    profiles: profiles.map((profile) => ({
      user_id: profile.userId,
      actor_id: profile.actorId,
      username: profile.username,
      display_name: profile.displayName,
      ...(profile.organization ? { organization: profile.organization } : {}),
      ...(profile.website ? { website: profile.website } : {}),
    })),
  }
}

interface SituatedDateTimeData {
  local?: string
  time_zone?: string
  utc?: string
  source: SituatedDateTime['source']
  confirmed: boolean
  raw?: string
}

interface ProvenanceEntryData {
  source: ProvenanceEntry['source']
  source_field?: string
  actor_id?: StableId
  extractor?: string
  extractor_version?: string
  inherited_from_id?: StableId
  confidence?: number
  raw_value?: unknown
  accepted_by_user?: boolean
  updated_at: string
}

interface LocationData {
  id: StableId
  role: Location['role']
  geometry?: Location['geometry']
  public_geometry?: Location['publicGeometry']
  bbox?: Location['bbox']
  label: string
  accuracy_m?: number
  altitude_m?: number
  source: Location['source']
  privacy: Location['privacy']
  municipality?: string
  administrative_area?: string
  country_code?: string
  notes?: string
  created_at: string
  updated_at: string
}

interface AnnotationData {
  id: StableId
  listening_record_id: StableId
  target_asset_id: StableId
  start_ms: number
  end_ms?: number
  body: string
  motivation: Annotation['motivation']
  epistemic_status: Annotation['epistemicStatus']
  confidence?: number
  tags: string[]
  created_at: string
  updated_at: string
}

interface ListeningStatementData {
  id: StableId
  category: ListeningStatement['category']
  body: string
  confidence?: number
  start_ms?: number
  end_ms?: number
}

interface AgentProvenanceData {
  agent_identity_id?: StableId
  model: string
  model_version: string
  provider_or_runtime: string
  harness: string
  executed_at: string
  input_asset_sha256?: string
  parameters?: Record<string, unknown>
  responsible_user_id?: StableId
  responsible_policy?: string
}

interface ListeningRecordData {
  id: StableId
  item_id: StableId
  target: {
    type: ListeningRecord['target']['type']
    asset_id?: StableId
    start_ms?: number
    end_ms?: number
  }
  author_identity_id: StableId
  actor_kind: ListeningRecord['actorKind']
  authorship?: ListeningRecord['authorship']
  revises_record_id?: StableId
  title?: string
  body: string
  language: ListeningRecord['language']
  listened_at?: SituatedDateTimeData
  location_id?: StableId
  method?: string
  context?: string
  visibility: ListeningRecord['visibility']
  epistemic_summary?: ListeningRecord['epistemicSummary']
  agent_provenance?: AgentProvenanceData
  statements: ListeningStatementData[]
  annotations: AnnotationData[]
  custom_fields: Record<string, unknown>
  created_at: string
  updated_at: string
  revision: number
}

interface AudioAssetData {
  id: StableId
  item_id: StableId
  role: AudioAsset['role']
  source_asset_id?: StableId
  edit_recipe_id?: StableId
  original_filename: string
  storage_uri: string
  mime_type: string
  container?: string
  codec?: string
  file_size_bytes: number
  sha256: string
  duration_ms?: number
  sample_rate_hz?: number
  bit_depth?: number
  channels?: number
  channel_layout?: string
  embedded_created_at?: SituatedDateTimeData
  embedded_metadata: Record<string, unknown>
  raw_extraction: Record<string, unknown>
  extractor_name?: string
  extractor_version?: string
  ingest_status: AudioAsset['ingestStatus']
  created_at: string
}

interface MediaAttachmentData {
  id: StableId
  item_id: StableId
  kind: MediaAttachment['kind']
  original_filename: string
  storage_uri: string
  preview_uri?: string
  mime_type: string
  file_size_bytes: number
  sha256: string
  width?: number
  height?: number
  caption?: string
  alt_text?: string
  is_cover?: boolean
  order: number
  exif_stripped?: boolean
  visibility: MediaAttachment['visibility']
  created_at: string
}

type EditOperationData =
  | { type: 'trim'; start_ms: number; end_ms: number }
  | { type: 'fade_in' | 'fade_out'; duration_ms: number; curve: 'linear' | 'qsin' | 'exp' }
  | {
      type: 'eq'
      highpass: { enabled: boolean; frequency_hz: number }
      bands: Array<{ enabled: boolean; frequency_hz: number; gain_db: number; q: number }>
      lowpass: { enabled: boolean; frequency_hz: number }
    }
  | { type: 'gain'; db: number }
  | { type: 'channel_select'; channels: number[] }
  | { type: 'mono_downmix'; strategy: 'average' | 'left' | 'right' }
  | { type: 'peak_normalize'; target_dbfs: number }
  | {
      type: 'loudness_normalize'
      integrated_lufs: number
      true_peak_dbtp: number
      mode: 'two_pass'
    }

interface EditRecipeData {
  id: StableId
  family_id: StableId
  item_id: StableId
  source_asset_id: StableId
  previous_version_id?: StableId
  version: number
  name: string
  operations: EditOperationData[]
  output: {
    container: EditRecipe['output']['container']
    codec?: string
    sample_rate_policy: EditRecipe['output']['sampleRatePolicy']
    channel_policy: EditRecipe['output']['channelPolicy']
  }
  created_by_user_id: StableId
  created_at: string
}

interface CaptureEventData {
  id: StableId
  item_id: StableId
  asset_id: StableId
  started_at?: SituatedDateTimeData
  location_id?: StableId
  recordist_identity_ids: StableId[]
  equipment: Record<string, unknown>
  field_context?: string
  custom_fields: Record<string, unknown>
  created_at: string
  updated_at: string
  revision: number
}

interface RightsData {
  rights_holder?: string
  license: string
  consent_status: RightsRecord['consentStatus']
  sensitivity: RightsRecord['sensitivity']
  publication_allowed: boolean
  machine_processing_allowed: boolean
  public_location_policy: RightsRecord['publicLocationPolicy']
  download_policy?: RightsRecord['downloadPolicy']
  notes?: string
}

export interface ItemSidecar {
  $schema: typeof CESTA_ITEM_SCHEMA_URL
  '@context': readonly [string, string, { readonly cesta: string; readonly dc: string }]
  schema_version: typeof CESTA_SCHEMA_VERSION
  id: StableId
  workspace_id: StableId
  project_id: StableId
  activity_id?: StableId
  owner_user_id: StableId
  created_by_user_id: StableId
  title: string
  summary: string
  status: Item['status']
  visibility: Item['visibility']
  derived_kind?: Item['derivedKind']
  language: Item['language']
  tags: string[]
  recording_category?: Item['recordingCategory']
  acoustic_environment?: Item['acousticEnvironment']
  participants?: string[]
  institutional_code?: string
  custom_fields: Record<string, unknown>
  provenance: Record<string, ProvenanceEntryData>
  contributors: Array<{
    actor_id: StableId
    user_id?: StableId
    roles: Item['contributors'][number]['roles']
  }>
  audio_assets: AudioAssetData[]
  attachments?: MediaAttachmentData[]
  edit_recipes: EditRecipeData[]
  capture_events: CaptureEventData[]
  listening_records: ListeningRecordData[]
  locations: LocationData[]
  rights: RightsData
  created_at: string
  updated_at: string
  published_at?: string
  revision: number
  deleted_at?: string
}

export class SidecarValidationError extends Error {
  override readonly name = 'SidecarValidationError'

  constructor(readonly issues: SchemaIssue[]) {
    super(
      `Invalid Cesta sidecar: ${issues
        .map((issue) => `${issue.path} ${issue.message}`)
        .join('; ')}`,
    )
  }
}

function serializeSituatedDate(value: SituatedDateTime): SituatedDateTimeData {
  return {
    ...(value.local ? { local: value.local } : {}),
    ...(value.timeZone ? { time_zone: value.timeZone } : {}),
    ...(value.utc ? { utc: value.utc } : {}),
    source: value.source,
    confirmed: value.confirmed,
    ...(value.raw ? { raw: value.raw } : {}),
  }
}

function deserializeSituatedDate(value: SituatedDateTimeData): SituatedDateTime {
  return {
    ...(value.local ? { local: value.local } : {}),
    ...(value.time_zone ? { timeZone: value.time_zone } : {}),
    ...(value.utc ? { utc: value.utc } : {}),
    source: value.source,
    confirmed: value.confirmed,
    ...(value.raw ? { raw: value.raw } : {}),
  }
}

function serializeProvenance(value: ProvenanceEntry): ProvenanceEntryData {
  return {
    source: value.source,
    ...(value.sourceField ? { source_field: value.sourceField } : {}),
    ...(value.actorId ? { actor_id: value.actorId } : {}),
    ...(value.extractor ? { extractor: value.extractor } : {}),
    ...(value.extractorVersion ? { extractor_version: value.extractorVersion } : {}),
    ...(value.inheritedFromId ? { inherited_from_id: value.inheritedFromId } : {}),
    ...(value.confidence !== undefined ? { confidence: value.confidence } : {}),
    ...(value.rawValue !== undefined ? { raw_value: value.rawValue } : {}),
    ...(value.acceptedByUser !== undefined ? { accepted_by_user: value.acceptedByUser } : {}),
    updated_at: value.updatedAt,
  }
}

function deserializeProvenance(value: ProvenanceEntryData): ProvenanceEntry {
  return {
    source: value.source,
    ...(value.source_field ? { sourceField: value.source_field } : {}),
    ...(value.actor_id ? { actorId: value.actor_id } : {}),
    ...(value.extractor ? { extractor: value.extractor } : {}),
    ...(value.extractor_version ? { extractorVersion: value.extractor_version } : {}),
    ...(value.inherited_from_id ? { inheritedFromId: value.inherited_from_id } : {}),
    ...(value.confidence !== undefined ? { confidence: value.confidence } : {}),
    ...(value.raw_value !== undefined ? { rawValue: value.raw_value } : {}),
    ...(value.accepted_by_user !== undefined ? { acceptedByUser: value.accepted_by_user } : {}),
    updatedAt: value.updated_at,
  }
}

function serializeLocation(value: Location): LocationData {
  return {
    id: value.id,
    role: value.role,
    ...(value.geometry ? { geometry: value.geometry } : {}),
    ...(value.publicGeometry ? { public_geometry: value.publicGeometry } : {}),
    ...(value.bbox ? { bbox: value.bbox } : {}),
    label: value.label,
    ...(value.accuracyM !== undefined ? { accuracy_m: value.accuracyM } : {}),
    ...(value.altitudeM !== undefined ? { altitude_m: value.altitudeM } : {}),
    source: value.source,
    privacy: value.privacy,
    ...(value.municipality ? { municipality: value.municipality } : {}),
    ...(value.administrativeArea ? { administrative_area: value.administrativeArea } : {}),
    ...(value.countryCode ? { country_code: value.countryCode } : {}),
    ...(value.notes ? { notes: value.notes } : {}),
    created_at: value.createdAt,
    updated_at: value.updatedAt,
  }
}

function deserializeLocation(value: LocationData): Location {
  return {
    id: value.id,
    role: value.role,
    ...(value.geometry ? { geometry: value.geometry } : {}),
    ...(value.public_geometry ? { publicGeometry: value.public_geometry } : {}),
    ...(value.bbox ? { bbox: value.bbox } : {}),
    label: value.label,
    ...(value.accuracy_m !== undefined ? { accuracyM: value.accuracy_m } : {}),
    ...(value.altitude_m !== undefined ? { altitudeM: value.altitude_m } : {}),
    source: value.source,
    privacy: value.privacy,
    ...(value.municipality ? { municipality: value.municipality } : {}),
    ...(value.administrative_area ? { administrativeArea: value.administrative_area } : {}),
    ...(value.country_code ? { countryCode: value.country_code } : {}),
    ...(value.notes ? { notes: value.notes } : {}),
    createdAt: value.created_at,
    updatedAt: value.updated_at,
  }
}

function serializeAnnotation(value: Annotation): AnnotationData {
  return {
    id: value.id,
    listening_record_id: value.listeningRecordId,
    target_asset_id: value.targetAssetId,
    start_ms: value.startMs,
    ...(value.endMs !== undefined ? { end_ms: value.endMs } : {}),
    body: value.body,
    motivation: value.motivation,
    epistemic_status: value.epistemicStatus,
    ...(value.confidence !== undefined ? { confidence: value.confidence } : {}),
    tags: value.tags,
    created_at: value.createdAt,
    updated_at: value.updatedAt,
  }
}

function deserializeAnnotation(value: AnnotationData): Annotation {
  return {
    id: value.id,
    listeningRecordId: value.listening_record_id,
    targetAssetId: value.target_asset_id,
    startMs: value.start_ms,
    ...(value.end_ms !== undefined ? { endMs: value.end_ms } : {}),
    body: value.body,
    motivation: value.motivation,
    epistemicStatus: value.epistemic_status,
    ...(value.confidence !== undefined ? { confidence: value.confidence } : {}),
    tags: value.tags,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
  }
}

function serializeStatement(value: ListeningStatement): ListeningStatementData {
  return {
    id: value.id,
    category: value.category,
    body: value.body,
    ...(value.confidence !== undefined ? { confidence: value.confidence } : {}),
    ...(value.startMs !== undefined ? { start_ms: value.startMs } : {}),
    ...(value.endMs !== undefined ? { end_ms: value.endMs } : {}),
  }
}

function deserializeStatement(value: ListeningStatementData): ListeningStatement {
  return {
    id: value.id,
    category: value.category,
    body: value.body,
    ...(value.confidence !== undefined ? { confidence: value.confidence } : {}),
    ...(value.start_ms !== undefined ? { startMs: value.start_ms } : {}),
    ...(value.end_ms !== undefined ? { endMs: value.end_ms } : {}),
  }
}

function serializeAgentProvenance(value: AgentProvenance): AgentProvenanceData {
  return {
    ...(value.agentIdentityId ? { agent_identity_id: value.agentIdentityId } : {}),
    model: value.model,
    model_version: value.modelVersion,
    provider_or_runtime: value.providerOrRuntime,
    harness: value.harness,
    executed_at: value.executedAt,
    ...(value.inputAssetSha256 ? { input_asset_sha256: value.inputAssetSha256 } : {}),
    ...(value.parameters ? { parameters: value.parameters } : {}),
    ...(value.responsibleUserId ? { responsible_user_id: value.responsibleUserId } : {}),
    ...(value.responsiblePolicy ? { responsible_policy: value.responsiblePolicy } : {}),
  }
}

function deserializeAgentProvenance(value: AgentProvenanceData): AgentProvenance {
  return {
    ...(value.agent_identity_id ? { agentIdentityId: value.agent_identity_id } : {}),
    model: value.model,
    modelVersion: value.model_version,
    providerOrRuntime: value.provider_or_runtime,
    harness: value.harness,
    executedAt: value.executed_at,
    ...(value.input_asset_sha256 ? { inputAssetSha256: value.input_asset_sha256 } : {}),
    ...(value.parameters ? { parameters: value.parameters } : {}),
    ...(value.responsible_user_id ? { responsibleUserId: value.responsible_user_id } : {}),
    ...(value.responsible_policy ? { responsiblePolicy: value.responsible_policy } : {}),
  }
}

function serializeListeningRecord(value: ListeningRecord): ListeningRecordData {
  return {
    id: value.id,
    item_id: value.itemId,
    target: {
      type: value.target.type,
      ...(value.target.assetId ? { asset_id: value.target.assetId } : {}),
      ...(value.target.startMs !== undefined ? { start_ms: value.target.startMs } : {}),
      ...(value.target.endMs !== undefined ? { end_ms: value.target.endMs } : {}),
    },
    author_identity_id: value.authorIdentityId,
    actor_kind: value.actorKind,
    ...(value.authorship ? { authorship: value.authorship } : {}),
    ...(value.revisesRecordId ? { revises_record_id: value.revisesRecordId } : {}),
    ...(value.title ? { title: value.title } : {}),
    body: value.body,
    language: value.language,
    ...(value.listenedAt ? { listened_at: serializeSituatedDate(value.listenedAt) } : {}),
    ...(value.locationId ? { location_id: value.locationId } : {}),
    ...(value.method ? { method: value.method } : {}),
    ...(value.context ? { context: value.context } : {}),
    visibility: value.visibility,
    ...(value.epistemicSummary ? { epistemic_summary: value.epistemicSummary } : {}),
    ...(value.agentProvenance
      ? { agent_provenance: serializeAgentProvenance(value.agentProvenance) }
      : {}),
    statements: value.statements.map(serializeStatement),
    annotations: value.annotations.map(serializeAnnotation),
    custom_fields: structuredClone(value.customFields),
    created_at: value.createdAt,
    updated_at: value.updatedAt,
    revision: value.revision,
  }
}

function deserializeListeningRecord(value: ListeningRecordData): ListeningRecord {
  return {
    id: value.id,
    itemId: value.item_id,
    target: {
      type: value.target.type,
      ...(value.target.asset_id ? { assetId: value.target.asset_id } : {}),
      ...(value.target.start_ms !== undefined ? { startMs: value.target.start_ms } : {}),
      ...(value.target.end_ms !== undefined ? { endMs: value.target.end_ms } : {}),
    },
    authorIdentityId: value.author_identity_id,
    actorKind: value.actor_kind,
    ...(value.authorship ? { authorship: value.authorship } : {}),
    ...(value.revises_record_id ? { revisesRecordId: value.revises_record_id } : {}),
    ...(value.title ? { title: value.title } : {}),
    body: value.body,
    language: value.language,
    ...(value.listened_at ? { listenedAt: deserializeSituatedDate(value.listened_at) } : {}),
    ...(value.location_id ? { locationId: value.location_id } : {}),
    ...(value.method ? { method: value.method } : {}),
    ...(value.context ? { context: value.context } : {}),
    visibility: value.visibility,
    ...(value.epistemic_summary ? { epistemicSummary: value.epistemic_summary } : {}),
    ...(value.agent_provenance
      ? { agentProvenance: deserializeAgentProvenance(value.agent_provenance) }
      : {}),
    statements: value.statements.map(deserializeStatement),
    annotations: value.annotations.map(deserializeAnnotation),
    customFields: structuredClone(value.custom_fields),
    createdAt: value.created_at,
    updatedAt: value.updated_at,
    revision: value.revision,
  }
}

function serializeAudioAsset(value: AudioAsset): AudioAssetData {
  return {
    id: value.id,
    item_id: value.itemId,
    role: value.role,
    ...(value.sourceAssetId ? { source_asset_id: value.sourceAssetId } : {}),
    ...(value.editRecipeId ? { edit_recipe_id: value.editRecipeId } : {}),
    original_filename: value.originalFilename,
    storage_uri: value.storageUri,
    mime_type: value.mimeType,
    ...(value.container ? { container: value.container } : {}),
    ...(value.codec ? { codec: value.codec } : {}),
    file_size_bytes: value.fileSizeBytes,
    sha256: value.sha256,
    ...(value.durationMs !== undefined ? { duration_ms: value.durationMs } : {}),
    ...(value.sampleRateHz !== undefined ? { sample_rate_hz: value.sampleRateHz } : {}),
    ...(value.bitDepth !== undefined ? { bit_depth: value.bitDepth } : {}),
    ...(value.channels !== undefined ? { channels: value.channels } : {}),
    ...(value.channelLayout ? { channel_layout: value.channelLayout } : {}),
    ...(value.embeddedCreatedAt
      ? { embedded_created_at: serializeSituatedDate(value.embeddedCreatedAt) }
      : {}),
    embedded_metadata: structuredClone(value.embeddedMetadata),
    raw_extraction: structuredClone(value.rawExtraction),
    ...(value.extractorName ? { extractor_name: value.extractorName } : {}),
    ...(value.extractorVersion ? { extractor_version: value.extractorVersion } : {}),
    ingest_status: value.ingestStatus,
    created_at: value.createdAt,
  }
}

function deserializeAudioAsset(value: AudioAssetData): AudioAsset {
  return {
    id: value.id,
    itemId: value.item_id,
    role: value.role,
    ...(value.source_asset_id ? { sourceAssetId: value.source_asset_id } : {}),
    ...(value.edit_recipe_id ? { editRecipeId: value.edit_recipe_id } : {}),
    originalFilename: value.original_filename,
    storageUri: value.storage_uri,
    mimeType: value.mime_type,
    ...(value.container ? { container: value.container } : {}),
    ...(value.codec ? { codec: value.codec } : {}),
    fileSizeBytes: value.file_size_bytes,
    sha256: value.sha256,
    ...(value.duration_ms !== undefined ? { durationMs: value.duration_ms } : {}),
    ...(value.sample_rate_hz !== undefined ? { sampleRateHz: value.sample_rate_hz } : {}),
    ...(value.bit_depth !== undefined ? { bitDepth: value.bit_depth } : {}),
    ...(value.channels !== undefined ? { channels: value.channels } : {}),
    ...(value.channel_layout ? { channelLayout: value.channel_layout } : {}),
    ...(value.embedded_created_at
      ? { embeddedCreatedAt: deserializeSituatedDate(value.embedded_created_at) }
      : {}),
    embeddedMetadata: structuredClone(value.embedded_metadata),
    rawExtraction: structuredClone(value.raw_extraction),
    ...(value.extractor_name ? { extractorName: value.extractor_name } : {}),
    ...(value.extractor_version ? { extractorVersion: value.extractor_version } : {}),
    ingestStatus: value.ingest_status,
    createdAt: value.created_at,
  }
}

function serializeMediaAttachment(value: MediaAttachment): MediaAttachmentData {
  return {
    id: value.id,
    item_id: value.itemId,
    kind: value.kind,
    original_filename: value.originalFilename,
    storage_uri: value.storageUri,
    ...(value.previewUri ? { preview_uri: value.previewUri } : {}),
    mime_type: value.mimeType,
    file_size_bytes: value.fileSizeBytes,
    sha256: value.sha256,
    ...(value.width !== undefined ? { width: value.width } : {}),
    ...(value.height !== undefined ? { height: value.height } : {}),
    ...(value.caption ? { caption: value.caption } : {}),
    ...(value.altText ? { alt_text: value.altText } : {}),
    ...(value.isCover !== undefined ? { is_cover: value.isCover } : {}),
    order: value.order,
    ...(value.exifStripped !== undefined ? { exif_stripped: value.exifStripped } : {}),
    visibility: value.visibility,
    created_at: value.createdAt,
  }
}

function deserializeMediaAttachment(value: MediaAttachmentData): MediaAttachment {
  return {
    id: value.id,
    itemId: value.item_id,
    kind: value.kind,
    originalFilename: value.original_filename,
    storageUri: value.storage_uri,
    ...(value.preview_uri ? { previewUri: value.preview_uri } : {}),
    mimeType: value.mime_type,
    fileSizeBytes: value.file_size_bytes,
    sha256: value.sha256,
    ...(value.width !== undefined ? { width: value.width } : {}),
    ...(value.height !== undefined ? { height: value.height } : {}),
    ...(value.caption ? { caption: value.caption } : {}),
    ...(value.alt_text ? { altText: value.alt_text } : {}),
    ...(value.is_cover !== undefined ? { isCover: value.is_cover } : {}),
    order: value.order,
    ...(value.exif_stripped !== undefined ? { exifStripped: value.exif_stripped } : {}),
    visibility: value.visibility,
    createdAt: value.created_at,
  }
}

function serializeEditOperation(operation: EditOperation): EditOperationData {
  switch (operation.type) {
    case 'trim':
      return { type: operation.type, start_ms: operation.startMs, end_ms: operation.endMs }
    case 'fade_in':
    case 'fade_out':
      return { type: operation.type, duration_ms: operation.durationMs, curve: operation.curve }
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
      return { type: operation.type, db: operation.db }
    case 'channel_select':
      return { type: operation.type, channels: [...operation.channels] }
    case 'mono_downmix':
      return { type: operation.type, strategy: operation.strategy }
    case 'peak_normalize':
      return { type: operation.type, target_dbfs: operation.targetDbfs }
    case 'loudness_normalize':
      return {
        type: operation.type,
        integrated_lufs: operation.integratedLufs,
        true_peak_dbtp: operation.truePeakDbtp,
        mode: operation.mode,
      }
  }
}

function deserializeEditOperation(operation: EditOperationData): EditOperation {
  switch (operation.type) {
    case 'trim':
      return { type: operation.type, startMs: operation.start_ms, endMs: operation.end_ms }
    case 'fade_in':
    case 'fade_out':
      return { type: operation.type, durationMs: operation.duration_ms, curve: operation.curve }
    case 'eq':
      return {
        type: 'eq',
        highpass: {
          enabled: operation.highpass.enabled,
          frequencyHz: operation.highpass.frequency_hz,
        },
        bands: operation.bands.map((band) => ({
          enabled: band.enabled,
          frequencyHz: band.frequency_hz,
          gainDb: band.gain_db,
          q: band.q,
        })),
        lowpass: {
          enabled: operation.lowpass.enabled,
          frequencyHz: operation.lowpass.frequency_hz,
        },
      }
    case 'gain':
      return { type: operation.type, db: operation.db }
    case 'channel_select':
      return { type: operation.type, channels: [...operation.channels] }
    case 'mono_downmix':
      return { type: operation.type, strategy: operation.strategy }
    case 'peak_normalize':
      return { type: operation.type, targetDbfs: operation.target_dbfs }
    case 'loudness_normalize':
      return {
        type: operation.type,
        integratedLufs: operation.integrated_lufs,
        truePeakDbtp: operation.true_peak_dbtp,
        mode: operation.mode,
      }
  }
}

function serializeEditRecipe(recipe: EditRecipe): EditRecipeData {
  return {
    id: recipe.id,
    family_id: recipe.familyId,
    item_id: recipe.itemId,
    source_asset_id: recipe.sourceAssetId,
    ...(recipe.previousVersionId ? { previous_version_id: recipe.previousVersionId } : {}),
    version: recipe.version,
    name: recipe.name,
    operations: recipe.operations.map(serializeEditOperation),
    output: {
      container: recipe.output.container,
      ...(recipe.output.codec ? { codec: recipe.output.codec } : {}),
      sample_rate_policy: recipe.output.sampleRatePolicy,
      channel_policy: recipe.output.channelPolicy,
    },
    created_by_user_id: recipe.createdByUserId,
    created_at: recipe.createdAt,
  }
}

function deserializeEditRecipe(recipe: EditRecipeData): EditRecipe {
  return {
    id: recipe.id,
    familyId: recipe.family_id,
    itemId: recipe.item_id,
    sourceAssetId: recipe.source_asset_id,
    ...(recipe.previous_version_id ? { previousVersionId: recipe.previous_version_id } : {}),
    version: recipe.version,
    name: recipe.name,
    operations: recipe.operations.map(deserializeEditOperation),
    output: {
      container: recipe.output.container,
      ...(recipe.output.codec ? { codec: recipe.output.codec } : {}),
      sampleRatePolicy: recipe.output.sample_rate_policy,
      channelPolicy: recipe.output.channel_policy,
    },
    createdByUserId: recipe.created_by_user_id,
    createdAt: recipe.created_at,
  }
}

function serializeCaptureEvent(value: CaptureEvent): CaptureEventData {
  return {
    id: value.id,
    item_id: value.itemId,
    asset_id: value.assetId,
    ...(value.startedAt ? { started_at: serializeSituatedDate(value.startedAt) } : {}),
    ...(value.locationId ? { location_id: value.locationId } : {}),
    recordist_identity_ids: [...value.recordistIdentityIds],
    equipment: structuredClone(value.equipment),
    ...(value.fieldContext ? { field_context: value.fieldContext } : {}),
    custom_fields: structuredClone(value.customFields),
    created_at: value.createdAt,
    updated_at: value.updatedAt,
    revision: value.revision,
  }
}

function deserializeCaptureEvent(value: CaptureEventData): CaptureEvent {
  return {
    id: value.id,
    itemId: value.item_id,
    assetId: value.asset_id,
    ...(value.started_at ? { startedAt: deserializeSituatedDate(value.started_at) } : {}),
    ...(value.location_id ? { locationId: value.location_id } : {}),
    recordistIdentityIds: [...value.recordist_identity_ids],
    equipment: structuredClone(value.equipment),
    ...(value.field_context ? { fieldContext: value.field_context } : {}),
    customFields: structuredClone(value.custom_fields),
    createdAt: value.created_at,
    updatedAt: value.updated_at,
    revision: value.revision,
  }
}

export function serializeRightsRecord(value: RightsRecord): RightsData {
  return {
    ...(value.rightsHolder ? { rights_holder: value.rightsHolder } : {}),
    license: normalizeLicense(value.license),
    consent_status: value.consentStatus,
    sensitivity: value.sensitivity,
    publication_allowed: value.publicationAllowed,
    machine_processing_allowed: value.machineProcessingAllowed,
    public_location_policy: value.publicLocationPolicy,
    ...(value.downloadPolicy ? { download_policy: value.downloadPolicy } : {}),
    ...(value.notes ? { notes: value.notes } : {}),
  }
}

function deserializeRights(value: RightsData): RightsRecord {
  return {
    ...(value.rights_holder ? { rightsHolder: value.rights_holder } : {}),
    license: normalizeLicense(value.license),
    consentStatus: value.consent_status,
    sensitivity: value.sensitivity,
    publicationAllowed: value.publication_allowed,
    machineProcessingAllowed: value.machine_processing_allowed,
    publicLocationPolicy: value.public_location_policy,
    ...(value.download_policy ? { downloadPolicy: value.download_policy } : {}),
    ...(value.notes ? { notes: value.notes } : {}),
  }
}

export function serializeItemSidecar(
  item: Item,
  options: SerializeItemSidecarOptions = {},
): ItemSidecar {
  assertValidItem(item)

  const customFields = structuredClone(item.customFields)
  if (options.attributionProfiles?.length) {
    customFields[CESTA_ATTRIBUTION_PROFILE_KEY] = serializeAttributionProfiles(
      options.attributionProfiles,
    )
  }

  return {
    $schema: CESTA_ITEM_SCHEMA_URL,
    '@context': CESTA_CONTEXT,
    schema_version: CESTA_SCHEMA_VERSION,
    id: item.id,
    workspace_id: item.workspaceId,
    project_id: item.projectId,
    ...(item.activityId ? { activity_id: item.activityId } : {}),
    owner_user_id: item.ownerUserId,
    created_by_user_id: item.createdByUserId,
    title: item.title,
    summary: item.summary,
    status: item.status,
    visibility: item.visibility,
    ...(item.derivedKind ? { derived_kind: item.derivedKind } : {}),
    language: item.language,
    tags: [...item.tags],
    ...(item.recordingCategory ? { recording_category: item.recordingCategory } : {}),
    ...(item.acousticEnvironment ? { acoustic_environment: item.acousticEnvironment } : {}),
    ...(item.participants?.length ? { participants: [...item.participants] } : {}),
    ...(item.institutionalCode ? { institutional_code: item.institutionalCode } : {}),
    custom_fields: customFields,
    provenance: Object.fromEntries(
      Object.entries(item.provenance).map(([path, entry]) => [path, serializeProvenance(entry)]),
    ),
    contributors: item.contributors.map((contributor) => ({
      actor_id: contributor.actorId,
      ...(contributor.userId ? { user_id: contributor.userId } : {}),
      roles: [...contributor.roles],
    })),
    audio_assets: item.audioAssets.map(serializeAudioAsset),
    ...(item.attachments?.length
      ? { attachments: item.attachments.map(serializeMediaAttachment) }
      : {}),
    edit_recipes: (item.editRecipes ?? []).map(serializeEditRecipe),
    capture_events: item.captureEvents.map(serializeCaptureEvent),
    listening_records: item.listeningRecords.map(serializeListeningRecord),
    locations: item.locations.map(serializeLocation),
    rights: serializeRightsRecord(item.rights),
    created_at: item.createdAt,
    updated_at: item.updatedAt,
    ...(item.publishedAt ? { published_at: item.publishedAt } : {}),
    revision: item.revision,
    ...(item.deletedAt ? { deleted_at: item.deletedAt } : {}),
  }
}

export async function deserializeItemSidecar(value: unknown): Promise<Item> {
  // Desktop builds before the native import bridge fix wrote only `rights`
  // in domain camelCase. Accept that one known shape on read so an otherwise
  // intact Library can reopen; any subsequent save writes the canonical form.
  let candidate = value
  if (value && typeof value === 'object' && 'rights' in value) {
    const rights = value.rights
    if (
      rights &&
      typeof rights === 'object' &&
      !Array.isArray(rights) &&
      'consentStatus' in rights &&
      'publicationAllowed' in rights &&
      'machineProcessingAllowed' in rights &&
      'publicLocationPolicy' in rights &&
      Object.keys(rights).every((key) =>
        [
          'rightsHolder',
          'license',
          'consentStatus',
          'sensitivity',
          'publicationAllowed',
          'machineProcessingAllowed',
          'publicLocationPolicy',
          'downloadPolicy',
          'notes',
        ].includes(key),
      )
    ) {
      candidate = {
        ...value,
        rights: serializeRightsRecord(rights as RightsRecord),
      }
    }
  }
  const validation = await validateItemSidecar(candidate)
  if (!validation.valid) throw new SidecarValidationError(validation.issues)

  const sidecar = candidate as ItemSidecar
  const item: Item = {
    id: sidecar.id,
    workspaceId: sidecar.workspace_id,
    projectId: sidecar.project_id,
    ...(sidecar.activity_id ? { activityId: sidecar.activity_id } : {}),
    ownerUserId: sidecar.owner_user_id,
    createdByUserId: sidecar.created_by_user_id,
    title: sidecar.title,
    summary: sidecar.summary,
    status: sidecar.status,
    visibility: sidecar.visibility,
    ...(sidecar.derived_kind ? { derivedKind: sidecar.derived_kind } : {}),
    language: sidecar.language,
    tags: [...sidecar.tags],
    ...(sidecar.recording_category ? { recordingCategory: sidecar.recording_category } : {}),
    ...(sidecar.acoustic_environment ? { acousticEnvironment: sidecar.acoustic_environment } : {}),
    ...(sidecar.participants?.length ? { participants: [...sidecar.participants] } : {}),
    ...(sidecar.institutional_code ? { institutionalCode: sidecar.institutional_code } : {}),
    customFields: structuredClone(sidecar.custom_fields),
    provenance: Object.fromEntries(
      Object.entries(sidecar.provenance).map(([path, entry]) => [
        path,
        deserializeProvenance(entry),
      ]),
    ),
    contributors: sidecar.contributors.map((contributor) => ({
      actorId: contributor.actor_id,
      ...(contributor.user_id ? { userId: contributor.user_id } : {}),
      roles: [...contributor.roles],
    })),
    audioAssets: sidecar.audio_assets.map(deserializeAudioAsset),
    ...(sidecar.attachments?.length
      ? { attachments: sidecar.attachments.map(deserializeMediaAttachment) }
      : {}),
    ...(sidecar.edit_recipes?.length
      ? { editRecipes: sidecar.edit_recipes.map(deserializeEditRecipe) }
      : {}),
    captureEvents: sidecar.capture_events.map(deserializeCaptureEvent),
    listeningRecords: sidecar.listening_records.map(deserializeListeningRecord),
    locations: sidecar.locations.map(deserializeLocation),
    rights: deserializeRights(sidecar.rights),
    createdAt: sidecar.created_at,
    updatedAt: sidecar.updated_at,
    ...(sidecar.published_at ? { publishedAt: sidecar.published_at } : {}),
    revision: sidecar.revision,
    ...(sidecar.deleted_at ? { deletedAt: sidecar.deleted_at } : {}),
  }

  return assertValidItem(item)
}

export function stringifyItemSidecar(
  item: Item,
  options: SerializeItemSidecarOptions = {},
): string {
  return `${JSON.stringify(serializeItemSidecar(item, options), null, 2)}\n`
}
