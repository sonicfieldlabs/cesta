import { DomainInvariantError } from './invariants.js'
import type {
  AudioAsset,
  FadeCurve,
  IsoDateTime,
  ListeningRecord,
  Locale,
  MediaAttachment,
  StableId,
} from './types.js'

export const WORKSTATION_TRACK_KINDS = ['text', 'listening', 'sound'] as const
export const SOUND_AUTOMATION_PARAMETERS = ['volume', 'pan'] as const

export const SOUND_MIXER_LIMITS = {
  gainDb: { min: -60, max: 12 },
  pan: { min: -1, max: 1 },
} as const

export const SOUND_AUTOMATION_LIMITS = {
  volume: SOUND_MIXER_LIMITS.gainDb,
  pan: SOUND_MIXER_LIMITS.pan,
} as const

export type WorkstationTrackKind = (typeof WORKSTATION_TRACK_KINDS)[number]
export type SoundAutomationParameter = (typeof SOUND_AUTOMATION_PARAMETERS)[number]

export interface WorkstationNote {
  id: StableId
  workspaceId: StableId
  projectId?: StableId
  title?: string
  body: string
  language: Locale
  tags: string[]
  attachments?: MediaAttachment[]
  createdByUserId: StableId
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
  revision: number
}

interface WorkstationCueBase<Kind extends WorkstationTrackKind> {
  id: StableId
  trackId: StableId
  kind: Kind
  order: number
  startMs: number
  durationMs: number
}

export interface TextTrackCue extends WorkstationCueBase<'text'> {
  sourceRevision?: number
  noteId: WorkstationNote['id']
}

export interface ListeningTrackCue extends WorkstationCueBase<'listening'> {
  sourceRevision?: number
  listeningRecordId: ListeningRecord['id']
}

export interface SoundCueFade {
  durationMs: number
  curve: FadeCurve
}

export interface SoundTrackCue extends WorkstationCueBase<'sound'> {
  sourceSha256?: string
  audioAssetId: AudioAsset['id']
  sourceStartMs: number
  sourceEndMs: number
  fadeIn?: SoundCueFade
  fadeOut?: SoundCueFade
}

export interface SoundTrackMixer {
  gainDb: number
  pan: number
  muted: boolean
  solo: boolean
}

export interface SoundAutomationPoint {
  id: StableId
  laneId: StableId
  order: number
  timeMs: number
  value: number
}

export interface SoundAutomationLane {
  id: StableId
  trackId: StableId
  parameter: SoundAutomationParameter
  interpolation: 'linear'
  order: number
  points: SoundAutomationPoint[]
}

export type WorkstationCue = TextTrackCue | ListeningTrackCue | SoundTrackCue

interface WorkstationTrackBase<Kind extends WorkstationTrackKind, Cue extends WorkstationCue> {
  id: StableId
  scoreId: StableId
  kind: Kind
  name: string
  order: number
  cues: Cue[]
}

export type TextTrack = WorkstationTrackBase<'text', TextTrackCue>
export type ListeningTrack = WorkstationTrackBase<'listening', ListeningTrackCue>
export interface SoundTrack extends WorkstationTrackBase<'sound', SoundTrackCue> {
  mixer: SoundTrackMixer
  automationLanes: SoundAutomationLane[]
}
export type WorkstationTrack = TextTrack | ListeningTrack | SoundTrack

export interface CodedSilence {
  id: StableId
  scoreId: StableId
  kind: 'coded_silence'
  label: string
  description?: string
  order: number
  startMs: number
  durationMs: number
}

export interface ListeningScore {
  id: StableId
  workspaceId: StableId
  projectId?: StableId
  title: string
  description?: string
  durationMs: number
  tracks: WorkstationTrack[]
  codedSilences: CodedSilence[]
  createdByUserId: StableId
  createdAt: IsoDateTime
  updatedAt: IsoDateTime
  revision: number
}

interface OrderedEntity {
  id: StableId
  order: number
}

function isNonNegativeTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

