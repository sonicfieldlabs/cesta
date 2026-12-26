import {
  Activity,
  BookmarkPlus,
  Gauge,
  Mic,
  MicOff,
  Pause,
  Play,
  RefreshCw,
  Square,
} from 'lucide-react'
import { recorderMessage } from './recorderMessage.js'
import { useDraftGuard } from '../../components/draftGuard.js'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { reviewedVisibility, type CaptureAudience } from '../create/captureAudience.js'
import { useTakeLocation } from './useTakeLocation.js'
import {
  captureDefaults,
  type Activity as CestaActivity,
  type Locale,
  type Project,
  type ProjectTemplate,
  type StableId,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
import {
  averageCalibrationReadings,
  CALIBRATION_MAX_SPREAD_DB,
  CALIBRATION_WINDOW_SECONDS,
  MAX_REFERENCE_SPL,
  MIN_REFERENCE_SPL,
  parseReferenceSpl,
  clearMicCalibration,
  getMicCalibration,
  saveMicCalibration,
  type MicCalibration,
} from './levels.js'
import {
  FieldRecorderSession,
  listAudioInputs,
  LosslessCaptureUnavailableError,
  recoverStoredTake,
  type AudioInputOption,
  type CaptureFormat,
  type FieldMarker,
  type FieldTake,
  type RecorderStorageIssue,
} from './recorderEngine.js'
import { LEVEL_BLOCK_MS } from './captureWorkletSource.js'
import { createLiveMeterBus, formatRecorderClock } from './liveMeterBus.js'
import { RecorderLiveMeter } from './RecorderLiveMeter.js'
import { RecorderCalibrationPanel } from './RecorderCalibrationPanel.js'
import { RecorderReviewPanel } from './RecorderReviewPanel.js'
import {
  deleteStoredTake,
  scanStoredTakes,
  pruneEmptyStoredTakes,
  subscribeTakeStore,
  type StoredTake,
  type TakeCoordinates,
  type TakeReview,
} from './takeStore.js'
import { loadBirdnetConfig } from '../bioacoustics/birdnetConfig.js'
import { birdnetAnalysisAvailable } from '../bioacoustics/birdnetManifest.js'
import { decodeAudioUrlToPcm, runBirdnetAnalysis } from '../bioacoustics/birdnetRunner.js'
import { getBirdnetInstallStatus } from '../bioacoustics/birdnetStorage.js'
import type { BirdnetAnalysisResult } from '../bioacoustics/birdnetLogic.js'
import { localeTag } from '../../utils.js'

export interface FieldTakeSavePayload extends CaptureAudience {
  take: FieldTake
  title: string
  projectId: StableId
  activityId?: StableId
  notes: string
  coordinates?: Required<TakeCoordinates>
  machineProcessingAllowed?: boolean
  birdnetAnalysis?: BirdnetAnalysisResult
}

export interface FieldRecorderViewProps {
  projects: Project[]
  projectTemplates?: ProjectTemplate[]
  activities: CestaActivity[]
  locale: Locale
  onSaveTake: (payload: FieldTakeSavePayload) => Promise<void>
  /** True while a recording is in progress or a stopped take is not yet saved. */
  onBusyChange?: (busy: boolean) => void
}

type RecorderPhase = 'idle' | 'monitoring' | 'recording' | 'paused' | 'review'

function phaseAnnouncement(phase: RecorderPhase, locale: Locale): string {
  switch (phase) {
    case 'monitoring':
      return translate(locale, 'recorderStatusMonitoring')
    case 'recording':
      return translate(locale, 'recorderStatusRecording')
    case 'paused':
      return translate(locale, 'recorderStatusPaused')
    case 'review':
      return translate(locale, 'recorderStatusReview')
    default:
      return ''
  }
}

export function FieldRecorderView({
  projects,
  projectTemplates,
  activities,
  locale,
  onSaveTake,
  onBusyChange,
}: FieldRecorderViewProps) {
  const [phase, setPhase] = useState<RecorderPhase>('idle')
  const [devices, setDevices] = useState<AudioInputOption[]>([])
  const [selectedDeviceId, setSelectedDeviceId] = useState('')
  const [channels, setChannels] = useState<1 | 2>(1)
  const [format, setFormat] = useState<CaptureFormat>('wav')
  const [rawAudio, setRawAudio] = useState(true)
  const [micLabel, setMicLabel] = useState('')
  const [sampleRate, setSampleRate] = useState(48_000)
  const [meterBus] = useState(createLiveMeterBus)
  const [markers, setMarkers] = useState<FieldMarker[]>([])
  const [markerDraft, setMarkerDraft] = useState('')
  const [calibrationOpen, setCalibrationOpen] = useState(false)
  const [referenceSpl, setReferenceSpl] = useState('94.0')
  const [calibration, setCalibration] = useState<MicCalibration | null>(null)
  const [calibrating, setCalibrating] = useState(false)
  const calibrationCleanup = useRef<(() => void) | null>(null)
  const cancelCalibration = useCallback(() => {
    calibrationCleanup.current?.()
    calibrationCleanup.current = null
    setCalibrating(false)
  }, [])
  const [take, setTake] = useState<FieldTake | null>(null)
  const [title, setTitle] = useState('')
  const [selectedProjectId, setProjectId] = useState<StableId>(
    () => projects[0]?.id ?? ('' as StableId),
  )
  const projectId =
    selectedProjectId && projects.some((project) => project.id === selectedProjectId)
      ? selectedProjectId
      : (projects[0]?.id ?? ('' as StableId))
  const [activityId, setActivityId] = useState('')
  const [notes, setNotes] = useState('')
  const location = useTakeLocation()
  const { coordinates, locating } = location
  const [audience, setAudience] = useState<CaptureAudience>({})
  const project = projects.find((candidate) => candidate.id === projectId)
  const activity = activities.find(
    (candidate) => candidate.id === activityId && candidate.projectId === projectId,
  )
  const defaults = captureDefaults(
    project,
    activity,
    projectTemplates?.find((template) => template.projectId === projectId),
  )
  const visibility = reviewedVisibility(defaults.visibility, audience.visibility)
  const recordVisibility = reviewedVisibility(visibility, audience.recordVisibility)
  const [birdnetInstalled, setBirdnetInstalled] = useState(false)
  const [machineAllowed, setMachineAllowed] = useState(false)
  const [birdnetRunning, setBirdnetRunning] = useState(false)
  const [birdnetResult, setBirdnetResult] = useState<BirdnetAnalysisResult | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [storageNotice, setStorageNotice] = useState('')
  const [recoverableTakes, setRecoverableTakes] = useState<StoredTake[]>([])
  const [recovering, setRecovering] = useState<string | null>(null)

  const [occupied, setOccupied] = useState(false)
  const [limit, setLimit] = useState<number>()
  const [space, setSpace] = useState<StorageEstimate>()
  const request = useRef(0)
  const mounted = useRef(true)
  const opening = useRef(false)
  const committing = useRef(false)
  const stopping = useRef(false)
  const interrupt = useRef<(reason: 'limit' | 'disconnected') => void>(() => undefined)
  const sessionRef = useRef<FieldRecorderSession | null>(null)
  const getSession = useCallback(() => sessionRef.current, [])
  // The transport swaps its buttons with each phase; a keyboard user who pressed one keeps focus
  // in the transport (or on the review heading) instead of falling back to the page.
  const transportRef = useRef<HTMLDivElement>(null)
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const transportFocusRef = useRef(false)
  const phaseRef = useRef<RecorderPhase>(phase)

  useEffect(() => {
    phaseRef.current = phase
  }, [phase])

  useDraftGuard(false, undefined, saving)
  const busy = phase === 'recording' || phase === 'paused' || (phase === 'review' && take !== null)
  useEffect(() => {
    onBusyChange?.(busy)
    return () => onBusyChange?.(false)
  }, [busy, onBusyChange])

  const refreshRecoverableTakes = useCallback(async () => {
    try {
      await pruneEmptyStoredTakes()
      const { available, active } = await scanStoredTakes()
      if (!mounted.current || phaseRef.current !== 'idle') return
      setOccupied(active > 0)
      setRecoverableTakes(available.filter((t) => t.totalFrames > 0))
    } catch {
      setStorageNotice(translate(locale, 'recorderJournalError'))
    }
  }, [locale])

  const previewFile = take?.file
  const previewUrl = useMemo(
    () => (previewFile ? URL.createObjectURL(previewFile) : undefined),
    [previewFile],
  )

  useEffect(() => {
    if (!previewUrl) return
    return () => URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  useEffect(() => {
    if (phase !== 'idle') return
    void Promise.resolve().then(refreshRecoverableTakes)
    const unsubscribe = subscribeTakeStore(() => void refreshRecoverableTakes())
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshRecoverableTakes()
    }
    const onFocus = () => void refreshRecoverableTakes()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onFocus)
    void navigator.storage
      ?.estimate?.()
      .then(setSpace)
      .catch(() => undefined)
    return () => {
      unsubscribe()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onFocus)
    }
  }, [phase, refreshRecoverableTakes])

  useEffect(() => {
    if (phase !== 'idle' || !occupied) return
    // Slow fallback only while another tab holds an active recording lease in case it crashes
    // without posting a release broadcast.
    const timer = window.setInterval(() => void refreshRecoverableTakes(), 15_000)
    return () => window.clearInterval(timer)
  }, [occupied, phase, refreshRecoverableTakes])

  const pendingReviewRef = useRef<{
    lease: NonNullable<FieldTake['lease']>
    payload: {
      markers: FieldMarker[]
      review: TakeReview
    }
  } | null>(null)
  useEffect(() => {
    const lease = take?.lease
    return () => {
      const pending = pendingReviewRef.current
      if (pending && pending.lease === lease) {
        pendingReviewRef.current = null
        if (!committing.current) void pending.lease.update(pending.payload).catch(() => undefined)
      }
      if (!committing.current) void lease?.release().catch(() => undefined)
    }
  }, [take?.lease])
  useEffect(() => {
    if (!take?.lease) {
      pendingReviewRef.current = null
      return
    }
    const lease = take.lease
    const payload = {
      markers: take.markers,
      review: {
        title,
        notes,
        coordinates: coordinates ?? null,
        projectId,
        activityId,
        ...(audience.visibility ? { visibility } : {}),
        recordVisibility,
      },
    }
    pendingReviewRef.current = { lease, payload }
    const timer = window.setTimeout(() => {
      if (pendingReviewRef.current?.lease === lease) {
        pendingReviewRef.current = null
      }
      void lease
        .update(payload)
        .catch(() => setStorageNotice(translate(locale, 'recorderJournalError')))
    }, 300)
    return () => {
      window.clearTimeout(timer)
    }
  }, [
    take,
    title,
    notes,
    coordinates,
    projectId,
    activityId,
    locale,
    audience.visibility,
    visibility,
    recordVisibility,
  ])

  useEffect(() => {
    mounted.current = true
    void listAudioInputs()
      .then(setDevices)
      .catch(() => undefined)
    if (birdnetAnalysisAvailable()) {
      void getBirdnetInstallStatus()
        .then((status) => {
          if (mounted.current) setBirdnetInstalled(status.installed)
        })
        .catch(() => undefined)
    }
    return () => {
      mounted.current = false
      calibrationCleanup.current?.()
      calibrationCleanup.current = null
      void sessionRef.current?.close()
    }
  }, [])

  useEffect(() => {
    if (phase !== 'recording' && phase !== 'paused') return
    sessionRef.current?.setTakeMarkers(markers)
  }, [markers, phase])

  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      transportFocusRef.current =
        target instanceof Node && Boolean(transportRef.current?.contains(target))
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [])

  useLayoutEffect(() => {
    if (!transportFocusRef.current) return
    const active = document.activeElement
    // Only focus lost with a removed button moves; focus still on an element stays where it is.
    if (active && active !== document.body) return
    if (phase === 'review') reviewHeadingRef.current?.focus()
    else {
      const transport = transportRef.current
      const target =
        transport?.querySelector<HTMLElement>('.button--primary') ??
        transport?.querySelector<HTMLElement>('button:not([disabled])')
      target?.focus()
    }
  }, [phase])

  function describeStorageIssue(issue: RecorderStorageIssue): string {
    if (issue.kind === 'unavailable') {
      return translate(locale, 'thisBrowserOffersNoLocalStorage')
    }
    if (issue.quotaExceeded) {
      return translate(locale, 'noSpaceLeftForTheTake')
    }
    return translate(locale, 'theTakeSSafetyCopyFailed', { message: issue.message })
  }

  // Keyboard shortcut 'M' to drop a field marker while recording
  useEffect(() => {
    if (phase !== 'recording') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'm' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      event.preventDefault()
      const offsetMs = sessionRef.current?.getElapsedMs() ?? 0
      setMarkers((current) => [
        ...current,
        {
          id: `mk-${Date.now()}-${current.length}`,
          offsetMs,
          label: translate(locale, 'markerNumber', { number: current.length + 1 }),
        },
      ])
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [locale, phase])

  /**
   * Opens (or reopens) the monitor. Changes to the input while monitoring pass their new value
   * here, so the reopened stream uses it.
   */
  async function armMicrophone(
    input: { deviceId?: string; channels?: 1 | 2; rawAudio?: boolean } = {},
  ) {
    if (opening.current || recovering) return false
    cancelCalibration()
    setMicLabel('')
    setCalibration(null)
    opening.current = true
    setError('')
    setNotice('')
    try {
      const session =
        sessionRef.current ??
        new FieldRecorderSession({
          onMeter: meterBus.emit,
          onError: setError,
          onInterrupt: (reason) => interrupt.current(reason),
          onStorageIssue: (issue) => setStorageNotice(describeStorageIssue(issue)),
        })
      sessionRef.current = session
      const info = await session.openMonitor({
        deviceId: (input.deviceId ?? selectedDeviceId) || undefined,
        channels: input.channels ?? channels,
        rawAudio: input.rawAudio ?? rawAudio,
      })
      if (!mounted.current) {
        await session.close()
        return false
      }
      setMicLabel(info.micLabel)
      setSampleRate(info.sampleRate)
      setCalibration(getMicCalibration(info.micLabel))
      void listAudioInputs()
        .then(setDevices)
        .catch(() => undefined)
      if (format === 'wav' && !session.supportsLosslessCapture()) {
        setNotice(translate(locale, 'recorderWavUnavailable'))
      }
      setPhase('monitoring')
      phaseRef.current = 'monitoring'
      return true
    } catch (caught) {
      await closeMonitor()
      setError(recorderMessage(locale, caught))
      return false
    } finally {
      opening.current = false
    }
  }

  async function closeMonitor() {
    cancelCalibration()
    setMicLabel('')
    setCalibration(null)
    setNotice('')
    await sessionRef.current?.close()
    setPhase('idle')
    phaseRef.current = 'idle'
  }

  async function startRecording() {
    cancelCalibration()
    setError('')
    if (phase === 'idle' && !(await armMicrophone())) return
    if (opening.current || phaseRef.current !== 'monitoring') return
    opening.current = true
    const session = sessionRef.current
    if (!session) {
      opening.current = false
      return
    }
    try {
      clearReview()
      setMarkers([])
      setBirdnetResult(null)
      setMachineAllowed(false)
      setStorageNotice('')
      const started = await session.startRecording({ channels, format })
      if (!mounted.current) {
        await session.close()
        return
      }
      setLimit(started.seconds)
      if (started.channels < channels) setNotice(translate(locale, 'recorderMonoInput'))
      setPhase('recording')
      phaseRef.current = 'recording'
    } catch (caught) {
      await closeMonitor()
      setError(
        caught instanceof LosslessCaptureUnavailableError
          ? translate(locale, 'recorderWavUnavailable')
          : recorderMessage(locale, caught),
      )
    } finally {
      opening.current = false
    }
  }

  function togglePause() {
    const session = sessionRef.current
    if (!session) return
    if (phase === 'recording') {
      session.pauseRecording()
      setPhase('paused')
      phaseRef.current = 'paused'
    } else if (phase === 'paused') {
      session.resumeRecording()
      setPhase('recording')
      phaseRef.current = 'recording'
    }
  }

  function enterReview(captured: FieldTake) {
    const { review, ...audio } = captured
    setTake(audio)
    location.reset(review?.coordinates)
    if (review) {
      setNotes(review.notes)
      const project = projects.find((p) => p.id === review.projectId) ?? projects[0]
      setProjectId(project?.id ?? ('' as StableId))
      const restoredActivity = activities.find(
        (a) => a.id === review.activityId && a.projectId === project?.id,
      )
      setActivityId(restoredActivity?.id ?? '')
      if (review.projectId === project?.id && review.activityId === (restoredActivity?.id ?? '')) {
        const limit = captureDefaults(project, restoredActivity).visibility
        const restoredVisibility = reviewedVisibility(limit, review.visibility)
        setAudience({
          ...(review.visibility ? { visibility: restoredVisibility } : {}),
          recordVisibility: reviewedVisibility(restoredVisibility, review.recordVisibility),
        })
      }
    }
    setTitle(
      review?.title ??
        translate(locale, 'fieldRecordingAtTime', {
          time: captured.startedAt.toLocaleTimeString(localeTag(locale), {
            hour: '2-digit',
            minute: '2-digit',
          }),
        }),
    )
    if (captured.truncated) {
      setStorageNotice(translate(locale, 'theRecordingClosedWithoutTheAudio'))
    }
    setPhase('review')
    phaseRef.current = 'review'
  }

  async function stopRecording() {
    const session = sessionRef.current
    if (!session || stopping.current) return
    stopping.current = true
    try {
      const captured = await session.stopRecording(markers, calibration?.offsetDb ?? null)
      await session.close()
      if (!captured) {
        setError(translate(locale, 'recorderNoAudio'))
        setPhase('idle')
        phaseRef.current = 'idle'
        return
      }
      if (!mounted.current) {
        await captured.lease?.release()
        return
      }
      enterReview(captured)
    } catch (error) {
      await closeMonitor()
      setError(recorderMessage(locale, error))
    } finally {
      stopping.current = false
    }
  }
  useLayoutEffect(() => {
    interrupt.current = (reason) => {
      setError(translate(locale, reason === 'limit' ? 'recorderLimit' : 'recorderDisconnect'))
      if (phaseRef.current === 'recording' || phaseRef.current === 'paused') void stopRecording()
      else void closeMonitor()
    }
  })
  function clearReview() {
    request.current++
    location.reset()
    setAudience({})
    setTitle('')
    setNotes('')
    setMarkerDraft('')
    setMarkers([])
    setProjectId(projects[0]?.id ?? ('' as StableId))
    setActivityId('')
    setBirdnetResult(null)
    setMachineAllowed(false)
    setStorageNotice('')
    setLimit(undefined)
  }

  async function recoverTake(stored: StoredTake) {
    if (opening.current || recovering || phaseRef.current !== 'idle') return
    setRecovering(stored.id)
    setError('')
    try {
      const rebuilt = await recoverStoredTake(stored)
      if (!rebuilt) {
        await refreshRecoverableTakes()
        return
      }
      if (sessionRef.current) await closeMonitor()
      if (!mounted.current) {
        await rebuilt.lease?.release()
        return
      }
      clearReview()
      enterReview(rebuilt)
      setNotice(translate(locale, 'takeRecoveredFromItsLocalCopy'))
      setRecoverableTakes((current) => current.filter((entry) => entry.id !== stored.id))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setRecovering(null)
    }
  }

  function confirmDiscard(duration: number) {
    return window.confirm(
      translate(locale, 'recorderUnsavedDiscard', { time: formatRecorderClock(duration) }),
    )
  }
  async function discardStoredTake(stored: StoredTake) {
    if (!confirmDiscard((1000 * stored.totalFrames) / stored.sampleRate)) return
    try {
      await deleteStoredTake(stored)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
    await refreshRecoverableTakes()
  }

  async function discardTake() {
    if (!take || saving || !confirmDiscard(take.durationMs)) return
    try {
      await take.lease?.remove()
    } catch {
      setError(translate(locale, 'recorderJournalError'))
      return
    }
    clearReview()
    setTake(null)
    setBirdnetResult(null)
    setMachineAllowed(false)
    setStorageNotice('')
    setPhase('idle')
    phaseRef.current = 'idle'
    await refreshRecoverableTakes()
  }

  function dropMarker() {
    const offsetMs = sessionRef.current?.getElapsedMs() ?? 0
    const label =
      markerDraft.trim() || translate(locale, 'markerNumber', { number: markers.length + 1 })
    setMarkers((current) => [
      ...current,
      { id: `mk-${Date.now()}-${current.length}`, offsetMs, label },
    ])
    setMarkerDraft('')
  }

  function applyCalibration() {
    if (phaseRef.current !== 'monitoring' || opening.current || calibrationCleanup.current) return
    const refDb = parseReferenceSpl(referenceSpl)
    if (refDb === null) {
      setError(
        translate(locale, 'recorderCalibrationInvalid', {
          min: MIN_REFERENCE_SPL,
          max: MAX_REFERENCE_SPL,
        }),
      )
      return
    }
    const sameInput = sessionRef.current?.calibrationInputGuard()
    function interrupted() {
      cancelCalibration()
      setError(translate(locale, 'recorderCalibrationInterrupted'))
    }
    if (!sameInput?.() || document.hidden) {
      interrupted()
      return
    }
    setError('')
    setNotice('')
    setCalibrating(true)
    const readings: Array<number | null> = []
    const unsubscribe = meterBus.subscribe((reading) => {
      if (!sameInput()) interrupted()
      else readings.push(reading.rmsADbfs)
    })
    const timer = window.setTimeout(() => {
      if (!mounted.current || calibrationCleanup.current !== cleanup) return
      if (!sameInput() || document.hidden || phaseRef.current !== 'monitoring') {
        interrupted()
        return
      }
      cancelCalibration()
      // A stalled meter must not calibrate from the last few readings it delivered.
      if (readings.length < (CALIBRATION_WINDOW_SECONDS * 1000) / (2 * LEVEL_BLOCK_MS)) {
        setError(translate(locale, 'recorderCalibrationInterrupted'))
        return
      }
      finishCalibration(refDb, readings)
    }, CALIBRATION_WINDOW_SECONDS * 1000)
    document.addEventListener('visibilitychange', interrupted)
    window.addEventListener('pagehide', interrupted)
    navigator.mediaDevices?.addEventListener?.('devicechange', interrupted)
    function cleanup() {
      window.clearTimeout(timer)
      unsubscribe()
      document.removeEventListener('visibilitychange', interrupted)
      window.removeEventListener('pagehide', interrupted)
      navigator.mediaDevices?.removeEventListener?.('devicechange', interrupted)
    }
    calibrationCleanup.current = cleanup
  }

  function finishCalibration(refDb: number, readings: Array<number | null>) {
    const average = averageCalibrationReadings(readings)
    if (!average.ok) {
      setError(
        average.reason === 'unweighted'
          ? translate(locale, 'recorderCalibrationUnweighted')
          : average.reason === 'unsteady'
            ? translate(locale, 'recorderCalibrationUnsteady').replace(
                '{db}',
                String(CALIBRATION_MAX_SPREAD_DB),
              )
            : translate(locale, 'recorderCalibrationSilent'),
      )
      return
    }
    const next: MicCalibration = {
      micLabel,
      offsetDb: Math.round((refDb - average.dbfsA) * 10) / 10,
      referenceSplDb: refDb,
      calibratedAt: new Date().toISOString(),
      weighting: 'A',
      windowSeconds: CALIBRATION_WINDOW_SECONDS,
    }
    saveMicCalibration(next)
    setCalibration(next)
    setNotice(
      translate(locale, 'calibrationSavedOffsetDbDbForMicLabel', {
        offsetDb: next.offsetDb,
        micLabel: next.micLabel,
      }),
    )
  }

  async function runBirdnetOnTake() {
    if (!take || !machineAllowed || !birdnetAnalysisAvailable()) return
    const generation = request.current
    setBirdnetRunning(true)
    setError('')
    try {
      const cfg = loadBirdnetConfig()
      if (take.mimeType !== 'audio/wav' || !previewUrl) {
        throw new Error(translate(locale, 'birdnetRequiresLosslessWavPcmCapture'))
      }
      const decoded = await decodeAudioUrlToPcm(previewUrl)
      const analysis = await runBirdnetAnalysis({
        machineProcessingAllowed: machineAllowed,
        pcmSamples: decoded.samples,
        sampleRate: decoded.sampleRate,
        channels: decoded.channels,
        minConfidence: cfg.minConfidence,
        useGeoFilter: cfg.useGeoFilter,
        coordinates: coordinates ?? undefined,
        recordedAt: take.startedAt,
        locale,
      })
      if (generation === request.current) setBirdnetResult(analysis)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBirdnetRunning(false)
    }
  }

  async function saveTakeToLibrary(withoutLocation = false) {
    if (
      !take ||
      !projectId ||
      !title.trim() ||
      saving ||
      birdnetRunning ||
      (locating && !withoutLocation)
    )
      return
    if (withoutLocation) location.reset()
    setSaving(true)
    setError('')
    try {
      committing.current = true
      await onSaveTake({
        take,
        title: title.trim(),
        projectId,
        activityId: (activityId || undefined) as StableId | undefined,
        notes: notes.trim(),
        ...(!withoutLocation && coordinates ? { coordinates } : {}),
        ...(audience.visibility ? { visibility } : {}),
        recordVisibility,
        machineProcessingAllowed: machineAllowed,
        birdnetAnalysis: machineAllowed ? (birdnetResult ?? undefined) : undefined,
      })
      await take.lease?.remove().catch(() => setError(translate(locale, 'recorderCleanupFailed')))
      clearReview()
      setTake(null)
      setMarkers([])
      setNotes('')
      setBirdnetResult(null)
      setMachineAllowed(false)
      setStorageNotice('')
      setPhase('idle')
      phaseRef.current = 'idle'
      setNotice(translate(locale, 'takeSavedAsAnItemIn'))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : translate(locale, 'unableToCreateItem'))
    } finally {
      committing.current = false
      if (!mounted.current) await take.lease?.release().catch(() => undefined)
      setSaving(false)
    }
  }

  const latestMarker = markers[markers.length - 1]

  return (
    <section className="standard-page field-recorder-page">
      <header className="page-heading">
        <div>
          <span className="eyebrow">{translate(locale, 'fieldCapture')}</span>
          <h1>{translate(locale, 'recorder')}</h1>
          <p>{translate(locale, 'losslessPcmWavFieldRecorderWith')}</p>
        </div>
        <div className="heading-actions">
          <button
            type="button"
            className="button button--quiet"
            aria-expanded={calibrationOpen}
            onClick={() => {
              cancelCalibration()
              setCalibrationOpen((open) => !open)
            }}
          >
            <Gauge aria-hidden="true" /> {translate(locale, 'splCalibration')}
          </button>
        </div>
      </header>

      <p className="sr-only" role="status">
        {phaseAnnouncement(phase, locale)}
      </p>
      <p className="sr-only" role="status">
        {latestMarker
          ? translate(locale, 'recorderMarkerAnnouncement', {
              label: latestMarker.label,
              time: formatRecorderClock(latestMarker.offsetMs),
            })
          : ''}
      </p>

      {calibrationOpen && (
        <RecorderCalibrationPanel
          locale={locale}
          phase={phase}
          micLabel={micLabel}
          referenceSpl={referenceSpl}
          onReferenceSplChange={(value) => {
            cancelCalibration()
            setReferenceSpl(value)
          }}
          calibrating={calibrating}
          calibration={calibration}
          onApply={applyCalibration}
          onCancel={cancelCalibration}
          onClear={() => {
            cancelCalibration()
            if (!calibration) return
            clearMicCalibration(calibration.micLabel)
            setNotice('')
            setCalibration(null)
          }}
        />
      )}

      {occupied && phase === 'idle' && <p role="status">{translate(locale, 'recorderOther')}</p>}
      {recoverableTakes.length > 0 && phase === 'idle' && (
        <section className="recorder-panel recorder-recovery" aria-labelledby="recorder-recovery">
          <header>
            <h3 id="recorder-recovery">{translate(locale, 'unsavedTakes')}</h3>
            <p>{translate(locale, 'theseRecordingsStayedInThisBrowser')}</p>
          </header>
          <ul className="recorder-recovery__list">
            {recoverableTakes.map((stored) => (
              <li key={stored.id}>
                <div>
                  <strong>{new Date(stored.startedAt).toLocaleString(localeTag(locale))}</strong>
                  <small>
                    {formatRecorderClock(
                      Math.round((stored.totalFrames / stored.sampleRate) * 1000),
                    )}{' '}
                    · {stored.micLabel}
                    {stored.status === 'recording' ? ` · ${translate(locale, 'interrupted')}` : ''}
                  </small>
                </div>
                <div className="recorder-recovery__actions">
                  <button
                    type="button"
                    className="button button--primary"
                    disabled={recovering !== null}
                    onClick={() => void recoverTake(stored)}
                  >
                    {recovering === stored.id
                      ? translate(locale, 'recovering')
                      : translate(locale, 'recover')}
                  </button>
                  <button
                    type="button"
                    className="button button--quiet"
                    disabled={recovering !== null}
                    onClick={() => void discardStoredTake(stored)}
                  >
                    {translate(locale, 'studyDiscard')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {phase !== 'review' && (
        <section className="recorder-panel">
          <div className="recorder-config-grid">
            <label className="field">
              <span>{translate(locale, 'microphone')}</span>
              <div className="recorder-device-row">
                <select
                  value={selectedDeviceId}
                  disabled={phase === 'recording' || phase === 'paused'}
                  onChange={(event) => {
                    if (opening.current) return
                    setSelectedDeviceId(event.target.value)
                    if (phase === 'monitoring') void armMicrophone({ deviceId: event.target.value })
                  }}
                >
                  <option value="">{translate(locale, 'defaultMicrophone')}</option>
                  {devices.map((device) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={translate(locale, 'refreshMicrophones')}
                  onClick={() => void listAudioInputs().then(setDevices)}
                >
                  <RefreshCw aria-hidden="true" />
                </button>
              </div>
            </label>
            <label className="field">
              <span>{translate(locale, 'channels')}</span>
              <select
                value={String(channels)}
                disabled={phase === 'recording' || phase === 'paused'}
                onChange={(event) => {
                  if (opening.current) return
                  const next = Number(event.target.value) as 1 | 2
                  setChannels(next)
                  if (phase === 'monitoring') void armMicrophone({ channels: next })
                }}
              >
                <option value="1">{translate(locale, 'recorderMonoMix')}</option>
                <option value="2">{translate(locale, 'stereo')} (2 ch)</option>
              </select>
            </label>
            <label className="field">
              <span>{translate(locale, 'format')}</span>
              <select
                value={format}
                disabled={phase === 'recording' || phase === 'paused'}
                onChange={(event) => setFormat(event.target.value as CaptureFormat)}
              >
                <option value="wav">{translate(locale, 'wav16BitPcmLossless')}</option>
                <option value="webm">{translate(locale, 'webmOpusCompressed')}</option>
              </select>
            </label>
            <label className="rights-toggle">
              <input
                type="checkbox"
                checked={rawAudio}
                disabled={phase === 'recording' || phase === 'paused'}
                onChange={(event) => {
                  if (opening.current) return
                  setRawAudio(event.target.checked)
                  if (phase === 'monitoring') void armMicrophone({ rawAudio: event.target.checked })
                }}
              />
              <span>{translate(locale, 'rawSignalNoAgcNoiseSuppression')}</span>
            </label>
          </div>

          <RecorderLiveMeter
            locale={locale}
            phase={phase}
            format={format}
            channels={channels}
            sampleRate={sampleRate}
            limit={limit}
            space={space}
            calibration={calibration}
            meterBus={meterBus}
            getSession={getSession}
          />

          <div className="recorder-transport" ref={transportRef}>
            {phase === 'idle' && (
              <>
                <button
                  type="button"
                  className="button button--quiet"
                  onClick={() => void armMicrophone()}
                >
                  <Activity aria-hidden="true" /> {translate(locale, 'monitorMic')}
                </button>
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => void startRecording()}
                >
                  <Mic aria-hidden="true" /> {translate(locale, 'recordFromMicrophone')}
                </button>
              </>
            )}
            {phase === 'monitoring' && (
              <>
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => void startRecording()}
                >
                  <Mic aria-hidden="true" /> {translate(locale, 'startRecording')}
                </button>
                <button
                  type="button"
                  className="button button--quiet"
                  onClick={() => void closeMonitor()}
                >
                  <MicOff aria-hidden="true" /> {translate(locale, 'closeMic')}
                </button>
              </>
            )}
            {(phase === 'recording' || phase === 'paused') && (
              <>
                <button type="button" className="button button--quiet" onClick={togglePause}>
                  {phase === 'paused' ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
                  {phase === 'paused' ? translate(locale, 'resume') : translate(locale, 'pause')}
                </button>
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => void stopRecording()}
                >
                  <Square aria-hidden="true" /> {translate(locale, 'stopRecording')}
                </button>
                <div className="recorder-marker-bar">
                  <input
                    value={markerDraft}
                    aria-label={translate(locale, 'recorderMarkerNote')}
                    placeholder={translate(locale, 'quickMarkerNote')}
                    onChange={(event) => setMarkerDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        dropMarker()
                      }
                    }}
                  />
                  <button type="button" className="button button--quiet" onClick={dropMarker}>
                    <BookmarkPlus aria-hidden="true" /> {translate(locale, 'dropMarkerM')}
                  </button>
                </div>
              </>
            )}
          </div>

          {markers.length > 0 && (
            <ul className="recorder-markers-list">
              {markers.map((marker) => (
                <li key={marker.id}>
                  <code>{formatRecorderClock(marker.offsetMs)}</code>
                  <span>{marker.label}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {phase === 'review' && take && (
        <RecorderReviewPanel
          locale={locale}
          take={take}
          previewUrl={previewUrl}
          reviewHeadingRef={reviewHeadingRef}
          title={title}
          onTitleChange={setTitle}
          projectId={projectId}
          projects={projects}
          onProjectChange={(id) => {
            setProjectId(id)
            setActivityId('')
            setAudience({})
          }}
          activityId={activityId}
          activities={activities}
          onActivityChange={(id) => {
            setActivityId(id)
            setAudience({})
          }}
          audience={audience}
          onAudienceChange={setAudience}
          activityLimit={Boolean(activity && project?.defaultVisibility === 'project')}
          audienceLimit={defaults.visibility}
          locationPolicy={visibility === 'private' ? 'hidden' : defaults.publicLocationPolicy}
          notes={notes}
          onNotesChange={setNotes}
          location={location}
          onSaveWithoutLocation={() => void saveTakeToLibrary(true)}
          birdnetInstalled={birdnetInstalled}
          machineAllowed={machineAllowed}
          onMachineAllowedChange={(allowed) => {
            setMachineAllowed(allowed)
            if (!allowed) setBirdnetResult(null)
          }}
          birdnetRunning={birdnetRunning}
          birdnetResult={birdnetResult}
          onRunBirdnet={() => void runBirdnetOnTake()}
          saving={saving}
          onDiscard={() => void discardTake()}
          onSave={() => void saveTakeToLibrary()}
          onUpdateMarkerLabel={(markerId, label) =>
            setTake((current) =>
              current
                ? {
                    ...current,
                    markers: current.markers.map((entry) =>
                      entry.id === markerId ? { ...entry, label } : entry,
                    ),
                  }
                : current,
            )
          }
          onRemoveMarker={(markerId) =>
            setTake((current) =>
              current
                ? {
                    ...current,
                    markers: current.markers.filter((entry) => entry.id !== markerId),
                  }
                : current,
            )
          }
        />
      )}

      {storageNotice && (
        <p className="recorder-storage-notice" role="status">
          {storageNotice}
        </p>
      )}
      {notice && (
        <p className="birdnet-notice" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
