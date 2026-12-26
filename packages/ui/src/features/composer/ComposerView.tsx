import {
  AudioLines,
  Download,
  FileArchive,
  FileText,
  Headphones,
  Layers3,
  Magnet,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  Volume2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { downloadBytes } from '../../cestaAppHelpers.js'
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton.js'
import { sourceReport } from './scoreReferences.js'
import { isBrowserMediaUri, readBrowserMediaBlob } from '@cesta/client'
import {
  followPlayhead,
  mixScore,
  playMix,
  ScoreCapacityError,
  ScoreSourceError,
} from './scoreClock.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MediaSources } from '@cesta/client'
import {
  createStableId,
  listeningRecordAuthorship,
  SOUND_AUTOMATION_LIMITS,
  soundAutomationValueAt,
  type AudioAsset,
  type CodedSilence,
  type Item,
  type ListeningScore,
  type Locale,
  type Project,
  type SoundAutomationLane,
  type SoundAutomationParameter,
  type SoundAutomationPoint,
  type SoundTrack,
  type StableId,
  type WorkstationCue,
  type WorkstationNote,
  type WorkstationTrack,
  type WorkstationTrackKind,
} from '@cesta/domain'
import { getLocalizedText, translate } from '@cesta/i18n'
import { serializeAttributionProfiles, type PortableAttributionProfile } from '@cesta/export'
import {
  defaultSoundAutomationLanes,
  defaultSoundTrackMixer,
  saveListeningScores,
  saveWorkstationState,
  saveWorkstationNotes,
  type ListeningScoreRuntime,
  type SoundCueRuntime,
  type WorkstationState,
} from '../workstation/store.js'
import {
  automationLane,
  automationValueLabel,
  automationValueToVerticalPercent,
  sortAutomationPoints,
} from './automation.js'
import {
  collectScoreReferences,
  isCueActive,
  listeningReferenceEntries,
  soundCueIsAudible,
  trackIsAudible,
} from './playback.js'
import { claimAudioFocus, type AudioFocusClaim } from '../../playback/audioFocus.js'
import { useStableCallback } from '../../components/useStableCallback.js'
import { currentListeningRecords, formatDuration, slugify } from '../../utils.js'
import {
  activeMomentKey,
  archiveTabLabel,
  automationParameterLabel,
  clampNumber,
  clampSoundCueSource,
  createEmptyScore,
  createLocalNote,
  cueLabel,
  DEFAULT_LISTENING_DURATION_MS,
  DEFAULT_SCORE_DURATION_MS,
  DEFAULT_SILENCE_DURATION_MS,
  DEFAULT_TEXT_DURATION_MS,
  defaultCueRuntime,
  ensureScoreDuration,
  ensureSemanticTracks,
  getLocalStorage,
  latestListeningRevision,
  listeningFilterLabel,
  loadStandaloneState,
  matchesQuery,
  positiveAssetDuration,
  quantizeMs,
  resolveUniqueAutomationTime,
  runtimeForCue,
  safeSoundFades,
  scoreCues,
  TRACK_COLORS,
  trackFor,
  tracksFor,
  truncate,
  upsertCueRuntime,
  type ArchiveTab,
  type AudioEntry,
  type ComposerNoteInput,
  type ListeningEntry,
  type ListeningFilter,
} from './composerHelpers.js'
import {
  ArchiveEntryButton,
  AutomationLaneEditor,
  DawTimeBands,
  DawTimelineTicks,
  NumberField,
  ScoreTitleInput,
  SemanticCueClip,
  SemanticTrackHeader,
} from './ComposerSubcomponents.js'
import { ComposerShowcase } from './ComposerShowcase.js'

export type { ComposerNoteInput }

export interface ComposerViewProps {
  onPackage?: (score: ListeningScore, runtime?: ListeningScoreRuntime) => Promise<Uint8Array>
  items: Item[]
  projects: Project[]
  locale: Locale
  mediaBaseUrl: string
  resolveMediaSources?: (item: Item, asset: AudioAsset) => MediaSources
  onOpenItem: (id: StableId) => void
  notes?: WorkstationNote[]
  scores?: ListeningScore[]
  scoreRuntime?: ListeningScoreRuntime[]
  onChangeScores?: (scores: ListeningScore[]) => void
  onChangeScoreRuntime?: (scoreRuntime: ListeningScoreRuntime[]) => void
  onCreateNote?: (input?: ComposerNoteInput) => WorkstationNote
  createdByUserId?: StableId
  exportAttribution?: PortableAttributionProfile
}

type ComposerMode = 'edit' | 'showcase'
type Selection =
  | { type: 'cue'; id: StableId }
  | { type: 'silence'; id: StableId }
  | { type: 'automation'; trackId: StableId; laneId: StableId; pointId: StableId }
  | undefined

type AudioContextWindow = Window &
  typeof globalThis & {
    webkitAudioContext?: typeof AudioContext
  }

function archiveTabIcon(tab: ArchiveTab) {
  if (tab === 'sounds') return <Volume2 aria-hidden="true" />
  if (tab === 'listening') return <Headphones aria-hidden="true" />
  return <FileText aria-hidden="true" />
}

export function ComposerView({
  items,
  projects,
  locale,
  mediaBaseUrl,
  resolveMediaSources,
  onOpenItem,
  notes: controlledNotes,
  scores: controlledScores,
  scoreRuntime: controlledScoreRuntime,
  onChangeScores,
  onChangeScoreRuntime,
  onCreateNote,
  createdByUserId,
  exportAttribution,
  onPackage,
}: ComposerViewProps) {
  const standalone =
    controlledNotes === undefined ||
    controlledScores === undefined ||
    controlledScoreRuntime === undefined
  // Fully controlled embeds (the app) never read the standalone fallback, so
  // skip parsing and validating the whole stored envelope on every mount.
  const [localState, setLocalState] = useState<WorkstationState>(() =>
    standalone
      ? loadStandaloneState(items, projects, locale, createdByUserId)
      : { notes: [], scores: [], scoreRuntime: [] },
  )
  const notes = controlledNotes ?? localState.notes
  const scores = useMemo(
    () =>
      (controlledScores ?? localState.scores).map((score) => ensureSemanticTracks(score, locale)),
    [controlledScores, localState.scores, locale],
  )
  const scoreRuntime = controlledScoreRuntime ?? localState.scoreRuntime
  const [activeId, setActiveId] = useState<StableId | ''>(() => scores[0]?.id ?? '')
  const [mode, setMode] = useState<ComposerMode>('edit')
  const [archiveTab, setArchiveTab] = useState<ArchiveTab>('sounds')
  const [archiveQuery, setArchiveQuery] = useState('')
  const [listeningFilter, setListeningFilter] = useState<ListeningFilter>('all')
  const [playheadMs, setPlayheadMs] = useState(0)
  const [playing, setPlaying] = useState(false)
  const focusRef = useRef<AudioFocusClaim | null>(null)
  useEffect(() => {
    if (playing) return
    focusRef.current?.release()
    focusRef.current = null
  }, [playing])
  useEffect(() => () => focusRef.current?.release(), [])
  const [selection, setSelection] = useState<Selection>()
  const [selectedSoundTrackId, setSelectedSoundTrackId] = useState<StableId | ''>('')
  const [snapSeconds, setSnapSeconds] = useState(0.5)
  const [archiveOpen, setArchiveOpen] = useState(
    () => !globalThis.matchMedia?.('(max-width: 860px)').matches,
  )
  const [indexOpen, setIndexOpen] = useState(
    () => !globalThis.matchMedia?.('(max-width: 860px)').matches,
  )
  const [zoom, setZoom] = useState(1)
  const [visualMode, setVisualMode] = useState<'waveform' | 'spectrogram'>('waveform')
  const [dragStatus, setDragStatus] = useState('')
  const [noteTitle, setNoteTitle] = useState('')
  const [noteBody, setNoteBody] = useState('')
  const [noteError, setNoteError] = useState('')
  const [mediaErrors, setMediaErrors] = useState<Record<string, string>>({})
  const audioContextRef = useRef<AudioContext | null>(null)
  const transport = useRef<ReturnType<typeof playMix> | null>(null)
  const mixCache = useRef<
    | {
        score: ListeningScore
        runtime?: ListeningScoreRuntime
        audioSignature: string
        buffer: AudioBuffer
      }
    | undefined
  >(undefined)
  const [loop, setLoop] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [seekGeneration, seekAgain] = useState(0)
  const playheadRef = useRef(playheadMs)
  const dawPlayheadRef = useRef<HTMLSpanElement>(null)
  const composerTimeRef = useRef<HTMLSpanElement>(null)
  const showcasePlayheadRef = useRef<HTMLSpanElement>(null)
  const showcaseTimeRef = useRef<HTMLTimeElement>(null)
  const dragCleanupRef = useRef<() => void>(() => undefined)
  const keyboardHandlerRef = useRef<(event: KeyboardEvent) => void>(() => undefined)

  const active = scores.find((score) => score.id === activeId) ?? scores[0]
  const activeRuntime = scoreRuntime.find((runtime) => runtime.scoreId === active?.id)
  const soundTracks = useMemo(
    () => active?.tracks.filter((track): track is SoundTrack => track.kind === 'sound') ?? [],
    [active],
  )
  const selectedSoundTrack =
    soundTracks.find((track) => track.id === selectedSoundTrackId) ?? soundTracks[0]
  const noteById = useMemo(() => new Map(notes.map((note) => [note.id, note])), [notes])
  const audioEntries = useMemo<AudioEntry[]>(
    () => items.flatMap((item) => item.audioAssets.map((asset) => ({ item, asset }))),
    [items],
  )
  const audioById = useMemo(
    () => new Map(audioEntries.map((entry) => [entry.asset.id, entry])),
    [audioEntries],
  )
  const listeningEntries = useMemo<ListeningEntry[]>(
    () =>
      items.flatMap((item) => currentListeningRecords(item).map((record) => ({ item, record }))),
    [items],
  )
  const listeningById = useMemo(() => listeningReferenceEntries(items), [items])
  const allCues = useMemo<WorkstationCue[]>(() => (active ? scoreCues(active) : []), [active])
  const cueById = useMemo(() => new Map(allCues.map((cue) => [cue.id, cue])), [allCues])
  const selectedCue = selection?.type === 'cue' ? cueById.get(selection.id) : undefined
  const selectedListeningEntry =
    selectedCue?.kind === 'listening' ? listeningById.get(selectedCue.listeningRecordId) : undefined
  const selectedListeningLatest = selectedListeningEntry
    ? latestListeningRevision(selectedListeningEntry.item, selectedListeningEntry.record.id)
    : undefined
  const selectedSoundAssetDuration =
    selectedCue?.kind === 'sound'
      ? audioById.get(selectedCue.audioAssetId)?.asset.durationMs
      : undefined
  const selectedSilence =
    selection?.type === 'silence'
      ? active?.codedSilences.find((silence) => silence.id === selection.id)
      : undefined
  const selectedAutomation =
    selection?.type === 'automation'
      ? soundTracks
          .find((track) => track.id === selection.trackId)
          ?.automationLanes.find((lane) => lane.id === selection.laneId)
          ?.points.find((point) => point.id === selection.pointId)
      : undefined
  const durationMs = active?.durationMs ?? DEFAULT_SCORE_DURATION_MS
  const durationSeconds = durationMs / 1_000
  const pixelsPerSecond = 15 * zoom
  const pixelsPerSecondRef = useRef(pixelsPerSecond)
  const modeRef = useRef(mode)
  const audioByIdRef = useRef(audioById)
  const resolveMediaSourcesRef = useRef(resolveMediaSources)
  useEffect(() => {
    pixelsPerSecondRef.current = pixelsPerSecond
    modeRef.current = mode
    audioByIdRef.current = audioById
    resolveMediaSourcesRef.current = resolveMediaSources
  }, [audioById, mode, pixelsPerSecond, resolveMediaSources])
  const scoreAudioSignature = useMemo(() => {
    if (!active) return ''
    const assetIds = new Set<StableId>()
    for (const track of active.tracks) {
      if (track.kind !== 'sound') continue
      for (const cue of track.cues) assetIds.add(cue.audioAssetId)
    }
    return [...assetIds]
      .sort()
      .map((id) => {
        const entry = audioById.get(id)
        if (!entry) return `${id}:missing`
        const url = resolveMediaSources?.(entry.item, entry.asset)?.audioUrl ?? ''
        return `${id}:${entry.asset.sha256}:${entry.asset.durationMs ?? ''}:${url}`
      })
      .join('|')
  }, [active, audioById, resolveMediaSources])
  const timelineWidth = Math.max(720, durationSeconds * pixelsPerSecond)
  const trackSoloActive = soundTracks.some((track) => track.mixer.solo && !track.mixer.muted)
  const activeTextCues = active
    ? tracksFor(active, 'text').flatMap((track) =>
        track.cues.filter((cue) => isCueActive(cue, playheadMs)),
      )
    : []
  const activeListeningCues = active
    ? tracksFor(active, 'listening').flatMap((track) =>
        track.cues.filter((cue) => isCueActive(cue, playheadMs)),
      )
    : []
  const activeSilences =
    active?.codedSilences.filter((silence) => isCueActive(silence, playheadMs)) ?? []
  const codedSilenceActive = activeSilences.length > 0
  const audibleSoundCuesByTrack = soundTracks.map((track) =>
    track.cues.filter((cue) =>
      soundCueIsAudible(cue, runtimeForCue(cue.id, activeRuntime), {
        playheadMs,
        trackAudible: trackIsAudible(track, trackSoloActive),
        codedSilenceActive,
        assetResolved: audioById.has(cue.audioAssetId),
      }),
    ),
  )
  const showcaseAudibleSoundCues = audibleSoundCuesByTrack.flat()
  const activeMixerChannelCount = audibleSoundCuesByTrack.filter((cues) => cues.length > 0).length
  const showcaseState = codedSilenceActive
    ? 'coded-silence'
    : showcaseAudibleSoundCues.length > 0
      ? 'sound-active'
      : 'natural-silence'

  function paintPlayheadDom(ms: number, totalMs: number) {
    if (dawPlayheadRef.current) {
      dawPlayheadRef.current.style.transform = `translate3d(${(ms / 1_000) * pixelsPerSecondRef.current}px, 0, 0)`
    }
    if (showcasePlayheadRef.current && totalMs > 0) {
      showcasePlayheadRef.current.style.left = `${(ms / totalMs) * 100}%`
    }
    const formatted = formatDuration(ms)
    if (composerTimeRef.current && composerTimeRef.current.textContent !== formatted) {
      composerTimeRef.current.textContent = formatted
    }
    if (showcaseTimeRef.current && showcaseTimeRef.current.textContent !== formatted) {
      showcaseTimeRef.current.textContent = formatted
    }
  }

  useEffect(() => {
    playheadRef.current = playheadMs
    paintPlayheadDom(playheadMs, durationMs)
  }, [durationMs, pixelsPerSecond, playheadMs])

  useEffect(() => {
    return () => {
      dragCleanupRef.current()
      mixCache.current = undefined
      void audioContextRef.current?.close().catch(() => undefined)
      audioContextRef.current = null
    }
  }, [])

  useEffect(() => {
    const storage = getLocalStorage()
    if (!storage) return
    const timeout = window.setTimeout(() => {
      try {
        if (
          controlledNotes === undefined &&
          controlledScores === undefined &&
          controlledScoreRuntime === undefined
        ) {
          saveWorkstationState(storage, localState)
        } else {
          if (controlledNotes === undefined) saveWorkstationNotes(storage, localState.notes)
          if (controlledScores === undefined || controlledScoreRuntime === undefined) {
            saveListeningScores(storage, localState.scores, localState.scoreRuntime)
          }
        }
      } catch {
        // A blocked or full browser store must not make the workstation unusable.
      }
    }, 250)
    return () => window.clearTimeout(timeout)
  }, [controlledNotes, controlledScoreRuntime, controlledScores, localState])

  function pauseTransport() {
    const current = transport.current
    if (current) {
      playheadRef.current = current.position()
      setPlayheadMs(playheadRef.current)
      current.stop()
      transport.current = null
    }
    setPlaying(false)
    const ctx = audioContextRef.current
    if (ctx && ctx.state === 'running' && typeof ctx.suspend === 'function') {
      void ctx.suspend().catch(() => undefined)
    }
  }

  useEffect(() => {
    const context = audioContextRef.current
    if (!playing || !active || !context) return
    const cancel = new AbortController()
    const { signal } = cancel
    let stopFollowing: (() => void) | undefined
    const suspend = () => {
      if (document.visibilityState === 'hidden' || context.state !== 'running') pauseTransport()
    }
    document.addEventListener('visibilitychange', suspend)
    context.addEventListener('statechange', suspend)
    async function run(score: ListeningScore, ctx: AudioContext) {
      setPreparing(true)
      setMediaErrors({})
      await ctx.resume()
      signal.throwIfAborted()
      const cached = mixCache.current
      let buffer: AudioBuffer
      if (
        cached &&
        cached.score === score &&
        cached.runtime === activeRuntime &&
        cached.buffer.sampleRate === ctx.sampleRate &&
        cached.audioSignature === scoreAudioSignature
      )
        buffer = cached.buffer
      else {
        mixCache.current = undefined
        buffer = await mixScore(
          score,
          (id) => {
            const entry = audioByIdRef.current.get(id)
            if (!entry) return
            const { item, asset } = entry
            return {
              asset,
              read: async () => {
                if (isBrowserMediaUri(asset.storageUri, id)) {
                  const blob = await readBrowserMediaBlob(id)
                  if (blob) return blob.arrayBuffer()
                }
                const url = resolveMediaSourcesRef.current?.(item, asset)?.audioUrl
                if (!url) throw new Error()
                const response = await fetch(url, { signal })
                if (!response.ok) throw new Error()
                return response.arrayBuffer()
              },
            }
          },
          (id) => runtimeForCue(id, activeRuntime),
          signal,
          ctx.sampleRate,
        )
        signal.throwIfAborted()
        mixCache.current = {
          score,
          runtime: activeRuntime,
          audioSignature: scoreAudioSignature,
          buffer,
        }
      }
      if (ctx.state !== 'running' || document.visibilityState === 'hidden') throw new Error()
      setPreparing(false)
      const current = playMix(ctx, buffer, playheadRef.current, loop, () => {
        if (signal.aborted) return
        playheadRef.current = score.durationMs
        paintPlayheadDom(score.durationMs, score.durationMs)
        setPlayheadMs(score.durationMs)
        setPlaying(false)
        if (ctx.state === 'running' && typeof ctx.suspend === 'function') {
          void ctx.suspend().catch(() => undefined)
        }
      })
      transport.current = current
      let lastShowcaseKey = activeMomentKey(score, playheadRef.current)
      stopFollowing = followPlayhead(current.position, (ms) => {
        if (signal.aborted || transport.current !== current) return
        playheadRef.current = ms
        paintPlayheadDom(ms, score.durationMs)
        if (modeRef.current === 'showcase') {
          const nextKey = activeMomentKey(score, ms)
          if (nextKey !== lastShowcaseKey) {
            lastShowcaseKey = nextKey
            setPlayheadMs(ms)
          }
        }
      })
    }
    void run(active, context).catch((error: unknown) => {
      if (signal.aborted) return
      const cue = error instanceof ScoreSourceError ? error.cueId : ''
      setMediaErrors({
        [cue]:
          translate(
            locale,
            error instanceof ScoreCapacityError
              ? 'audioBudgetExceeded'
              : 'thisSourceCouldNotBePlayed',
          ) +
          ' ' +
          cue,
      })
      setPlaying(false)
    })
    return () => {
      cancel.abort()
      setPreparing(false)
      document.removeEventListener('visibilitychange', suspend)
      context.removeEventListener('statechange', suspend)
      stopFollowing?.()
      transport.current?.stop()
      transport.current = null
    }
  }, [playing, active, activeRuntime, scoreAudioSignature, locale, seekGeneration, loop])

  function commitScores(update: (current: ListeningScore[]) => ListeningScore[]) {
    const next = update(scores).map((score) => ensureSemanticTracks(score, locale))
    if (controlledScores === undefined) {
      setLocalState((current) => ({ ...current, scores: next }))
    }
    onChangeScores?.(next)
  }

  function commitRuntime(update: (current: ListeningScoreRuntime[]) => ListeningScoreRuntime[]) {
    const next = update(scoreRuntime)
    if (controlledScoreRuntime === undefined) {
      setLocalState((current) => ({ ...current, scoreRuntime: next }))
    }
    onChangeScoreRuntime?.(next)
  }

  function updateActive(update: (score: ListeningScore) => ListeningScore) {
    if (!active) return
    const now = new Date().toISOString()
    commitScores((current) =>
      current.map((score) =>
        score.id === active.id
          ? ensureScoreDuration(
              {
                ...update(score),
                updatedAt: now,
                revision: score.revision + 1,
              },
              score.durationMs,
            )
          : score,
      ),
    )
  }

  function selectScore(id: StableId) {
    setPlaying(false)
    seekTo(0)
    setSelection(undefined)
    setMediaErrors({})
    setActiveId(id)
  }

  function createScore() {
    const score = createEmptyScore(items, projects, locale, scores.length + 1, createdByUserId)
    commitScores((current) => [...current, score])
    setActiveId(score.id)
    setSelection(undefined)
    setMode('edit')
  }

  function createSoundTrack() {
    if (!active) return
    const trackId = createStableId()
    const soundTrack: SoundTrack = {
      id: trackId,
      scoreId: active.id,
      kind: 'sound',
      name: translate(locale, 'soundNumber', { number: soundTracks.length + 1 }),
      order: active.tracks.length,
      mixer: defaultSoundTrackMixer(),
      automationLanes: defaultSoundAutomationLanes(trackId, () => createStableId()),
      cues: [],
    }
    updateActive((score) => ({ ...score, tracks: [...score.tracks, soundTrack] }))
    setSelectedSoundTrackId(trackId)
    setSelection(undefined)
  }

  function updateSoundTrack(trackId: StableId, update: (track: SoundTrack) => SoundTrack) {
    updateActive((score) => ({
      ...score,
      tracks: score.tracks.map((track) =>
        track.id === trackId && track.kind === 'sound' ? update(track) : track,
      ),
    }))
  }

  function removeEmptySoundTrack(trackId: StableId) {
    if (!active || soundTracks.length <= 1) return
    const track = soundTracks.find((candidate) => candidate.id === trackId)
    if (!track || track.cues.length > 0) return
    updateActive((score) => ({
      ...score,
      tracks: score.tracks
        .filter((candidate) => candidate.id !== trackId)
        .map((candidate, order) => ({ ...candidate, order })) as WorkstationTrack[],
    }))
    setSelectedSoundTrackId(soundTracks.find((candidate) => candidate.id !== trackId)?.id ?? '')
  }

  function removeScore(id: StableId) {
    const remaining = scores.filter((score) => score.id !== id)
    const next = remaining.length
      ? remaining
      : [createEmptyScore(items, projects, locale, 1, createdByUserId)]
    commitScores(() => next)
    commitRuntime((current) => current.filter((runtime) => runtime.scoreId !== id))
    selectScore(next[0]!.id)
  }

  function addCue(kind: WorkstationTrackKind, referenceId: StableId) {
    if (!active) return
    const track =
      kind === 'sound' ? (selectedSoundTrack ?? trackFor(active, 'sound')) : trackFor(active, kind)
    const startMs = quantizeMs(
      Math.min(playheadRef.current, active.durationMs - 1_000),
      snapSeconds,
    )
    let cue: WorkstationCue
    if (kind === 'sound') {
      const entry = audioById.get(referenceId)
      if (!entry) return
      const duration = positiveAssetDuration(entry.asset)
      cue = {
        id: createStableId(),
        trackId: track.id,
        kind,
        order: track.cues.length,
        startMs,
        durationMs: duration,
        sourceSha256: entry.asset.sha256,
        audioAssetId: entry.asset.id,
        sourceStartMs: 0,
        sourceEndMs: duration,
        fadeIn:
          duration >= 2_000
            ? { durationMs: Math.min(2_000, Math.floor(duration / 2)), curve: 'linear' }
            : undefined,
        fadeOut:
          duration >= 2_000
            ? { durationMs: Math.min(2_000, Math.floor(duration / 2)), curve: 'linear' }
            : undefined,
      }
    } else if (kind === 'listening') {
      if (!listeningById.has(referenceId)) return
      cue = {
        id: createStableId(),
        trackId: track.id,
        kind,
        order: track.cues.length,
        startMs,
        durationMs: DEFAULT_LISTENING_DURATION_MS,
        sourceRevision: listeningById.get(referenceId)?.record.revision,
        listeningRecordId: referenceId,
      }
    } else {
      if (!noteById.has(referenceId)) return
      cue = {
        id: createStableId(),
        trackId: track.id,
        kind,
        order: track.cues.length,
        startMs,
        durationMs: DEFAULT_TEXT_DURATION_MS,
        sourceRevision: noteById.get(referenceId)?.revision,
        noteId: referenceId,
      }
    }

    updateActive((score) => ({
      ...score,
      tracks: score.tracks.map((candidate) =>
        candidate.id === track.id
          ? ({ ...candidate, cues: [...candidate.cues, cue] } as WorkstationTrack)
          : candidate,
      ),
      durationMs: Math.max(score.durationMs, cue.startMs + cue.durationMs),
    }))
    if (cue.kind === 'sound') {
      commitRuntime((current) => upsertCueRuntime(current, active.id, defaultCueRuntime(cue.id)))
    }
    setSelection({ type: 'cue', id: cue.id })
  }

  function createAndAddNote() {
    const body = noteBody.trim()
    if (!body) {
      setNoteError(translate(locale, 'writeTheNoteTextFirst'))
      return
    }
    const input: ComposerNoteInput = {
      title: noteTitle.trim() || undefined,
      body,
      projectId: active?.projectId,
    }
    const note =
      onCreateNote?.(input) ??
      createLocalNote(input, active, items, projects, locale, createdByUserId)
    if (controlledNotes === undefined) {
      setLocalState((current) => ({ ...current, notes: [note, ...current.notes] }))
    }
    setNoteError('')
    setNoteTitle('')
    setNoteBody('')
    if (!active) return

    const track = trackFor(active, 'text')
    const startMs = quantizeMs(
      Math.min(playheadRef.current, active.durationMs - 1_000),
      snapSeconds,
    )
    const cue: WorkstationCue = {
      id: createStableId(),
      trackId: track.id,
      kind: 'text',
      order: track.cues.length,
      startMs,
      durationMs: DEFAULT_TEXT_DURATION_MS,
      sourceRevision: note.revision,
      noteId: note.id,
    }
    updateActive((score) => ({
      ...score,
      tracks: score.tracks.map((candidate) =>
        candidate.id === track.id
          ? ({ ...candidate, cues: [...candidate.cues, cue] } as WorkstationTrack)
          : candidate,
      ),
      durationMs: Math.max(score.durationMs, cue.startMs + cue.durationMs),
    }))
    setSelection({ type: 'cue', id: cue.id })
  }

  function addCodedSilence() {
    if (!active) return
    const startMs = quantizeMs(
      Math.min(playheadRef.current, active.durationMs - 1_000),
      snapSeconds,
    )
    const silence: CodedSilence = {
      id: createStableId(),
      scoreId: active.id,
      kind: 'coded_silence',
      label: translate(locale, 'codedSilence'),
      description: translate(locale, 'aComposedIntervalForAttendingTo'),
      order: active.codedSilences.length,
      startMs,
      durationMs: DEFAULT_SILENCE_DURATION_MS,
    }
    updateActive((score) => ({
      ...score,
      codedSilences: [...score.codedSilences, silence],
      durationMs: Math.max(score.durationMs, silence.startMs + silence.durationMs),
    }))
    setSelection({ type: 'silence', id: silence.id })
  }

  function updateCue(cueId: StableId, update: (cue: WorkstationCue) => WorkstationCue) {
    updateActive((score) => ({
      ...score,
      tracks: score.tracks.map((track) => ({
        ...track,
        cues: track.cues.map((cue) => (cue.id === cueId ? update(cue) : cue)),
      })) as WorkstationTrack[],
    }))
  }

  function updateCueTiming(cue: WorkstationCue, values: { startMs?: number; durationMs?: number }) {
    const startMs = Math.max(0, Math.round(values.startMs ?? cue.startMs))
    const requestedDuration = Math.max(1, Math.round(values.durationMs ?? cue.durationMs))
    updateCue(cue.id, (candidate) => {
      if (candidate.kind !== 'sound') {
        return { ...candidate, startMs, durationMs: requestedDuration }
      }
      const sourceDuration = audioById.get(candidate.audioAssetId)?.asset.durationMs
      const availableDuration =
        sourceDuration === undefined
          ? requestedDuration
          : Math.max(1, sourceDuration - candidate.sourceStartMs)
      const duration = Math.min(requestedDuration, availableDuration)
      const fades = safeSoundFades(candidate, duration)
      return {
        ...candidate,
        startMs,
        durationMs: duration,
        sourceEndMs: candidate.sourceStartMs + duration,
        ...fades,
      }
    })
  }

  function updateSilenceTiming(
    silence: CodedSilence,
    values: { startMs?: number; durationMs?: number },
  ) {
    updateActive((score) => ({
      ...score,
      codedSilences: score.codedSilences.map((candidate) =>
        candidate.id === silence.id
          ? {
              ...candidate,
              startMs: Math.max(0, Math.round(values.startMs ?? candidate.startMs)),
              durationMs: Math.max(1, Math.round(values.durationMs ?? candidate.durationMs)),
            }
          : candidate,
      ),
    }))
  }

  function removeSelection() {
    if (!selection || !active) return
    if (selection.type === 'cue') {
      updateActive((score) => ({
        ...score,
        tracks: score.tracks.map((track) => ({
          ...track,
          cues: track.cues
            .filter((cue) => cue.id !== selection.id)
            .map((cue, order) => ({ ...cue, order })),
        })) as WorkstationTrack[],
      }))
      commitRuntime((current) =>
        current.map((runtime) =>
          runtime.scoreId === active.id
            ? {
                ...runtime,
                soundCues: runtime.soundCues.filter((entry) => entry.cueId !== selection.id),
              }
            : runtime,
        ),
      )
      setMediaErrors((current) => {
        if (!current[selection.id]) return current
        const next = { ...current }
        delete next[selection.id]
        return next
      })
    } else if (selection.type === 'silence') {
      updateActive((score) => ({
        ...score,
        codedSilences: score.codedSilences
          .filter((silence) => silence.id !== selection.id)
          .map((silence, order) => ({ ...silence, order })),
      }))
    } else {
      removeAutomationPoint(selection.trackId, selection.laneId, selection.pointId)
      return
    }
    setSelection(undefined)
  }

  function updateCueRuntime(cueId: StableId, update: Partial<SoundCueRuntime>) {
    if (!active) return
    const existing = runtimeForCue(cueId, activeRuntime)
    commitRuntime((current) => upsertCueRuntime(current, active.id, { ...existing, ...update }))
  }

  function updateTrackMixer(trackId: StableId, update: Partial<SoundTrack['mixer']>) {
    updateSoundTrack(trackId, (track) => ({
      ...track,
      mixer: {
        ...track.mixer,
        ...update,
        gainDb: clampNumber(
          update.gainDb ?? track.mixer.gainDb,
          SOUND_AUTOMATION_LIMITS.volume.min,
          SOUND_AUTOMATION_LIMITS.volume.max,
        ),
        pan: clampNumber(
          update.pan ?? track.mixer.pan,
          SOUND_AUTOMATION_LIMITS.pan.min,
          SOUND_AUTOMATION_LIMITS.pan.max,
        ),
      },
    }))
  }

  function addAutomationPoint(
    trackId: StableId,
    parameter: SoundAutomationParameter,
    requestedTimeMs = playheadRef.current,
    requestedValue?: number,
  ) {
    if (!active) return
    const track = soundTracks.find((candidate) => candidate.id === trackId)
    const lane = track ? automationLane(track, parameter) : undefined
    if (!lane) return
    const timeMs = Math.min(active.durationMs, quantizeMs(requestedTimeMs, snapSeconds))
    const existing = lane.points.find((point) => point.timeMs === timeMs)
    if (existing) {
      if (requestedValue !== undefined) {
        updateAutomationPoint(trackId, lane.id, existing.id, { value: requestedValue })
      }
      setSelection({ type: 'automation', trackId, laneId: lane.id, pointId: existing.id })
      return
    }
    const point: SoundAutomationPoint = {
      id: createStableId(),
      laneId: lane.id,
      order: lane.points.length,
      timeMs,
      value: requestedValue ?? soundAutomationValueAt(lane, timeMs, 0),
    }
    updateSoundTrack(trackId, (candidate) => ({
      ...candidate,
      automationLanes: candidate.automationLanes.map((candidateLane) =>
        candidateLane.id === lane.id
          ? { ...candidateLane, points: sortAutomationPoints([...candidateLane.points, point]) }
          : candidateLane,
      ),
    }))
    setSelection({ type: 'automation', trackId, laneId: lane.id, pointId: point.id })
  }

  function updateAutomationPoint(
    trackId: StableId,
    laneId: StableId,
    pointId: StableId,
    values: { timeMs?: number; value?: number },
  ) {
    if (!active) return
    updateSoundTrack(trackId, (track) => ({
      ...track,
      automationLanes: track.automationLanes.map((lane) => {
        if (lane.id !== laneId) return lane
        const limits = SOUND_AUTOMATION_LIMITS[lane.parameter]
        const requestedTime = Math.min(
          active.durationMs,
          Math.max(0, Math.round(values.timeMs ?? 0)),
        )
        const timeMs = resolveUniqueAutomationTime(
          lane.points,
          pointId,
          requestedTime,
          active.durationMs,
        )
        return {
          ...lane,
          points: sortAutomationPoints(
            lane.points.map((point) =>
              point.id === pointId
                ? {
                    ...point,
                    timeMs: values.timeMs === undefined ? point.timeMs : timeMs,
                    value:
                      values.value === undefined
                        ? point.value
                        : clampNumber(values.value, limits.min, limits.max),
                  }
                : point,
            ),
          ),
        }
      }),
    }))
  }

  function removeAutomationPoint(trackId: StableId, laneId: StableId, pointId: StableId) {
    updateSoundTrack(trackId, (track) => ({
      ...track,
      automationLanes: track.automationLanes.map((lane) =>
        lane.id === laneId
          ? {
              ...lane,
              points: lane.points
                .filter((point) => point.id !== pointId)
                .map((point, order) => ({ ...point, order })),
            }
          : lane,
      ),
    }))
    setSelection(undefined)
  }

  function beginAutomationDrag(
    event: React.PointerEvent<HTMLButtonElement>,
    track: SoundTrack,
    lane: SoundAutomationLane,
    point: SoundAutomationPoint,
  ) {
    if (event.button !== 0 || !active) return
    event.preventDefault()
    event.stopPropagation()
    dragCleanupRef.current()
    setSelectedSoundTrackId(track.id)
    setSelection({ type: 'automation', trackId: track.id, laneId: lane.id, pointId: point.id })
    const originX = event.clientX
    const originY = event.clientY
    const initialTimeMs = point.timeMs
    const initialValue = point.value
    const pointerId = event.pointerId
    const element = event.currentTarget
    element.setPointerCapture?.(pointerId)
    let latestTimeMs = initialTimeMs
    let latestValue = initialValue

    const move = (pointerEvent: PointerEvent) => {
      latestTimeMs = Math.min(
        active.durationMs,
        quantizeMs(
          initialTimeMs + ((pointerEvent.clientX - originX) / pixelsPerSecond) * 1_000,
          snapSeconds,
        ),
      )
      const laneHeight = Math.max(1, element.parentElement?.getBoundingClientRect().height ?? 44)
      const limits = SOUND_AUTOMATION_LIMITS[lane.parameter]
      latestValue = clampNumber(
        initialValue - ((pointerEvent.clientY - originY) / laneHeight) * (limits.max - limits.min),
        limits.min,
        limits.max,
      )
      element.style.left = `${(latestTimeMs / active.durationMs) * 100}%`
      element.style.top = `${automationValueToVerticalPercent(lane.parameter, latestValue)}%`
    }

    const finish = () => {
      element.style.left = ''
      element.style.top = ''
      if (latestTimeMs !== initialTimeMs || latestValue !== initialValue) {
        updateAutomationPoint(track.id, lane.id, point.id, {
          timeMs: latestTimeMs,
          value: latestValue,
        })
        setDragStatus(
          `${automationParameterLabel(lane.parameter, locale)} · ${formatDuration(latestTimeMs)} · ${automationValueLabel(lane.parameter, latestValue)}`,
        )
      }
      if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture?.(pointerId)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      dragCleanupRef.current = () => undefined
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    dragCleanupRef.current = finish
  }

  function beginTimedDrag(
    event: React.PointerEvent<HTMLElement>,
    target: WorkstationCue | CodedSilence,
    targetType: 'cue' | 'silence',
  ) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    dragCleanupRef.current()
    setSelection({ type: targetType, id: target.id })
    const originX = event.clientX
    const initialStart = target.startMs
    const pointerId = event.pointerId
    const element = event.currentTarget
    element.setPointerCapture?.(pointerId)
    let latestStartMs = initialStart

    const move = (pointerEvent: PointerEvent) => {
      const rawMs = initialStart + ((pointerEvent.clientX - originX) / pixelsPerSecond) * 1_000
      latestStartMs = Math.max(0, quantizeMs(rawMs, snapSeconds))
      // Position is transient while dragging; commit archival score state once on release.
      element.style.left = `${(latestStartMs / 1_000) * pixelsPerSecond}px`
    }

    const commitDrag = () => {
      if (latestStartMs === initialStart) return
      if (targetType === 'cue') {
        updateCueTiming(target as WorkstationCue, { startMs: latestStartMs })
      } else {
        updateSilenceTiming(target as CodedSilence, { startMs: latestStartMs })
      }
      setDragStatus(
        `${cueLabel(target, noteById, listeningById, audioById, locale)} · ${translate(
          locale,
          'start',
        )} ${formatDuration(latestStartMs)}`,
      )
    }

    const finish = () => {
      commitDrag()
      if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture?.(pointerId)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      dragCleanupRef.current = () => undefined
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    dragCleanupRef.current = finish
  }

  function seekTo(nextMs: number) {
    const bounded = Math.min(durationMs, Math.max(0, nextMs))
    playheadRef.current = bounded
    if (playing) seekAgain((value) => value + 1)
    if (dawPlayheadRef.current) {
      dawPlayheadRef.current.style.transform = `translate3d(${(bounded / 1_000) * pixelsPerSecond}px, 0, 0)`
    }
    setPlayheadMs(bounded)
  }

  function seek(event: React.MouseEvent<HTMLButtonElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width))
    seekTo(ratio * durationMs)
  }

  function seekLane(event: React.PointerEvent<HTMLElement>) {
    if (event.button !== 0 || event.target !== event.currentTarget) return
    const bounds = event.currentTarget.getBoundingClientRect()
    seekTo(((event.clientX - bounds.left) / pixelsPerSecond) * 1_000)
  }

  function togglePlayback() {
    if (!active) return
    if (playing) {
      pauseTransport()
      return
    }
    const claim = claimAudioFocus('composer', pauseTransport)
    if (!claim) {
      setMediaErrors({ transport: translate(locale, 'queueBlocked') })
      return
    }
    try {
      const AudioCtx = window.AudioContext ?? (window as AudioContextWindow).webkitAudioContext
      if (!AudioCtx || typeof OfflineAudioContext === 'undefined') throw new Error()
      audioContextRef.current ??= new AudioCtx()
      focusRef.current = claim
      if (playheadRef.current >= active.durationMs) seekTo(0)
      setPlaying(true)
    } catch {
      claim.release()
      setMediaErrors({ transport: translate(locale, 'audioPlaybackUnsupported') })
    }
  }

  const issues = useMemo(
    () => (active ? sourceReport(active, items, notes) : []),
    [active, items, notes],
  )
  const [packing, setPacking] = useState(false)
  const [packageError, setPackageError] = useState('')
  async function packageActive() {
    if (
      packing ||
      !active ||
      !onPackage ||
      !window.confirm(translate(locale, 'scorePackageConfirm'))
    )
      return
    setPacking(true)
    setPackageError('')
    try {
      const bytes = await onPackage(active, activeRuntime)
      downloadBytes(
        bytes,
        'private-' + (slugify(active.title) || 'score') + '.cesta-score.zip',
        'application/zip',
      )
    } catch (error) {
      setPackageError(error instanceof Error ? error.message : translate(locale, 'verifyFailed'))
    } finally {
      setPacking(false)
    }
  }
  function refreshSources() {
    updateActive((score) => ({
      ...score,
      tracks: score.tracks.map(
        (track) =>
          ({
            ...track,
            cues: track.cues.map((cue) => {
              if (!issues.some((issue) => issue.cue === cue.id && issue.status === 'changed'))
                return cue
              if (cue.kind === 'sound')
                return { ...cue, sourceSha256: audioById.get(cue.audioAssetId)?.asset.sha256 }
              return {
                ...cue,
                sourceRevision:
                  cue.kind === 'text'
                    ? noteById.get(cue.noteId)?.revision
                    : listeningById.get(cue.listeningRecordId)?.record.revision,
              }
            }),
          }) as WorkstationTrack,
      ),
    }))
  }
  function exportScore() {
    if (!active) return
    const payload = {
      format: 'cesta-listening-score@1.0',
      exportedAt: new Date().toISOString(),
      unresolvedReferences: issues,
      preservationPolicy: 'reference_only_originals_unchanged',
      playbackPolicy: 'continuous_timeline_no_gap_skipping',
      ...(exportAttribution
        ? { attribution: serializeAttributionProfiles([exportAttribution]) }
        : {}),
      score: active,
      runtime: activeRuntime ?? { scoreId: active.id, soundCues: [] },
      references: collectScoreReferences(active, {
        resolveNote: (id) => noteById.get(id),
        resolveListeningRecord: (id) => listeningById.get(id)?.record,
        resolveAudioAsset: (id) => audioById.get(id)?.asset,
      }),
    }
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
    )
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${slugify(active.title) || 'cesta-listening-score'}.cesta-score.json`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
  }

  useEffect(() => {
    keyboardHandlerRef.current = (event: KeyboardEvent) => {
      if (mode !== 'edit') return
      const target = event.target as HTMLElement | null
      const onTimelineItem = Boolean(target?.closest('.daw-clip, .daw-coded-silence'))
      const onAutomationPoint = Boolean(target?.closest('.daw-automation-point'))
      if (
        target?.closest('input, select, textarea, [contenteditable="true"]') ||
        (!onTimelineItem && !onAutomationPoint && target?.closest('button')) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return
      }
      if (event.code === 'Space') {
        event.preventDefault()
        togglePlayback()
        return
      }
      if (onAutomationPoint || !selection) return
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        removeSelection()
        return
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const unitMs = (event.shiftKey ? Math.max(1, snapSeconds || 1) : snapSeconds || 0.1) * 1_000
        const direction = event.key === 'ArrowLeft' ? -1 : 1
        if (selectedCue) {
          updateCueTiming(selectedCue, { startMs: selectedCue.startMs + direction * unitMs })
        } else if (selectedSilence) {
          updateSilenceTiming(selectedSilence, {
            startMs: selectedSilence.startMs + direction * unitMs,
          })
        }
      }
    }
  })

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => keyboardHandlerRef.current(event)
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  const normalizedQuery = archiveQuery.trim().toLocaleLowerCase()
  const filteredAudioEntries = useMemo(
    () =>
      audioEntries.filter(({ item, asset }) =>
        matchesQuery(
          [item.title, item.summary, asset.originalFilename, ...item.tags],
          normalizedQuery,
        ),
      ),
    [audioEntries, normalizedQuery],
  )
  const filteredListeningEntries = useMemo(
    () =>
      listeningEntries.filter(({ item, record }) => {
        const authorship = listeningRecordAuthorship(record)
        if (listeningFilter === 'human' && authorship !== 'human') return false
        if (listeningFilter === 'agentic' && authorship !== 'machine') return false
        return matchesQuery(
          [item.title, record.title, record.body, record.method, record.context, ...item.tags],
          normalizedQuery,
        )
      }),
    [listeningEntries, listeningFilter, normalizedQuery],
  )
  const filteredNotes = useMemo(
    () =>
      notes.filter((note) => matchesQuery([note.title, note.body, ...note.tags], normalizedQuery)),
    [notes, normalizedQuery],
  )

  // Memoised subcomponents receive these; their identity never changes, so a playhead render
  // (30 per second while playing) does not re-render every clip, lane and header.
  const selectCue = useStableCallback((cue: WorkstationCue) => {
    if (cue.kind === 'sound') setSelectedSoundTrackId(cue.trackId)
    setSelection({ type: 'cue', id: cue.id })
  })
  const beginCueDrag = useStableCallback(
    (event: React.PointerEvent<HTMLElement>, cue: WorkstationCue) =>
      beginTimedDrag(event, cue, 'cue'),
  )
  const addCueFromArchive = useStableCallback(addCue)
  const updateMixer = useStableCallback(updateTrackMixer)
  const addPoint = useStableCallback(addAutomationPoint)
  const updatePoint = useStableCallback(updateAutomationPoint)
  const removePoint = useStableCallback(removeAutomationPoint)
  const beginPointDrag = useStableCallback(beginAutomationDrag)
  const removeTrack = useStableCallback(removeEmptySoundTrack)
  const selectAutomationPoint = useStableCallback(
    (trackId: StableId, laneId: StableId, point: SoundAutomationPoint) => {
      setSelectedSoundTrackId(trackId)
      setSelection({ type: 'automation', trackId, laneId, pointId: point.id })
    },
  )
  if (!active) return null

  return (
    <section className="composer-page workstation-composer" data-index={indexOpen}>
      <button
        className="button button--quiet compact-scores"
        type="button"
        aria-expanded={indexOpen}
        onClick={() => setIndexOpen(!indexOpen)}
      >
        {translate(locale, 'scores')}
      </button>
      <aside className="composer-index" aria-label={translate(locale, 'listeningScores')}>
        <div className="composer-index-heading">
          <span>{translate(locale, 'scores')}</span>
          <button type="button" onClick={createScore} aria-label={translate(locale, 'newScore')}>
            <Plus aria-hidden="true" />
          </button>
        </div>
        <div className="composer-index-list">
          {scores.map((score) => (
            <button
              key={score.id}
              type="button"
              data-selected={score.id === active.id}
              aria-pressed={score.id === active.id}
              onClick={() => selectScore(score.id)}
            >
              <strong>{score.title}</strong>
              <span>
                {score.tracks.reduce((count, track) => count + track.cues.length, 0)}{' '}
                {translate(locale, 'cues')}
              </span>
            </button>
          ))}
        </div>
        <p>{translate(locale, 'tracksReferenceTheArchiveOriginalsRemain')}</p>
      </aside>

      <div className="composer-workspace">
        <h1 className="sr-only">
          {translate(locale, 'composer')} — {active.title}
        </h1>
        <header className="page-heading composer-heading">
          <div className="composer-title-group">
            <ScoreTitleInput
              key={active.id}
              title={active.title}
              locale={locale}
              onCommit={(title) => updateActive((score) => ({ ...score, title }))}
            />
            <div
              className="composer-mode-switch"
              role="group"
              aria-label={translate(locale, 'composerMode')}
            >
              <button
                type="button"
                data-selected={mode === 'edit'}
                aria-pressed={mode === 'edit'}
                onClick={() => setMode('edit')}
              >
                {translate(locale, 'edit')}
              </button>
              <button
                type="button"
                data-selected={mode === 'showcase'}
                aria-pressed={mode === 'showcase'}
                onClick={() => setMode('showcase')}
              >
                {translate(locale, 'showcase')}
              </button>
            </div>
          </div>
          <div className="heading-actions">
            <button className="button button--quiet" type="button" onClick={exportScore}>
              <Download aria-hidden="true" />
              {translate(locale, 'scoreReferences')}
            </button>
            {onPackage && (
              <button
                type="button"
                className="button button--quiet"
                disabled={issues.length > 0}
                aria-disabled={packing || undefined}
                aria-busy={packing || undefined}
                onClick={() => void packageActive()}
              >
                <FileArchive aria-hidden="true" />
                {translate(locale, 'scorePortable')}
              </button>
            )}
            <ConfirmDeleteButton
              className="icon-button composer-delete"
              locale={locale}
              label={translate(locale, 'deleteComposition')}
              onConfirm={() => removeScore(active.id)}
            >
              <Trash2 aria-hidden="true" />
            </ConfirmDeleteButton>
          </div>
        </header>

        {issues.length > 0 && (
          <div role="alert">
            {translate(locale, 'scoreReviewReferences')}
            <ul>
              {issues.map((issue) => {
                const track = active.tracks.find((candidate) => candidate.id === issue.track)
                const trackName = track?.name ?? translate(locale, 'track')
                const target = track?.cues.find((cue) => cue.id === issue.cue)
                const noteTitle = notes.find((candidate) => candidate.id === issue.source)?.title
                const itemSource = items.find(
                  (candidate) =>
                    candidate.audioAssets.some((asset) => asset.id === issue.source) ||
                    candidate.listeningRecords.some((record) => record.id === issue.source),
                )
                const sourceLabel =
                  noteTitle ||
                  itemSource?.audioAssets.find((asset) => asset.id === issue.source)
                    ?.originalFilename ||
                  itemSource?.title ||
                  translate(locale, 'missingReference')
                return (
                  <li key={issue.cue}>
                    {translate(
                      locale,
                      issue.status === 'missing' ? 'scoreMissing' : 'scoreChanged',
                    )}{' '}
                    · {trackName} · {sourceLabel}
                    {target && issue.status === 'missing' && (
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => {
                          setMode('edit')
                          selectCue(target)
                        }}
                      >
                        {translate(locale, 'selectCue')}
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
            {issues.some((i) => i.status === 'changed') && (
              <button type="button" className="button button--quiet" onClick={refreshSources}>
                {translate(locale, 'scoreRefresh')}
              </button>
            )}
          </div>
        )}
        {packageError && <p role="alert">{packageError}</p>}
        {Object.values(mediaErrors).length > 0 && (
          <p role="alert">{Object.values(mediaErrors).join(' ')}</p>
        )}
        <div className="composer-toolbar daw-transport">
          <button
            className="daw-transport-button"
            type="button"
            aria-label={translate(locale, 'returnToStart')}
            onClick={() => {
              setPlaying(false)
              seekTo(0)
            }}
          >
            <RotateCcw aria-hidden="true" />
          </button>
          <button
            className="composer-play daw-transport-play"
            type="button"
            onClick={togglePlayback}
          >
            {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            <span>{playing ? translate(locale, 'composerPause') : translate(locale, 'play')}</span>
          </button>
          <button
            type="button"
            className="button button--quiet"
            aria-pressed={loop}
            onClick={() => setLoop(!loop)}
          >
            {translate(locale, 'scoreLoop')}
          </button>
          {preparing && <span role="status">{translate(locale, 'queuePending')}</span>}
          <span className="composer-time">
            <span ref={composerTimeRef}>{formatDuration(playheadMs)}</span> /{' '}
            {formatDuration(durationMs)}
          </span>
          <label className="daw-snap-control">
            <Magnet aria-hidden="true" />
            <span>{translate(locale, 'snap')}</span>
            <select
              aria-label={translate(locale, 'snapGrid')}
              value={snapSeconds}
              onChange={(event) => setSnapSeconds(Number(event.target.value))}
            >
              <option value="0">{translate(locale, 'snapDisabled')}</option>
              <option value="0.1">0.1 s</option>
              <option value="0.25">0.25 s</option>
              <option value="0.5">0.5 s</option>
              <option value="1">1 s</option>
              <option value="5">5 s</option>
            </select>
          </label>
          <label className="daw-zoom-control">
            <ZoomOut aria-hidden="true" />
            <span>{translate(locale, 'zoom')}</span>
            <input
              type="range"
              min="0.6"
              max="3"
              step="0.1"
              value={zoom}
              aria-label={translate(locale, 'horizontalZoom')}
              onChange={(event) => setZoom(Number(event.target.value))}
            />
            <ZoomIn aria-hidden="true" />
          </label>
          <div className="daw-visual-switch">
            <SlidersHorizontal aria-hidden="true" />
            <span>{translate(locale, 'view')}</span>
            <button
              type="button"
              data-selected={visualMode === 'waveform'}
              aria-label={translate(locale, 'showWaveforms')}
              onClick={() => setVisualMode('waveform')}
            >
              <AudioLines aria-hidden="true" />
            </button>
            <button
              type="button"
              data-selected={visualMode === 'spectrogram'}
              aria-label={translate(locale, 'showSpectrograms')}
              onClick={() => setVisualMode('spectrogram')}
            >
              <Layers3 aria-hidden="true" />
            </button>
          </div>
          <label className="composer-project">
            <span>{translate(locale, 'project')}</span>
            <select
              value={active.projectId ?? ''}
              onChange={(event) =>
                updateActive((score) => ({
                  ...score,
                  projectId: (event.target.value || undefined) as StableId | undefined,
                }))
              }
            >
              <option value="">{translate(locale, 'noProject')}</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {getLocalizedText(project.title, locale)}
                </option>
              ))}
            </select>
          </label>
        </div>

        {mode === 'edit' ? (
          <div className="workstation-editor-layout" data-archive={archiveOpen}>
            <button
              type="button"
              className="button button--quiet compact-archive"
              aria-expanded={archiveOpen}
              onClick={() => setArchiveOpen(!archiveOpen)}
            >
              {translate(locale, 'composerArchive')}
            </button>
            <aside
              className="composer-archive-rail"
              aria-label={translate(locale, 'composerArchive')}
            >
              <div
                className="composer-archive-tabs"
                role="tablist"
                aria-label={translate(locale, 'archiveTypes')}
              >
                {(['sounds', 'listening', 'notes'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={archiveTab === tab}
                    data-selected={archiveTab === tab}
                    onClick={() => setArchiveTab(tab)}
                  >
                    {archiveTabIcon(tab)}
                    {archiveTabLabel(tab, locale)}
                  </button>
                ))}
              </div>
              <label className="composer-archive-search">
                <Search aria-hidden="true" />
                <span className="sr-only">{translate(locale, 'searchArchive')}</span>
                <input
                  value={archiveQuery}
                  onChange={(event) => setArchiveQuery(event.target.value)}
                  placeholder={translate(locale, 'composerSearchArchive')}
                />
              </label>

              {archiveTab === 'listening' ? (
                <div
                  className="composer-listening-filter"
                  role="group"
                  aria-label={translate(locale, 'listeningAuthorship')}
                >
                  {(['all', 'human', 'agentic'] as const).map((filter) => {
                    const label = listeningFilterLabel(filter, locale)
                    return (
                      <button
                        key={filter}
                        type="button"
                        aria-pressed={listeningFilter === filter}
                        data-selected={listeningFilter === filter}
                        onClick={() => setListeningFilter(filter)}
                      >
                        {label}
                      </button>
                    )
                  })}
                </div>
              ) : null}

              {archiveTab === 'notes' ? (
                <form
                  className="composer-note-quick-create"
                  onSubmit={(event) => {
                    event.preventDefault()
                    createAndAddNote()
                  }}
                >
                  <input
                    value={noteTitle}
                    onChange={(event) => setNoteTitle(event.target.value)}
                    aria-label={translate(locale, 'newNoteTitle')}
                    placeholder={translate(locale, 'optionalTitle')}
                  />
                  <textarea
                    value={noteBody}
                    onChange={(event) => setNoteBody(event.target.value)}
                    aria-label={translate(locale, 'newNoteText')}
                    placeholder={translate(locale, 'writeFromTheListening')}
                    rows={3}
                  />
                  {noteError ? <span role="alert">{noteError}</span> : null}
                  <button type="submit">
                    <Plus aria-hidden="true" />
                    {translate(locale, 'createAndAdd')}
                  </button>
                </form>
              ) : null}

              <div className="composer-archive-results">
                {archiveTab === 'sounds'
                  ? filteredAudioEntries.map(({ item, asset }) => (
                      <ArchiveEntryButton
                        key={asset.id}
                        title={item.title}
                        meta={`${asset.originalFilename} · ${formatDuration(asset.durationMs ?? 0)}`}
                        badge={translate(locale, 'sound')}
                        kind="sound"
                        referenceId={asset.id}
                        onAdd={addCueFromArchive}
                        ariaLabel={`${translate(locale, 'add')} ${item.title} ${translate(locale, 'toSoundTrack')}`}
                      />
                    ))
                  : archiveTab === 'listening'
                    ? filteredListeningEntries.map(({ item, record }) => (
                        <ArchiveEntryButton
                          key={record.id}
                          title={record.title ?? item.title}
                          meta={truncate(record.body, 100)}
                          badge={
                            listeningRecordAuthorship(record) === 'human'
                              ? translate(locale, 'human')
                              : translate(locale, 'agentic')
                          }
                          kind="listening"
                          referenceId={record.id}
                          onAdd={addCueFromArchive}
                          ariaLabel={`${translate(locale, 'add')} ${record.title ?? item.title} ${translate(locale, 'toListeningTrack')}`}
                        />
                      ))
                    : filteredNotes.map((note) => (
                        <ArchiveEntryButton
                          key={note.id}
                          title={note.title ?? translate(locale, 'untitledNote')}
                          meta={truncate(note.body, 100)}
                          badge={translate(locale, 'text')}
                          kind="text"
                          referenceId={note.id}
                          onAdd={addCueFromArchive}
                          ariaLabel={`${translate(locale, 'add')} ${note.title ?? translate(locale, 'untitledNote')} ${translate(locale, 'toTextTrack')}`}
                        />
                      ))}
              </div>
            </aside>

            <div className="workstation-score-editor">
              <div className="cue-quick">
                <label>
                  {translate(locale, 'cuePicker')}
                  <select
                    value={selectedCue?.id ?? ''}
                    onChange={(event) => {
                      const cue = allCues.find((c) => c.id === event.target.value)
                      setSelection(cue ? { type: 'cue', id: cue.id } : undefined)
                      if (cue) seekTo(cue.startMs)
                    }}
                  >
                    <option value="">—</option>
                    {allCues.map((c) => (
                      <option key={c.id} value={c.id}>
                        {formatDuration(c.startMs)} ·{' '}
                        {cueLabel(c, noteById, listeningById, audioById, locale)}
                      </option>
                    ))}
                  </select>
                </label>
                {selectedCue && (
                  <>
                    <label>
                      {translate(locale, 'cueTrack')}
                      <select
                        value={selectedCue.trackId}
                        onChange={(event) => {
                          const id = event.target.value
                          updateActive((score) => ({
                            ...score,
                            tracks: score.tracks.map((track) => {
                              if (track.kind !== selectedCue.kind) return track
                              const cues: WorkstationCue[] = track.cues.filter(
                                (c) => c.id !== selectedCue.id,
                              )
                              if (track.id === id) cues.push({ ...selectedCue, trackId: track.id })
                              return {
                                ...track,
                                cues: cues.map((c, order) => ({ ...c, order })),
                              } as WorkstationTrack
                            }),
                          }))
                        }}
                      >
                        {active.tracks
                          .filter((t) => t.kind === selectedCue.kind)
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    {([-1, 1] as const).map((d) => (
                      <button
                        type="button"
                        key={d}
                        onClick={() =>
                          updateCueTiming(selectedCue, { startMs: selectedCue.startMs + d * 500 })
                        }
                      >
                        {translate(locale, 'nudgeCue')} {d > 0 ? '+' : '−'}0.5 s
                      </button>
                    ))}
                    {([-1, 1] as const).map((d) => (
                      <button
                        type="button"
                        key={d}
                        onClick={() =>
                          updateCueTiming(selectedCue, {
                            durationMs: Math.max(
                              selectedCue.kind === 'sound' ? 1 : 100,
                              selectedCue.durationMs + d * 500,
                            ),
                          })
                        }
                      >
                        {translate(locale, 'resizeCue')} {d > 0 ? '+' : '−'}0.5 s
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={(event) => {
                        const scroller = event.currentTarget
                          .closest('.workstation-score-editor')
                          ?.querySelector('.daw-timeline-scroll')
                        if (!scroller) return
                        const fit = (scroller.clientWidth * 0.8) / (selectedCue.durationMs * 0.015)
                        const scale = Math.min(3, Math.max(0.6, Math.round(fit * 10) / 10))
                        setZoom(scale)
                        window.requestAnimationFrame(() => {
                          scroller.scrollLeft = Math.max(
                            0,
                            selectedCue.startMs * 0.015 * scale - 20,
                          )
                        })
                      }}
                    >
                      {translate(locale, 'zoomCue')}
                    </button>
                  </>
                )}
              </div>
              <div className="daw-command-row">
                <button type="button" onClick={createSoundTrack}>
                  <Plus aria-hidden="true" />
                  {translate(locale, 'soundTrack')}
                </button>
                <button type="button" onClick={addCodedSilence}>
                  <Plus aria-hidden="true" />
                  {translate(locale, 'codedSilence')}
                </button>
                <span>
                  {translate(locale, 'trackCountTracksSoundTrackCountMixerChannelsOriginals', {
                    trackCount: active.tracks.length,
                    soundTrackCount: soundTracks.length,
                  })}
                </span>
              </div>

              <div className="daw-session">
                <div className="daw-track-headers">
                  <div className="daw-track-corner">
                    <strong>{translate(locale, 'semanticTracks')}</strong>
                    <span>{String(active.tracks.length).padStart(2, '0')}</span>
                  </div>
                  {active.tracks.map((track, index) => (
                    <SemanticTrackHeader
                      key={track.id}
                      track={track}
                      index={index}
                      locale={locale}
                      selectedCue={selectedCue}
                      selectedTrack={track.id === selectedSoundTrack?.id}
                      playing={playing}
                      trackSoloActive={trackSoloActive}
                      noteById={noteById}
                      listeningById={listeningById}
                      audioById={audioById}
                      onSelect={selectCue}
                      onSelectTrack={setSelectedSoundTrackId}
                      onOpenItem={onOpenItem}
                      onUpdateMixer={updateMixer}
                      onAddAutomationPoint={addPoint}
                      onRemoveTrack={removeTrack}
                    />
                  ))}
                </div>

                <div className="daw-timeline-scroll">
                  <div className="daw-timeline" style={{ width: timelineWidth }}>
                    <button
                      className="daw-ruler"
                      type="button"
                      onClick={seek}
                      title={translate(locale, 'seekScore')}
                    >
                      <span className="sr-only">{translate(locale, 'seekScore')}</span>
                      <DawTimelineTicks duration={durationSeconds} zoom={zoom} />
                    </button>

                    {active.tracks.map((track) => (
                      <div
                        className="daw-track-lane"
                        data-track-kind={track.kind}
                        data-muted={track.kind === 'sound' && track.mixer.muted}
                        key={track.id}
                        onPointerDown={seekLane}
                        aria-label={`${track.name} ${translate(locale, 'timeStream')}`}
                      >
                        <DawTimeBands duration={durationSeconds} zoom={zoom} />
                        {track.cues.map((cue, index) => (
                          <SemanticCueClip
                            key={cue.id}
                            cue={cue}
                            index={index}
                            selected={selection?.type === 'cue' && selection.id === cue.id}
                            pixelsPerSecond={pixelsPerSecond}
                            visualMode={visualMode}
                            locale={locale}
                            noteById={noteById}
                            listeningById={listeningById}
                            audioById={audioById}
                            mediaBaseUrl={mediaBaseUrl}
                            resolveMediaSources={resolveMediaSources}
                            onPointerDown={beginCueDrag}
                            onSelect={selectCue}
                          />
                        ))}
                        {track.kind === 'sound'
                          ? track.automationLanes.map((lane) => (
                              <AutomationLaneEditor
                                key={lane.id}
                                track={track}
                                lane={lane}
                                durationMs={active.durationMs}
                                locale={locale}
                                selectedPointId={
                                  selection?.type === 'automation' && selection.laneId === lane.id
                                    ? selection.pointId
                                    : undefined
                                }
                                onAddPoint={addPoint}
                                onSelectPoint={selectAutomationPoint}
                                onUpdatePoint={updatePoint}
                                onRemovePoint={removePoint}
                                onBeginDrag={beginPointDrag}
                              />
                            ))
                          : null}
                      </div>
                    ))}

                    {active.codedSilences.map((silence) => (
                      <button
                        key={silence.id}
                        className="daw-coded-silence"
                        type="button"
                        data-selected={selection?.type === 'silence' && selection.id === silence.id}
                        style={{
                          left: (silence.startMs / 1_000) * pixelsPerSecond,
                          width: Math.max(16, (silence.durationMs / 1_000) * pixelsPerSecond),
                        }}
                        aria-label={`${silence.label}, ${formatDuration(silence.startMs)} ${translate(locale, 'start')}, ${formatDuration(silence.durationMs)} ${translate(locale, 'duration')}`}
                        onPointerDown={(event) => beginTimedDrag(event, silence, 'silence')}
                        onFocus={() => setSelection({ type: 'silence', id: silence.id })}
                      >
                        <span>{silence.label}</span>
                      </button>
                    ))}

                    <span
                      ref={dawPlayheadRef}
                      className="daw-playhead"
                      style={{
                        left: 0,
                        transform: `translate3d(${(playheadMs / 1_000) * pixelsPerSecond}px, 0, 0)`,
                      }}
                      aria-hidden="true"
                    />
                  </div>
                </div>
              </div>

              {selectedAutomation && selection?.type === 'automation' ? (
                <div className="daw-clip-inspector workstation-cue-inspector automation-inspector">
                  <div className="daw-selection-summary">
                    <span style={{ background: TRACK_COLORS.sound }} />
                    <div>
                      <small>{translate(locale, 'automationPoint')}</small>
                      <strong>
                        {automationParameterLabel(
                          soundTracks
                            .find((track) => track.id === selection.trackId)
                            ?.automationLanes.find((lane) => lane.id === selection.laneId)
                            ?.parameter ?? 'volume',
                          locale,
                        )}
                      </strong>
                    </div>
                  </div>
                  <NumberField
                    label={translate(locale, 'time')}
                    value={selectedAutomation.timeMs / 1_000}
                    min={0}
                    max={durationMs / 1_000}
                    onChange={(value) =>
                      updateAutomationPoint(
                        selection.trackId,
                        selection.laneId,
                        selection.pointId,
                        { timeMs: value * 1_000 },
                      )
                    }
                  />
                  <NumberField
                    label={translate(locale, 'value')}
                    value={selectedAutomation.value}
                    min={
                      SOUND_AUTOMATION_LIMITS[
                        soundTracks
                          .find((track) => track.id === selection.trackId)
                          ?.automationLanes.find((lane) => lane.id === selection.laneId)
                          ?.parameter ?? 'volume'
                      ].min
                    }
                    max={
                      SOUND_AUTOMATION_LIMITS[
                        soundTracks
                          .find((track) => track.id === selection.trackId)
                          ?.automationLanes.find((lane) => lane.id === selection.laneId)
                          ?.parameter ?? 'volume'
                      ].max
                    }
                    onChange={(value) =>
                      updateAutomationPoint(
                        selection.trackId,
                        selection.laneId,
                        selection.pointId,
                        { value },
                      )
                    }
                  />
                  <button
                    className="daw-normalize"
                    type="button"
                    onClick={() =>
                      removeAutomationPoint(selection.trackId, selection.laneId, selection.pointId)
                    }
                  >
                    <Trash2 aria-hidden="true" />
                    {translate(locale, 'removePoint')}
                  </button>
                </div>
              ) : selectedCue || selectedSilence ? (
                <div className="daw-clip-inspector workstation-cue-inspector">
                  <div className="daw-selection-summary">
                    <span
                      style={{
                        background:
                          selectedCue?.kind === 'text'
                            ? TRACK_COLORS.text
                            : selectedCue?.kind === 'listening'
                              ? TRACK_COLORS.listening
                              : selectedCue?.kind === 'sound'
                                ? TRACK_COLORS.sound
                                : '#878b84',
                      }}
                    />
                    <div>
                      <small>{translate(locale, 'selectedCue')}</small>
                      <strong>
                        {cueLabel(
                          selectedCue ?? selectedSilence!,
                          noteById,
                          listeningById,
                          audioById,
                          locale,
                        )}
                      </strong>
                    </div>
                  </div>
                  {selectedCue?.kind === 'listening' &&
                    selectedListeningLatest &&
                    selectedListeningLatest.id !== selectedCue.listeningRecordId && (
                      <div className="daw-listening-revision">
                        <p>{translate(locale, 'thisCuePreservesAnEarlierListening')}</p>
                        <button
                          className="button button--quiet"
                          type="button"
                          onClick={() =>
                            updateCue(selectedCue.id, (cue) =>
                              cue.kind === 'listening'
                                ? {
                                    ...cue,
                                    listeningRecordId: selectedListeningLatest.id,
                                    sourceRevision: selectedListeningLatest.revision,
                                  }
                                : cue,
                            )
                          }
                        >
                          {translate(locale, 'relinkExplicitlyToCurrentVersion')}
                        </button>
                      </div>
                    )}
                  <NumberField
                    label={translate(locale, 'composerStart')}
                    value={(selectedCue?.startMs ?? selectedSilence!.startMs) / 1_000}
                    min={0}
                    onChange={(value) => {
                      if (selectedCue) updateCueTiming(selectedCue, { startMs: value * 1_000 })
                      else updateSilenceTiming(selectedSilence!, { startMs: value * 1_000 })
                    }}
                  />
                  <NumberField
                    label={translate(locale, 'duration')}
                    value={(selectedCue?.durationMs ?? selectedSilence!.durationMs) / 1_000}
                    min={selectedCue?.kind === 'sound' ? 0.001 : 0.1}
                    max={
                      selectedCue?.kind === 'sound' && selectedSoundAssetDuration !== undefined
                        ? Math.max(
                            0.001,
                            (selectedSoundAssetDuration - selectedCue.sourceStartMs) / 1_000,
                          )
                        : undefined
                    }
                    onChange={(value) => {
                      if (selectedCue) updateCueTiming(selectedCue, { durationMs: value * 1_000 })
                      else updateSilenceTiming(selectedSilence!, { durationMs: value * 1_000 })
                    }}
                  />
                  {selectedCue?.kind === 'sound' ? (
                    <>
                      <NumberField
                        label={translate(locale, 'sourceIn')}
                        value={selectedCue.sourceStartMs / 1_000}
                        min={0}
                        max={
                          selectedSoundAssetDuration === undefined
                            ? undefined
                            : Math.max(0, (selectedSoundAssetDuration - 1) / 1_000)
                        }
                        onChange={(value) =>
                          updateCue(selectedCue.id, (cue) =>
                            cue.kind === 'sound'
                              ? clampSoundCueSource(
                                  cue,
                                  Math.round(value * 1_000),
                                  audioById.get(cue.audioAssetId)?.asset.durationMs,
                                )
                              : cue,
                          )
                        }
                      />
                      <NumberField
                        label={`${translate(locale, 'gain')} ${cueLabel(selectedCue, noteById, listeningById, audioById, locale)}`}
                        value={runtimeForCue(selectedCue.id, activeRuntime).gainDb}
                        min={-24}
                        max={12}
                        onChange={(gainDb) => updateCueRuntime(selectedCue.id, { gainDb })}
                      />
                      <button
                        className="daw-cue-mute"
                        type="button"
                        aria-label={`${translate(locale, 'muteCue')} ${cueLabel(selectedCue, noteById, listeningById, audioById, locale)}`}
                        aria-pressed={runtimeForCue(selectedCue.id, activeRuntime).muted}
                        data-active={runtimeForCue(selectedCue.id, activeRuntime).muted}
                        onClick={() =>
                          updateCueRuntime(selectedCue.id, {
                            muted: !runtimeForCue(selectedCue.id, activeRuntime).muted,
                          })
                        }
                      >
                        M
                      </button>
                    </>
                  ) : null}
                  <button className="daw-normalize" type="button" onClick={removeSelection}>
                    <Trash2 aria-hidden="true" />
                    {translate(locale, 'removeCue')}
                  </button>
                </div>
              ) : null}

              <div className="daw-status-bar">
                <span>
                  <AudioLines aria-hidden="true" />
                  {translate(locale, 'listeningScore')}
                </span>
                <span>
                  {active.tracks.length} {translate(locale, 'tracks')}
                </span>
                <span>
                  {allCues.length}{' '}
                  {translate(locale, allCues.length === 1 ? 'cueWord' : 'cueWords')} ·{' '}
                  {active.codedSilences.length} {translate(locale, 'codedSilences')}
                </span>
                <span>{dragStatus || translate(locale, 'spacePlayNudge')}</span>
                <span className="daw-status-duration">
                  {translate(locale, 'length')} {formatDuration(durationMs)}
                </span>
              </div>
              <span className="sr-only" aria-live="polite">
                {dragStatus}
              </span>
            </div>
          </div>
        ) : (
          <ComposerShowcase
            active={active}
            locale={locale}
            durationMs={durationMs}
            playheadMs={playheadMs}
            showcaseState={showcaseState}
            showcaseAudibleSoundCues={showcaseAudibleSoundCues}
            activeMixerChannelCount={activeMixerChannelCount}
            activeTextCues={activeTextCues}
            activeListeningCues={activeListeningCues}
            activeSilences={activeSilences}
            allCues={allCues}
            noteById={noteById}
            listeningById={listeningById}
            audioById={audioById}
            mediaErrors={mediaErrors}
            showcaseTimeRef={showcaseTimeRef}
            showcasePlayheadRef={showcasePlayheadRef}
            onOpenItem={onOpenItem}
            onSeek={seek}
            onSeekTo={seekTo}
          />
        )}
      </div>
    </section>
  )
}
