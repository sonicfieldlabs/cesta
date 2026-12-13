import {
  assertValidListeningScore,
  assertValidWorkstationNote,
  isStableId,
  type AudioAsset,
  type Item,
  type ListeningRecord,
  type ListeningScore,
  type SoundAutomationLane,
  type SoundCueFade,
  type SoundTrack,
  type SoundTrackMixer,
  type SoundTrackCue,
  type StableId,
  type TextTrack,
  type ListeningTrack,
  type UserProfile,
  type Workspace,
  type WorkstationNote,
  type WorkstationTrack,
  isLocale,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'

export const WORKSTATION_NOTES_STORAGE_KEY = 'cesta.ui.workstation.notes.v0.1'
export const LISTENING_SCORES_STORAGE_KEY = 'cesta.ui.workstation.scores.v0.1'
export const LISTENING_SCORE_RUNTIME_STORAGE_KEY = 'cesta.ui.workstation.score-runtime.v0.1'
export const WORKSTATION_STATE_STORAGE_KEY = 'cesta.ui.workstation.state.v0.3'
export const LEGACY_WORKSTATION_STATE_STORAGE_KEY = 'cesta.ui.workstation.state.v0.2'
export const WORKSTATION_STATE_QUARANTINE_KEY = 'cesta.ui.workstation.state.quarantine'

export const LEGACY_NOTES_STORAGE_KEY = 'cesta.ui.notes.v0.1'
export const LEGACY_COMPOSITIONS_STORAGE_KEY = 'cesta.ui.compositions.v0.1'

const TRACK_COLORS = ['#d7654e', '#4f8d78', '#d1a33d', '#607bb2', '#9a6bb0', '#4f98a5']
const DEFAULT_SCORE_TITLE = 'Recorrido de aguas y alturas'
const CODED_SILENCE_DURATION_MS = 6_000

export interface WorkstationSources {
  items: readonly Item[]
  users: readonly UserProfile[]
  workspace: Workspace
}

export interface WorkstationStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * Playback-only state that has no archival meaning in the current domain
 * contract. It remains separate from the portable Listening Score.
 */
export interface SoundCueRuntime {
  cueId: StableId
  gainDb: number
  muted: boolean
  solo: boolean
  normalized: boolean
  normalizationGainDb?: number
  color?: string
}

export interface ListeningScoreRuntime {
  scoreId: StableId
  soundCues: SoundCueRuntime[]
}

export interface WorkstationState {
  notes: WorkstationNote[]
  scores: ListeningScore[]
  scoreRuntime: ListeningScoreRuntime[]
}

/**
 * Counts stored records that could not be honored during a load. A non-empty
 * report means the raw envelope was quarantined for manual recovery instead
 * of being silently discarded.
 */
export interface WorkstationRecoveryReport {
  droppedNotes: number
  droppedScores: number
  droppedRuntime: number
  quarantineKey?: string
}

export function createWorkstationRecoveryReport(): WorkstationRecoveryReport {
  return { droppedNotes: 0, droppedScores: 0, droppedRuntime: 0 }
}

export interface ResolvedListeningRecord {
  item: Item
  record: ListeningRecord
}

export interface ResolvedAudioAsset {
  item: Item
  asset: AudioAsset
}

export function defaultSoundTrackMixer(): SoundTrackMixer {
  return { gainDb: 0, pan: 0, muted: false, solo: false }
}

export function defaultSoundAutomationLanes(
  trackId: StableId,
  idForParameter: (parameter: SoundAutomationLane['parameter']) => StableId,
): SoundAutomationLane[] {
  return (['volume', 'pan'] as const).map((parameter, order) => ({
    id: idForParameter(parameter),
    trackId,
    parameter,
    interpolation: 'linear',
    order,
    points: [],
  }))
}

interface ListeningScorePayload {
  scores: ListeningScore[]
  scoreRuntime: ListeningScoreRuntime[]
}

interface WorkstationStateEnvelope {
  format: 'cesta-workstation-state@0.3'
  notes: WorkstationNote[]
  scores: ListeningScore[]
  scoreRuntime: ListeningScoreRuntime[]
}

interface LegacyNote {
  id?: unknown
  title?: unknown
  body?: unknown
  projectId?: unknown
  createdAt?: unknown
  updatedAt?: unknown
}

interface LegacyComposerLayer {
  id?: unknown
  itemId?: unknown
  assetId?: unknown
  startSeconds?: unknown
  trimStartSeconds?: unknown
  durationSeconds?: unknown
  fadeInSeconds?: unknown
  fadeOutSeconds?: unknown
  gainDb?: unknown
  muted?: unknown
  solo?: unknown
  normalized?: unknown
  normalizationGainDb?: unknown
  color?: unknown
}

interface LegacyComposition {
  id?: unknown
  title?: unknown
  projectId?: unknown
  layers?: unknown
  createdAt?: unknown
  updatedAt?: unknown
}

export function resolveListeningRecord(
  items: readonly Item[],
  listeningRecordId: StableId,
  itemId?: StableId,
): ResolvedListeningRecord | undefined {
  const candidates = itemId ? items.filter((item) => item.id === itemId) : items
  for (const item of candidates) {
    const record = item.listeningRecords.find((candidate) => candidate.id === listeningRecordId)
    if (record) return { item, record }
  }
  return undefined
}

export function resolveAudioAsset(
  items: readonly Item[],
  audioAssetId: StableId,
  itemId?: StableId,
): ResolvedAudioAsset | undefined {
  const candidates = itemId ? items.filter((item) => item.id === itemId) : items
  for (const item of candidates) {
    const asset = item.audioAssets.find((candidate) => candidate.id === audioAssetId)
    if (asset) return { item, asset }
  }
  return undefined
}

export function seedWorkstationNotes(sources: WorkstationSources): WorkstationNote[] {
  const creatorId = resolveCreatorId(sources)
  const now = safeIsoDate(sources.workspace.updatedAt, sources.workspace.createdAt)
  const starter: WorkstationNote = assertValidWorkstationNote({
    id: deriveStableId(sources.workspace.id, 'workstation-field-notes'),
    workspaceId: sources.workspace.id,
    title: translate(sources.workspace.defaultLanguage, 'fieldNotes'),
    body: translate(sources.workspace.defaultLanguage, 'fieldNotesThisNoteCanRemain'),
    language: sources.workspace.defaultLanguage,
    tags: ['field-notes'],
    createdByUserId: creatorId,
    createdAt: now,
    updatedAt: now,
    revision: 1,
  })
  const archiveNotes = sources.items.flatMap((item, index) => {
    const body = item.summary.trim()
    if (!body) return []
    const note: WorkstationNote = {
      id: deriveStableId(item.id, `workstation-note:${index}`),
      workspaceId: sources.workspace.id,
      projectId: item.projectId,
      title: item.title.trim() || undefined,
      body,
      language: item.language,
      tags: uniqueStrings(item.tags),
      createdByUserId: userExists(sources.users, item.createdByUserId)
        ? item.createdByUserId
        : creatorId,
      createdAt: safeIsoDate(item.createdAt, sources.workspace.createdAt),
      updatedAt: safeIsoDate(item.updatedAt, sources.workspace.updatedAt),
      revision: 1,
    }
    return [assertValidWorkstationNote(note)]
  })
  return [starter, ...archiveNotes]
}

export function seedListeningScores(
  sources: WorkstationSources,
  notes: readonly WorkstationNote[] = seedWorkstationNotes(sources),
): ListeningScorePayload {
  const scoreId = deriveStableId(sources.workspace.id, 'starter-listening-score')
  const creatorId = resolveCreatorId(sources)
  const tracks: WorkstationTrack[] = []
  const scoreRuntime: ListeningScoreRuntime[] = []
  const sourceProjectIds = new Set<StableId>()

  const textNotes = notes.slice(0, 3)
  if (textNotes.length > 0) {
    const trackId = deriveStableId(scoreId, 'text-track')
    const track: TextTrack = {
      id: trackId,
      scoreId,
      kind: 'text',
      name: translate(sources.workspace.defaultLanguage, 'text'),
      order: tracks.length,
      cues: textNotes.map((note, index) => {
        if (note.projectId) sourceProjectIds.add(note.projectId)
        return {
          id: deriveStableId(trackId, `text-cue:${note.id}:${index}`),
          trackId,
          kind: 'text',
          order: index,
          startMs: [0, 18_000, 36_000][index] ?? index * 18_000,
          durationMs: 10_000,
          sourceRevision: note.revision,
          noteId: note.id,
        }
      }),
    }
    tracks.push(track)
  }

  const listeningSources = sources.items
    .flatMap((item) => item.listeningRecords.map((record) => ({ item, record })))
    .slice(0, 3)
  if (listeningSources.length > 0) {
    const trackId = deriveStableId(scoreId, 'listening-track')
    const track: ListeningTrack = {
      id: trackId,
      scoreId,
      kind: 'listening',
      name: translate(sources.workspace.defaultLanguage, 'listening'),
      order: tracks.length,
      cues: listeningSources.map(({ item, record }, index) => {
        sourceProjectIds.add(item.projectId)
        return {
          id: deriveStableId(trackId, `listening-cue:${record.id}:${index}`),
          trackId,
          kind: 'listening',
          order: index,
          startMs: [6_000, 24_000, 42_000][index] ?? 6_000 + index * 18_000,
          durationMs: 12_000,
          sourceRevision: record.revision,
          listeningRecordId: record.id,
        }
      }),
    }
    tracks.push(track)
  }

  const soundSources = sources.items
    .flatMap((item) => item.audioAssets.map((asset) => ({ item, asset })))
    .slice(0, 4)
  if (soundSources.length > 0) {
    const trackId = deriveStableId(scoreId, 'sound-track')
    const runtimes: SoundCueRuntime[] = []
    const track: SoundTrack = {
      id: trackId,
      scoreId,
      kind: 'sound',
      name: translate(sources.workspace.defaultLanguage, 'sound'),
      order: tracks.length,
      mixer: defaultSoundTrackMixer(),
      automationLanes: defaultSoundAutomationLanes(trackId, (parameter) =>
        deriveStableId(trackId, `${parameter}-automation`),
      ),
      cues: soundSources.map(({ item, asset }, index) => {
        sourceProjectIds.add(item.projectId)
        const cueId = deriveStableId(trackId, `sound-cue:${asset.id}:${index}`)
        const durationMs = positiveAssetDuration(asset)
        runtimes.push({
          cueId,
          gainDb: 0,
          muted: false,
          solo: false,
          normalized: false,
          color: TRACK_COLORS[index % TRACK_COLORS.length],
        })
        return {
          id: cueId,
          trackId,
          kind: 'sound',
          order: index,
          startMs: [0, 12_000, 28_000, 42_000][index] ?? index * 14_000,
          durationMs,
          sourceSha256: asset.sha256,
          audioAssetId: asset.id,
          sourceStartMs: 0,
          sourceEndMs: durationMs,
          ...safeFades(durationMs, 2_000, 3_000),
        }
      }),
    }
    tracks.push(track)
    scoreRuntime.push({ scoreId, soundCues: runtimes })
  }

  const contentEndMs = tracks.reduce(
    (latest, track) =>
      track.cues.reduce(
        (trackLatest, cue) => Math.max(trackLatest, cue.startMs + cue.durationMs),
        latest,
      ),
    0,
  )
  const silence = placeCodedSilence(scoreId, contentEndMs, sources.workspace.defaultLanguage)
  const createdAt = safeIsoDate(sources.workspace.createdAt, '2026-08-01T00:00:00.000Z')
  const updatedAt = latestIsoDate(
    sources.items.map((item) => item.updatedAt),
    safeIsoDate(sources.workspace.updatedAt, createdAt),
  )
  const score: ListeningScore = {
    id: scoreId,
    workspaceId: sources.workspace.id,
    ...(sourceProjectIds.size === 1 ? { projectId: [...sourceProjectIds][0]! } : {}),
    title: DEFAULT_SCORE_TITLE,
    description: translate(sources.workspace.defaultLanguage, 'aStarterScoreForTextListening'),
    durationMs: silence.scoreDurationMs,
    tracks,
    codedSilences: [silence.codedSilence],
    createdByUserId: creatorId,
    createdAt,
    updatedAt,
    revision: 1,
  }

  return { scores: [assertValidListeningScore(score)], scoreRuntime }
}

export function seedWorkstationState(sources: WorkstationSources): WorkstationState {
  const notes = seedWorkstationNotes(sources)
  const { scores, scoreRuntime } = seedListeningScores(sources, notes)
  return { notes, scores, scoreRuntime }
}

function parseWorkstationNotesEntries(
  entries: unknown[],
  report?: WorkstationRecoveryReport,
): WorkstationNote[] | undefined {
  const notes: WorkstationNote[] = []
  const ids = new Set<StableId>()
  for (const entry of entries) {
    // One invalid stored record must not discard every other note.
    if (!isWorkstationNote(entry) || ids.has(entry.id)) {
      if (report) report.droppedNotes += 1
      continue
    }
    ids.add(entry.id)
    notes.push(entry)
  }
  if (entries.length > 0 && notes.length === 0) return undefined
  return notes
}

export function parseWorkstationNotes(
  value: string | null,
  report?: WorkstationRecoveryReport,
): WorkstationNote[] | undefined {
  const entries = parseArray(value)
  if (!entries) return undefined
  return parseWorkstationNotesEntries(entries, report)
}

export function serializeWorkstationNotes(notes: readonly WorkstationNote[]): string {
  assertUniqueIds(notes, 'Workstation Note')
  return JSON.stringify(notes.map((note) => assertValidWorkstationNote(note)))
}

function parseListeningScoresEntries(
  entries: unknown[],
  report?: WorkstationRecoveryReport,
): ListeningScore[] | undefined {
  const scores: ListeningScore[] = []
  const ids = new Set<StableId>()
  for (const storedEntry of entries) {
    const entry = normalizeStoredListeningScore(storedEntry)
    // One invalid stored record must not discard every other score.
    if (!isListeningScore(entry) || ids.has(entry.id)) {
      if (report) report.droppedScores += 1
      continue
    }
    ids.add(entry.id)
    scores.push(entry)
  }
  if (entries.length > 0 && scores.length === 0) return undefined
  return scores
}

export function parseListeningScores(
  value: string | null,
  report?: WorkstationRecoveryReport,
): ListeningScore[] | undefined {
  const entries = parseArray(value)
  if (!entries) return undefined
  return parseListeningScoresEntries(entries, report)
}

export function serializeListeningScores(scores: readonly ListeningScore[]): string {
  assertUniqueIds(scores, 'Listening Score')
  return JSON.stringify(scores.map((score) => assertValidListeningScore(score)))
}

function parseListeningScoreRuntimeEntries(
  entries: unknown[],
  report?: WorkstationRecoveryReport,
): ListeningScoreRuntime[] {
  // Runtime is playback-only state; salvage whatever is readable.
  const runtime = entries.filter(isListeningScoreRuntime)
  if (report) report.droppedRuntime += entries.length - runtime.length
  return runtime
}

export function parseListeningScoreRuntime(
  value: string | null,
  report?: WorkstationRecoveryReport,
): ListeningScoreRuntime[] | undefined {
  const entries = parseArray(value)
  if (!entries) return undefined
  return parseListeningScoreRuntimeEntries(entries, report)
}

export function serializeListeningScoreRuntime(
  scoreRuntime: readonly ListeningScoreRuntime[],
): string {
  if (!scoreRuntime.every(isListeningScoreRuntime)) {
    throw new TypeError('Listening Score runtime contains invalid playback state.')
  }
  return JSON.stringify(scoreRuntime)
}

export function migrateLegacyNotes(
  value: string | null,
  sources: WorkstationSources,
): WorkstationNote[] | undefined {
  const entries = parseArray(value)
  if (!entries) return undefined
  const creatorId = resolveCreatorId(sources)
  const notes: WorkstationNote[] = []
  const ids = new Set<StableId>()

  for (const [index, entry] of entries.entries()) {
    if (!isRecord(entry)) continue
    const legacy = entry as LegacyNote
    if (typeof legacy.body !== 'string' || !legacy.body.trim()) continue
    const legacyId = typeof legacy.id === 'string' ? legacy.id : `note-${index}`
    let id = isStableId(legacy.id)
      ? legacy.id
      : deriveStableId(sources.workspace.id, `legacy-note:${legacyId}:${index}`)
    if (ids.has(id))
      id = deriveStableId(sources.workspace.id, `legacy-note-duplicate:${legacyId}:${index}`)
    ids.add(id)
    const createdAt = safeIsoDate(legacy.createdAt, sources.workspace.createdAt)
    const note: WorkstationNote = {
      id,
      workspaceId: sources.workspace.id,
      ...(isStableId(legacy.projectId) ? { projectId: legacy.projectId } : {}),
      ...(typeof legacy.title === 'string' && legacy.title.trim()
        ? { title: legacy.title.trim() }
        : {}),
      body: legacy.body,
      language: sources.workspace.defaultLanguage,
      tags: [],
      createdByUserId: creatorId,
      createdAt,
      updatedAt: safeIsoDate(legacy.updatedAt, createdAt),
      revision: 1,
    }
    notes.push(assertValidWorkstationNote(note))
  }

  return entries.length > 0 && notes.length === 0 ? undefined : notes
}

export function migrateLegacyCompositions(
  value: string | null,
  sources: WorkstationSources,
): ListeningScorePayload | undefined {
  const entries = parseArray(value)
  if (!entries) return undefined
  const scores: ListeningScore[] = []
  const scoreRuntime: ListeningScoreRuntime[] = []
  const scoreIds = new Set<StableId>()
  const creatorId = resolveCreatorId(sources)

  for (const [compositionIndex, entry] of entries.entries()) {
    if (!isRecord(entry)) continue
    const legacy = entry as LegacyComposition
    const legacyId = typeof legacy.id === 'string' ? legacy.id : `composition-${compositionIndex}`
    let scoreId = isStableId(legacy.id)
      ? legacy.id
      : deriveStableId(sources.workspace.id, `legacy-composition:${legacyId}:${compositionIndex}`)
    if (scoreIds.has(scoreId)) {
      scoreId = deriveStableId(
        sources.workspace.id,
        `legacy-composition-duplicate:${legacyId}:${compositionIndex}`,
      )
    }
    scoreIds.add(scoreId)

    const layerEntries = Array.isArray(legacy.layers) ? legacy.layers : []
    const trackId = deriveStableId(scoreId, 'legacy-sound-track')
    const soundCues: SoundTrackCue[] = []
    const runtimeCues: SoundCueRuntime[] = []

    for (const [layerIndex, layerEntry] of layerEntries.entries()) {
      if (!isRecord(layerEntry)) continue
      const layer = layerEntry as LegacyComposerLayer
      if (!isStableId(layer.assetId)) continue
      const itemId = isStableId(layer.itemId) ? layer.itemId : undefined
      if (!resolveAudioAsset(sources.items, layer.assetId, itemId)) continue

      const startMs = secondsToMilliseconds(layer.startSeconds, true)
      const sourceStartMs = secondsToMilliseconds(layer.trimStartSeconds, true)
      const durationMs = secondsToMilliseconds(layer.durationSeconds, false)
      if (startMs === undefined || sourceStartMs === undefined || durationMs === undefined) continue
      const sourceEndMs = sourceStartMs + durationMs
      if (!Number.isSafeInteger(sourceEndMs)) continue

      const cueId = deriveStableId(
        trackId,
        `legacy-sound-cue:${String(layer.id ?? layerIndex)}:${layerIndex}`,
      )
      const fadeInMs = secondsToMilliseconds(layer.fadeInSeconds, true) ?? 0
      const fadeOutMs = secondsToMilliseconds(layer.fadeOutSeconds, true) ?? 0
      const cue: SoundTrackCue = {
        id: cueId,
        trackId,
        kind: 'sound',
        order: soundCues.length,
        startMs,
        durationMs,
        audioAssetId: layer.assetId,
        sourceStartMs,
        sourceEndMs,
        ...safeFades(durationMs, fadeInMs, fadeOutMs),
      }
      soundCues.push(cue)
      runtimeCues.push({
        cueId,
        gainDb: finiteNumber(layer.gainDb) ?? 0,
        muted: layer.muted === true,
        solo: layer.solo === true,
        normalized: layer.normalized === true,
        ...(finiteNumber(layer.normalizationGainDb) !== undefined
          ? { normalizationGainDb: finiteNumber(layer.normalizationGainDb) }
          : {}),
        ...(typeof layer.color === 'string' && layer.color.trim() ? { color: layer.color } : {}),
      })
    }

    const tracks: WorkstationTrack[] = soundCues.length
      ? [
          {
            id: trackId,
            scoreId,
            kind: 'sound',
            name: translate(sources.workspace.defaultLanguage, 'sound'),
            order: 0,
            mixer: defaultSoundTrackMixer(),
            automationLanes: defaultSoundAutomationLanes(trackId, (parameter) =>
              deriveStableId(trackId, `${parameter}-automation`),
            ),
            cues: soundCues,
          },
        ]
      : []
    const contentEndMs = soundCues.reduce(
      (latest, cue) => Math.max(latest, cue.startMs + cue.durationMs),
      0,
    )
    const silence = placeCodedSilence(scoreId, contentEndMs, sources.workspace.defaultLanguage)
    const createdAt = safeIsoDate(legacy.createdAt, sources.workspace.createdAt)
    const score: ListeningScore = {
      id: scoreId,
      workspaceId: sources.workspace.id,
      ...(isStableId(legacy.projectId) ? { projectId: legacy.projectId } : {}),
      title:
        typeof legacy.title === 'string' && legacy.title.trim()
          ? legacy.title.trim()
          : translate(sources.workspace.defaultLanguage, 'untitledComposition'),
      durationMs: silence.scoreDurationMs,
      tracks,
      codedSilences: [silence.codedSilence],
      createdByUserId: creatorId,
      createdAt,
      updatedAt: safeIsoDate(legacy.updatedAt, createdAt),
      revision: 1,
    }
    scores.push(assertValidListeningScore(score))
    if (runtimeCues.length > 0) scoreRuntime.push({ scoreId, soundCues: runtimeCues })
  }

  return entries.length > 0 && scores.length === 0 ? undefined : { scores, scoreRuntime }
}

export function loadWorkstationNotes(
  storage: WorkstationStorage,
  sources: WorkstationSources,
): WorkstationNote[] {
  return (
    parseWorkstationNotes(safeGet(storage, WORKSTATION_NOTES_STORAGE_KEY)) ??
    migrateLegacyNotes(safeGet(storage, LEGACY_NOTES_STORAGE_KEY), sources) ??
    seedWorkstationNotes(sources)
  )
}

export function saveWorkstationNotes(
  storage: WorkstationStorage,
  notes: readonly WorkstationNote[],
): void {
  storage.setItem(WORKSTATION_NOTES_STORAGE_KEY, serializeWorkstationNotes(notes))
}

export function saveListeningScores(
  storage: WorkstationStorage,
  scores: readonly ListeningScore[],
  scoreRuntime: readonly ListeningScoreRuntime[] = [],
): void {
  storage.setItem(LISTENING_SCORES_STORAGE_KEY, serializeListeningScores(scores))
  storage.setItem(LISTENING_SCORE_RUNTIME_STORAGE_KEY, serializeListeningScoreRuntime(scoreRuntime))
}

export function loadWorkstationState(
  storage: WorkstationStorage,
  sources: WorkstationSources,
  report?: WorkstationRecoveryReport,
): WorkstationState {
  const activeReport = report ?? createWorkstationRecoveryReport()
  const storedState =
    readStoredWorkstationState(storage, WORKSTATION_STATE_STORAGE_KEY, activeReport) ??
    readStoredWorkstationState(storage, LEGACY_WORKSTATION_STATE_STORAGE_KEY, activeReport)
  if (storedState) return storedState
  const notes = loadWorkstationNotes(storage, sources)
  const { scores, scoreRuntime } = loadListeningScorePayload(storage, sources, notes)
  return { notes, scores, scoreRuntime }
}

function readStoredWorkstationState(
  storage: WorkstationStorage,
  key: string,
  report: WorkstationRecoveryReport,
): WorkstationState | undefined {
  const raw = safeGet(storage, key)
  if (raw === null) return undefined
  const droppedBefore = report.droppedNotes + report.droppedScores + report.droppedRuntime
  const state = parseWorkstationState(raw, report)
  const droppedAfter = report.droppedNotes + report.droppedScores + report.droppedRuntime
  if (!state || droppedAfter > droppedBefore) {
    // Keep the envelope we could not fully honor: the next save overwrites
    // the live key and would otherwise destroy the only copy of that data.
    if (safeSet(storage, WORKSTATION_STATE_QUARANTINE_KEY, raw)) {
      report.quarantineKey = WORKSTATION_STATE_QUARANTINE_KEY
    }
  }
  return state
}

export function saveWorkstationState(storage: WorkstationStorage, state: WorkstationState): void {
  storage.setItem(WORKSTATION_STATE_STORAGE_KEY, serializeWorkstationState(state))
}

export function parseWorkstationState(
  value: string | null,
  report?: WorkstationRecoveryReport,
): WorkstationState | undefined {
  if (value === null) return undefined
  try {
    const parsed = JSON.parse(value) as unknown
    if (
      !isRecord(parsed) ||
      (parsed.format !== 'cesta-workstation-state@0.3' &&
        parsed.format !== 'cesta-workstation-state@0.2')
    ) {
      return undefined
    }
    if (
      !Array.isArray(parsed.notes) ||
      !Array.isArray(parsed.scores) ||
      !Array.isArray(parsed.scoreRuntime)
    ) {
      return undefined
    }
    const notes = parseWorkstationNotesEntries(parsed.notes, report)
    const scores = parseListeningScoresEntries(parsed.scores, report)
    const scoreRuntime = parseListeningScoreRuntimeEntries(parsed.scoreRuntime, report)
    if (!notes || !scores) return undefined
    return { notes, scores, scoreRuntime }
  } catch {
    return undefined
  }
}

export function serializeWorkstationState(state: WorkstationState): string {
  // Refuse invalid writes without replacing the previous durable envelope.
  // Recovery filtering belongs to reading damaged data, never ordinary saving.
  if (
    !state.notes.every(isWorkstationNote) ||
    !state.scores.every(isListeningScore) ||
    !state.scoreRuntime.every(isListeningScoreRuntime)
  ) {
    throw new Error('The workstation contains invalid records; the previous save was preserved.')
  }
  if (
    uniqueById(state.notes).length !== state.notes.length ||
    uniqueById(state.scores).length !== state.scores.length
  ) {
    throw new Error('The workstation contains duplicate record IDs.')
  }
  const envelope: WorkstationStateEnvelope = {
    format: 'cesta-workstation-state@0.3',
    notes: state.notes,
    scores: state.scores,
    scoreRuntime: state.scoreRuntime,
  }
  return JSON.stringify(envelope)
}

function loadListeningScorePayload(
  storage: WorkstationStorage,
  sources: WorkstationSources,
  notes: readonly WorkstationNote[],
): ListeningScorePayload {
  const storedScores = parseListeningScores(safeGet(storage, LISTENING_SCORES_STORAGE_KEY))
  if (storedScores) {
    return {
      scores: storedScores,
      scoreRuntime:
        parseListeningScoreRuntime(safeGet(storage, LISTENING_SCORE_RUNTIME_STORAGE_KEY)) ?? [],
    }
  }
  return (
    migrateLegacyCompositions(safeGet(storage, LEGACY_COMPOSITIONS_STORAGE_KEY), sources) ??
    seedListeningScores(sources, notes)
  )
}

function isWorkstationNote(value: unknown): value is WorkstationNote {
  if (!isRecord(value)) return false
  if (!isStableId(value.id) || !isStableId(value.workspaceId)) return false
  if (value.projectId !== undefined && !isStableId(value.projectId)) return false
  if (value.title !== undefined && typeof value.title !== 'string') return false
  if (typeof value.body !== 'string') return false
  if (!isLocale(value.language)) return false
  if (!isStringArray(value.tags) || !isStableId(value.createdByUserId)) return false
  if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') return false
  if (!Number.isSafeInteger(value.revision)) return false
  try {
    assertValidWorkstationNote(value as unknown as WorkstationNote)
    return true
  } catch {
    return false
  }
}

function normalizeStoredListeningScore(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.tracks)) return value
  return {
    ...value,
    tracks: value.tracks.map((track) => {
      if (!isRecord(track) || track.kind !== 'sound' || !isStableId(track.id)) return track
      const trackId = track.id as StableId
      return {
        ...track,
        ...(track.mixer === undefined ? { mixer: defaultSoundTrackMixer() } : {}),
        ...(track.automationLanes === undefined
          ? {
              automationLanes: defaultSoundAutomationLanes(trackId, (parameter) =>
                deriveStableId(trackId, `${parameter}-automation`),
              ),
            }
          : {}),
      }
    }),
  }
}

