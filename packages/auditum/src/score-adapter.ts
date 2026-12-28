/**
 * Bidirectional adapter between Cesta Listening Scores (Sound tracks, Listening tracks,
 * Text tracks, mixer/automation lanes, and coded-silence intervals) and Auditum Tier 2
 * collections (`auditum.collection/1`, `collection_kind: "listening_score"` or `"constellation"`).
 */

import {
  assertValidListeningScore,
  assertValidWorkstationNote,
  isStableId,
  parseLocale,
  SOUND_AUTOMATION_LIMITS,
  SOUND_MIXER_LIMITS,
  soundAutomationValueAt,
  type CodedSilence,
  type FadeCurve,
  type ListeningScore,
  type ListeningTrack,
  type ListeningTrackCue,
  type Locale,
  type SoundAutomationLane,
  type SoundAutomationParameter,
  type SoundAutomationPoint,
  type SoundTrack,
  type SoundTrackCue,
  type StableId,
  type TextTrack,
  type TextTrackCue,
  type WorkstationNote,
  type WorkstationTrack,
} from '@cesta/domain'
import type {
  AuditumCollection,
  CollectionKind,
  CollectionMember,
  CollectionMemberStatus,
  CollectionTie,
  ScoreAutomationLane,
  ScoreCue,
  ScoreTrack,
  ScoreTrackKind,
  Sha256Ref,
} from './auditum-types.js'
import { CESTA_AUDITUM_PROFILE } from './item-adapter.js'
import { deterministicStableId, sha256Hex, toAuditumRfc3339 } from './jcs.js'
import {
  containsCoordinates,
  containsSecretMarker,
  containsUnsafeLocator,
  isSafePublicResolverUri,
  isSafeRelativePath,
  sanitizePortableText,
} from './safety.js'

const utf8Encoder = new TextEncoder()
const SHA256_REF_RE = /^sha256:[0-9a-f]{64}$/u
const MEDIA_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u
const PROFILE_ID_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+\/[0-9]+(?:\.[0-9]+)?$/u
const RFC3339_UTC_RE =
  /^(?!0000)[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]{1,9})?Z$/u

const COLLECTION_KINDS = new Set<CollectionKind>([
  'corpus',
  'constellation',
  'session_weave',
  'listening_score',
])

const MEMBER_STATUSES = new Set<CollectionMemberStatus>([
  'present',
  'forgotten',
  'withheld',
  'unavailable',
])

const TRACK_KINDS = new Set<ScoreTrackKind>(['sound', 'listening', 'text', 'coded_silence'])
const MOVE_ROLES = new Set(['listening', 'reasoning', 'sounding', 'decision', 'evaluation'])

const preservedInactiveSilencesByScore = new WeakMap<
  ListeningScore,
  readonly InactiveCodedSilence[]
>()

export interface CestaScoreMemberRef {
  genesisId: Sha256Ref
  status?: CollectionMemberStatus
  /** Required when `status` is `'present'` or omitted. */
  headIds?: readonly Sha256Ref[]
  /** Required when `status` is `'forgotten'`, `'withheld'`, or `'unavailable'`. */
  absenceReason?: string
  /** Target media entry ID inside the Auditum Record (defaults to `'m0'`). */
  mediaId?: string
  /** Optional Auditum layer ID for a listening observation. */
  layerId?: Sha256Ref
  logicalIds?: readonly string[]
  role?: string
  durationMs?: number
  resolverUri?: string
  relativePath?: string
}

export interface CestaScoreListeningMemberRef extends CestaScoreMemberRef {
  /** Optional readable excerpt for generic Auditum score players (omitted if member is absent). */
  text?: string
}

export type CestaScoreNoteRef = Pick<
  WorkstationNote,
  'id' | 'title' | 'body' | 'language' | 'tags' | 'revision'
> & {
  /** Optional encounter member linked to this note; if absent/forgotten, note text is suppressed. */
  memberGenesisId?: Sha256Ref
}

export interface CestaScoreMemberMap {
  /** Map Cesta `AudioAsset.id` -> Auditum encounter member reference. */
  assets?:
    ReadonlyMap<StableId, CestaScoreMemberRef> | Readonly<Record<string, CestaScoreMemberRef>>
  /** Map Cesta `ListeningRecord.id` -> Auditum encounter/layer reference. */
  listeningRecords?:
    | ReadonlyMap<StableId, CestaScoreListeningMemberRef>
    | Readonly<Record<string, CestaScoreListeningMemberRef>>
  /** Map Cesta `WorkstationNote.id` -> Note content. */
  notes?: ReadonlyMap<StableId, CestaScoreNoteRef> | Readonly<Record<string, CestaScoreNoteRef>>
  /** Additional collection members (for example forgotten encounters retained as honest absences). */
  additionalMembers?: readonly CestaScoreMemberRef[]
}

export interface CestaScoreToAuditumOptions {
  collectionKind?: CollectionKind
  missingMemberPolicy?: 'surface_absence' | 'fail_closed'
  /** Override `collection_id` (defaults to `score.id`). */
  collectionId?: string
  /** Optional additional top-level logical IDs alongside `score.id`. */
  logicalIds?: readonly string[]
  /** Track ID used for the coded-silence track (defaults to `'coded-silence'`). */
  codedSilenceTrackId?: string
  /**
   * Optional muted or non-overriding coded-silence cues preserved from an Auditum
   * collection import (`ImportedCestaScore.inactiveCodedSilences`), re-emitted with
   * their exact `mute` and `overrides_sound` flags.
   */
  inactiveCodedSilences?: readonly InactiveCodedSilence[]
  /** Optional collection-level ties (notes are scrubbed for portable public text). */
  ties?: readonly CollectionTie[]
}

export interface AuditumToCestaScoreOptions {
  workspaceId?: StableId
  projectId?: StableId
  createdByUserId?: StableId
  defaultLanguage?: Locale
  /** Map Auditum `genesis_id` (or `genesis_id:media_id`) -> Cesta `AudioAsset.id`. */
  assetIdByMember?: Readonly<Record<string, StableId>>
  /** Map Auditum `layer_id` or `genesis_id` -> Cesta `ListeningRecord.id`. */
  listeningRecordIdByMember?: Readonly<Record<string, StableId>>
  /** Map Auditum `cue_id` -> Cesta `WorkstationNote.id`. */
  noteIdByCue?: Readonly<Record<string, StableId>>
  /** Cue duration used for constellation members without `duration_ms` (defaults to `5000`). */
  defaultConstellationCueDurationMs?: number
  now?: Date
}

export interface AbsentScoreMember {
  genesisId: Sha256Ref
  status: Exclude<CollectionMemberStatus, 'present'>
  absenceReason?: string
}

export interface InactiveCodedSilence {
  trackId: string
  cueId: string
  startMs: number
  endMs: number
  trackMuted: boolean
  overridesSound: boolean
  label?: string
  absenceReason?: string
}

