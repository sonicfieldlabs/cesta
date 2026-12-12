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
import { fadeGain } from '../item/browserRenderCore.js'
import type { SoundCueRuntime } from '../workstation/store.js'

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
  const fadeIn = cue.fadeIn ? fadeGain(localMs / cue.fadeIn.durationMs, cue.fadeIn.curve) : 1
  const remaining = cue.durationMs - localMs
  const fadeOut = cue.fadeOut ? fadeGain(remaining / cue.fadeOut.durationMs, cue.fadeOut.curve) : 1
  return Math.max(0, base * fadeIn * fadeOut)
}

/**
 * Collects the records a score export references. Scores may carry multiple
 * tracks per kind, so every track is walked and shared sources are deduped
 * by id. The export lists unresolved IDs separately in its source report.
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
