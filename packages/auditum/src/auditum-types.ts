/**
 * Structural TypeScript types compatible with @auditum/core v0.2.0
 * (auditum/1 v1.0-draft2 and Tier 2 auditum.collection/1).
 *
 * Defined without external npm dependencies so @cesta/auditum stays 100%
 * offline-safe and browser-safe while remaining directly assignable to
 * @auditum/core codecs.
 */

export type Sha256Hex = string
export type Sha256Ref = `sha256:${string}`
export type ProfileId = string
export type MediaRefId = string
export type Rfc3339Timestamp = string

export type Projection = 'full' | 'thin' | 'redacted' | 'absent'

export type AbsenceKind = 'refused' | 'not_retained' | 'unavailable' | 'forgotten' | 'non_audio'

export type MediaStatus = 'embedded' | 'external' | 'ephemeral_local' | 'withheld' | 'absent'

export type EntryRole =
  'media' | 'feature' | 'preview' | 'disclosure' | 'layer' | 'signature' | 'summary' | 'extension'

export type EntryCompression = 'stored' | 'deflate'

export type ExtMap = Record<ProfileId, Record<string, unknown>>

export interface ArchiveEntryMeta {
  bytes: number
  sha256: Sha256Hex
  role: EntryRole
  media_type: string
  compression?: EntryCompression
  aligned_64?: boolean
}

export interface SoftBinding {
  algorithm: string
  value: string
  resolver_uri?: string
}

export interface MediaEntryBase {
  id: MediaRefId
  status: MediaStatus
  sha256?: Sha256Hex
  bytes?: number
  mime?: string
  duration_ms?: number
  sample_rate_hz?: number
  channels?: number
  path?: string
  resolvers?: string[]
  seektable_present?: boolean
  soft_bindings?: SoftBinding[]
  absence_kind?: AbsenceKind
  attributed_to?: string
  note?: string
  ext?: ExtMap
}

export interface EmbeddedMediaEntry extends MediaEntryBase {
  status: 'embedded'
  sha256: Sha256Hex
  bytes: number
  mime: string
  path: string
  absence_kind?: never
}

export interface ExternalMediaEntry extends MediaEntryBase {
  status: 'external'
  sha256: Sha256Hex
  bytes: number
  mime: string
  resolvers: string[]
  path?: never
}

export interface EphemeralLocalMediaEntry extends MediaEntryBase {
  status: 'ephemeral_local'
  absence_kind: AbsenceKind
  attributed_to: string
  path?: never
  resolvers?: never
}

export interface WithheldOrAbsentMediaEntry extends MediaEntryBase {
  status: 'withheld' | 'absent'
  absence_kind: AbsenceKind
  attributed_to: string
  path?: never
}

export type MediaEntry =
  EmbeddedMediaEntry | ExternalMediaEntry | EphemeralLocalMediaEntry | WithheldOrAbsentMediaEntry

export interface AuditumManifest {
  format: 'auditum/1'
  spec_revision?: string
  profiles: ProfileId[]
  required_profiles: ProfileId[]
  genesis_id: Sha256Ref
  head_ids: Sha256Ref[]
  logical_ids: string[]
  projection: Projection
  media: MediaEntry[]
  entries: Record<string, ArchiveEntryMeta>
}

export interface AbsenceRecord {
  absence_kind: AbsenceKind
  subject?: string
  attributed_to: string
  note?: string
}

export type AuditumActorType = 'human' | 'model' | 'sensor' | 'ensemble'

export interface AuditumActor {
  type: AuditumActorType
  id: string
  label?: string
}

export interface LegacyDigest {
  alg: string
  digest: string
  canonicalization: string
}

export type EmbeddingMetric = 'cosine' | 'l2' | 'dot'

export interface EmbeddingSpace {
  model: string
  revision: string
  preprocessing_sha256: Sha256Hex
  dimensions: number
  pooling: string
  metric: EmbeddingMetric
}

export type FeatureDtype = 'float32' | 'float16' | 'int16' | 'uint8' | 'json'
export type ReidentificationRisk = 'high' | 'medium' | 'low' | 'unknown'

export interface FeatureRef {
  sha256: Sha256Hex
  mime: string
  kind: string
  path?: string
  dtype?: FeatureDtype
  embedding_space?: EmbeddingSpace
  window_ms?: [number, number]
  reidentification_risk?: ReidentificationRisk
}

export type ClaimBasis =
  | 'observed'
  | 'measured'
  | 'inferred'
  | 'interpreted'
  | 'speculative'
  | 'uncertain'
  | 'undetermined'

