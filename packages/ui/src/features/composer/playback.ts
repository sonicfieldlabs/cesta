import type {
  AudioAsset,
  CodedSilence,
  Item,
  ListeningRecord,
  ListeningScore,
  SoundTrack,
  SoundTrackCue,
  StableId,
  WorkstationCue,
  WorkstationNote,
} from '@cesta/domain'
import type { SoundCueRuntime } from '../workstation/store.js'

/**
 * Steady-state source drift beyond this is corrected so parallel stems stay
 * aligned; entry into a cue window snaps exactly regardless.
 */
export const SOURCE_DRIFT_TOLERANCE_SECONDS = 0.08

export interface PlaybackOrigin {
  origin: number
  seekGeneration: number
}

export interface SoundCuePlaybackState {
  playheadMs: number
  trackAudible: boolean
  codedSilenceActive: boolean
  assetResolved: boolean
}

export interface ScoreReferenceResolvers {
  resolveNote: (id: StableId) => WorkstationNote | undefined
  resolveListeningRecord: (id: StableId) => ListeningRecord | undefined
  resolveAudioAsset: (id: StableId) => AudioAsset | undefined
}

export interface ScoreReferences {
  notes: WorkstationNote[]
  listeningRecords: ListeningRecord[]
  audioAssets: AudioAsset[]
}

/** Resolve immutable cue IDs from the complete retained archive, including superseded records. */
export function listeningReferenceEntries(items: Item[]) {
  return new Map(
    items.flatMap((item) =>
      item.listeningRecords.map((record) => [record.id, { item, record }] as const),
    ),
  )
}

/**
 * Frame origin such that playhead = frame timestamp − origin. The origin is
 * re-anchored whenever the playhead was moved outside the frame loop (a seek
 * bumps the generation) so seeking during playback takes effect; between
 * seeks the same anchor is kept so timing stays drift-free.
 */
export function resolvePlaybackOrigin(
  current: PlaybackOrigin | undefined,
  now: number,
  playheadMs: number,
  seekGeneration: number,
): PlaybackOrigin {
  if (current && current.seekGeneration === seekGeneration) return current
  return { origin: now - playheadMs, seekGeneration }
}

/**
 * An element entering its cue window (cue start, transport start, or seek)
 * must start exactly at the cue's source position; once inside, only drift
 * beyond the tolerance is corrected so element playback is not disturbed.
 */
export function shouldSetSourceTime(
  wasInsideWindow: boolean,
  currentTimeSeconds: number,
  targetSeconds: number,
): boolean {
  if (!wasInsideWindow) return true
  return Math.abs(currentTimeSeconds - targetSeconds) > SOURCE_DRIFT_TOLERANCE_SECONDS
}

/**
 * Pausing an element with a pending play() rejects that promise with an
 * AbortError; the interruption is an expected transport race, not a failure
 * of the source.
 */
export function isPlaybackInterruption(error: unknown): boolean {
  // Matched by name because not every runtime exposes the rejection as a
  // DOMException that inherits from Error.
  if (typeof error !== 'object' || error === null) return false
  return (error as { name?: unknown }).name === 'AbortError'
}

/** Cue windows are start-inclusive and end-exclusive. */
export function isCueActive(
  cue: Pick<WorkstationCue, 'startMs' | 'durationMs'> | CodedSilence,
  timeMs: number,
): boolean {
  return timeMs >= cue.startMs && timeMs < cue.startMs + cue.durationMs
}

export function trackIsAudible(track: SoundTrack, trackSoloActive: boolean): boolean {
  return !track.mixer.muted && (!trackSoloActive || track.mixer.solo)
}

/**
 * Cue-level solo is deliberately not honored: no interface sets or displays
 * it — only the legacy migration ever writes solo:true — so one migrated cue
 * would silently mute every other cue with no way to see or undo it. The
 * field stays in the runtime sidecar for a future cue-solo interface.
 */
export function cueIsAudible(runtime: SoundCueRuntime): boolean {
  return !runtime.muted
}

/**
 * Whether a Sound cue contributes audio at the given moment. A cue whose
 * asset cannot be resolved produces no audio and therefore reads as natural
 * silence, and an active coded silence overrides any overlapping Sound cue.
 */
export function soundCueIsAudible(
  cue: Pick<SoundTrackCue, 'startMs' | 'durationMs'>,
  runtime: SoundCueRuntime,
  state: SoundCuePlaybackState,
): boolean {
  return (
    state.assetResolved &&
    !state.codedSilenceActive &&
    state.trackAudible &&
    isCueActive(cue, state.playheadMs) &&
    cueIsAudible(runtime)
  )
}

export function soundCueVolume(
  cue: SoundTrackCue,
  runtime: SoundCueRuntime,
  localMs: number,
  trackGainDb: number,
): number {
  // The normalization preview only applies once normalization is actually on;
  // the legacy migration copies normalizationGainDb with normalized:false.
  const normalizationGainDb = runtime.normalized ? (runtime.normalizationGainDb ?? 0) : 0
  const base = Math.pow(10, (trackGainDb + runtime.gainDb + normalizationGainDb) / 20)
  const fadeIn = cue.fadeIn ? Math.min(1, localMs / cue.fadeIn.durationMs) : 1
  const remaining = cue.durationMs - localMs
  const fadeOut = cue.fadeOut ? Math.min(1, remaining / cue.fadeOut.durationMs) : 1
  return Math.max(0, base * fadeIn * fadeOut)
}

/**
 * Collects the records a score export references. Scores may carry multiple
 * tracks per kind, so every track is walked and shared sources are deduped
 * by id; unresolvable references are omitted, matching the interface.
 */
export function collectScoreReferences(
  score: ListeningScore,
  resolvers: ScoreReferenceResolvers,
): ScoreReferences {
  const notes = new Map<StableId, WorkstationNote>()
  const listeningRecords = new Map<StableId, ListeningRecord>()
  const audioAssets = new Map<StableId, AudioAsset>()
  for (const track of score.tracks) {
    for (const cue of track.cues as WorkstationCue[]) {
      if (cue.kind === 'text') {
        const note = resolvers.resolveNote(cue.noteId)
        if (note) notes.set(note.id, note)
      } else if (cue.kind === 'listening') {
        const record = resolvers.resolveListeningRecord(cue.listeningRecordId)
        if (record) listeningRecords.set(record.id, record)
      } else {
        const asset = resolvers.resolveAudioAsset(cue.audioAssetId)
        if (asset) audioAssets.set(asset.id, asset)
      }
    }
  }
  return {
    notes: [...notes.values()],
    listeningRecords: [...listeningRecords.values()],
    audioAssets: [...audioAssets.values()],
  }
}
