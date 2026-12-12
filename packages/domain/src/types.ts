export const CESTA_SCHEMA_VERSION = '0.1.0' as const
export const CESTA_ITEM_SCHEMA_URL =
  'https://labs.sonicfield.org/cesta/schemas/0.1.0/item.schema.json' as const

export type StableId = `urn:uuid:${string}`
export type IsoDateTime = string
export type Locale = 'en' | 'es'

export type ProjectRole =
  'administrator' | 'coordinator' | 'facilitator' | 'contributor' | 'cataloger' | 'viewer'

export interface LocalizedText {
  en?: string
  es?: string
}

export type ItemStatus = 'draft' | 'submitted' | 'reviewed' | 'published' | 'archived'
export type Visibility = 'private' | 'project' | 'link' | 'public' | 'restricted'
export type DerivedItemKind = 'recording' | 'listening' | 'media' | 'mixed'
export type ActorKind = 'human' | 'collective' | 'agent' | 'hybrid'
export type EpistemicStatus =
  'heard' | 'measured' | 'inferred' | 'undetermined' | 'context' | 'response'

export interface Workspace {
  id: StableId
  name: LocalizedText
  defaultLanguage: Locale
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface Project {
  id: StableId
  workspaceId: StableId
  slug: string
  title: LocalizedText
  description?: LocalizedText
  status: 'active' | 'archived'
  defaultLanguage: Locale
  defaultVisibility: Visibility
  defaultLocationPrivacy: LocationPrivacy
  createdByUserId: StableId
  revision: number
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export type MetadataFieldKey =
  | 'title'
  | 'summary'
  | 'activityId'
  | 'eventDate'
  | 'place'
  | 'municipality'
  | 'tags'
  | 'visibility'
  | 'rightsHolder'
  | 'license'
  | 'consentStatus'
  | 'sensitivity'
  | 'publicLocationPolicy'
  | `custom:${string}`

export type MetadataRequirement = 'optional' | 'submission' | 'publication'
export type MetadataEditor = 'participant' | 'coordinator'

export interface ControlledVocabularyEntry {
  value: string
  label: LocalizedText
}

export interface MetadataTemplateField {
  key: MetadataFieldKey
  label: LocalizedText
  helpText?: LocalizedText
  visible: boolean
  requirement: MetadataRequirement
  editableBy: MetadataEditor
  defaultValue?: unknown
  vocabulary?: ControlledVocabularyEntry[]
}

export interface ProjectTemplate {
  id: StableId
  projectId: StableId
  name: LocalizedText
  fields: MetadataTemplateField[]
  allowedGeometryTypes: SpatialGeometryType[]
  defaultLocationPrivacy: LocationPrivacy
  publicationRequiresConsent: boolean
  publicationRequiresRightsHolder: boolean
  createdByUserId: StableId
  revision: number
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export type ItemReadinessPhase = 'submission' | 'publication'

export interface ItemReadinessIssue {
  phase: ItemReadinessPhase
  code: string
  field: MetadataFieldKey | 'content' | 'rights'
  label: LocalizedText
  message: string
}

export interface Activity {
  id: StableId
  projectId: StableId
  title: LocalizedText
  description?: LocalizedText
  startsAt?: IsoDateTime
  endsAt?: IsoDateTime
  timeZone?: string
  placeLabel?: string
  municipality?: string
  defaultTags: string[]
  defaultVisibility: Visibility
  defaultRights?: Partial<RightsRecord>
  instructions?: LocalizedText
  route?: GeoJsonGeometry
  createdByUserId: StableId
  revision: number
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface BulkMetadataChanges {
  activity?: Activity
  addTags?: string[]
  removeTags?: string[]
  visibility?: Visibility
  rights?: Partial<RightsRecord>
  customFields?: Record<string, unknown>
}

export type ActorType = 'person' | 'collective' | 'organization' | 'machine' | 'service'

export interface Actor {
  id: StableId
  workspaceId: StableId
  actorType: ActorType
  displayName: string
  publicProfile?: Record<string, unknown>
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface UserProfile {
  id: StableId
  workspaceId: StableId
  actorId: StableId
  displayName: string
  locale: Locale
  status: 'active' | 'invited' | 'disabled'
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export type ContributorRole =
  | 'recordist'
  | 'listener'
  | 'facilitator'
  | 'editor'
  | 'cataloger'
  | 'researcher'
  | 'participant'
  | 'rights_holder'
  | 'uploader'
  | 'other'

export interface ItemContributor {
  actorId: StableId
  userId?: StableId
  roles: ContributorRole[]
}

export interface PointGeometry {
  type: 'Point'
  coordinates: [number, number]
}

export interface LineStringGeometry {
  type: 'LineString'
  coordinates: [number, number][]
}

export interface PolygonGeometry {
  type: 'Polygon'
  coordinates: [number, number][][]
}

export interface MultiPolygonGeometry {
  type: 'MultiPolygon'
  coordinates: [number, number][][][]
}

export type GeoJsonGeometry =
  PointGeometry | LineStringGeometry | PolygonGeometry | MultiPolygonGeometry

export type SpatialGeometryType = GeoJsonGeometry['type']
export type SpatialGeometryScope = 'exact' | 'public'

export interface SpatialBounds {
  west: number
  south: number
  east: number
  north: number
}

export type LocationRole =
  | 'capture'
  | 'listening'
  | 'activity_route'
  | 'representative'
  | 'publication'
  | 'source_described'
  | 'other'

export type LocationPrivacy = 'exact' | 'blurred' | 'area_only' | 'hidden'
export type LocationSource = 'manual' | 'device' | 'embedded' | 'inherited' | 'import'

export interface Location {
  id: StableId
  role: LocationRole
  geometry?: GeoJsonGeometry
  publicGeometry?: GeoJsonGeometry
  bbox?: [number, number, number, number]
  label: string
  accuracyM?: number
  altitudeM?: number
  source: LocationSource
  privacy: LocationPrivacy
  municipality?: string
  administrativeArea?: string
  countryCode?: string
  notes?: string
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface SituatedDateTime {
  local?: string
  timeZone?: string
  utc?: IsoDateTime
  source:
    | 'user'
    | 'embedded_bwf'
    | 'embedded_ixml'
    | 'embedded_generic'
    | 'filename'
    | 'filesystem'
    | 'inherited'
    | 'ingest'
  confirmed: boolean
  raw?: string
}

export interface ProvenanceEntry {
  source: 'user' | 'detected' | 'inherited' | 'imported' | 'agent'
  sourceField?: string
  actorId?: StableId
  extractor?: string
  extractorVersion?: string
  inheritedFromId?: StableId
  confidence?: number
  rawValue?: unknown
  acceptedByUser?: boolean
  updatedAt: IsoDateTime
}

export type AudioAssetRole =
  | 'original'
  | 'preservation_master'
  | 'alternate'
  | 'attachment'
  | 'edited_derivative'
  | 'web_preview'
  | 'channel_preview'
  | 'excerpt'
  | 'external_reference'

export type FadeCurve = 'linear' | 'qsin' | 'exp'

export interface EqFilterStage {
  enabled: boolean
  frequencyHz: number
}

/**
 * Peaking bands an EQ operation may carry. The editor offers three by default; the schema, both
 * FFmpeg renderers and the browser accept up to this many (`audio-edit-recipe.schema.json`
 * `maxItems`, `apps/worker` `compileFilters`, `crates/desktop-native` `compile_eq_filters`).
 */
export const EQ_MAX_PEAKING_BANDS = 6

export interface EqPeakingBand {
  enabled: boolean
  frequencyHz: number
  gainDb: number
  q: number
}

export interface ParametricEqOperation {
  type: 'eq'
  highpass: EqFilterStage
  bands: EqPeakingBand[]
  lowpass: EqFilterStage
}

export type EditOperation =
  | { type: 'trim'; startMs: number; endMs: number }
  | { type: 'fade_in'; durationMs: number; curve: FadeCurve }
  | { type: 'fade_out'; durationMs: number; curve: FadeCurve }
  | ParametricEqOperation
  | { type: 'gain'; db: number }
  | { type: 'channel_select'; channels: number[] }
  | { type: 'mono_downmix'; strategy: 'average' | 'left' | 'right' }
  | { type: 'peak_normalize'; targetDbfs: number }
  | {
      type: 'loudness_normalize'
      integratedLufs: number
      truePeakDbtp: number
      mode: 'two_pass'
    }

export interface EditRecipeOutput {
  container: 'wav' | 'flac' | 'mp3' | 'm4a' | 'ogg'
  codec?: string
  sampleRatePolicy: 'preserve' | '44100' | '48000' | '96000'
  channelPolicy: 'preserve' | 'mono' | 'stereo'
}

export interface EditRecipe {
  id: StableId
  familyId: StableId
  itemId: StableId
  sourceAssetId: StableId
  previousVersionId?: StableId
  version: number
  name: string
  operations: EditOperation[]
  output: EditRecipeOutput
  createdByUserId: StableId
  createdAt: IsoDateTime
}

export interface AudioAsset {
  id: StableId
  itemId: StableId
  role: AudioAssetRole
  sourceAssetId?: StableId
  editRecipeId?: StableId
  originalFilename: string
  storageUri: string
  mimeType: string
  container?: string
  codec?: string
  fileSizeBytes: number
  sha256: string
  durationMs?: number
  sampleRateHz?: number
  bitDepth?: number
  channels?: number
  channelLayout?: string
  embeddedCreatedAt?: SituatedDateTime
  embeddedMetadata: Record<string, unknown>
  rawExtraction: Record<string, unknown>
  extractorName?: string
  extractorVersion?: string
  ingestStatus: 'metadata_only' | 'selected' | 'processing' | 'ready' | 'error'
  createdAt: IsoDateTime
}

export type MediaAttachmentKind = 'image' | 'sketch' | 'document' | 'video' | 'other'

export interface MediaAttachment {
  id: StableId
  itemId: StableId
  kind: MediaAttachmentKind
  originalFilename: string
  storageUri: string
  previewUri?: string
  mimeType: string
  fileSizeBytes: number
  sha256: string
  width?: number
  height?: number
  caption?: string
  altText?: string
  isCover?: boolean
  order: number
  exifStripped?: boolean
  visibility: Visibility
  createdAt: IsoDateTime
}

export type RecordingCategory =
  | 'soundscape'
  | 'bioacoustics'
  | 'testimony'
  | 'interview'
  | 'traditional_music'
  | 'craft_work'
  | 'public_space'
  | 'water_weather'
  | 'experiment'
  | 'other'

export type AcousticEnvironment = 'natural' | 'rural' | 'urban' | 'indoor' | 'mixed'

export type DownloadPolicy = 'public_original' | 'pool_only' | 'preview_only' | 'none'

export interface CaptureEvent {
  id: StableId
  itemId: StableId
  assetId: StableId
  startedAt?: SituatedDateTime
  locationId?: StableId
  recordistIdentityIds: StableId[]
  equipment: Record<string, unknown>
  fieldContext?: string
  customFields: Record<string, unknown>
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
  revision: number
}

export interface ListeningTarget {
  type: 'item' | 'asset' | 'fragment' | 'activity' | 'location'
  assetId?: StableId
  startMs?: number
  endMs?: number
}

export interface ListeningStatement {
  id: StableId
  category: EpistemicStatus
  body: string
  confidence?: number
  startMs?: number
  endMs?: number
}

export interface Annotation {
  id: StableId
  listeningRecordId: StableId
  targetAssetId: StableId
  startMs: number
  endMs?: number
  body: string
  motivation: 'describing' | 'classifying' | 'commenting' | 'questioning' | 'linking' | 'measuring'
  epistemicStatus: EpistemicStatus
  confidence?: number
  tags: string[]
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
}

export interface AgentProvenance {
  agentIdentityId?: StableId
  model: string
  modelVersion: string
  providerOrRuntime: string
  harness: string
  executedAt: IsoDateTime
  inputAssetSha256?: string
  parameters?: Record<string, unknown>
  responsibleUserId?: StableId
  responsiblePolicy?: string
}

export type ListeningRecordAuthorship = 'human' | 'machine'

export type ResearchCapability =
  | 'get_item'
  | 'search_items'
  | 'create_listening_record'
  | 'attach_annotation'
  | 'list_project_vocabularies'
  | 'export_record'

export interface AgentIdentity {
  id: StableId
  workspaceId: StableId
  projectId: StableId
  actorId: StableId
  displayName: string
  providerOrRuntime: string
  model: string
  modelVersion: string
  harness: string
  responsibleUserId?: StableId
  responsiblePolicy: string
  capabilities: ResearchCapability[]
  enabled: boolean
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
  revision: number
}

export interface ResearchIntegrationPolicy {
  projectId: StableId
  externalProcessingEnabled: boolean
  allowedAgentIds: StableId[]
  allowedCapabilities: ResearchCapability[]
  allowedRuntimes: string[]
  requireItemMachineProcessingPermission: boolean
  updatedByUserId: StableId
  updatedAt: IsoDateTime
  revision: number
}

export interface ListeningRecord {
  id: StableId
  itemId: StableId
  target: ListeningTarget
  authorIdentityId: StableId
  actorKind: ActorKind
  /**
   * Names who authored this account, independently of the actor(s) described
   * by it. Legacy sidecars omit the field and are classified conservatively
   * from actorKind by the domain helpers.
   */
  authorship?: ListeningRecordAuthorship
  /** The previous immutable human-authored version, when this is a revision. */
  revisesRecordId?: StableId
  title?: string
  body: string
  language: Locale
  listenedAt?: SituatedDateTime
  locationId?: StableId
  method?: string
  context?: string
  visibility: Visibility
  epistemicSummary?: EpistemicStatus[]
  agentProvenance?: AgentProvenance
  statements: ListeningStatement[]
  annotations: Annotation[]
  customFields: Record<string, unknown>
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
  revision: number
}

export type ConsentStatus =
  'not_required' | 'pending' | 'granted' | 'restricted' | 'withdrawn' | 'unknown'

export type Sensitivity = 'normal' | 'personal' | 'community' | 'ecological' | 'confidential'

export interface RightsRecord {
  rightsHolder?: string
  license: string
  consentStatus: ConsentStatus
  sensitivity: Sensitivity
  publicationAllowed: boolean
  machineProcessingAllowed: boolean
  publicLocationPolicy: LocationPrivacy
  downloadPolicy?: DownloadPolicy
  notes?: string
}

export interface Item {
  id: StableId
  workspaceId: StableId
  projectId: StableId
  activityId?: StableId
  ownerUserId: StableId
  createdByUserId: StableId
  title: string
  summary: string
  status: ItemStatus
  visibility: Visibility
  derivedKind?: DerivedItemKind
  language: Locale
  tags: string[]
  recordingCategory?: RecordingCategory
  acousticEnvironment?: AcousticEnvironment
  participants?: string[]
  institutionalCode?: string
  customFields: Record<string, unknown>
  provenance: Record<string, ProvenanceEntry>
  contributors: ItemContributor[]
  audioAssets: AudioAsset[]
  attachments?: MediaAttachment[]
  editRecipes?: EditRecipe[]
  captureEvents: CaptureEvent[]
  listeningRecords: ListeningRecord[]
  locations: Location[]
  rights: RightsRecord
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
  publishedAt?: IsoDateTime
  revision: number
  deletedAt?: IsoDateTime
}

export interface CreateItemInput {
  createdByActorId?: StableId
  workspaceId: StableId
  projectId: StableId
  activityId?: StableId
  ownerUserId: StableId
  createdByUserId: StableId
  title: string
  summary?: string
  visibility: Visibility
  language: Locale
  rights: RightsRecord
}

export interface ItemSearchQuery {
  text?: string
  projectId?: StableId
  activityId?: StableId
  kind?: DerivedItemKind
  status?: ItemStatus
  visibility?: Visibility
  ownerUserId?: StableId
  contributorActorId?: StableId
  tag?: string
  place?: string
}

export interface ItemSearchResult {
  items: Item[]
  total: number
}

export interface SpatialItemQuery {
  bounds: SpatialBounds
  scope: SpatialGeometryScope
  roles?: LocationRole[]
  geometryTypes?: SpatialGeometryType[]
  text?: string
}

export interface AuditEvent {
  id: StableId
  entityType:
    | 'project'
    | 'activity'
    | 'item'
    | 'listening_record'
    | 'location'
    | 'rights'
    | 'asset'
    | 'upload'
    | 'review'
    | 'publication'
    | 'membership'
    | 'invitation'
    | 'session'
    | 'job'
  entityId: StableId
  eventType: string
  actorUserId: StableId
  before?: unknown
  after?: unknown
  occurredAt: IsoDateTime
}