function isListeningScore(value: unknown): value is ListeningScore {
  if (!isRecord(value)) return false
  if (!isStableId(value.id) || !isStableId(value.workspaceId)) return false
  if (value.projectId !== undefined && !isStableId(value.projectId)) return false
  if (typeof value.title !== 'string' || !Number.isSafeInteger(value.durationMs)) return false
  if (!Array.isArray(value.tracks) || !Array.isArray(value.codedSilences)) return false
  if (!isStableId(value.createdByUserId)) return false
  if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') return false
  if (!Number.isSafeInteger(value.revision)) return false
  if (!value.tracks.every(isWorkstationTrack)) return false
  if (!value.codedSilences.every(isCodedSilence)) return false
  try {
    assertValidListeningScore(value as unknown as ListeningScore)
    return true
  } catch {
    return false
  }
}

function isWorkstationTrack(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (!isStableId(value.id) || !isStableId(value.scoreId)) return false
  if (value.kind !== 'text' && value.kind !== 'listening' && value.kind !== 'sound') return false
  if (typeof value.name !== 'string' || !Number.isSafeInteger(value.order)) return false
  if (!Array.isArray(value.cues)) return false
  if (value.kind === 'sound') {
    const trackId = value.id as StableId
    if (!isSoundTrackMixer(value.mixer)) return false
    if (!Array.isArray(value.automationLanes)) return false
    if (!value.automationLanes.every((lane) => isSoundAutomationLane(lane, trackId))) return false
  }
  return value.cues.every((cue) => isWorkstationCue(cue, value.kind as WorkstationTrack['kind']))
}

