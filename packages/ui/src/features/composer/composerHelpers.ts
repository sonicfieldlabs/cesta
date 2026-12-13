import type { MediaSources } from '@cesta/client'
import {
  createStableId,
  type AudioAsset,
  type CodedSilence,
  type Item,
  type ListeningRecord,
  type ListeningScore,
  type ListeningTrackCue,
  type Locale,
  type Project,
  type SoundAutomationParameter,
  type SoundAutomationPoint,
  type SoundTrackCue,
  type StableId,
  type TextTrackCue,
  type UserProfile,
  type Workspace,
  type WorkstationCue,
  type WorkstationNote,
  type WorkstationTrack,
  type WorkstationTrackKind,
} from '@cesta/domain'
import { localizedMessage, translate } from '@cesta/i18n'
import {
  defaultSoundAutomationLanes,
  defaultSoundTrackMixer,
  deriveStableId,
  loadWorkstationState,
  seedWorkstationState,
  type ListeningScoreRuntime,
  type SoundCueRuntime,
  type WorkstationState,
} from '../workstation/store.js'
import { sortAutomationPoints } from './automation.js'
import { isCueActive } from './playback.js'

export const TRACK_KINDS = ['text', 'listening', 'sound'] as const
export const TRACK_COLORS: Record<WorkstationTrackKind, string> = {
  text: '#b86754',
  listening: '#4f8d78',
  sound: '#c39138',
}
export const DEFAULT_SCORE_DURATION_MS = 60_000
export const DEFAULT_TEXT_DURATION_MS = 10_000
export const DEFAULT_LISTENING_DURATION_MS = 12_000
export const DEFAULT_SILENCE_DURATION_MS = 6_000
const FALLBACK_WORKSPACE_ID = 'urn:uuid:019c0000-0000-7000-8000-000000000001' as StableId
const FALLBACK_USER_ID = 'urn:uuid:019c0000-0000-7000-8000-000000000002' as StableId
const FALLBACK_ACTOR_ID = 'urn:uuid:019c0000-0000-7000-8000-000000000003' as StableId

export interface ComposerNoteInput {
  title?: string
  body?: string
  projectId?: StableId
}

export type ArchiveTab = 'sounds' | 'listening' | 'notes'
export type ListeningFilter = 'all' | 'human' | 'agentic'

export interface AudioEntry {
  item: Item
  asset: AudioAsset
}

export interface ListeningEntry {
  item: Item
  record: ListeningRecord
}

export function loadStandaloneState(
  items: Item[],
  projects: Project[],
  locale: Locale,
  createdByUserId?: StableId,
): WorkstationState {
  const sources = fallbackSources(items, projects, locale)
  const storage = getLocalStorage()
  const loaded = storage ? loadWorkstationState(storage, sources) : seedWorkstationState(sources)
  const scores = loaded.scores.length
    ? loaded.scores.map((score) => ensureSemanticTracks(score, locale))
    : [createEmptyScore(items, projects, locale, 1, createdByUserId)]
  return { ...loaded, scores }
}

export function fallbackSources(items: Item[], projects: Project[], locale: Locale) {
  const now = new Date().toISOString()
  const project = projects[0]
  const workspaceId = project?.workspaceId ?? FALLBACK_WORKSPACE_ID
  const createdByUserId = project?.createdByUserId ?? items[0]?.createdByUserId ?? FALLBACK_USER_ID
  const createdAt = project?.createdAt ?? items[0]?.createdAt ?? now
  const updatedAt = project?.updatedAt ?? items[0]?.updatedAt ?? createdAt
  const workspace: Workspace = {
    id: workspaceId,
    name: localizedMessage(locale, 'localCestaWorkstation'),
    defaultLanguage: locale,
    createdAt,
    updatedAt,
  }
  const user: UserProfile = {
    id: createdByUserId,
    workspaceId,
    actorId: FALLBACK_ACTOR_ID,
    displayName: translate(locale, 'localListener'),
    locale,
    status: 'active',
    createdAt,
    updatedAt,
  }
  return { items, users: [user], workspace }
}