export type ValueStatus = 'known' | 'unknown' | 'withheld' | 'unavailable' | 'not_applicable'
export type ConfidenceKind = 'not_provided' | 'uncalibrated_score' | 'calibrated_probability'

export interface TierEvent {
  label: string
  start_ms?: number
  end_ms?: number
  start_utc?: Rfc3339Timestamp
  end_utc?: Rfc3339Timestamp
  value?: unknown
  value_status?: ValueStatus
  unit?: string
  absence_reason?: string
  confidence?: number
  confidence_kind?: ConfidenceKind
  uncertainty?: string
  basis?: ClaimBasis
  notes?: string
}

export interface ObservationTier {
  name: string
  description?: string
  events: TierEvent[]
}

export interface MediaRelease {
  media_sha256: Sha256Hex
  genesis_id: Sha256Ref
  audience: string
  authorized_by: string
  basis: string
  expires_at?: Rfc3339Timestamp
  revoked?: boolean
}

export interface LayerBase {
  schema: 'auditum.layer/1'
  parent_ids: Sha256Ref[]
  created_at: Rfc3339Timestamp
  disclosures?: Sha256Ref[]
  legacy_digests?: LegacyDigest[]
  ext?: ExtMap
}

export interface CaptureApparatus {
  device?: string
  microphones?: string[]
  software?: string
  sample_rate_hz?: number
  channels?: number
  notes?: string
}

export interface EncounterEnvironment {
  coarse_region?: string
  setting?: string
  notes?: string
}

export interface MediaBinding {
  media_id: string
  sha256: string
  byte_length: number
  mime_type: string
}

export interface EncounterLayer extends LayerBase {
  media_bindings?: MediaBinding[]
  kind: 'encounter'
  parent_ids: []
  subject: string
  occurred_at?: Rfc3339Timestamp
  time_zone?: string
  media_refs?: MediaRefId[]
  media_absence?: AbsenceRecord
  capture_apparatus?: CaptureApparatus
  environment?: EncounterEnvironment
}

export type TimeBasis = 'media_offset_ms' | 'utc_iso' | 'unanchored'

export type RepresentationForm =
  'waveform' | 'spectrogram' | 'mel_spectrogram' | 'transcript' | 'features' | 'symbolic' | 'other'

export interface InputRendition {
  submitted_sha256?: Sha256Hex
  representation_form?: RepresentationForm
  sample_rate_hz?: number
  channels?: number
  start_sample?: number
  end_sample?: number
  start_ms?: number
  end_ms?: number
  encoding?: string
  transformations?: string[]
  binding_basis?: 'verified' | 'unknown'
}

export interface ClaimPermissions {
  heard_allowed?: boolean
  measured_allowed?: boolean
  inferred_allowed?: boolean
  interpreted_allowed?: boolean
  speculative_allowed?: boolean
}

export interface PassTelemetry {
  status: 'complete' | 'abstained' | 'failed' | 'cancelled'
  latency_ms?: number
  input_tokens?: number
  output_tokens?: number
  cost_usd?: number
}

export interface ReadingConvention {
  id: string
  revision: string
}

export interface ObservationApparatus {
  name?: string
  version?: string
  provider_id?: string
  model_id?: string
  requested_model_id?: string
  deployment_id?: string
  revision?: string
  runtime_backend?: string
  weights_sha256?: Sha256Hex
  input_sha256?: Sha256Hex
  prompt_sha256?: Sha256Hex
  aperture_hz?: [number, number]
  notes?: string
}

export interface ObservationLayer extends LayerBase {
  kind: 'observation'
  listener: AuditumActor
  time_basis: TimeBasis
  media_ref?: MediaRefId
  apparatus?: ObservationApparatus
  listening_mode?: string
  reading_convention?: ReadingConvention
  orientation_sha256?: Sha256Hex
  target_kind?: 'media' | 'representation' | 'layer'
  report_of_layer_ids?: Sha256Ref[]
  context_policy?: 'independent' | 'informed'
  context_layer_ids?: Sha256Ref[]
  input_rendition?: InputRendition
  claim_permissions?: ClaimPermissions
  telemetry?: PassTelemetry
  tiers: ObservationTier[]
  feature_refs?: FeatureRef[]
  summary?: string
  limits?: string[]
}

export type AnnotationType = 'curatorial' | 'evaluation' | 'relation' | 'attestation' | 'other'