function isSoundTrackMixer(value: unknown): value is SoundTrackMixer {
  return (
    isRecord(value) &&
    finiteNumber(value.gainDb) !== undefined &&
    finiteNumber(value.pan) !== undefined &&
    typeof value.muted === 'boolean' &&
    typeof value.solo === 'boolean'
  )
}

function isSoundAutomationLane(value: unknown, trackId: StableId): value is SoundAutomationLane {
  if (!isRecord(value) || !isStableId(value.id)) return false
  const laneId = value.id as StableId
  return (
    value.trackId === trackId &&
    (value.parameter === 'volume' || value.parameter === 'pan') &&
    value.interpolation === 'linear' &&
    Number.isSafeInteger(value.order) &&
    Array.isArray(value.points) &&
    value.points.every((point) => isSoundAutomationPoint(point, laneId))
  )
}

function isSoundAutomationPoint(value: unknown, laneId: StableId): boolean {
  return (
    isRecord(value) &&
    isStableId(value.id) &&
    value.laneId === laneId &&
    Number.isSafeInteger(value.order) &&
    Number.isSafeInteger(value.timeMs) &&
    finiteNumber(value.value) !== undefined
  )
}

function isWorkstationCue(value: unknown, trackKind: WorkstationTrack['kind']): boolean {
  if (!isRecord(value)) return false
  if (!isStableId(value.id) || !isStableId(value.trackId)) return false
  if (value.kind !== trackKind) return false
  if (!Number.isSafeInteger(value.order)) return false
  if (!Number.isSafeInteger(value.startMs) || !Number.isSafeInteger(value.durationMs)) return false
  if (value.kind === 'text') return isStableId(value.noteId)
  if (value.kind === 'listening') return isStableId(value.listeningRecordId)
  if (value.kind !== 'sound' || !isStableId(value.audioAssetId)) return false
  if (!Number.isSafeInteger(value.sourceStartMs) || !Number.isSafeInteger(value.sourceEndMs)) {
    return false
  }
  if (value.fadeIn !== undefined && !isSoundCueFade(value.fadeIn)) return false
  if (value.fadeOut !== undefined && !isSoundCueFade(value.fadeOut)) return false
  return true
}