export function createEmptyScore(
  items: Item[],
  projects: Project[],
  locale: Locale,
  sequence: number,
  creatorOverride?: StableId,
): ListeningScore {
  const now = new Date().toISOString()
  const scoreId = createStableId()
  const workspaceId = projects[0]?.workspaceId ?? FALLBACK_WORKSPACE_ID
  const createdByUserId =
    creatorOverride ?? projects[0]?.createdByUserId ?? items[0]?.createdByUserId ?? FALLBACK_USER_ID
  const textTrackId = createStableId()
  const listeningTrackId = createStableId()
  const soundTrackId = createStableId()
  return {
    id: scoreId,
    workspaceId,
    title: translate(locale, 'scoreSequence', { sequence }),
    description: translate(locale, 'aListeningSituationComposedWithText'),
    durationMs: DEFAULT_SCORE_DURATION_MS,
    tracks: [
      {
        id: textTrackId,
        scoreId,
        kind: 'text',
        name: trackKindLabel('text', locale),
        order: 0,
        cues: [],
      },
      {
        id: listeningTrackId,
        scoreId,
        kind: 'listening',
        name: trackKindLabel('listening', locale),
        order: 1,
        cues: [],
      },
      {
        id: soundTrackId,
        scoreId,
        kind: 'sound',
        name: trackKindLabel('sound', locale),
        order: 2,
        mixer: defaultSoundTrackMixer(),
        automationLanes: defaultSoundAutomationLanes(soundTrackId, () => createStableId()),
        cues: [],
      },
    ],
    codedSilences: [],
    createdByUserId,
    createdAt: now,
    updatedAt: now,
    revision: 1,
  }
}

export function activeMomentKey(score: ListeningScore, ms: number): string {
  const parts: string[] = []
  for (const track of score.tracks) {
    for (const cue of track.cues) {
      if (isCueActive(cue, ms)) parts.push(cue.id)
    }
  }
  for (const silence of score.codedSilences) {
    if (isCueActive(silence, ms)) parts.push(silence.id)
  }
  return parts.join(',')
}

export function ensureSemanticTracks(score: ListeningScore, locale: Locale): ListeningScore {
  let changed = false
  const tracks = score.tracks.map((track) => {
    const normalized = normalizeComposerTrack(track, score.id, locale)
    if (normalized !== track) changed = true
    return normalized
  })
  for (const kind of TRACK_KINDS) {
    if (tracks.some((track) => track.kind === kind)) continue
    changed = true
    const trackId = deriveStableId(score.id, `composer-${kind}-track`)
    tracks.push(
      kind === 'sound'
        ? {
            id: trackId,
            scoreId: score.id,
            kind,
            name: trackKindLabel(kind, locale),
            order: tracks.length,
            mixer: defaultSoundTrackMixer(),
            automationLanes: defaultSoundAutomationLanes(trackId, (parameter) =>
              deriveStableId(trackId, `${parameter}-automation`),
            ),
            cues: [],
          }
        : {
            id: trackId,
            scoreId: score.id,
            kind,
            name: trackKindLabel(kind, locale),
            order: tracks.length,
            cues: [],
          },
    )
  }
  const orderedTracks = tracks.map((track, order) => {
    if (track.order === order) return track
    changed = true
    return { ...track, order }
  }) as WorkstationTrack[]
  const base = changed ? { ...score, tracks: orderedTracks } : score
  return ensureScoreDuration(base, score.durationMs)
}

