import { FocusedAudio } from '../../playback/FocusedAudio.js'
import {
  Activity,
  Bird,
  BookmarkPlus,
  Download,
  Gauge,
  MapPin,
  Mic,
  MicOff,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Square,
  Trash2,
} from 'lucide-react'
import { recorderMessage } from './recorderMessage.js'
import { takeCapacity } from './wavEncoder.js'
import { useDraftGuard } from '../../components/draftGuard.js'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Activity as CestaActivity, Locale, Project, StableId } from '@cesta/domain'
import { getLocalizedText, translate } from '@cesta/i18n'
import {
  averageCalibrationReadings,
  CALIBRATION_MAX_SPREAD_DB,
  CALIBRATION_WINDOW_SECONDS,
  clearMicCalibration,
  FLOOR_DB,
  formatDbfs,
  formatHz,
  formatWeightedLevel,
  getMicCalibration,
  meterFraction,
  saveMicCalibration,
  spectrumSummary,
  type MicCalibration,
  type SpectrumBand,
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
  type LiveMeterReading,
  type RecorderStorageIssue,
} from './recorderEngine.js'
import { LEVEL_BLOCK_MS } from './captureWorkletSource.js'
import {
  deleteStoredTake,
  scanStoredTakes,
  pruneEmptyStoredTakes,
  subscribeTakeStore,
  type StoredTake,
} from './takeStore.js'
import { loadBirdnetConfig } from '../bioacoustics/birdnetConfig.js'
import { birdnetAnalysisAvailable } from '../bioacoustics/birdnetManifest.js'
import { decodeAudioUrlToPcm, runBirdnetAnalysis } from '../bioacoustics/birdnetRunner.js'
import { getBirdnetInstallStatus } from '../bioacoustics/birdnetStorage.js'
import type { BirdnetAnalysisResult } from '../bioacoustics/birdnetLogic.js'
import { localeTag } from '../../utils.js'

export interface FieldTakeSavePayload {
  take: FieldTake
  title: string
  projectId: StableId
  activityId?: StableId
  notes: string
  coordinates?: { lat: number; lng: number; accuracyM?: number }
  machineProcessingAllowed?: boolean
  birdnetAnalysis?: BirdnetAnalysisResult
}

export interface FieldRecorderViewProps {
  projects: Project[]
  activities: CestaActivity[]
  locale: Locale
  onSaveTake: (payload: FieldTakeSavePayload) => Promise<void>
  /** True while a recording is in progress or a stopped take is not yet saved. */
  onBusyChange?: (busy: boolean) => void
}

type RecorderPhase = 'idle' | 'monitoring' | 'recording' | 'paused' | 'review'

const VISUALIZER_WIDTH = 760
const VISUALIZER_HEIGHT = 148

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

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = String(totalSec % 60).padStart(2, '0')
  return hours > 0
    ? `${hours}:${String(mins).padStart(2, '0')}:${secs}`
    : `${String(mins).padStart(2, '0')}:${secs}`
}