function isSoundCueFade(value: unknown): value is SoundCueFade {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.durationMs) &&
    (value.curve === 'linear' || value.curve === 'qsin' || value.curve === 'exp')
  )
}

function isCodedSilence(value: unknown): boolean {
  return (
    isRecord(value) &&
    isStableId(value.id) &&
    isStableId(value.scoreId) &&
    value.kind === 'coded_silence' &&
    typeof value.label === 'string' &&
    (value.description === undefined || typeof value.description === 'string') &&
    Number.isSafeInteger(value.order) &&
    Number.isSafeInteger(value.startMs) &&
    Number.isSafeInteger(value.durationMs)
  )
}

function isListeningScoreRuntime(value: unknown): value is ListeningScoreRuntime {
  return (
    isRecord(value) &&
    isStableId(value.scoreId) &&
    Array.isArray(value.soundCues) &&
    value.soundCues.every(isSoundCueRuntime)
  )
}

function isSoundCueRuntime(value: unknown): value is SoundCueRuntime {
  return (
    isRecord(value) &&
    isStableId(value.cueId) &&
    finiteNumber(value.gainDb) !== undefined &&
    typeof value.muted === 'boolean' &&
    typeof value.solo === 'boolean' &&
    typeof value.normalized === 'boolean' &&
    (value.normalizationGainDb === undefined ||
      finiteNumber(value.normalizationGainDb) !== undefined) &&
    (value.color === undefined || typeof value.color === 'string')
  )
}