export function normalizeComposerTrack(
  track: WorkstationTrack,
  scoreId: StableId,
  locale: Locale,
): WorkstationTrack {
  const name = track.name.trim() || trackKindLabel(track.kind, locale)
  let cuesChanged = false
  const cues = track.cues.map((cue, order) => {
    if (cue.trackId === track.id && cue.order === order) return cue
    cuesChanged = true
    return { ...cue, trackId: track.id, order }
  })
  if (track.kind === 'text') {
    if (!cuesChanged && track.scoreId === scoreId && track.name === name) return track
    return { ...track, scoreId, name, cues: cues as TextTrackCue[] }
  }
  if (track.kind === 'listening') {
    if (!cuesChanged && track.scoreId === scoreId && track.name === name) return track
    return { ...track, scoreId, name, cues: cues as ListeningTrackCue[] }
  }
  let lanesChanged = false
  const automationLanes = track.automationLanes.map((lane, order) => {
    const sorted = sortAutomationPoints(lane.points)
    const pointsSame =
      sorted.length === lane.points.length &&
      sorted.every((point, index) => point === lane.points[index] && point.laneId === lane.id)
    if (pointsSame && lane.trackId === track.id && lane.order === order) return lane
    lanesChanged = true
    return {
      ...lane,
      trackId: track.id,
      order,
      points: sorted.map((point) =>
        point.laneId === lane.id ? point : { ...point, laneId: lane.id },
      ),
    }
  })
  if (!cuesChanged && !lanesChanged && track.scoreId === scoreId && track.name === name) {
    return track
  }
  return {
    ...track,
    scoreId,
    name,
    cues: cues as SoundTrackCue[],
    automationLanes,
  }
}

export function ensureScoreDuration(
  score: ListeningScore,
  requestedDurationMs: number,
): ListeningScore {
  const latestCueEnd = score.tracks.reduce(
    (latest, track) =>
      track.cues.reduce(
        (trackLatest, cue) => Math.max(trackLatest, cue.startMs + cue.durationMs),
        latest,
      ),
    0,
  )
  const latestSilenceEnd = score.codedSilences.reduce(
    (latest, silence) => Math.max(latest, silence.startMs + silence.durationMs),
    0,
  )
  const durationMs = Math.max(1, Math.round(requestedDurationMs), latestCueEnd, latestSilenceEnd)
  if (score.durationMs === durationMs) return score
  return {
    ...score,
    durationMs,
  }
}

export function trackFor<Kind extends WorkstationTrackKind>(
  score: ListeningScore,
  kind: Kind,
): Extract<WorkstationTrack, { kind: Kind }> {
  return score.tracks.find(
    (track): track is Extract<WorkstationTrack, { kind: Kind }> => track.kind === kind,
  )!
}

export function tracksFor<Kind extends WorkstationTrackKind>(
  score: ListeningScore,
  kind: Kind,
): Array<Extract<WorkstationTrack, { kind: Kind }>> {
  return score.tracks.filter(
    (track): track is Extract<WorkstationTrack, { kind: Kind }> => track.kind === kind,
  )
}

export function cuesForTrack(track: WorkstationTrack): WorkstationCue[] {
  return track.cues as WorkstationCue[]
}

export function scoreCues(score: ListeningScore): WorkstationCue[] {
  return score.tracks.reduce<WorkstationCue[]>(
    (cues, track) => [...cues, ...cuesForTrack(track)],
    [],
  )
}

export function createLocalNote(
  input: ComposerNoteInput,
  score: ListeningScore | undefined,
  items: Item[],
  projects: Project[],
  locale: Locale,
  creatorOverride?: StableId,
): WorkstationNote {
  const now = new Date().toISOString()
  return {
    id: createStableId(),
    workspaceId: score?.workspaceId ?? projects[0]?.workspaceId ?? FALLBACK_WORKSPACE_ID,
    projectId: input.projectId,
    title: input.title,
    body: input.body?.trim() || translate(locale, 'listeningNote'),
    language: locale,
    tags: [],
    createdByUserId:
      creatorOverride ??
      score?.createdByUserId ??
      projects[0]?.createdByUserId ??
      items[0]?.createdByUserId ??
      FALLBACK_USER_ID,
    createdAt: now,
    updatedAt: now,
    revision: 1,
  }
}

export function defaultCueRuntime(cueId: StableId): SoundCueRuntime {
  return {
    cueId,
    gainDb: 0,
    muted: false,
    solo: false,
    normalized: false,
    color: TRACK_COLORS.sound,
  }
}