export interface AnnotationRelation {
  relation_type: string
  target_genesis_id?: Sha256Ref
  target_layer_id?: Sha256Ref
  target_logical_id?: string
  source_time_range_ms?: [number, number]
  target_time_range_ms?: [number, number]
  note?: string
}

export interface AnnotationEvaluation {
  metric: string
  value: number | string | boolean
  scale?: string
  note?: string
}

export interface AnnotationLayer extends LayerBase {
  kind: 'annotation'
  target_layer_ids: Sha256Ref[]
  annotation_type: AnnotationType
  actor?: AuditumActor
  title?: string
  tags?: string[]
  relations?: AnnotationRelation[]
  evaluations?: AnnotationEvaluation[]
  note?: string
}

export type Reversibility = 'reversible' | 'lossy' | 'irreversible' | 'unknown'

export interface DerivationSoftware {
  name: string
  version?: string
  digest?: Sha256Ref
}

export interface DerivationLayer extends LayerBase {
  kind: 'derivation'
  operation: string
  reversibility: Reversibility
  new_subject: boolean
  actor?: AuditumActor
  parameters?: Record<string, unknown>
  input_media_refs?: MediaRefId[]
  output_media_refs?: MediaRefId[]
  source_genesis_ids?: Sha256Ref[]
  conditioning_layer_ids?: Sha256Ref[]
  prompt_sha256?: Sha256Hex
  software?: DerivationSoftware
  note?: string
}

export type DisputeStatus = 'open' | 'resolved' | 'undetermined'

export interface DisputeLayer extends LayerBase {
  kind: 'dispute'
  target_layer_ids: Sha256Ref[]
  status: DisputeStatus
  actor: AuditumActor
  subject?: string
  time_range_ms?: [number, number]
  note: string
  resolution_note?: string
}

export type GovernanceSubtype =
  'policy_ref' | 'refusal' | 'media_release' | 'projection_receipt' | 'snapshot_attestation'

export interface GovernanceLayer extends LayerBase {
  kind: 'governance'
  subtype: GovernanceSubtype
  authority: string
  policy_id?: string
  policy_sha256?: Sha256Hex
  content_included?: false
  rules_applied?: string[]
  withheld?: AbsenceRecord[]
  absence_kind?: AbsenceKind
  attributed_to?: string
  reason?: string
  media_releases?: MediaRelease[]
  target_projection?: Projection
  stripped_disclosure_ids?: Sha256Ref[]
  media_bindings?: MediaBinding[]
  snapshot_sha256?: string
  stripped_feature_sha256?: string[]
  stripped_media_sha256?: Sha256Hex[]
  absences?: AbsenceRecord[]
  note?: string
}

export interface ForgettingLayer extends LayerBase {
  kind: 'forgetting'
  scope?: 'store' | 'encounter'
  pruned_layer_ids: Sha256Ref[]
  pruned_media_sha256: Sha256Hex[]
  pruned_disclosure_ids: Sha256Ref[]
  authority: string
  reason: string
  content_included: false
}

export interface ExtensionLayer extends LayerBase {
  kind: `${string}/${string}`
  [key: string]: unknown
}

export type AuditumLayer =
  | EncounterLayer
  | ObservationLayer
  | AnnotationLayer
  | DerivationLayer
  | DisputeLayer
  | GovernanceLayer
  | ForgettingLayer
  | ExtensionLayer

export type DisclosureCategory =
  'location' | 'identity' | 'private_note' | 'policy_prose' | 'ungranted_summary' | 'other'

export interface RedactionHint {
  absence_kind: AbsenceKind
  subject: string
  attributed_to: string
}

export interface AuditumDisclosure {
  schema: 'auditum.disclosure/1'
  audience: string
  category: DisclosureCategory
  payload: Record<string, unknown>
  created_at?: Rfc3339Timestamp
  retention_note?: string
  redaction_hint?: RedactionHint
  ext?: ExtMap
}

export type SignaturePurpose = 'authorship' | 'attestation' | 'governance' | 'custody' | 'other'

export interface SignatureTimestamp {
  standard: 'rfc3161' | 'sigstore_bundle' | 'opentimestamps' | 'other'
  digest_alg: 'sha256'
  target: 'layer' | 'signature'
  token_b64: string
  tsa_uri?: string
}

export interface AuditumSignature {
  schema: 'auditum.signature/1'
  alg: 'Ed25519'
  target_layer_id: Sha256Ref
  public_key: string
  key_fingerprint: string
  signature: string
  signed_at: Rfc3339Timestamp
  signer_label?: string
  signer_uri?: string
  purpose?: SignaturePurpose
  timestamps?: SignatureTimestamp[]
  ext?: ExtMap
}