function placeCodedSilence(
  scoreId: StableId,
  contentEndMs: number,
  locale: Workspace['defaultLanguage'],
): { codedSilence: ListeningScore['codedSilences'][number]; scoreDurationMs: number } {
  const roundedDurationMs = Math.max(60_000, Math.ceil(contentEndMs / 10_000) * 10_000)
  const fitsAfterContent = roundedDurationMs - contentEndMs >= CODED_SILENCE_DURATION_MS
  const startMs = fitsAfterContent ? contentEndMs : roundedDurationMs
  const scoreDurationMs = fitsAfterContent
    ? roundedDurationMs
    : roundedDurationMs + CODED_SILENCE_DURATION_MS
  return {
    codedSilence: {
      id: deriveStableId(scoreId, 'coded-silence'),
      scoreId,
      kind: 'coded_silence',
      label: translate(locale, 'codedSilence'),
      description: translate(locale, 'aComposedIntervalForAttendingTo'),
      order: 0,
      startMs,
      durationMs: CODED_SILENCE_DURATION_MS,
    },
    scoreDurationMs,
  }
}

function safeFades(
  durationMs: number,
  requestedFadeInMs: number,
  requestedFadeOutMs: number,
): { fadeIn?: SoundCueFade; fadeOut?: SoundCueFade } {
  const fadeInMs = Math.min(Math.max(0, requestedFadeInMs), Math.floor(durationMs / 2))
  const fadeOutMs = Math.min(Math.max(0, requestedFadeOutMs), Math.max(0, durationMs - fadeInMs))
  return {
    ...(fadeInMs > 0 ? { fadeIn: { durationMs: fadeInMs, curve: 'linear' as const } } : {}),
    ...(fadeOutMs > 0 ? { fadeOut: { durationMs: fadeOutMs, curve: 'linear' as const } } : {}),
  }
}