export function runtimeForCue(
  cueId: StableId,
  runtime: ListeningScoreRuntime | undefined,
): SoundCueRuntime {
  return runtime?.soundCues.find((entry) => entry.cueId === cueId) ?? defaultCueRuntime(cueId)
}

export function upsertCueRuntime(
  runtimes: ListeningScoreRuntime[],
  scoreId: StableId,
  cueRuntime: SoundCueRuntime,
): ListeningScoreRuntime[] {
  const scoreRuntime = runtimes.find((runtime) => runtime.scoreId === scoreId)
  if (!scoreRuntime) return [...runtimes, { scoreId, soundCues: [cueRuntime] }]
  const exists = scoreRuntime.soundCues.some((entry) => entry.cueId === cueRuntime.cueId)
  return runtimes.map((runtime) =>
    runtime.scoreId === scoreId
      ? {
          ...runtime,
          soundCues: exists
            ? runtime.soundCues.map((entry) =>
                entry.cueId === cueRuntime.cueId ? cueRuntime : entry,
              )
            : [...runtime.soundCues, cueRuntime],
        }
      : runtime,
  )
}

export function safeSoundFades(cue: SoundTrackCue, durationMs: number) {
  let fadeInMs = Math.min(cue.fadeIn?.durationMs ?? 0, durationMs)
  let fadeOutMs = Math.min(cue.fadeOut?.durationMs ?? 0, durationMs)
  if (fadeInMs + fadeOutMs > durationMs) {
    fadeInMs = Math.min(fadeInMs, Math.floor(durationMs / 2))
    fadeOutMs = Math.min(fadeOutMs, durationMs - fadeInMs)
  }
  return {
    fadeIn:
      fadeInMs > 0
        ? { durationMs: fadeInMs, curve: cue.fadeIn?.curve ?? ('linear' as const) }
        : undefined,
    fadeOut:
      fadeOutMs > 0
        ? { durationMs: fadeOutMs, curve: cue.fadeOut?.curve ?? ('linear' as const) }
        : undefined,
  }
}

export function clampSoundCueSource(
  cue: SoundTrackCue,
  requestedSourceStartMs: number,
  sourceDurationMs: number | undefined,
): SoundTrackCue {
  const sourceStartMs =
    sourceDurationMs === undefined
      ? Math.max(0, requestedSourceStartMs)
      : Math.min(Math.max(0, requestedSourceStartMs), Math.max(0, sourceDurationMs - 1))
  const durationMs =
    sourceDurationMs === undefined
      ? cue.durationMs
      : Math.min(cue.durationMs, Math.max(1, sourceDurationMs - sourceStartMs))
  return {
    ...cue,
    sourceStartMs,
    sourceEndMs: sourceStartMs + durationMs,
    durationMs,
    ...safeSoundFades(cue, durationMs),
  }
}

export function positiveAssetDuration(asset: AudioAsset): number {
  const durationMs = asset.durationMs
  if (durationMs !== undefined && Number.isSafeInteger(durationMs) && durationMs > 0) {
    return durationMs
  }
  return 30_000
}

export function latestListeningRevision(
  item: Item,
  recordId: StableId,
): ListeningRecord | undefined {
  let current = item.listeningRecords.find((record) => record.id === recordId)
  const visited = new Set<StableId>()
  while (current && !visited.has(current.id)) {
    visited.add(current.id)
    const next = item.listeningRecords.find((record) => record.revisesRecordId === current?.id)
    if (!next) return current
    current = next
  }
  return current
}

export function cueLabel(
  cue: WorkstationCue | CodedSilence,
  noteById: Map<StableId, WorkstationNote>,
  listeningById: Map<StableId, ListeningEntry>,
  audioById: Map<StableId, AudioEntry>,
  locale: Locale,
): string {
  if (cue.kind === 'coded_silence') return cue.label
  if (cue.kind === 'text') {
    const note = noteById.get(cue.noteId)
    return (note?.title ?? truncate(note?.body ?? '', 36)) || translate(locale, 'missingNote')
  }
  if (cue.kind === 'listening') {
    const entry = listeningById.get(cue.listeningRecordId)
    return entry?.record.title ?? entry?.item.title ?? translate(locale, 'missingListeningRecord')
  }
  return audioById.get(cue.audioAssetId)?.item.title ?? translate(locale, 'missingSound')
}