export interface ImportedCestaScore {
  score: ListeningScore
  notes: WorkstationNote[]
  absentMembers: AbsentScoreMember[]
  inactiveCodedSilences: InactiveCodedSilence[]
  collectionId: string
  collectionKind: CollectionKind
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recordAt(map: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const entry = map[key]
  return isRecord(entry) ? entry : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function lookupMap<V>(
  source: ReadonlyMap<StableId, V> | Readonly<Record<string, V>> | undefined,
  key: StableId,
): V | undefined {
  if (!source) return undefined
  if (source instanceof Map) return source.get(key)
  return (source as Readonly<Record<string, V>>)[key]
}

async function unavailableGenesisId(scope: string, key: string): Promise<Sha256Ref> {
  const digest = await sha256Hex(utf8Encoder.encode(`cesta:unavailable:${scope}:${key}`))
  return `sha256:${digest}`
}

function assertSafeIdentifier(label: string, value: unknown, maxLength: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
    throw new Error(`${label} must be a non-empty string up to ${maxLength} characters.`)
  }
  if (containsUnsafeLocator(value) || containsSecretMarker(value) || containsCoordinates(value)) {
    throw new Error(`${label} contains an unsafe local path, credential, or coordinate: ${value}`)
  }
  return value
}

/**
 * Enforce full `auditum.collection/1` structural and semantic validation fail-closed.
 */
export function validateAuditumCollection(collection: AuditumCollection): AuditumCollection {
  if (!isRecord(collection) || collection.schema !== 'auditum.collection/1') {
    throw new Error(`Unsupported collection schema: ${String(collection?.schema)}`)
  }
  assertSafeIdentifier('Collection collection_id', collection.collection_id, 256)
  if (!nonEmptyString(collection.title) || collection.title.length > 512) {
    throw new Error('Collection title must be a non-empty string up to 512 characters.')
  }
  if (
    collection.description !== undefined &&
    (typeof collection.description !== 'string' || collection.description.length > 4096)
  ) {
    throw new Error('Collection description must be a string up to 4096 characters.')
  }
  if (typeof collection.created_at !== 'string' || !RFC3339_UTC_RE.test(collection.created_at)) {
    throw new Error(`Collection created_at must be a valid UTC RFC 3339 timestamp.`)
  }
  if (
    collection.collection_kind !== undefined &&
    !COLLECTION_KINDS.has(collection.collection_kind)
  ) {
    throw new Error(`Unsupported collection_kind: ${String(collection.collection_kind)}`)
  }
  const policy = collection.missing_member_policy ?? 'surface_absence'
  if (policy !== 'surface_absence' && policy !== 'fail_closed') {
    throw new Error(`Unsupported missing_member_policy: ${String(policy)}`)
  }
  if (collection.profiles !== undefined) {
    if (!Array.isArray(collection.profiles)) {
      throw new Error('Collection profiles must be an array.')
    }
    const seenProfiles = new Set<string>()
    for (const profile of collection.profiles) {
      if (
        typeof profile !== 'string' ||
        profile.length > 128 ||
        !PROFILE_ID_RE.test(profile) ||
        seenProfiles.has(profile)
      ) {
        throw new Error(`Invalid or duplicate collection profile: ${String(profile)}`)
      }
      seenProfiles.add(profile)
    }
  }
  if (collection.logical_ids !== undefined) {
    if (!Array.isArray(collection.logical_ids)) {
      throw new Error('Collection logical_ids must be an array.')
    }
    const seenLogical = new Set<string>()
    for (const logicalId of collection.logical_ids) {
      const checked = assertSafeIdentifier('Collection logical_id', logicalId, 512)
      if (seenLogical.has(checked)) {
        throw new Error(`Duplicate collection logical_id: ${checked}`)
      }
      seenLogical.add(checked)
    }
  }
  if (!Array.isArray(collection.members) || collection.members.length === 0) {
    throw new Error('Collection must declare at least one member.')
  }

  const seenMembers = new Map<
    Sha256Ref,
    { status: CollectionMemberStatus; absenceReason?: string }
  >()
  for (const member of collection.members) {
    if (
      !isRecord(member) ||
      typeof member.genesis_id !== 'string' ||
      !SHA256_REF_RE.test(member.genesis_id)
    ) {
      throw new Error(`Invalid collection member genesis_id: ${String(member?.genesis_id)}`)
    }
    const status: CollectionMemberStatus = member.status ?? 'present'
    if (!MEMBER_STATUSES.has(status)) {
      throw new Error(`Unsupported member status: ${String(status)}`)
    }
    if (policy === 'fail_closed' && status !== 'present') {
      throw new Error(
        `Collection member ${member.genesis_id} is ${status} under fail_closed missing_member_policy.`,
      )
    }
    if (member.head_ids !== undefined) {
      if (!Array.isArray(member.head_ids) || member.head_ids.length === 0) {
        throw new Error(
          `Collection member ${member.genesis_id} head_ids must be a non-empty array.`,
        )
      }
      const seenHeads = new Set<string>()
      for (const headId of member.head_ids) {
        if (typeof headId !== 'string' || !SHA256_REF_RE.test(headId)) {
          throw new Error(
            `Invalid head_id on collection member ${member.genesis_id}: ${String(headId)}`,
          )
        }
        if (seenHeads.has(headId)) {
          throw new Error(`Duplicate head_id ${headId} on collection member ${member.genesis_id}.`)
        }
        seenHeads.add(headId)
      }
    }
    if (status === 'present') {
      if (!Array.isArray(member.head_ids) || member.head_ids.length === 0) {
        throw new Error(`Present collection member ${member.genesis_id} requires valid head_ids.`)
      }
    } else if (
      typeof member.absence_reason !== 'string' ||
      member.absence_reason.trim().length === 0 ||
      member.absence_reason.length > 1024
    ) {
      throw new Error(
        `Absent collection member ${member.genesis_id} (${status}) requires a non-empty absence_reason up to 1024 characters.`,
      )
    }
    if (
      member.absence_reason !== undefined &&
      (typeof member.absence_reason !== 'string' ||
        member.absence_reason.trim().length === 0 ||
        member.absence_reason.length > 1024)
    ) {
      throw new Error(`Invalid absence_reason on collection member ${member.genesis_id}.`)
    }
    if (member.logical_ids !== undefined) {
      if (!Array.isArray(member.logical_ids)) {
        throw new Error(`Collection member ${member.genesis_id} logical_ids must be an array.`)
      }
      const seenMemberLogical = new Set<string>()
      for (const logicalId of member.logical_ids) {
        const checked = assertSafeIdentifier(
          `Collection member ${member.genesis_id} logical_id`,
          logicalId,
          512,
        )
        if (seenMemberLogical.has(checked)) {
          throw new Error(
            `Duplicate logical_id ${checked} on collection member ${member.genesis_id}.`,
          )
        }
        seenMemberLogical.add(checked)
      }
    }
    if (
      member.role !== undefined &&
      (typeof member.role !== 'string' || member.role.length > 128)
    ) {
      throw new Error(`Invalid role on collection member ${member.genesis_id}.`)
    }
    if (
      member.start_utc !== undefined &&
      (typeof member.start_utc !== 'string' || !RFC3339_UTC_RE.test(member.start_utc))
    ) {
      throw new Error(`Invalid start_utc on collection member ${member.genesis_id}.`)
    }
    if (member.resolver_uri !== undefined && !isSafePublicResolverUri(member.resolver_uri)) {
      throw new Error(`Unsafe resolver_uri on collection member ${member.genesis_id}.`)
    }
    if (member.relative_path !== undefined && !isSafeRelativePath(member.relative_path)) {
      throw new Error(`Unsafe relative_path on collection member ${member.genesis_id}.`)
    }
    if (
      member.offset_ms !== undefined &&
      (typeof member.offset_ms !== 'number' ||
        !Number.isFinite(member.offset_ms) ||
        member.offset_ms < 0)
    ) {
      throw new Error(`Invalid offset_ms on collection member ${member.genesis_id}.`)
    }
    if (
      member.duration_ms !== undefined &&
      (typeof member.duration_ms !== 'number' ||
        !Number.isFinite(member.duration_ms) ||
        member.duration_ms < 0)
    ) {
      throw new Error(`Invalid duration_ms on collection member ${member.genesis_id}.`)
    }

    const prior = seenMembers.get(member.genesis_id)
    if (prior) {
      if (prior.status !== status || prior.absenceReason !== member.absence_reason) {
        throw new Error(
          `Duplicate collection member ${member.genesis_id} has conflicting status or absence_reason.`,
        )
      }
    } else {
      seenMembers.set(member.genesis_id, { status, absenceReason: member.absence_reason })
    }
  }

  for (const tie of collection.ties ?? []) {
    if (!isRecord(tie)) {
      throw new Error('Collection tie must be an object.')
    }
    if (!seenMembers.has(tie.from_genesis_id) || !seenMembers.has(tie.to_genesis_id)) {
      throw new Error('Collection tie references an undeclared member.')
    }
    if (
      !nonEmptyString(tie.relation_type) ||
      tie.relation_type.length > 128 ||
      containsUnsafeLocator(tie.relation_type) ||
      containsSecretMarker(tie.relation_type)
    ) {
      throw new Error(
        'Collection tie requires a safe non-empty relation_type up to 128 characters.',
      )
    }
    if (
      tie.from_layer_id !== undefined &&
      (typeof tie.from_layer_id !== 'string' || !SHA256_REF_RE.test(tie.from_layer_id))
    ) {
      throw new Error('Collection tie has invalid from_layer_id.')
    }
    if (
      tie.to_layer_id !== undefined &&
      (typeof tie.to_layer_id !== 'string' || !SHA256_REF_RE.test(tie.to_layer_id))
    ) {
      throw new Error('Collection tie has invalid to_layer_id.')
    }
    if (
      tie.from_time_range_ms !== undefined &&
      (!Array.isArray(tie.from_time_range_ms) ||
        tie.from_time_range_ms.length !== 2 ||
        typeof tie.from_time_range_ms[0] !== 'number' ||
        typeof tie.from_time_range_ms[1] !== 'number' ||
        !Number.isFinite(tie.from_time_range_ms[0]) ||
        !Number.isFinite(tie.from_time_range_ms[1]) ||
        tie.from_time_range_ms[0] < 0 ||
        tie.from_time_range_ms[0] > tie.from_time_range_ms[1])
    ) {
      throw new Error('Collection tie has reversed or invalid from_time_range_ms.')
    }
    if (
      tie.to_time_range_ms !== undefined &&
      (!Array.isArray(tie.to_time_range_ms) ||
        tie.to_time_range_ms.length !== 2 ||
        typeof tie.to_time_range_ms[0] !== 'number' ||
        typeof tie.to_time_range_ms[1] !== 'number' ||
        !Number.isFinite(tie.to_time_range_ms[0]) ||
        !Number.isFinite(tie.to_time_range_ms[1]) ||
        tie.to_time_range_ms[0] < 0 ||
        tie.to_time_range_ms[0] > tie.to_time_range_ms[1])
    ) {
      throw new Error('Collection tie has reversed or invalid to_time_range_ms.')
    }
    if (tie.note !== undefined) {
      if (typeof tie.note !== 'string' || tie.note.length > 2048) {
        throw new Error('Collection tie note must be a string up to 2048 characters.')
      }
      if (containsUnsafeLocator(tie.note) || containsSecretMarker(tie.note)) {
        throw new Error(
          'Collection tie note contains an unsafe local path, unsafe URL, or credential.',
        )
      }
    }
  }

  for (const move of collection.moves ?? []) {
    if (!isRecord(move)) {
      throw new Error('Collection move must be an object.')
    }
    if (typeof move.role !== 'string' || !MOVE_ROLES.has(move.role)) {
      throw new Error(`Unsupported collection move role: ${String(move.role)}`)
    }
    if (typeof move.timestamp !== 'string' || !RFC3339_UTC_RE.test(move.timestamp)) {
      throw new Error('Collection move timestamp must be a valid UTC RFC 3339 timestamp.')
    }
    if (move.genesis_id !== undefined && !seenMembers.has(move.genesis_id)) {
      throw new Error(`Collection move references undeclared member ${move.genesis_id}.`)
    }
    if (
      move.layer_id !== undefined &&
      (typeof move.layer_id !== 'string' || !SHA256_REF_RE.test(move.layer_id))
    ) {
      throw new Error('Collection move has invalid layer_id.')
    }
  }

  const seenTracks = new Set<string>()
  for (const track of collection.score_tracks ?? []) {
    if (!isRecord(track)) {
      throw new Error('Score track must be an object.')
    }
    if (!nonEmptyString(track.track_id) || track.track_id.length > 128) {
      throw new Error('Score track_id must be a non-empty string up to 128 characters.')
    }
    if (seenTracks.has(track.track_id)) {
      throw new Error(`Duplicate score track_id: ${track.track_id}`)
    }
    seenTracks.add(track.track_id)
    if (!TRACK_KINDS.has(track.kind)) {
      throw new Error(`Unsupported score track kind: ${String(track.kind)}`)
    }
    if (
      track.label !== undefined &&
      (typeof track.label !== 'string' || track.label.length > 256)
    ) {
      throw new Error(`Score track ${track.track_id} label must be a string up to 256 characters.`)
    }
    if (track.mute !== undefined && typeof track.mute !== 'boolean') {
      throw new Error(`Score track ${track.track_id} mute must be a boolean.`)
    }
    if (track.solo !== undefined && typeof track.solo !== 'boolean') {
      throw new Error(`Score track ${track.track_id} solo must be a boolean.`)
    }
    if (
      track.gain_db !== undefined &&
      (typeof track.gain_db !== 'number' ||
        !Number.isFinite(track.gain_db) ||
        track.gain_db < -96 ||
        track.gain_db > 24)
    ) {
      throw new Error(`Score track ${track.track_id} gain_db out of range [-96, 24].`)
    }
    if (
      track.pan !== undefined &&
      (typeof track.pan !== 'number' ||
        !Number.isFinite(track.pan) ||
        track.pan < -1 ||
        track.pan > 1)
    ) {
      throw new Error(`Score track ${track.track_id} pan out of range [-1, 1].`)
    }
    if (!Array.isArray(track.cues)) {
      throw new Error(`Score track ${track.track_id} cues must be an array.`)
    }

    const seenCues = new Set<string>()
    for (const cue of track.cues) {
      if (!isRecord(cue)) {
        throw new Error(`Cue in track ${track.track_id} must be an object.`)
      }
      if (!nonEmptyString(cue.cue_id) || cue.cue_id.length > 128) {
        throw new Error(`Cue in track ${track.track_id} requires a non-empty cue_id.`)
      }
      if (seenCues.has(cue.cue_id)) {
        throw new Error(`Duplicate cue_id ${cue.cue_id} in track ${track.track_id}.`)
      }
      seenCues.add(cue.cue_id)
      if (
        typeof cue.start_ms !== 'number' ||
        typeof cue.end_ms !== 'number' ||
        !Number.isFinite(cue.start_ms) ||
        !Number.isFinite(cue.end_ms) ||
        cue.start_ms < 0 ||
        cue.end_ms < 0 ||
        cue.start_ms > cue.end_ms
      ) {
        throw new Error(
          `Score cue ${cue.cue_id} in track ${track.track_id} has invalid or reversed interval [${cue.start_ms}, ${cue.end_ms}].`,
        )
      }
      if (
        cue.media_id !== undefined &&
        (typeof cue.media_id !== 'string' || !MEDIA_ID_RE.test(cue.media_id))
      ) {
        throw new Error(
          `Score cue ${cue.cue_id} in track ${track.track_id} has invalid media_id '${String(cue.media_id)}'.`,
        )
      }
      if (
        cue.layer_id !== undefined &&
        (typeof cue.layer_id !== 'string' || !SHA256_REF_RE.test(cue.layer_id))
      ) {
        throw new Error(`Score cue ${cue.cue_id} has invalid layer_id.`)
      }
      if (cue.overrides_sound !== undefined && typeof cue.overrides_sound !== 'boolean') {
        throw new Error(`Score cue ${cue.cue_id} overrides_sound must be a boolean.`)
      }
      if (
        cue.absence_reason !== undefined &&
        (!nonEmptyString(cue.absence_reason) || cue.absence_reason.length > 1024)
      ) {
        throw new Error(
          `Score cue ${cue.cue_id} absence_reason must be a non-empty string up to 1024 characters.`,
        )
      }
      if (cue.text !== undefined && (typeof cue.text !== 'string' || cue.text.length > 4096)) {
        throw new Error(`Score cue ${cue.cue_id} text must be a string up to 4096 characters.`)
      }
      if (cue.source_end_ms !== undefined && cue.source_start_ms === undefined) {
        throw new Error(`Score cue ${cue.cue_id} declares source_end_ms without source_start_ms.`)
      }
      if (
        cue.source_start_ms !== undefined &&
        (typeof cue.source_start_ms !== 'number' ||
          !Number.isFinite(cue.source_start_ms) ||
          cue.source_start_ms < 0)
      ) {
        throw new Error(`Score cue ${cue.cue_id} has invalid source_start_ms.`)
      }
      if (
        cue.source_start_ms !== undefined &&
        cue.source_end_ms !== undefined &&
        (typeof cue.source_end_ms !== 'number' ||
          !Number.isFinite(cue.source_end_ms) ||
          cue.source_start_ms > cue.source_end_ms)
      ) {
        throw new Error(
          `Score cue ${cue.cue_id} has reversed source interval [${cue.source_start_ms}, ${cue.source_end_ms}].`,
        )
      }
      if (
        cue.fade_in_ms !== undefined &&
        (typeof cue.fade_in_ms !== 'number' ||
          !Number.isFinite(cue.fade_in_ms) ||
          cue.fade_in_ms < 0)
      ) {
        throw new Error(`Score cue ${cue.cue_id} has invalid fade_in_ms.`)
      }
      if (
        cue.fade_out_ms !== undefined &&
        (typeof cue.fade_out_ms !== 'number' ||
          !Number.isFinite(cue.fade_out_ms) ||
          cue.fade_out_ms < 0)
      ) {
        throw new Error(`Score cue ${cue.cue_id} has invalid fade_out_ms.`)
      }
      if (cue.member_genesis_id !== undefined && !seenMembers.has(cue.member_genesis_id)) {
        throw new Error(
          `Score cue ${cue.cue_id} references undeclared member ${cue.member_genesis_id}.`,
        )
      }
      for (const lane of cue.automation ?? []) {
        if (!isRecord(lane) || (lane.parameter !== 'gain_db' && lane.parameter !== 'pan')) {
          throw new Error(`Unsupported automation parameter: ${String(lane?.parameter)}`)
        }
        if (!Array.isArray(lane.points) || lane.points.length === 0) {
          throw new Error(`Automation lane in cue ${cue.cue_id} must contain at least one point.`)
        }
        for (const pt of lane.points) {
          if (
            !isRecord(pt) ||
            typeof pt.at_ms !== 'number' ||
            typeof pt.value !== 'number' ||
            !Number.isFinite(pt.at_ms) ||
            pt.at_ms < 0 ||
            !Number.isFinite(pt.value)
          ) {
            throw new Error(`Invalid automation point in cue ${cue.cue_id}.`)
          }
        }
      }
    }
  }

  if (collection.ext !== undefined) {
    if (!isRecord(collection.ext)) {
      throw new Error('Collection ext must be a plain object.')
    }
    for (const [profileKey, profileVal] of Object.entries(collection.ext)) {
      if (profileKey.length > 128 || !PROFILE_ID_RE.test(profileKey) || !isRecord(profileVal)) {
        throw new Error(`Invalid collection ext entry for profile '${profileKey}'.`)
      }
    }
  }

  return collection
}

function normalizeMediaIdStrict(mediaId: string | undefined, genesisId: Sha256Ref): string {
  if (mediaId === undefined) return 'm0'
  const trimmed = mediaId.trim()
  if (!MEDIA_ID_RE.test(trimmed)) {
    throw new Error(
      `Invalid mediaId '${mediaId}' on collection member ${genesisId}; must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$.`,
    )
  }
  return trimmed
}

function registerMemberStrict(
  membersByGenesis: Map<Sha256Ref, CollectionMember>,
  ref: CestaScoreMemberRef,
): CollectionMember {
  if (!SHA256_REF_RE.test(ref.genesisId)) {
    throw new Error(`Invalid member genesisId: ${ref.genesisId}`)
  }
  const status: CollectionMemberStatus = ref.status ?? 'present'
  const isAbsent = status !== 'present'

  if (!isAbsent && (!ref.headIds || ref.headIds.length === 0)) {
    throw new Error(`Present collection member ${ref.genesisId} requires at least one head_id.`)
  }
  if (ref.headIds) {
    for (const headId of ref.headIds) {
      if (typeof headId !== 'string' || !SHA256_REF_RE.test(headId)) {
        throw new Error(`Invalid headId '${String(headId)}' on collection member ${ref.genesisId}.`)
      }
    }
  }
  if (ref.mediaId !== undefined) {
    normalizeMediaIdStrict(ref.mediaId, ref.genesisId)
  }
  if (ref.layerId !== undefined && !SHA256_REF_RE.test(ref.layerId)) {
    throw new Error(`Invalid layerId '${ref.layerId}' on collection member ${ref.genesisId}.`)
  }
  if (ref.logicalIds) {
    for (const logicalId of ref.logicalIds) {
      assertSafeIdentifier(`Collection member ${ref.genesisId} logicalId`, logicalId, 512)
    }
  }
  if (!isAbsent && ref.resolverUri !== undefined && !isSafePublicResolverUri(ref.resolverUri)) {
    throw new Error(`Unsafe resolverUri on collection member ${ref.genesisId}.`)
  }
  if (!isAbsent && ref.relativePath !== undefined && !isSafeRelativePath(ref.relativePath)) {
    throw new Error(`Unsafe relativePath on collection member ${ref.genesisId}.`)
  }

  const sanitizedAbsenceReason = isAbsent
    ? sanitizePortableText(ref.absenceReason?.trim() || `Member ${ref.genesisId} is ${status}.`) ||
      `Member ${ref.genesisId} is ${status}.`
    : undefined

  const existing = membersByGenesis.get(ref.genesisId)
  if (!existing) {
    const member: CollectionMember = {
      genesis_id: ref.genesisId,
      status,
      ...(isAbsent
        ? { absence_reason: sanitizedAbsenceReason }
        : {
            head_ids: [...new Set(ref.headIds!)],
            ...(ref.resolverUri ? { resolver_uri: ref.resolverUri } : {}),
            ...(ref.relativePath ? { relative_path: ref.relativePath } : {}),
          }),
      ...(ref.logicalIds?.length ? { logical_ids: [...new Set(ref.logicalIds)] } : {}),
      ...(ref.role ? { role: sanitizePortableText(ref.role) } : {}),
      ...(ref.durationMs !== undefined ? { duration_ms: ref.durationMs } : {}),
    }
    membersByGenesis.set(ref.genesisId, member)
    return member
  }

  const existingStatus = existing.status ?? 'present'
  if (existingStatus !== status) {
    throw new Error(
      `Conflicting member status for ${ref.genesisId}: declared as both '${existingStatus}' and '${status}'.`,
    )
  }
  if (
    isAbsent &&
    ref.absenceReason?.trim() &&
    existing.absence_reason &&
    sanitizePortableText(ref.absenceReason.trim()) !== existing.absence_reason
  ) {
    throw new Error(
      `Conflicting absence_reason for ${ref.genesisId}: '${existing.absence_reason}' vs '${sanitizePortableText(ref.absenceReason.trim())}'.`,
    )
  }

  const mergedHeads = !isAbsent
    ? [...new Set([...(existing.head_ids ?? []), ...(ref.headIds ?? [])])]
    : undefined
  const mergedLogicalIds = [
    ...new Set([...(existing.logical_ids ?? []), ...(ref.logicalIds ?? [])]),
  ]

  const merged: CollectionMember = {
    genesis_id: ref.genesisId,
    status,
    ...(isAbsent
      ? { absence_reason: existing.absence_reason ?? sanitizedAbsenceReason }
      : {
          head_ids: mergedHeads,
          ...((existing.resolver_uri ?? ref.resolverUri)
            ? { resolver_uri: existing.resolver_uri ?? ref.resolverUri }
            : {}),
          ...((existing.relative_path ?? ref.relativePath)
            ? { relative_path: existing.relative_path ?? ref.relativePath }
            : {}),
        }),
    ...(mergedLogicalIds.length > 0 ? { logical_ids: mergedLogicalIds } : {}),
    ...((existing.role ?? ref.role)
      ? { role: existing.role ?? sanitizePortableText(ref.role!) }
      : {}),
    ...(existing.duration_ms !== undefined || ref.durationMs !== undefined
      ? { duration_ms: Math.max(existing.duration_ms ?? 0, ref.durationMs ?? 0) }
      : {}),
  }
  membersByGenesis.set(ref.genesisId, merged)
  return merged
}

/**
 * Project track-level Cesta automation lanes onto a cue's `[startMs, endMs]` window
 * as schema-valid Auditum `ScoreAutomationLane` entries (`'volume' -> 'gain_db'`, `'pan' -> 'pan'`).
 */
function projectCueAutomation(
  lanes: readonly SoundAutomationLane[],
  cueStartMs: number,
  cueEndMs: number,
): ScoreAutomationLane[] {
  const projected: ScoreAutomationLane[] = []
  for (const lane of lanes) {
    if (lane.points.length === 0) continue
    const parameter: 'gain_db' | 'pan' = lane.parameter === 'volume' ? 'gain_db' : 'pan'
    const pointsByTime = new Map<number, number>()

    pointsByTime.set(cueStartMs, soundAutomationValueAt(lane, cueStartMs))
    for (const point of lane.points) {
      if (point.timeMs >= cueStartMs && point.timeMs <= cueEndMs) {
        pointsByTime.set(point.timeMs, point.value)
      }
    }
    pointsByTime.set(cueEndMs, soundAutomationValueAt(lane, cueEndMs))

    const points = [...pointsByTime.entries()]
      .sort(([left], [right]) => left - right)
      .map(([at_ms, value]) => ({ at_ms, value }))

    if (points.length > 0) {
      projected.push({ parameter, points })
    }
  }
  return projected
}

/**
 * Convert a Cesta `ListeningScore` (Sound tracks, Listening tracks, Text tracks,
 * mixer & gain/pan automation lanes, and coded-silence intervals) into a schema-valid
 * Tier 2 `auditum.collection/1` (`collection_kind: 'listening_score'`).
 *
 * Missing or forgotten encounters are resolved BEFORE cue emission so absent members
 * never leak transcripts, layer IDs, or locators. Under `missingMemberPolicy: 'fail_closed'`,
 * any absent/unmapped member throws fail-closed.
 */
export async function cestaScoreToAuditumCollection(
  score: ListeningScore,
  memberMap: CestaScoreMemberMap = {},
  options: CestaScoreToAuditumOptions = {},
): Promise<AuditumCollection> {
  assertValidListeningScore(score)

  const collectionId = assertSafeIdentifier(
    'Collection collectionId',
    options.collectionId ?? score.id,
    256,
  )
  const topLogicalIds: string[] = [assertSafeIdentifier('Collection logicalId', score.id, 512)]
  for (const extraLogicalId of options.logicalIds ?? []) {
    const checked = assertSafeIdentifier('Collection logicalId', extraLogicalId, 512)
    if (!topLogicalIds.includes(checked)) topLogicalIds.push(checked)
  }

  const policy = options.missingMemberPolicy ?? 'surface_absence'
  const membersByGenesis = new Map<Sha256Ref, CollectionMember>()
  const resolvedSoundRefByCueId = new Map<StableId, CestaScoreMemberRef>()
  const resolvedListeningRefByCueId = new Map<StableId, CestaScoreListeningMemberRef>()

  // Pass 1: Register and validate ALL members BEFORE emitting any cues so every
  // genesis_id has a final, conflict-free status.
  for (const extra of memberMap.additionalMembers ?? []) {
    registerMemberStrict(membersByGenesis, extra)
  }

  for (const track of score.tracks) {
    if (track.kind === 'sound') {
      for (const cue of track.cues) {
        let memberRef = lookupMap(memberMap.assets, cue.audioAssetId)
        if (!memberRef) {
          memberRef = {
            genesisId: await unavailableGenesisId('asset', cue.audioAssetId),
            status: 'unavailable',
            absenceReason: `Cesta Audio Asset ${cue.audioAssetId} is unavailable at score export.`,
            logicalIds: [cue.audioAssetId],
            role: 'sound',
          }
        }
        registerMemberStrict(membersByGenesis, memberRef)
        resolvedSoundRefByCueId.set(cue.id, memberRef)
      }
    } else if (track.kind === 'listening') {
      for (const cue of track.cues) {
        let memberRef = lookupMap(memberMap.listeningRecords, cue.listeningRecordId)
        if (!memberRef) {
          memberRef = {
            genesisId: await unavailableGenesisId('listening', cue.listeningRecordId),
            status: 'unavailable',
            absenceReason: `Cesta Listening Record ${cue.listeningRecordId} is unavailable at score export.`,
            logicalIds: [cue.listeningRecordId],
            role: 'listening',
          }
        }
        registerMemberStrict(membersByGenesis, memberRef)
        resolvedListeningRefByCueId.set(cue.id, memberRef)
      }
    }
  }

  // Validate text-cue note member links fail-closed BEFORE emitting cues or note snapshots:
  // a note linked to an undeclared genesis_id MUST NOT be silently detached into ordinary text.
  for (const track of score.tracks) {
    if (track.kind !== 'text') continue
    for (const cue of track.cues) {
      const note = lookupMap(memberMap.notes, cue.noteId)
      if (note?.memberGenesisId !== undefined) {
        if (typeof note.memberGenesisId !== 'string' || !SHA256_REF_RE.test(note.memberGenesisId)) {
          throw new Error(
            `Workstation Note ${note.id} declares invalid memberGenesisId: ${String(note.memberGenesisId)}`,
          )
        }
        if (!membersByGenesis.has(note.memberGenesisId)) {
          throw new Error(
            `Workstation Note ${note.id} references undeclared member ${note.memberGenesisId}.`,
          )
        }
      }
    }
  }

  // Synthesize a clearly tagged structural score anchor ONLY when the score references
  // zero encounter members (for example an empty or text-and-silence-only score).
  let syntheticAnchorGenesisId: Sha256Ref | undefined
  if (membersByGenesis.size === 0) {
    syntheticAnchorGenesisId = await unavailableGenesisId('score', score.id)
    registerMemberStrict(membersByGenesis, {
      genesisId: syntheticAnchorGenesisId,
      status: 'unavailable',
      absenceReason:
        'Listening Score has no external encounter members; synthetic score anchor retained.',
      logicalIds: [score.id],
      role: 'score_anchor',
      durationMs: score.durationMs,
    })
  }

  // Fail-closed check before emitting collection.
  if (policy === 'fail_closed') {
    for (const member of membersByGenesis.values()) {
      if ((member.status ?? 'present') !== 'present') {
        throw new Error(
          `Cannot export fail_closed collection: member ${member.genesis_id} has status '${member.status}'.`,
        )
      }
    }
  }

  // Pass 2: Emit tracks and cues strictly honoring final resolved member status and
  // sanitizing all portable text fields against local paths and credential markers.
  const scoreTracks: ScoreTrack[] = []
  const cueMetadata: Record<string, Record<string, unknown>> = {}
  const trackMetadata: Record<string, Record<string, unknown>> = {}
  const noteSnapshots: Record<string, Record<string, unknown>> = {}
  const codedSilenceMetadata: Record<string, Record<string, unknown>> = {}

  for (const track of score.tracks) {
    const safeTrackLabel = sanitizePortableText(track.name) || track.kind

    if (track.kind === 'sound') {
      trackMetadata[track.id] = {
        order: track.order,
        mixer: { ...track.mixer },
        automation_lanes: track.automationLanes.map((lane) => ({
          id: lane.id,
          parameter: lane.parameter,
          interpolation: lane.interpolation,
          order: lane.order,
          points: lane.points.map((point) => ({
            id: point.id,
            order: point.order,
            time_ms: point.timeMs,
            value: point.value,
          })),
        })),
      }

      const cues: ScoreCue[] = []
      for (const cue of track.cues) {
        const endMs = cue.startMs + cue.durationMs
        const memberRef = resolvedSoundRefByCueId.get(cue.id)!
        const resolvedMember = membersByGenesis.get(memberRef.genesisId)!
        const isAbsent = (resolvedMember.status ?? 'present') !== 'present'

        cueMetadata[cue.id] = {
          order: cue.order,
          audio_asset_id: cue.audioAssetId,
          ...(!isAbsent && cue.sourceSha256 ? { source_sha256: cue.sourceSha256 } : {}),
          ...(!isAbsent && cue.fadeIn ? { fade_in_curve: cue.fadeIn.curve } : {}),
          ...(!isAbsent && cue.fadeOut ? { fade_out_curve: cue.fadeOut.curve } : {}),
          source_start_ms: cue.sourceStartMs,
          source_end_ms: cue.sourceEndMs,
        }

        if (isAbsent) {
          cues.push({
            cue_id: cue.id,
            start_ms: cue.startMs,
            end_ms: endMs,
            member_genesis_id: resolvedMember.genesis_id,
            absence_reason:
              resolvedMember.absence_reason ??
              `Member ${resolvedMember.genesis_id} is ${resolvedMember.status}.`,
          })
          continue
        }

        const automation = projectCueAutomation(track.automationLanes, cue.startMs, endMs)
        cues.push({
          cue_id: cue.id,
          start_ms: cue.startMs,
          end_ms: endMs,
          member_genesis_id: resolvedMember.genesis_id,
          media_id: normalizeMediaIdStrict(memberRef.mediaId, resolvedMember.genesis_id),
          source_start_ms: cue.sourceStartMs,
          source_end_ms: cue.sourceEndMs,
          ...(cue.fadeIn ? { fade_in_ms: cue.fadeIn.durationMs } : {}),
          ...(cue.fadeOut ? { fade_out_ms: cue.fadeOut.durationMs } : {}),
          ...(automation.length > 0 ? { automation } : {}),
        })
      }

      scoreTracks.push({
        track_id: track.id,
        kind: 'sound',
        label: safeTrackLabel.slice(0, 256),
        mute: track.mixer.muted,
        solo: track.mixer.solo,
        gain_db: track.mixer.gainDb,
        pan: track.mixer.pan,
        cues,
      })
      continue
    }

    if (track.kind === 'listening') {
      trackMetadata[track.id] = { order: track.order }
      const cues: ScoreCue[] = []
      for (const cue of track.cues) {
        const endMs = cue.startMs + cue.durationMs
        const memberRef = resolvedListeningRefByCueId.get(cue.id)!
        const resolvedMember = membersByGenesis.get(memberRef.genesisId)!
        const isAbsent = (resolvedMember.status ?? 'present') !== 'present'

        cueMetadata[cue.id] = {
          order: cue.order,
          listening_record_id: cue.listeningRecordId,
          ...(cue.sourceRevision !== undefined ? { source_revision: cue.sourceRevision } : {}),
        }

        if (isAbsent) {
          // NEVER emit transcript text or layer_id for forgotten/withheld/unavailable members.
          cues.push({
            cue_id: cue.id,
            start_ms: cue.startMs,
            end_ms: endMs,
            member_genesis_id: resolvedMember.genesis_id,
            absence_reason:
              resolvedMember.absence_reason ??
              `Member ${resolvedMember.genesis_id} is ${resolvedMember.status}.`,
          })
          continue
        }

        const safeText = memberRef.text ? sanitizePortableText(memberRef.text) : undefined
        cues.push({
          cue_id: cue.id,
          start_ms: cue.startMs,
          end_ms: endMs,
          member_genesis_id: resolvedMember.genesis_id,
          ...(memberRef.layerId ? { layer_id: memberRef.layerId } : {}),
          ...(safeText ? { text: safeText.slice(0, 4096) } : {}),
        })
      }

      scoreTracks.push({
        track_id: track.id,
        kind: 'listening',
        label: safeTrackLabel.slice(0, 256),
        cues,
      })
      continue
    }

    // Text track
    trackMetadata[track.id] = { order: track.order }
    const cues: ScoreCue[] = []
    for (const cue of track.cues) {
      const endMs = cue.startMs + cue.durationMs
      const note = lookupMap(memberMap.notes, cue.noteId)
      const linkedMember = note?.memberGenesisId
        ? membersByGenesis.get(note.memberGenesisId)
        : undefined
      const linkedMemberAbsent =
        linkedMember !== undefined && (linkedMember.status ?? 'present') !== 'present'

      cueMetadata[cue.id] = {
        order: cue.order,
        note_id: cue.noteId,
        ...(cue.sourceRevision !== undefined ? { source_revision: cue.sourceRevision } : {}),
      }

      if (linkedMemberAbsent) {
        cues.push({
          cue_id: cue.id,
          start_ms: cue.startMs,
          end_ms: endMs,
          member_genesis_id: linkedMember.genesis_id,
          absence_reason:
            linkedMember.absence_reason ??
            `Linked member ${linkedMember.genesis_id} is ${linkedMember.status}.`,
        })
        continue
      }

      if (note) {
        const safeNoteTitle = note.title ? sanitizePortableText(note.title) : undefined
        const safeNoteBody = sanitizePortableText(note.body)
        const safeNoteTags = note.tags.map(sanitizePortableText).filter((t) => t.length > 0)
        noteSnapshots[note.id] = {
          id: note.id,
          ...(safeNoteTitle ? { title: safeNoteTitle } : {}),
          body: safeNoteBody,
          language: note.language,
          tags: safeNoteTags,
          revision: note.revision,
        }

        const cueText = safeNoteTitle ? `${safeNoteTitle}\n${safeNoteBody}` : safeNoteBody
        cues.push({
          cue_id: cue.id,
          start_ms: cue.startMs,
          end_ms: endMs,
          ...(linkedMember ? { member_genesis_id: linkedMember.genesis_id } : {}),
          ...(cueText.trim().length > 0 ? { text: cueText.slice(0, 4096) } : {}),
        })
      } else {
        cues.push({
          cue_id: cue.id,
          start_ms: cue.startMs,
          end_ms: endMs,
          absence_reason: `Cesta Workstation Note ${cue.noteId} is unavailable at score export.`,
        })
      }
    }

    scoreTracks.push({
      track_id: track.id,
      kind: 'text',
      label: safeTrackLabel.slice(0, 256),
      cues,
    })
  }

  // Coded silence track(s): emit active overriding silences AND preserve any muted or
  // non-overriding coded-silence cues with their exact mute / overrides_sound flags.
  const usedTrackIds = new Set(scoreTracks.map((track) => track.track_id))
  const reserveTrackId = (preferred: string): string => {
    const base = preferred.trim().slice(0, 128) || 'coded-silence'
    if (!usedTrackIds.has(base)) {
      usedTrackIds.add(base)
      return base
    }
    let counter = 2
    while (counter < 10_000) {
      const candidate = `${base.slice(0, 120)}-${counter}`
      if (!usedTrackIds.has(candidate)) {
        usedTrackIds.add(candidate)
        return candidate
      }
      counter += 1
    }
    throw new Error(`Could not allocate unique track_id for ${base}.`)
  }

  let activeSilenceTrack: ScoreTrack | undefined
  if (score.codedSilences.length > 0) {
    const requestedSilenceTrackId = options.codedSilenceTrackId ?? 'coded-silence'
    assertSafeIdentifier('Score codedSilenceTrackId', requestedSilenceTrackId, 128)
    const silenceTrackId = reserveTrackId(requestedSilenceTrackId)
    const silenceCues: ScoreCue[] = score.codedSilences.map((silence) => {
      const safeLabel = sanitizePortableText(silence.label) || 'Coded silence'
      const safeDesc = silence.description ? sanitizePortableText(silence.description) : undefined
      codedSilenceMetadata[silence.id] = {
        order: silence.order,
        label: safeLabel,
        ...(safeDesc ? { description: safeDesc } : {}),
      }
      return {
        cue_id: silence.id,
        start_ms: silence.startMs,
        end_ms: silence.startMs + silence.durationMs,
        overrides_sound: true,
        text: safeLabel.slice(0, 4096),
        absence_reason: (safeDesc || safeLabel).slice(0, 1024),
      }
    })

    activeSilenceTrack = {
      track_id: silenceTrackId,
      kind: 'coded_silence',
      label: 'Coded silence',
      mute: false,
      cues: silenceCues,
    }
    scoreTracks.push(activeSilenceTrack)
  }

  const inactiveSilences =
    options.inactiveCodedSilences ?? preservedInactiveSilencesByScore.get(score) ?? []
  if (inactiveSilences.length > 0) {
    const grouped = new Map<
      string,
      { trackId: string; trackMuted: boolean; entries: InactiveCodedSilence[] }
    >()
    for (const entry of inactiveSilences) {
      if (
        !Number.isFinite(entry.startMs) ||
        !Number.isFinite(entry.endMs) ||
        entry.startMs < 0 ||
        entry.startMs > entry.endMs
      ) {
        throw new Error(
          `Inactive coded silence ${entry.cueId} has invalid or reversed interval [${entry.startMs}, ${entry.endMs}].`,
        )
      }
      assertSafeIdentifier('Inactive coded silence trackId', entry.trackId, 128)
      assertSafeIdentifier('Inactive coded silence cueId', entry.cueId, 128)
      const groupKey = `${entry.trackId}\0${entry.trackMuted ? '1' : '0'}`
      let group = grouped.get(groupKey)
      if (!group) {
        group = { trackId: entry.trackId, trackMuted: Boolean(entry.trackMuted), entries: [] }
        grouped.set(groupKey, group)
      }
      group.entries.push(entry)
    }

    for (const group of grouped.values()) {
      const toScoreCue = (entry: InactiveCodedSilence, seenCueIds: Set<string>): ScoreCue => {
        let cueId = entry.cueId
        let suffix = 2
        while (seenCueIds.has(cueId)) {
          cueId = `${entry.cueId.slice(0, 120)}-${suffix}`
          suffix += 1
        }
        seenCueIds.add(cueId)
        const safeLabel = entry.label ? sanitizePortableText(entry.label) : undefined
        const safeReason = entry.absenceReason
          ? sanitizePortableText(entry.absenceReason)
          : undefined
        return {
          cue_id: cueId,
          start_ms: entry.startMs,
          end_ms: entry.endMs,
          overrides_sound: Boolean(entry.overridesSound),
          ...(safeLabel ? { text: safeLabel.slice(0, 4096) } : {}),
          ...(safeReason ? { absence_reason: safeReason.slice(0, 1024) } : {}),
        }
      }

      if (
        !group.trackMuted &&
        activeSilenceTrack &&
        group.trackId === activeSilenceTrack.track_id
      ) {
        const seenCueIds = new Set(activeSilenceTrack.cues.map((c) => c.cue_id))
        for (const entry of group.entries) {
          activeSilenceTrack.cues.push(toScoreCue(entry, seenCueIds))
        }
      } else {
        const seenCueIds = new Set<string>()
        const resolvedTrackId = reserveTrackId(group.trackId)
        scoreTracks.push({
          track_id: resolvedTrackId,
          kind: 'coded_silence',
          label: group.trackMuted ? 'Muted coded silence' : 'Non-overriding coded silence',
          mute: group.trackMuted,
          cues: group.entries.map((entry) => toScoreCue(entry, seenCueIds)),
        })
      }
    }
  }

  const sanitizedTies: CollectionTie[] | undefined =
    options.ties && options.ties.length > 0
      ? options.ties.map((tie) => {
          const safeNote = tie.note !== undefined ? sanitizePortableText(tie.note) : undefined
          return {
            ...tie,
            relation_type: sanitizePortableText(tie.relation_type).slice(0, 128),
            ...(safeNote !== undefined && safeNote.length > 0
              ? { note: safeNote.slice(0, 2048) }
              : {}),
          }
        })
      : undefined

  const safeTitle = sanitizePortableText(score.title) || 'Untitled Listening Score'
  const safeDescription = score.description?.trim()
    ? sanitizePortableText(score.description)
    : undefined

  const collection: AuditumCollection = {
    schema: 'auditum.collection/1',
    collection_id: collectionId,
    collection_kind: options.collectionKind ?? 'listening_score',
    missing_member_policy: policy,
    title: safeTitle.slice(0, 512),
    ...(safeDescription ? { description: safeDescription.slice(0, 4096) } : {}),
    created_at: toAuditumRfc3339(score.createdAt),
    profiles: [CESTA_AUDITUM_PROFILE],
    logical_ids: topLogicalIds,
    members: [...membersByGenesis.values()],
    ...(sanitizedTies ? { ties: sanitizedTies } : {}),
    score_tracks: scoreTracks,
    ext: {
      [CESTA_AUDITUM_PROFILE]: {
        score_id: score.id,
        workspace_id: score.workspaceId,
        ...(score.projectId ? { project_id: score.projectId } : {}),
        created_by_user_id: score.createdByUserId,
        duration_ms: score.durationMs,
        updated_at: toAuditumRfc3339(score.updatedAt),
        revision: score.revision,
        ...(syntheticAnchorGenesisId
          ? { synthetic_anchor_genesis_id: syntheticAnchorGenesisId }
          : {}),
        tracks: trackMetadata,
        cues: cueMetadata,
        notes: noteSnapshots,
        coded_silences: codedSilenceMetadata,
      },
    },
  }

  return validateAuditumCollection(collection)
}

function parseFadeCurve(value: unknown): FadeCurve {
  return value === 'linear' || value === 'qsin' || value === 'exp' ? value : 'linear'
}

function normalizeTrackAutomationLanes(
  trackId: StableId,
  rawExtLanes: unknown,
  cues: readonly ScoreCue[],
  scoreDurationMs: number,
  seedPrefix: string,
  baseTimestampMs: number,
): Promise<SoundAutomationLane[]> {
  return (async () => {
    if (Array.isArray(rawExtLanes)) {
      const lanes: SoundAutomationLane[] = []
      const seenParams = new Set<SoundAutomationParameter>()
      for (const [laneIndex, entry] of rawExtLanes.entries()) {
        if (!isRecord(entry)) continue
        const parameter: SoundAutomationParameter | undefined =
          entry.parameter === 'volume' || entry.parameter === 'pan' ? entry.parameter : undefined
        if (!parameter || seenParams.has(parameter)) continue
        seenParams.add(parameter)
        const laneId = isStableId(entry.id)
          ? entry.id
          : await deterministicStableId(
              `${seedPrefix}:lane:${parameter}`,
              baseTimestampMs + 300 + laneIndex,
            )
        const limits = SOUND_AUTOMATION_LIMITS[parameter]
        const rawPoints = Array.isArray(entry.points) ? entry.points : []
        const dedupedPoints = new Map<number, { id?: StableId; value: number }>()
        for (const rawPoint of rawPoints) {
          if (!isRecord(rawPoint)) continue
          const timeMs = finiteNumber(rawPoint.time_ms)
          const value = finiteNumber(rawPoint.value)
          if (timeMs === undefined || value === undefined) continue
          const clampedTime = clamp(Math.round(timeMs), 0, scoreDurationMs)
          dedupedPoints.set(clampedTime, {
            id: isStableId(rawPoint.id) ? rawPoint.id : undefined,
            value: clamp(value, limits.min, limits.max),
          })
        }
        const points: SoundAutomationPoint[] = []
        const sortedTimes = [...dedupedPoints.keys()].sort((a, b) => a - b)
        for (const [pointIndex, timeMs] of sortedTimes.entries()) {
          const pt = dedupedPoints.get(timeMs)!
          points.push({
            id:
              pt.id ??
              (await deterministicStableId(
                `${seedPrefix}:pt:${parameter}:${pointIndex}:${timeMs}`,
                baseTimestampMs + 400 + laneIndex * 100 + pointIndex,
              )),
            laneId,
            order: pointIndex,
            timeMs,
            value: pt.value,
          })
        }
        lanes.push({
          id: laneId,
          trackId,
          parameter,
          interpolation: 'linear',
          order: lanes.length,
          points,
        })
      }
      return lanes
    }

    const byParam = new Map<SoundAutomationParameter, Map<number, number>>()
    for (const cue of cues) {
      for (const lane of cue.automation ?? []) {
        const parameter: SoundAutomationParameter = lane.parameter === 'gain_db' ? 'volume' : 'pan'
        const limits = SOUND_AUTOMATION_LIMITS[parameter]
        let pointsMap = byParam.get(parameter)
        if (!pointsMap) {
          pointsMap = new Map()
          byParam.set(parameter, pointsMap)
        }
        for (const point of lane.points) {
          const timeMs = clamp(Math.round(point.at_ms), 0, scoreDurationMs)
          pointsMap.set(timeMs, clamp(point.value, limits.min, limits.max))
        }
      }
    }

    const lanes: SoundAutomationLane[] = []
    let laneIndex = 0
    for (const [parameter, pointsMap] of byParam.entries()) {
      const laneId = await deterministicStableId(
        `${seedPrefix}:cue-lane:${parameter}`,
        baseTimestampMs + 300 + laneIndex,
      )
      const sortedTimes = [...pointsMap.keys()].sort((a, b) => a - b)
      const points: SoundAutomationPoint[] = []
      for (const [pointIndex, timeMs] of sortedTimes.entries()) {
        points.push({
          id: await deterministicStableId(
            `${seedPrefix}:cue-pt:${parameter}:${pointIndex}:${timeMs}`,
            baseTimestampMs + 400 + laneIndex * 100 + pointIndex,
          ),
          laneId,
          order: pointIndex,
          timeMs,
          value: pointsMap.get(timeMs)!,
        })
      }
      lanes.push({
        id: laneId,
        trackId,
        parameter,
        interpolation: 'linear',
        order: laneIndex,
        points,
      })
      laneIndex += 1
    }
    return lanes
  })()
}

/**
 * Convert an Auditum Tier 2 `auditum.collection/1` (`listening_score` or `constellation`)
 * back into a validated Cesta `ListeningScore`, extracted `WorkstationNote`s, active
 * coded silences, inactive coded silences (muted or `overrides_sound: false`), and
 * absent collection members.
 *
 * Enforces full `auditum.collection/1` semantics fail-closed before constructing the score.
 */
export async function auditumCollectionToCestaScore(
  collection: AuditumCollection,
  options: AuditumToCestaScoreOptions = {},
): Promise<ImportedCestaScore> {
  validateAuditumCollection(collection)

  const cestaExt = isRecord(collection.ext?.[CESTA_AUDITUM_PROFILE])
    ? collection.ext![CESTA_AUDITUM_PROFILE]!
    : undefined

  const syntheticAnchorGenesisId =
    typeof cestaExt?.synthetic_anchor_genesis_id === 'string'
      ? cestaExt.synthetic_anchor_genesis_id
      : undefined

  const baseTimestampMs = Date.parse(collection.created_at) || (options.now ?? new Date()).getTime()
  const createdAt = toAuditumRfc3339(collection.created_at, options.now)
  const language = options.defaultLanguage ?? 'en'

  const workspaceId =
    options.workspaceId ??
    (isStableId(cestaExt?.workspace_id)
      ? cestaExt.workspace_id
      : await deterministicStableId(`auditum:col:ws:${collection.collection_id}`, baseTimestampMs))
  const projectId =
    options.projectId ?? (isStableId(cestaExt?.project_id) ? cestaExt.project_id : undefined)
  const createdByUserId =
    options.createdByUserId ??
    (isStableId(cestaExt?.created_by_user_id)
      ? cestaExt.created_by_user_id
      : await deterministicStableId(
          `auditum:col:user:${collection.collection_id}`,
          baseTimestampMs + 1,
        ))

  const logicalScoreId = collection.logical_ids?.find((candidate) => isStableId(candidate))
  const scoreId = isStableId(cestaExt?.score_id)
    ? cestaExt.score_id
    : (logicalScoreId ??
      (isStableId(collection.collection_id)
        ? collection.collection_id
        : await deterministicStableId(
            `auditum:col:score:${collection.collection_id}`,
            baseTimestampMs + 2,
          )))

  const isSyntheticAnchor = (member: CollectionMember): boolean =>
    member.role === 'score_anchor' ||
    (syntheticAnchorGenesisId !== undefined && member.genesis_id === syntheticAnchorGenesisId)

  const memberStatusByGenesis = new Map<Sha256Ref, CollectionMemberStatus>()
  for (const member of collection.members) {
    memberStatusByGenesis.set(member.genesis_id, member.status ?? 'present')
  }

  const absentMembers: AbsentScoreMember[] = collection.members
    .filter(
      (
        member,
      ): member is CollectionMember & { status: Exclude<CollectionMemberStatus, 'present'> } =>
        !isSyntheticAnchor(member) &&
        (member.status === 'forgotten' ||
          member.status === 'withheld' ||
          member.status === 'unavailable'),
    )
    .map((member) => ({
      genesisId: member.genesis_id,
      status: member.status,
      ...(member.absence_reason ? { absenceReason: member.absence_reason } : {}),
    }))

  const collectionKind: CollectionKind = collection.collection_kind ?? 'listening_score'
  const rawTrackMeta: Record<string, unknown> = isRecord(cestaExt?.tracks) ? cestaExt.tracks : {}
  const rawCueMeta: Record<string, unknown> = isRecord(cestaExt?.cues) ? cestaExt.cues : {}
  const rawNoteSnapshots: Record<string, unknown> = isRecord(cestaExt?.notes) ? cestaExt.notes : {}
  const rawSilenceMeta: Record<string, unknown> = isRecord(cestaExt?.coded_silences)
    ? cestaExt.coded_silences
    : {}

  let computedMaxEndMs = finiteNumber(cestaExt?.duration_ms) ?? 0
  let hasAnyTrackCue = false
  for (const track of collection.score_tracks ?? []) {
    for (const cue of track.cues) {
      hasAnyTrackCue = true
      const end = Math.ceil(cue.end_ms)
      if (end > computedMaxEndMs) computedMaxEndMs = end
    }
  }
  if (computedMaxEndMs === 0 && !hasAnyTrackCue) {
    for (const member of collection.members) {
      if (member.duration_ms !== undefined) {
        const end = Math.ceil((member.offset_ms ?? 0) + member.duration_ms)
        if (end > computedMaxEndMs) computedMaxEndMs = end
      }
    }
  }

  const defaultConstellationDur = Math.max(
    1,
    Math.round(options.defaultConstellationCueDurationMs ?? 5_000),
  )

  const tracks: WorkstationTrack[] = []
  const codedSilences: CodedSilence[] = []
  const inactiveCodedSilences: InactiveCodedSilence[] = []
  const notesById = new Map<StableId, WorkstationNote>()

  // Case 1: Listening score (including an empty score with score_tracks: [])
  const isTrackBasedScore =
    Array.isArray(collection.score_tracks) || collectionKind === 'listening_score'

  if (isTrackBasedScore) {
    const scoreDurationMs = Math.max(1, Math.round(computedMaxEndMs))
    let trackOrderCounter = 0

    for (const [trackIdx, srcTrack] of (collection.score_tracks ?? []).entries()) {
      if (srcTrack.kind === 'coded_silence') {
        const trackMuted = srcTrack.mute === true
        for (const [cueIdx, cue] of srcTrack.cues.entries()) {
          const overridesSound = cue.overrides_sound !== false
          const rawStartMs = cue.start_ms
          const rawEndMs = cue.end_ms

          // Preserve mute, overrides_sound, and exact floating-point start_ms/end_ms
          // activation semantics: never promote muted/non-overriding cues into active
          // overriding Cesta CodedSilences and never round sub-millisecond spans to zero.
          if (trackMuted || !overridesSound || rawEndMs <= rawStartMs) {
            inactiveCodedSilences.push({
              trackId: srcTrack.track_id,
              cueId: cue.cue_id,
              startMs: rawStartMs,
              endMs: rawEndMs,
              trackMuted,
              overridesSound,
              ...(nonEmptyString(cue.text) ? { label: nonEmptyString(cue.text) } : {}),
              ...(nonEmptyString(cue.absence_reason)
                ? { absenceReason: nonEmptyString(cue.absence_reason) }
                : {}),
            })
            continue
          }

          const startMs = Math.max(0, Math.round(rawStartMs))
          const endMs = Math.max(startMs + 1, Math.round(rawEndMs))
          const durationMs = Math.min(endMs - startMs, Math.max(1, scoreDurationMs - startMs))
          const meta = recordAt(rawSilenceMeta, cue.cue_id)
          const silenceId = isStableId(cue.cue_id)
            ? cue.cue_id
            : await deterministicStableId(
                `auditum:silence:${collection.collection_id}:${srcTrack.track_id}:${cue.cue_id}:${cueIdx}`,
                baseTimestampMs + 700 + cueIdx,
              )
          const label =
            nonEmptyString(meta?.label) ??
            nonEmptyString(cue.text) ??
            nonEmptyString(cue.absence_reason) ??
            'Coded silence'
          const description =
            nonEmptyString(meta?.description) ??
            (cue.absence_reason && cue.absence_reason !== label ? cue.absence_reason : undefined)

          codedSilences.push({
            id: silenceId,
            scoreId,
            kind: 'coded_silence',
            label,
            ...(description ? { description } : {}),
            order: codedSilences.length,
            startMs,
            durationMs,
          })
        }
        continue
      }

      const tMeta = recordAt(rawTrackMeta, srcTrack.track_id)
      const trackId = isStableId(srcTrack.track_id)
        ? srcTrack.track_id
        : await deterministicStableId(
            `auditum:track:${collection.collection_id}:${srcTrack.track_id}:${trackIdx}`,
            baseTimestampMs + 50 + trackIdx,
          )
      const trackName =
        nonEmptyString(srcTrack.label) ??
        (srcTrack.kind === 'sound' ? 'Sound' : srcTrack.kind === 'listening' ? 'Listening' : 'Text')

      if (srcTrack.kind === 'sound') {
        const soundCues: SoundTrackCue[] = []
        for (const [cueIdx, cue] of srcTrack.cues.entries()) {
          const startMs = Math.max(0, Math.round(cue.start_ms))
          const rawEndMs = Math.max(startMs + 1, Math.round(cue.end_ms))
          const durationMs = Math.min(rawEndMs - startMs, Math.max(1, scoreDurationMs - startMs))
          const cMeta = recordAt(rawCueMeta, cue.cue_id)
          const cueId = isStableId(cue.cue_id)
            ? cue.cue_id
            : await deterministicStableId(
                `auditum:sound-cue:${collection.collection_id}:${srcTrack.track_id}:${cue.cue_id}:${cueIdx}`,
                baseTimestampMs + 100 + trackIdx * 100 + cueIdx,
              )

          const memberKey = cue.member_genesis_id
            ? `${cue.member_genesis_id}:${cue.media_id ?? 'm0'}`
            : undefined
          const audioAssetId =
            (isStableId(cMeta?.audio_asset_id) ? cMeta.audio_asset_id : undefined) ??
            (memberKey ? options.assetIdByMember?.[memberKey] : undefined) ??
            (cue.member_genesis_id
              ? options.assetIdByMember?.[cue.member_genesis_id]
              : undefined) ??
            (await deterministicStableId(
              `auditum:member-asset:${cue.member_genesis_id ?? cue.cue_id}:${cue.media_id ?? 'm0'}`,
              baseTimestampMs + 200 + trackIdx * 100 + cueIdx,
            ))

          const sourceStartMs = Math.max(
            0,
            Math.round(cue.source_start_ms ?? finiteNumber(cMeta?.source_start_ms) ?? 0),
          )
          const sourceEndMs = sourceStartMs + durationMs

          const fadeInMs =
            cue.fade_in_ms !== undefined && cue.fade_in_ms > 0
              ? Math.min(Math.round(cue.fade_in_ms), durationMs)
              : undefined
          let fadeOutMs =
            cue.fade_out_ms !== undefined && cue.fade_out_ms > 0
              ? Math.min(Math.round(cue.fade_out_ms), durationMs)
              : undefined
          if (
            fadeInMs !== undefined &&
            fadeOutMs !== undefined &&
            fadeInMs + fadeOutMs > durationMs
          ) {
            fadeOutMs = Math.max(0, durationMs - fadeInMs)
            if (fadeOutMs === 0) fadeOutMs = undefined
          }

          soundCues.push({
            id: cueId,
            trackId,
            kind: 'sound',
            order: cueIdx,
            startMs,
            durationMs,
            ...(typeof cMeta?.source_sha256 === 'string' &&
            /^[a-f0-9]{64}$/iu.test(cMeta.source_sha256)
              ? { sourceSha256: cMeta.source_sha256.toLowerCase() }
              : {}),
            audioAssetId,
            sourceStartMs,
            sourceEndMs,
            ...(fadeInMs !== undefined
              ? { fadeIn: { durationMs: fadeInMs, curve: parseFadeCurve(cMeta?.fade_in_curve) } }
              : {}),
            ...(fadeOutMs !== undefined
              ? { fadeOut: { durationMs: fadeOutMs, curve: parseFadeCurve(cMeta?.fade_out_curve) } }
              : {}),
          })
        }

        const rawMixer = isRecord(tMeta?.mixer) ? tMeta.mixer : undefined
        const gainDb = clamp(
          finiteNumber(srcTrack.gain_db) ?? finiteNumber(rawMixer?.gainDb) ?? 0,
          SOUND_MIXER_LIMITS.gainDb.min,
          SOUND_MIXER_LIMITS.gainDb.max,
        )
        const pan = clamp(
          finiteNumber(srcTrack.pan) ?? finiteNumber(rawMixer?.pan) ?? 0,
          SOUND_MIXER_LIMITS.pan.min,
          SOUND_MIXER_LIMITS.pan.max,
        )
        const muted =
          typeof srcTrack.mute === 'boolean'
            ? srcTrack.mute
            : typeof rawMixer?.muted === 'boolean'
              ? rawMixer.muted
              : false
        const solo =
          typeof srcTrack.solo === 'boolean'
            ? srcTrack.solo
            : typeof rawMixer?.solo === 'boolean'
              ? rawMixer.solo
              : false

        const automationLanes = await normalizeTrackAutomationLanes(
          trackId,
          tMeta?.automation_lanes,
          srcTrack.cues,
          scoreDurationMs,
          `auditum:auto:${collection.collection_id}:${srcTrack.track_id}`,
          baseTimestampMs,
        )

        const soundTrack: SoundTrack = {
          id: trackId,
          scoreId,
          kind: 'sound',
          name: trackName,
          order: trackOrderCounter,
          mixer: { gainDb, pan, muted, solo },
          automationLanes,
          cues: soundCues,
        }
        tracks.push(soundTrack)
        trackOrderCounter += 1
        continue
      }

      if (srcTrack.kind === 'listening') {
        const listeningCues: ListeningTrackCue[] = []
        for (const [cueIdx, cue] of srcTrack.cues.entries()) {
          const startMs = Math.max(0, Math.round(cue.start_ms))
          const rawEndMs = Math.max(startMs + 1, Math.round(cue.end_ms))
          const durationMs = Math.min(rawEndMs - startMs, Math.max(1, scoreDurationMs - startMs))
          const cMeta = recordAt(rawCueMeta, cue.cue_id)
          const cueId = isStableId(cue.cue_id)
            ? cue.cue_id
            : await deterministicStableId(
                `auditum:listening-cue:${collection.collection_id}:${srcTrack.track_id}:${cue.cue_id}:${cueIdx}`,
                baseTimestampMs + 100 + trackIdx * 100 + cueIdx,
              )

          const listeningRecordId =
            (isStableId(cMeta?.listening_record_id) ? cMeta.listening_record_id : undefined) ??
            (cue.layer_id ? options.listeningRecordIdByMember?.[cue.layer_id] : undefined) ??
            (cue.member_genesis_id
              ? options.listeningRecordIdByMember?.[cue.member_genesis_id]
              : undefined) ??
            (await deterministicStableId(
              `auditum:member-listening:${cue.layer_id ?? cue.member_genesis_id ?? cue.cue_id}`,
              baseTimestampMs + 250 + trackIdx * 100 + cueIdx,
            ))

          listeningCues.push({
            id: cueId,
            trackId,
            kind: 'listening',
            order: cueIdx,
            startMs,
            durationMs,
            ...(typeof cMeta?.source_revision === 'number' &&
            Number.isSafeInteger(cMeta.source_revision) &&
            cMeta.source_revision >= 1
              ? { sourceRevision: cMeta.source_revision }
              : {}),
            listeningRecordId,
          })
        }

        const listeningTrack: ListeningTrack = {
          id: trackId,
          scoreId,
          kind: 'listening',
          name: trackName,
          order: trackOrderCounter,
          cues: listeningCues,
        }
        tracks.push(listeningTrack)
        trackOrderCounter += 1
        continue
      }

      // Text track
      const textCues: TextTrackCue[] = []
      for (const [cueIdx, cue] of srcTrack.cues.entries()) {
        // Never restore text belonging to an absent (forgotten/withheld/unavailable)
        // collection member as an ordinary WorkstationNote or TextTrackCue.
        const cueMemberStatus = cue.member_genesis_id
          ? memberStatusByGenesis.get(cue.member_genesis_id)
          : undefined
        if (cueMemberStatus !== undefined && cueMemberStatus !== 'present') {
          continue
        }

        const startMs = Math.max(0, Math.round(cue.start_ms))
        const rawEndMs = Math.max(startMs + 1, Math.round(cue.end_ms))
        const durationMs = Math.min(rawEndMs - startMs, Math.max(1, scoreDurationMs - startMs))
        const cMeta = recordAt(rawCueMeta, cue.cue_id)
        const cueId = isStableId(cue.cue_id)
          ? cue.cue_id
          : await deterministicStableId(
              `auditum:text-cue:${collection.collection_id}:${srcTrack.track_id}:${cue.cue_id}:${cueIdx}`,
              baseTimestampMs + 100 + trackIdx * 100 + cueIdx,
            )

        const noteId =
          (isStableId(cMeta?.note_id) ? cMeta.note_id : undefined) ??
          options.noteIdByCue?.[cue.cue_id] ??
          (await deterministicStableId(
            `auditum:text-note:${collection.collection_id}:${cue.cue_id}`,
            baseTimestampMs + 280 + trackIdx * 100 + cueIdx,
          ))

        if (!notesById.has(noteId)) {
          const snapshot = recordAt(rawNoteSnapshots, noteId)
          const note: WorkstationNote = assertValidWorkstationNote({
            id: noteId,
            workspaceId,
            ...(projectId ? { projectId } : {}),
            ...(nonEmptyString(snapshot?.title) ? { title: nonEmptyString(snapshot?.title) } : {}),
            body: typeof snapshot?.body === 'string' ? snapshot.body : (cue.text ?? ''),
            language: parseLocale(snapshot?.language, language),
            tags: Array.isArray(snapshot?.tags)
              ? [
                  ...new Set(
                    snapshot.tags.filter(
                      (t): t is string => typeof t === 'string' && t.trim().length > 0,
                    ),
                  ),
                ]
              : [],
            createdByUserId,
            createdAt,
            updatedAt: createdAt,
            revision:
              typeof snapshot?.revision === 'number' &&
              Number.isSafeInteger(snapshot.revision) &&
              snapshot.revision >= 1
                ? snapshot.revision
                : 1,
          })
          notesById.set(noteId, note)
        }

        textCues.push({
          id: cueId,
          trackId,
          kind: 'text',
          order: textCues.length,
          startMs,
          durationMs,
          ...(typeof cMeta?.source_revision === 'number' &&
          Number.isSafeInteger(cMeta.source_revision) &&
          cMeta.source_revision >= 1
            ? { sourceRevision: cMeta.source_revision }
            : {}),
          noteId,
        })
      }

      const textTrack: TextTrack = {
        id: trackId,
        scoreId,
        kind: 'text',
        name: trackName,
        order: trackOrderCounter,
        cues: textCues,
      }
      tracks.push(textTrack)
      trackOrderCounter += 1
    }
  } else {
    // Case 2: Constellation / corpus without explicit score_tracks.
    // Arrange present members along a Sound track and surface genuine absent members as
    // Coded Silences (never inventing silences for synthetic score anchors).
    const soundTrackId = await deterministicStableId(
      `auditum:constellation:sound:${collection.collection_id}`,
      baseTimestampMs + 50,
    )
    const soundCues: SoundTrackCue[] = []
    let cursorMs = 0

    for (const [index, member] of collection.members.entries()) {
      if (isSyntheticAnchor(member)) continue

      const startMs =
        member.offset_ms !== undefined ? Math.max(0, Math.round(member.offset_ms)) : cursorMs
      const durationMs = Math.max(1, Math.round(member.duration_ms ?? defaultConstellationDur))
      cursorMs = Math.max(cursorMs, startMs + durationMs)

      if (member.status && member.status !== 'present') {
        codedSilences.push({
          id: await deterministicStableId(
            `auditum:constellation:absence:${collection.collection_id}:${member.genesis_id}:${index}`,
            baseTimestampMs + 600 + index,
          ),
          scoreId,
          kind: 'coded_silence',
          label: `Absent member (${member.status})`,
          description: member.absence_reason ?? `Member ${member.genesis_id} is ${member.status}.`,
          order: codedSilences.length,
          startMs,
          durationMs,
        })
        continue
      }

      const audioAssetId =
        options.assetIdByMember?.[member.genesis_id] ??
        (await deterministicStableId(
          `auditum:constellation:asset:${member.genesis_id}:${index}`,
          baseTimestampMs + 200 + index,
        ))

      soundCues.push({
        id: await deterministicStableId(
          `auditum:constellation:cue:${collection.collection_id}:${member.genesis_id}:${index}`,
          baseTimestampMs + 100 + index,
        ),
        trackId: soundTrackId,
        kind: 'sound',
        order: soundCues.length,
        startMs,
        durationMs,
        audioAssetId,
        sourceStartMs: 0,
        sourceEndMs: durationMs,
      })
    }

    computedMaxEndMs = Math.max(computedMaxEndMs, cursorMs)
    if (soundCues.length > 0) {
      tracks.push({
        id: soundTrackId,
        scoreId,
        kind: 'sound',
        name: collection.title,
        order: 0,
        mixer: { gainDb: 0, pan: 0, muted: false, solo: false },
        automationLanes: [],
        cues: soundCues,
      })
    }
  }

  const finalDurationMs = Math.max(
    1,
    Math.round(computedMaxEndMs),
    ...tracks.flatMap((track) => track.cues.map((cue) => cue.startMs + cue.durationMs)),
    ...codedSilences.map((silence) => silence.startMs + silence.durationMs),
  )

  const score: ListeningScore = assertValidListeningScore({
    id: scoreId,
    workspaceId,
    ...(projectId ? { projectId } : {}),
    title: collection.title.trim() || 'Imported Auditum Score',
    ...(collection.description?.trim() ? { description: collection.description.trim() } : {}),
    durationMs: finalDurationMs,
    tracks,
    codedSilences,
    createdByUserId,
    createdAt,
    updatedAt: nonEmptyString(cestaExt?.updated_at) ?? createdAt,
    revision:
      typeof cestaExt?.revision === 'number' &&
      Number.isSafeInteger(cestaExt.revision) &&
      cestaExt.revision >= 1
        ? cestaExt.revision
        : 1,
  })

  if (inactiveCodedSilences.length > 0) {
    preservedInactiveSilencesByScore.set(score, inactiveCodedSilences)
  }

  return {
    score,
    notes: [...notesById.values()],
    absentMembers,
    inactiveCodedSilences,
    collectionId: collection.collection_id,
    collectionKind,
  }
}