export function FieldRecorderView({
  projects,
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
  const [meter, setMeter] = useState<LiveMeterReading>({
    peakDbfs: [FLOOR_DB],
    rmsDbfs: [FLOOR_DB],
    rmsADbfs: null,
    clip: [false],
    recordedFrames: 0,
  })
  // The fallback (non-worklet) meter has no A-weighting filter and reports plain RMS only.
  const liveLevelUnweighted = meter.rmsADbfs === null && (meter.rmsDbfs[0] ?? FLOOR_DB) > FLOOR_DB
  const [bands, setBands] = useState<SpectrumBand[]>([])
  const [dominantHz, setDominantHz] = useState<number | null>(null)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [markers, setMarkers] = useState<FieldMarker[]>([])
  const [markerDraft, setMarkerDraft] = useState('')
  const [calibrationOpen, setCalibrationOpen] = useState(false)
  const [referenceSpl, setReferenceSpl] = useState('94.0')
  const [calibration, setCalibration] = useState<MicCalibration | null>(null)
  const [calibrating, setCalibrating] = useState(false)
  // A-weighted readings collected during a calibration window (null = unweighted reading).
  const calibrationReadings = useRef<Array<number | null> | null>(null)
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
  const [coordinates, setCoordinates] = useState<{
    lat: number
    lng: number
    accuracyM?: number
  } | null>(null)
  const [locating, setLocating] = useState(false)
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
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // The transport swaps its buttons with each phase; a keyboard user who pressed one keeps focus
  // in the transport (or on the review heading) instead of falling back to the page.
  const transportRef = useRef<HTMLDivElement>(null)
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const transportFocusRef = useRef(false)
  const rafRef = useRef<number>(0)
  const timerRef = useRef<number | null>(null)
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
      review: {
        title: string
        notes: string
        coordinates: { lat: number; lng: number; accuracyM?: number } | null
        projectId: StableId
        activityId: string
      }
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
      review: { title, notes, coordinates, projectId, activityId },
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
  }, [take, title, notes, coordinates, projectId, activityId, locale])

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
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current)
      if (timerRef.current !== null) window.clearInterval(timerRef.current)
      mounted.current = false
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

  const elapsedMsRef = useRef(elapsedMs)
  useEffect(() => {
    elapsedMsRef.current = elapsedMs
  }, [elapsedMs])

  // Keyboard shortcut 'M' to drop a field marker while recording
  useEffect(() => {
    if (phase !== 'recording') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'm' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      event.preventDefault()
      const offsetMs = sessionRef.current?.getElapsedMs() ?? elapsedMsRef.current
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

  function startVisualizerLoop() {
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
    const canvas = canvasRef.current
    const session = sessionRef.current
    if (!canvas || !session) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const analyser = session.getAnalyser()
    if (!analyser) return

    const freqData = new Float32Array(analyser.frequencyBinCount)
    const timeData = new Float32Array(analyser.fftSize)
    let tickCount = 0
    // Draw in CSS pixels on a backing store sized for the display's pixel ratio.
    const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    const width = canvas.clientWidth || VISUALIZER_WIDTH
    const height = canvas.clientHeight || VISUALIZER_HEIGHT
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)

    const draw = () => {
      if (phaseRef.current === 'idle' || phaseRef.current === 'review') return
      analyser.getFloatFrequencyData(freqData)
      analyser.getFloatTimeDomainData(timeData)

      ctx.fillStyle = '#141513'
      ctx.fillRect(0, 0, width, height)

      // Subtle spectrum bars in background
      const barCount = 64
      const barWidth = width / barCount
      ctx.fillStyle = 'rgba(127, 212, 183, 0.25)'
      for (let i = 0; i < barCount; i += 1) {
        const binIndex = Math.floor(Math.pow(i / barCount, 2) * (freqData.length * 0.6))
        const db = freqData[binIndex] ?? -100
        const norm = Math.max(0, Math.min(1, (db + 96) / 96))
        const barH = norm * height
        ctx.fillRect(i * barWidth, height - barH, Math.max(1, barWidth - 1), barH)
      }

      // Live waveform trace
      ctx.beginPath()
      ctx.strokeStyle = phaseRef.current === 'recording' ? '#e26a5b' : '#7fd4b7'
      ctx.lineWidth = 1.6
      const step = Math.max(1, Math.floor(timeData.length / width))
      for (let x = 0; x < Math.ceil(width); x += 1) {
        const sample = timeData[x * step] ?? 0
        const y = height * 0.5 - sample * (height * 0.42)
        if (x === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.stroke()

      tickCount += 1
      if (tickCount % 6 === 0) {
        const summary = spectrumSummary(freqData, session.getSampleRate())
        setBands(summary.bands)
        setDominantHz(summary.dominantHz)
      }

      rafRef.current = window.requestAnimationFrame(draw)
    }

    rafRef.current = window.requestAnimationFrame(draw)
  }

  /**
   * Opens (or reopens) the monitor. Changes to the input while monitoring pass their new value
   * here, so the reopened stream uses it.
   */
  async function armMicrophone(
    input: { deviceId?: string; channels?: 1 | 2; rawAudio?: boolean } = {},
  ) {
    if (opening.current || recovering) return false
    opening.current = true
    setError('')
    setNotice('')
    try {
      const session =
        sessionRef.current ??
        new FieldRecorderSession({
          onMeter: (reading) => {
            calibrationReadings.current?.push(reading.rmsADbfs)
            setMeter(reading)
          },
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
      startVisualizerLoop()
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
    if (rafRef.current) window.cancelAnimationFrame(rafRef.current)
    if (timerRef.current !== null) window.clearInterval(timerRef.current)
    await sessionRef.current?.close()
    setPhase('idle')
    phaseRef.current = 'idle'
    setBands([])
    setDominantHz(null)
  }

  async function startRecording() {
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
      setElapsedMs(0)
      const started = await session.startRecording({ channels, format })
      if (!mounted.current) {
        await session.close()
        return
      }
      setLimit(started.seconds)
      if (started.channels < channels) setNotice(translate(locale, 'recorderMonoInput'))
      setPhase('recording')
      phaseRef.current = 'recording'
      if (timerRef.current !== null) window.clearInterval(timerRef.current)
      timerRef.current = window.setInterval(() => {
        setElapsedMs(session.getElapsedMs())
      }, 200)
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
    setTake(captured)
    const review = captured.review
    if (review) {
      setCoordinates(review.coordinates)
      setNotes(review.notes)
      const project = projects.find((p) => p.id === review.projectId) ?? projects[0]
      setProjectId(project?.id ?? ('' as StableId))
      setActivityId(
        activities.find((a) => a.id === review.activityId && a.projectId === project?.id)?.id ?? '',
      )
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
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current)
        timerRef.current = null
      }
      const captured = await session.stopRecording(markers, calibration?.offsetDb ?? null)
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current)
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
    setLocating(false)
    setCoordinates(null)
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
      translate(locale, 'recorderUnsavedDiscard', { time: formatClock(duration) }),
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
    const offsetMs = sessionRef.current?.getElapsedMs() ?? elapsedMs
    const label =
      markerDraft.trim() || translate(locale, 'markerNumber', { number: markers.length + 1 })
    setMarkers((current) => [
      ...current,
      { id: `mk-${Date.now()}-${current.length}`, offsetMs, label },
    ])
    setMarkerDraft('')
  }

  function applyCalibration() {
    const refDb = Number(referenceSpl)
    if (!Number.isFinite(refDb)) {
      setError(translate(locale, 'recorderCalibrationSilent'))
      return
    }
    setError('')
    setCalibrating(true)
    calibrationReadings.current = []
    window.setTimeout(() => {
      const readings = calibrationReadings.current ?? []
      calibrationReadings.current = null
      setCalibrating(false)
      finishCalibration(refDb, readings)
    }, CALIBRATION_WINDOW_SECONDS * 1000)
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
      micLabel: micLabel || 'Default microphone',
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

  function captureGps() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError(translate(locale, 'geolocationUnavailable'))
      return
    }
    const token = ++request.current
    setLocating(true)
    setError('')
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (!mounted.current || token !== request.current) return
        setCoordinates({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracyM: Math.round(position.coords.accuracy),
        })
        setLocating(false)
      },
      () => {
        if (!mounted.current || token !== request.current) return
        setError(translate(locale, 'geolocationDenied'))
        setLocating(false)
      },
      { enableHighAccuracy: true, timeout: 10_000 },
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

  async function saveTakeToLibrary() {
    if (!take || !projectId || !title.trim() || saving || birdnetRunning) return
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
        coordinates: coordinates ?? undefined,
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
            onClick={() => setCalibrationOpen((open) => !open)}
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
              time: formatClock(latestMarker.offsetMs),
            })
          : ''}
      </p>

      {calibrationOpen && (
        <section className="recorder-panel recorder-calibration">
          <header>
            <h3>{translate(locale, 'perMicrophoneSplCalibration')}</h3>
            <p>{translate(locale, 'useAnAcousticCalibratorOrReference')}</p>
          </header>
          <div className="recorder-config-grid">
            <label className="field">
              <span>{translate(locale, 'referenceDbSpl')}</span>
              <input
                type="number"
                step="0.5"
                value={referenceSpl}
                onChange={(event) => setReferenceSpl(event.target.value)}
              />
            </label>
            <div className="recorder-calibration__actions">
              <button
                type="button"
                className="button button--primary"
                disabled={phase === 'idle' || phase === 'review' || calibrating}
                onClick={applyCalibration}
              >
                {translate(locale, 'setOffset')}
              </button>
              {calibrating && (
                <small role="status">
                  {translate(locale, 'recorderCalibrating').replace(
                    '{seconds}',
                    String(CALIBRATION_WINDOW_SECONDS),
                  )}
                </small>
              )}
              {calibration && (
                <button
                  type="button"
                  className="button button--quiet"
                  onClick={() => {
                    clearMicCalibration(calibration.micLabel)
                    setCalibration(null)
                  }}
                >
                  {translate(locale, 'clearCalibration')}
                </button>
              )}
            </div>
          </div>
          {calibration && (
            <small>
              {translate(locale, 'activeForMicLabelOffsetDbDbRef', {
                micLabel: calibration.micLabel,
                offsetDb: calibration.offsetDb,
                referenceSplDb: calibration.referenceSplDb,
              })}
            </small>
          )}
        </section>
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
                    {formatClock(Math.round((stored.totalFrames / stored.sampleRate) * 1000))} ·{' '}
                    {stored.micLabel}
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
                  setRawAudio(event.target.checked)
                  if (phase === 'monitoring') void armMicrophone({ rawAudio: event.target.checked })
                }}
              />
              <span>{translate(locale, 'rawSignalNoAgcNoiseSuppression')}</span>
            </label>
          </div>

          <p role={limit && limit * 1000 - elapsedMs < 30000 ? 'alert' : undefined}>
            {translate(locale, 'recorderRemaining', {
              time: formatClock(
                Math.max(
                  0,
                  limit === undefined
                    ? 1000 * takeCapacity(sampleRate, channels, space).seconds
                    : 1000 * limit - elapsedMs,
                ),
              ),
            })}
          </p>
          {format === 'webm' && <p>{translate(locale, 'recorderCompressedRisk')}</p>}
          <canvas
            ref={canvasRef}
            className="recorder-visualizer"
            width={VISUALIZER_WIDTH}
            height={VISUALIZER_HEIGHT}
            role="img"
            aria-label={translate(locale, 'liveWaveformAndSpectrum')}
          />

          <div className="recorder-meters">
            {meter.peakDbfs.map((peakDb, idx) => (
              <div className="recorder-meter-row" key={idx}>
                <span className="recorder-meter-label">
                  {meter.peakDbfs.length > 1 ? (idx === 0 ? 'L' : 'R') : 'IN'}
                </span>
                <div className="recorder-meter-track">
                  <div
                    className="recorder-meter-rms"
                    style={{
                      width: `${Math.round(meterFraction(meter.rmsDbfs[idx] ?? FLOOR_DB) * 100)}%`,
                    }}
                  />
                  <div
                    className="recorder-meter-peak"
                    style={{ left: `${Math.round(meterFraction(peakDb) * 100)}%` }}
                  />
                </div>
                <span className="recorder-meter-readout">{formatDbfs(peakDb, locale)}</span>
                {meter.clip[idx] && <span className="recorder-clip-badge">CLIP</span>}
              </div>
            ))}
          </div>

          <div className="recorder-telemetry">
            <div>
              <small>
                {translate(
                  locale,
                  liveLevelUnweighted ? 'recorderLevelUnweighted' : 'recorderLevelA',
                ).replace('{ms}', String(Math.round(LEVEL_BLOCK_MS)))}
              </small>
              <strong>
                {formatWeightedLevel(
                  liveLevelUnweighted ? meter.rmsDbfs[0] : meter.rmsADbfs,
                  // An A-weighted calibration offset does not apply to an unweighted reading.
                  liveLevelUnweighted ? null : (calibration?.offsetDb ?? null),
                  locale,
                  liveLevelUnweighted ? 'none' : 'A',
                )}
              </strong>
            </div>
            <div>
              <small>{translate(locale, 'dominantFreq')}</small>
              <strong>{formatHz(dominantHz, locale)}</strong>
            </div>
            <div>
              <small>{translate(locale, 'sampleRate')}</small>
              <strong>{(sampleRate / 1000).toFixed(1)} kHz</strong>
            </div>
            <div>
              <small>{translate(locale, 'recorderElapsed')}</small>
              <strong className="recorder-clock">{formatClock(elapsedMs)}</strong>
            </div>
          </div>

          {bands.length > 0 && (
            <div className="recorder-bands">
              {bands.map((band) => (
                <div key={band.id} className="recorder-band">
                  <span>{band.label[locale]}</span>
                  <div className="recorder-band__bar">
                    <span
                      style={{
                        width: `${Math.round(meterFraction(band.db ?? FLOOR_DB, -80) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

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
                  <code>{formatClock(marker.offsetMs)}</code>
                  <span>{marker.label}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {phase === 'review' && take && (
        <section className="recorder-panel recorder-review">
          <div className="section-heading">
            <h2 ref={reviewHeadingRef} tabIndex={-1}>
              {translate(locale, 'reviewAndSaveTake')}
            </h2>
            <button
              type="button"
              className="button button--quiet"
              disabled={saving || birdnetRunning}
              onClick={() => void discardTake()}
            >
              <RotateCcw aria-hidden="true" /> {translate(locale, 'discardRecording')}
            </button>
          </div>

          {previewUrl && (
            <FocusedAudio controls src={previewUrl} className="recorder-review__audio" />
          )}
          {previewUrl && (
            <p className="recorder-review__download">
              <a className="button button--quiet" href={previewUrl} download={take.file.name}>
                <Download aria-hidden="true" /> {translate(locale, 'downloadTakeFile')}
              </a>
              <small>{translate(locale, 'aDirectCopyOfTheAudio')}</small>
            </p>
          )}

          <div className="recorder-telemetry">
            <div>
              <small>{translate(locale, 'duration')}</small>
              <strong>{formatClock(take.durationMs)}</strong>
            </div>
            <div>
              <small>Leq</small>
              <strong>
                {formatWeightedLevel(
                  take.levelStats?.leqDbfs,
                  take.splOffsetDb,
                  locale,
                  take.levelStats?.weighting ?? 'A',
                )}
              </strong>
            </div>
            <div>
              <small>Lmax</small>
              <strong>
                {formatWeightedLevel(
                  take.levelStats?.maxDbfs,
                  take.splOffsetDb,
                  locale,
                  take.levelStats?.weighting ?? 'A',
                )}
              </strong>
            </div>
            <div>
              <small>L90</small>
              <strong>
                {formatWeightedLevel(
                  take.levelStats?.l90Dbfs,
                  take.splOffsetDb,
                  locale,
                  take.levelStats?.weighting ?? 'A',
                )}
              </strong>
            </div>
          </div>

          {take.markers.length > 0 && (
            <div className="recorder-review__markers">
              <h4>
                {translate(locale, 'fieldMarkersMarkerCount', { markerCount: take.markers.length })}
              </h4>
              <ul className="recorder-markers-list">
                {take.markers.map((marker) => (
                  <li key={marker.id}>
                    <code>{formatClock(marker.offsetMs)}</code>
                    <input
                      value={marker.label}
                      onChange={(event) =>
                        setTake((current) =>
                          current
                            ? {
                                ...current,
                                markers: current.markers.map((entry) =>
                                  entry.id === marker.id
                                    ? { ...entry, label: event.target.value }
                                    : entry,
                                ),
                              }
                            : current,
                        )
                      }
                    />
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={translate(locale, 'remove')}
                      onClick={() =>
                        setTake((current) =>
                          current
                            ? {
                                ...current,
                                markers: current.markers.filter((entry) => entry.id !== marker.id),
                              }
                            : current,
                        )
                      }
                    >
                      <Trash2 aria-hidden="true" size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="recorder-config-grid">
            <label className="field">
              <span>{translate(locale, 'title')}</span>
              <input value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="field">
              <span>{translate(locale, 'project')}</span>
              <select
                value={projectId}
                onChange={(event) => {
                  setProjectId(event.target.value as StableId)
                  setActivityId('')
                }}
              >
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {getLocalizedText(project.title, locale)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{translate(locale, 'activity')}</span>
              <select value={activityId} onChange={(event) => setActivityId(event.target.value)}>
                <option value="">—</option>
                {activities
                  .filter((activity) => activity.projectId === projectId)
                  .map((activity) => (
                    <option key={activity.id} value={activity.id}>
                      {getLocalizedText(activity.title, locale)}
                    </option>
                  ))}
              </select>
            </label>
            <div className="field">
              <span>{translate(locale, 'place')}</span>
              <button
                type="button"
                className="button button--quiet"
                disabled={locating}
                onClick={captureGps}
              >
                <MapPin aria-hidden="true" />
                {locating
                  ? translate(locale, 'locating')
                  : coordinates
                    ? `${coordinates.lat.toFixed(4)}, ${coordinates.lng.toFixed(4)}`
                    : translate(locale, 'useCurrentLocation')}
              </button>
            </div>
          </div>

          <label className="field field--wide">
            <span>{translate(locale, 'listeningNote')}</span>
            <textarea
              rows={3}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder={translate(locale, 'fieldContextPlaceholder')}
            />
          </label>

          <div className="recorder-review__actions">
            {birdnetAnalysisAvailable() && birdnetInstalled && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={machineAllowed}
                    disabled={birdnetRunning || saving}
                    onChange={(event) => {
                      setMachineAllowed(event.target.checked)
                      if (!event.target.checked) setBirdnetResult(null)
                    }}
                  />
                  {translate(locale, 'birdnetOptIn')}
                </label>
                <button
                  type="button"
                  className="button button--quiet"
                  disabled={birdnetRunning || !machineAllowed || saving}
                  onClick={() => void runBirdnetOnTake()}
                >
                  <Bird aria-hidden="true" />
                  {birdnetRunning
                    ? translate(locale, 'analyzingWithBirdnet24')
                    : translate(locale, 'analyzeBirdsBirdnet24')}
                </button>
              </>
            )}
            <button
              type="button"
              className="button button--primary"
              disabled={saving || birdnetRunning || !title.trim() || !projectId}
              onClick={() => void saveTakeToLibrary()}
            >
              <Save aria-hidden="true" />
              {saving ? translate(locale, 'saving') : translate(locale, 'recorderSaveToLibrary')}
            </button>
          </div>

          {birdnetResult && (
            <div className="recorder-birdnet-summary">
              <strong>
                BirdNET 2.4 · {birdnetResult.species.filter((s) => !s.other).length}{' '}
                {translate(locale, 'inferredSpecies')}
              </strong>
              <ul>
                {birdnetResult.species.map((entry) => (
                  <li key={entry.index}>
                    {entry.common} (<em>{entry.scientific}</em>) ·{' '}
                    {Math.round(entry.maxConfidence * 100)}%
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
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