export function cueItemId(
  cue: WorkstationCue,
  listeningById: Map<StableId, ListeningEntry>,
  audioById: Map<StableId, AudioEntry>,
): StableId | undefined {
  if (cue.kind === 'listening') return listeningById.get(cue.listeningRecordId)?.item.id
  if (cue.kind === 'sound') return audioById.get(cue.audioAssetId)?.item.id
  return undefined
}

export function trackKindLabel(kind: WorkstationTrackKind, locale: Locale): string {
  if (kind === 'text') return translate(locale, 'text')
  if (kind === 'listening') return translate(locale, 'listening')
  return translate(locale, 'sound')
}

export function archiveTabLabel(tab: ArchiveTab, locale: Locale): string {
  if (tab === 'sounds') return translate(locale, 'sounds')
  if (tab === 'listening') return translate(locale, 'listening')
  return translate(locale, 'notes')
}

export function listeningFilterLabel(filter: ListeningFilter, locale: Locale): string {
  if (filter === 'human') return translate(locale, 'composerHuman')
  if (filter === 'agentic') return translate(locale, 'composerAgentic')
  return translate(locale, 'all')
}

export function automationParameterLabel(
  parameter: SoundAutomationParameter,
  locale: Locale,
): string {
  if (parameter === 'volume') return translate(locale, 'volumeAutomation')
  return translate(locale, 'panAutomation')
}

export function resolveUniqueAutomationTime(
  points: readonly SoundAutomationPoint[],
  pointId: StableId,
  requestedTimeMs: number,
  durationMs: number,
): number {
  const occupied = new Set(
    points.filter((point) => point.id !== pointId).map((point) => point.timeMs),
  )
  const bounded = Math.min(durationMs, Math.max(0, Math.round(requestedTimeMs)))
  if (!occupied.has(bounded)) return bounded
  for (let offset = 1; offset <= occupied.size + 1; offset += 1) {
    const after = bounded + offset
    if (after <= durationMs && !occupied.has(after)) return after
    const before = bounded - offset
    if (before >= 0 && !occupied.has(before)) return before
  }
  return bounded
}

export function showcaseStateLabel(
  state: 'coded-silence' | 'sound-active' | 'natural-silence',
  locale: Locale,
) {
  if (state === 'coded-silence') return translate(locale, 'codedSilence')
  if (state === 'sound-active') return translate(locale, 'soundActive')
  return translate(locale, 'naturalSilence')
}

export function matchesQuery(values: Array<string | undefined>, query: string): boolean {
  if (!query) return true
  return values.filter(Boolean).join(' ').toLocaleLowerCase().includes(query)
}

export function quantizeMs(value: number, snapSeconds: number): number {
  const stepMs = snapSeconds * 1_000
  const quantized = stepMs > 0 ? Math.round(value / stepMs) * stepMs : value
  return Math.max(0, Math.round(quantized))
}

export function resolveLayerMedia(
  item: Item,
  asset: AudioAsset,
  _mediaBaseUrl: string,
  resolveMediaSources?: (item: Item, asset: AudioAsset) => MediaSources,
): MediaSources {
  return resolveMediaSources?.(item, asset) ?? {}
}

export function formatSignedDb(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return `${rounded >= 0 ? '+' : ''}${rounded} dB`
}

export function clampNumber(value: number, min: number, max?: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, max === undefined ? value : Math.min(max, value))
}

export function round(value: number): number {
  return Math.round(value * 10) / 10
}

export function truncate(value: string, length: number): string {
  const compact = value.replace(/\s+/g, ' ').trim()
  return compact.length > length ? `${compact.slice(0, Math.max(0, length - 1))}…` : compact
}

export function getLocalStorage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    return window.localStorage ?? undefined
  } catch {
    return undefined
  }
}