function positiveAssetDuration(asset: AudioAsset): number {
  const durationMs = asset.durationMs
  if (durationMs !== undefined && Number.isSafeInteger(durationMs) && durationMs > 0) {
    return Math.min(42_000, durationMs)
  }
  return 30_000
}

function resolveCreatorId(sources: WorkstationSources): StableId {
  return (
    sources.users.find((user) => user.workspaceId === sources.workspace.id)?.id ??
    sources.items[0]?.createdByUserId ??
    deriveStableId(sources.workspace.id, 'workstation-local-creator')
  )
}

function userExists(users: readonly UserProfile[], userId: StableId): boolean {
  return users.some((user) => user.id === userId)
}

function parseArray(value: string | null): unknown[] | undefined {
  if (value === null) return undefined
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function safeGet(storage: WorkstationStorage, key: string): string | null {
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

function safeSet(storage: WorkstationStorage, key: string, value: string): boolean {
  try {
    storage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

function uniqueById<T extends { id: StableId }>(values: readonly T[]): T[] {
  const ids = new Set<StableId>()
  const unique: T[] = []
  for (const value of values) {
    if (ids.has(value.id)) continue
    ids.add(value.id)
    unique.push(value)
  }
  return unique
}

function secondsToMilliseconds(value: unknown, allowZero: boolean): number | undefined {
  const seconds = finiteNumber(value)
  if (seconds === undefined || seconds < 0 || (!allowZero && seconds === 0)) return undefined
  const milliseconds = Math.round(seconds * 1_000)
  if (!Number.isSafeInteger(milliseconds) || (!allowZero && milliseconds <= 0)) return undefined
  return milliseconds
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function safeIsoDate(value: unknown, fallback: string): string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : fallback
}

function latestIsoDate(values: readonly string[], fallback: string): string {
  return values.reduce(
    (latest, value) => (safeIsoDate(value, '').localeCompare(latest) > 0 ? value : latest),
    fallback,
  )
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
}

function assertUniqueIds(values: readonly { id: StableId }[], label: string): void {
  const ids = new Set<StableId>()
  for (const value of values) {
    if (ids.has(value.id)) throw new TypeError(`${label} ID ${value.id} is repeated.`)
    ids.add(value.id)
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function deriveStableId(sourceId: StableId, namespace: string): StableId {
  const compactSource = sourceId.slice('urn:uuid:'.length).replaceAll('-', '').toLocaleLowerCase()
  const timestamp = /^[0-9a-f]{32}$/.test(compactSource)
    ? compactSource.slice(0, 12)
    : '019800000000'
  const entropy = hashHex(`${sourceId}:${namespace}`, 18)
  const variant = (8 + (Number.parseInt(entropy[3]!, 16) & 3)).toString(16)
  return `urn:uuid:${timestamp.slice(0, 8)}-${timestamp.slice(8)}-7${entropy.slice(0, 3)}-${variant}${entropy.slice(3, 6)}-${entropy.slice(6)}`
}

function hashHex(value: string, length: number): string {
  let state = 0x811c9dc5
  for (const character of value) {
    state ^= character.codePointAt(0) ?? 0
    state = Math.imul(state, 0x01000193)
  }
  let result = ''
  while (result.length < length) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    result += (state >>> 0).toString(16).padStart(8, '0')
  }
  return result.slice(0, length)
}