export interface BinaryArtifactInput {
  path: string
  bytes: Uint8Array
  mediaType: string
  role?: EntryRole
  compression?: EntryCompression
}

export interface RenderMarkdownOptions {
  suppressProse?: boolean
}

export interface AuditumBundleInput {
  specRevision?: string
  profiles?: ProfileId[]
  requiredProfiles?: ProfileId[]
  logicalIds?: string[]
  projection: Projection
  genesisId?: Sha256Ref
  headIds?: Sha256Ref[]
  media: MediaEntry[]
  layers: AuditumLayer[]
  disclosures?: AuditumDisclosure[]
  signatures?: AuditumSignature[]
  mediaFiles?: Map<string, Uint8Array> | Record<string, Uint8Array>
  artifacts?: BinaryArtifactInput[]
  includeMarkdown?: boolean
  markdown?: string
  markdownOptions?: RenderMarkdownOptions
}

export interface UnpackedAuditumLike {
  manifest: AuditumManifest
  layers: ReadonlyMap<Sha256Ref, AuditumLayer> | Readonly<Record<string, AuditumLayer>>
  disclosures?:
    ReadonlyMap<Sha256Ref, AuditumDisclosure> | Readonly<Record<string, AuditumDisclosure>>
  entries?: ReadonlyMap<string, Uint8Array>
}

export type CollectionKind = 'corpus' | 'constellation' | 'session_weave' | 'listening_score'
export type CollectionMemberStatus = 'present' | 'forgotten' | 'withheld' | 'unavailable'
export type ScoreTrackKind = 'sound' | 'listening' | 'text' | 'coded_silence'

export interface CollectionMember {
  genesis_id: Sha256Ref
  status?: CollectionMemberStatus
  absence_reason?: string
  head_ids?: Sha256Ref[]
  logical_ids?: string[]
  role?: string
  offset_ms?: number
  start_utc?: Rfc3339Timestamp
  duration_ms?: number
  resolver_uri?: string
  relative_path?: string
}

export interface CollectionTie {
  from_genesis_id: Sha256Ref
  to_genesis_id: Sha256Ref
  from_layer_id?: Sha256Ref
  to_layer_id?: Sha256Ref
  from_time_range_ms?: [number, number]
  to_time_range_ms?: [number, number]
  relation_type: string
  note?: string
}

export interface CollectionMove {
  move_id?: string
  role: 'listening' | 'reasoning' | 'sounding' | 'decision' | 'evaluation'
  timestamp: Rfc3339Timestamp
  genesis_id?: Sha256Ref
  layer_id?: Sha256Ref
  decision_outcome?: string
  summary?: string
}

export interface ScoreAutomationLane {
  parameter: 'gain_db' | 'pan'
  points: Array<{ at_ms: number; value: number }>
}

export interface ScoreCue {
  cue_id: string
  start_ms: number
  end_ms: number
  member_genesis_id?: Sha256Ref
  layer_id?: Sha256Ref
  media_id?: string
  source_start_ms?: number
  source_end_ms?: number
  fade_in_ms?: number
  fade_out_ms?: number
  text?: string
  overrides_sound?: boolean
  absence_reason?: string
  automation?: ScoreAutomationLane[]
}

export interface ScoreTrack {
  track_id: string
  kind: ScoreTrackKind
  label?: string
  mute?: boolean
  solo?: boolean
  gain_db?: number
  pan?: number
  cues: ScoreCue[]
}

export interface ChildCollectionRef {
  collection_id: string
  sha256?: Sha256Hex
  member_count?: number
  resolver_uri?: string
  relative_path?: string
}

export interface CollectionPolicyRef {
  policy_id: string
  policy_sha256: Sha256Hex
  policy_profile_sha256?: Sha256Hex
  content_included: false
}

export interface AuditumCollection {
  schema: 'auditum.collection/1'
  collection_id: string
  collection_kind?: CollectionKind
  missing_member_policy?: 'surface_absence' | 'fail_closed'
  title: string
  description?: string
  created_at: Rfc3339Timestamp
  profiles?: ProfileId[]
  logical_ids?: string[]
  orientation_sha256?: Sha256Hex
  policy_ref?: CollectionPolicyRef
  child_collections?: ChildCollectionRef[]
  members: CollectionMember[]
  ties?: CollectionTie[]
  moves?: CollectionMove[]
  score_tracks?: ScoreTrack[]
  signature?: AuditumSignature
  ext?: ExtMap
}