function isPositiveDuration(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

function collectOrderIssues(
  entries: readonly OrderedEntity[],
  label: string,
  issues: string[],
): void {
  const orders = new Set<number>()
  let previousOrder = -1

  for (const entry of entries) {
    if (!isNonNegativeTime(entry.order)) {
      issues.push(`${label} ${entry.id} order must be a non-negative integer.`)
      continue
    }
    if (orders.has(entry.order)) {
      issues.push(`${label} order ${entry.order} is repeated.`)
    }
    if (entry.order < previousOrder) {
      issues.push(`${label} entries must be stored in ascending order.`)
    }
    orders.add(entry.order)
    previousOrder = entry.order
  }
}

function collectTimedEntityIssues(
  entity: Pick<WorkstationCue, 'id' | 'startMs' | 'durationMs'> | CodedSilence,
  label: string,
  scoreDurationMs: number,
  issues: string[],
): void {
  if (!isNonNegativeTime(entity.startMs)) {
    issues.push(`${label} ${entity.id} start must be a non-negative whole millisecond.`)
  }
  if (!isPositiveDuration(entity.durationMs)) {
    issues.push(`${label} ${entity.id} duration must be a positive whole millisecond.`)
  }

  const endMs = entity.startMs + entity.durationMs
  if (!Number.isSafeInteger(endMs)) {
    issues.push(`${label} ${entity.id} end must be a safe whole millisecond.`)
  } else if (isPositiveDuration(scoreDurationMs) && endMs > scoreDurationMs) {
    issues.push(`${label} ${entity.id} extends beyond the Listening Score duration.`)
  }
}

function collectSoundCueIssues(cue: SoundTrackCue, issues: string[]): void {
  if (!isNonNegativeTime(cue.sourceStartMs)) {
    issues.push(`Sound cue ${cue.id} source start must be a non-negative whole millisecond.`)
  }
  if (!isNonNegativeTime(cue.sourceEndMs) || cue.sourceEndMs <= cue.sourceStartMs) {
    issues.push(`Sound cue ${cue.id} source end must be after its source start.`)
  } else if (cue.sourceEndMs - cue.sourceStartMs !== cue.durationMs) {
    issues.push(`Sound cue ${cue.id} duration must match its source range.`)
  }

  const fades = [['fade-in', cue.fadeIn] as const, ['fade-out', cue.fadeOut] as const]
  for (const [label, fade] of fades) {
    if (!fade) continue
    if (!isPositiveDuration(fade.durationMs) || fade.durationMs > cue.durationMs) {
      issues.push(`Sound cue ${cue.id} ${label} must fit within the cue duration.`)
    }
  }

  if (
    cue.fadeIn &&
    cue.fadeOut &&
    isPositiveDuration(cue.fadeIn.durationMs) &&
    isPositiveDuration(cue.fadeOut.durationMs) &&
    cue.fadeIn.durationMs + cue.fadeOut.durationMs > cue.durationMs
  ) {
    issues.push(`Sound cue ${cue.id} fades must not overlap.`)
  }
}

function collectSoundTrackIssues(
  track: SoundTrack,
  scoreDurationMs: number,
  registerId: (id: StableId, label: string) => void,
  issues: string[],
): void {
  const { mixer } = track
  if (!Number.isFinite(mixer.gainDb)) {
    issues.push(`Sound Track ${track.id} mixer gain must be finite.`)
  } else if (
    mixer.gainDb < SOUND_MIXER_LIMITS.gainDb.min ||
    mixer.gainDb > SOUND_MIXER_LIMITS.gainDb.max
  ) {
    issues.push(
      `Sound Track ${track.id} mixer gain must be between ${SOUND_MIXER_LIMITS.gainDb.min} and ${SOUND_MIXER_LIMITS.gainDb.max} dB.`,
    )
  }
  if (!Number.isFinite(mixer.pan)) {
    issues.push(`Sound Track ${track.id} mixer pan must be finite.`)
  } else if (mixer.pan < SOUND_MIXER_LIMITS.pan.min || mixer.pan > SOUND_MIXER_LIMITS.pan.max) {
    issues.push(`Sound Track ${track.id} mixer pan must be between -1 and 1.`)
  }
  if (typeof mixer.muted !== 'boolean' || typeof mixer.solo !== 'boolean') {
    issues.push(`Sound Track ${track.id} mixer mute and solo states must be boolean.`)
  }

  collectOrderIssues(track.automationLanes, `Automation Lane in Track ${track.id}`, issues)
  const parameters = new Set<SoundAutomationParameter>()
  for (const lane of track.automationLanes) {
    registerId(lane.id, 'Automation Lane')
    if (lane.trackId !== track.id) {
      issues.push(`Automation Lane ${lane.id} points to a different Sound Track.`)
    }
    if (!(SOUND_AUTOMATION_PARAMETERS as readonly string[]).includes(lane.parameter)) {
      issues.push(`Automation Lane ${lane.id} has unsupported parameter ${String(lane.parameter)}.`)
    } else if (parameters.has(lane.parameter)) {
      issues.push(`Sound Track ${track.id} repeats the ${lane.parameter} automation lane.`)
    } else {
      parameters.add(lane.parameter)
    }
    if (lane.interpolation !== 'linear') {
      issues.push(`Automation Lane ${lane.id} has unsupported interpolation.`)
    }

    collectOrderIssues(lane.points, `Automation Point in Lane ${lane.id}`, issues)
    const times = new Set<number>()
    let previousTimeMs = -1
    for (const point of lane.points) {
      registerId(point.id, 'Automation Point')
      if (point.laneId !== lane.id) {
        issues.push(`Automation Point ${point.id} points to a different Automation Lane.`)
      }
      if (!isNonNegativeTime(point.timeMs) || point.timeMs > scoreDurationMs) {
        issues.push(`Automation Point ${point.id} time must be within the Listening Score.`)
      }
      if (times.has(point.timeMs)) {
        issues.push(`Automation Lane ${lane.id} repeats point time ${point.timeMs}.`)
      }
      if (point.timeMs < previousTimeMs) {
        issues.push(`Automation Lane ${lane.id} points must be stored in time order.`)
      }
      times.add(point.timeMs)
      previousTimeMs = point.timeMs
      const limits = SOUND_AUTOMATION_LIMITS[lane.parameter]
      if (!Number.isFinite(point.value) || point.value < limits.min || point.value > limits.max) {
        const unit = lane.parameter === 'volume' ? ' dB' : ''
        issues.push(
          `Automation Point ${point.id} ${lane.parameter} value must be between ${limits.min} and ${limits.max}${unit}.`,
        )
      }
    }
  }
}

export function collectWorkstationNoteIssues(note: WorkstationNote): string[] {
  const issues: string[] = []
  // An empty body is a valid editable note, including a newly created draft.
  if (note.title !== undefined && !note.title.trim()) {
    issues.push(`Workstation Note ${note.id} title must not be blank when provided.`)
  }
  if (new Set(note.tags).size !== note.tags.length) {
    issues.push(`Workstation Note ${note.id} tags must be unique.`)
  }
  if (!Number.isSafeInteger(note.revision) || note.revision < 1) {
    issues.push(`Workstation Note ${note.id} revision must be a positive integer.`)
  }
  const attachments = note.attachments ?? []
  const seenAttachmentIds = new Set<StableId>()
  let coverCount = 0
  for (const attachment of attachments) {
    if (seenAttachmentIds.has(attachment.id)) {
      issues.push(`Media Attachment ${attachment.id} is repeated.`)
    }
    seenAttachmentIds.add(attachment.id)
    if (attachment.itemId !== note.id) {
      issues.push(`Media Attachment ${attachment.id} points to a different Workstation Note.`)
    }
    if (!/^[a-f0-9]{64}$/i.test(attachment.sha256)) {
      issues.push(`Media Attachment ${attachment.id} must preserve a complete SHA-256 checksum.`)
    }
    if (!Number.isSafeInteger(attachment.fileSizeBytes) || attachment.fileSizeBytes < 0) {
      issues.push(`Media Attachment ${attachment.id} has an invalid file size.`)
    }
    if (!Number.isSafeInteger(attachment.order) || attachment.order < 0) {
      issues.push(`Media Attachment ${attachment.id} order must be a non-negative integer.`)
    }
    if (
      (attachment.width !== undefined &&
        (!Number.isSafeInteger(attachment.width) || attachment.width <= 0)) ||
      (attachment.height !== undefined &&
        (!Number.isSafeInteger(attachment.height) || attachment.height <= 0))
    ) {
      issues.push(`Media Attachment ${attachment.id} dimensions must be positive integers.`)
    }
    if (attachment.isCover) coverCount += 1
  }
  if (coverCount > 1) {
    issues.push(`Workstation Note ${note.id} cannot mark more than one Media Attachment as cover.`)
  }
  return issues
}

export function assertValidWorkstationNote(note: WorkstationNote): WorkstationNote {
  const issues = collectWorkstationNoteIssues(note)
  if (issues.length > 0) {
    throw new DomainInvariantError('The Workstation Note violates Cesta domain invariants.', issues)
  }
  return note
}

export function collectListeningScoreIssues(score: ListeningScore): string[] {
  const issues: string[] = []
  const entityIds = new Map<StableId, string>()

  function registerId(id: StableId, label: string): void {
    const existing = entityIds.get(id)
    if (existing) {
      issues.push(`${label} ${id} repeats the ID used by ${existing}.`)
    } else {
      entityIds.set(id, label)
    }
  }

  registerId(score.id, 'Listening Score')
  if (!score.title.trim()) issues.push(`Listening Score ${score.id} needs a title.`)
  if (!isPositiveDuration(score.durationMs)) {
    issues.push(`Listening Score ${score.id} duration must be a positive whole millisecond.`)
  }
  if (!Number.isSafeInteger(score.revision) || score.revision < 1) {
    issues.push(`Listening Score ${score.id} revision must be a positive integer.`)
  }

  collectOrderIssues(score.tracks, 'Track', issues)
  for (const track of score.tracks) {
    registerId(track.id, 'Track')
    if (track.scoreId !== score.id) {
      issues.push(`Track ${track.id} points to a different Listening Score.`)
    }
    if (!(WORKSTATION_TRACK_KINDS as readonly string[]).includes(track.kind)) {
      issues.push(`Track ${track.id} has unsupported kind ${String(track.kind)}.`)
    }
    if (!track.name.trim()) issues.push(`Track ${track.id} needs a name.`)

    if (track.kind === 'sound') {
      collectSoundTrackIssues(track, score.durationMs, registerId, issues)
    }

    collectOrderIssues(track.cues, `Cue in Track ${track.id}`, issues)
    for (const cue of track.cues) {
      registerId(cue.id, 'Cue')
      if (cue.trackId !== track.id) {
        issues.push(`Cue ${cue.id} points to a different Track.`)
      }
      if (cue.kind !== track.kind) {
        issues.push(
          `Cue ${cue.id} kind ${String(cue.kind)} is incompatible with ${String(track.kind)} Track ${track.id}.`,
        )
      }
      collectTimedEntityIssues(cue, 'Cue', score.durationMs, issues)

      if (
        cue.kind !== 'sound' &&
        cue.sourceRevision !== undefined &&
        (!Number.isSafeInteger(cue.sourceRevision) || cue.sourceRevision < 1)
      )
        issues.push('Invalid cue revision.')
      if (
        cue.kind === 'sound' &&
        cue.sourceSha256 !== undefined &&
        !/^[a-f0-9]{64}$/iu.test(cue.sourceSha256)
      )
        issues.push('Invalid cue source digest.')
      switch (cue.kind) {
        case 'text':
          if (!cue.noteId) issues.push(`Text cue ${cue.id} requires a Workstation Note.`)
          break
        case 'listening':
          if (!cue.listeningRecordId) {
            issues.push(`Listening cue ${cue.id} requires a Listening Record.`)
          }
          break
        case 'sound':
          if (!cue.audioAssetId) issues.push(`Sound cue ${cue.id} requires an Audio Asset.`)
          collectSoundCueIssues(cue, issues)
          break
      }
    }
  }

  collectOrderIssues(score.codedSilences, 'Coded Silence', issues)
  for (const silence of score.codedSilences) {
    registerId(silence.id, 'Coded Silence')
    if (silence.scoreId !== score.id) {
      issues.push(`Coded Silence ${silence.id} points to a different Listening Score.`)
    }
    if (silence.kind !== 'coded_silence') {
      issues.push(`Coded Silence ${silence.id} has an invalid kind.`)
    }
    if (!silence.label.trim()) issues.push(`Coded Silence ${silence.id} needs a label.`)
    collectTimedEntityIssues(silence, 'Coded Silence', score.durationMs, issues)
  }

  return issues
}

export function assertValidListeningScore(score: ListeningScore): ListeningScore {
  const issues = collectListeningScoreIssues(score)
  if (issues.length > 0) {
    throw new DomainInvariantError('The Listening Score violates Cesta domain invariants.', issues)
  }
  return score
}

/**
 * Evaluates a lane without mutating score data. Empty lanes return the supplied
 * default, points outside their range hold the nearest endpoint, and points
 * between endpoints use deterministic linear interpolation.
 */
export function soundAutomationValueAt(
  lane: Pick<SoundAutomationLane, 'points'>,
  timeMs: number,
  defaultValue = 0,
): number {
  const points = lane.points
  if (points.length === 0) return defaultValue
  if (timeMs <= points[0]!.timeMs) return points[0]!.value
  const last = points[points.length - 1]!
  if (timeMs >= last.timeMs) return last.value

  for (let index = 1; index < points.length; index += 1) {
    const right = points[index]!
    if (timeMs > right.timeMs) continue
    const left = points[index - 1]!
    const span = right.timeMs - left.timeMs
    if (span <= 0) return right.value
    const progress = (timeMs - left.timeMs) / span
    return left.value + (right.value - left.value) * progress
  }
  return last.value
}
