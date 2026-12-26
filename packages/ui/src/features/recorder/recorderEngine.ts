import { aWeightingFilter, createLevelStats, toDbfs, type LevelStatsSummary } from './levels.js'
import { CAPTURE_WORKLET_PROCESSOR_NAME, CAPTURE_WORKLET_SOURCE } from './captureWorkletSource.js'
import {
  claimStoredTake,
  type TakeLease,
  type TakeReview,
  beginStoredTake,
  readStoredTakeChunks,
  takeStoreAvailable,
  type StoredTake,
} from './takeStore.js'
import { buildFieldRecordingFilename, wavParts, takeCapacity } from './wavEncoder.js'
import { claimAudioFocus, type AudioFocusClaim } from '../../playback/audioFocus.js'
import { createRandomUuid } from '../../utils.js'

const COMPRESSED_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
] as const

export function selectCompressedRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  if (typeof MediaRecorder.isTypeSupported !== 'function') return ''
  return COMPRESSED_MIME_CANDIDATES.find((candidate) => MediaRecorder.isTypeSupported(candidate))
}

export type CaptureFormat = 'wav' | 'webm'

export interface AudioInputOption {
  deviceId: string
  label: string
}

export interface LiveMeterReading {
  peakDbfs: number[]
  rmsDbfs: number[]
  rmsADbfs: number | null
  clip: boolean[]
  recordedFrames: number
}

export interface FieldMarker {
  id: string
  offsetMs: number
  label: string
}

export interface FieldTake {
  /** Identity of the crash-safe copy in the take store; absent for compressed takes. */
  takeId?: string
  lease?: TakeLease
  review?: TakeReview
  file: File
  startedAt: Date
  durationMs: number
  sampleRate: number
  channels: number
  mimeType: string
  micLabel: string
  levelStats: LevelStatsSummary | null
  splOffsetDb: number | null
  markers: FieldMarker[]
  /** Set when the worklet did not answer the stop request: the last partial chunk is missing. */
  truncated?: boolean
  /** Set when the take was rebuilt from the store after an interruption. */
  recovered?: boolean
}

/** WAV capture needs the AudioWorklet path; MediaRecorder only produces compressed audio. */
export class LosslessCaptureUnavailableError extends Error {
  override readonly name = 'LosslessCaptureUnavailableError'
  constructor() {
    super('Lossless WAV capture is not available in this browser; choose WebM / Opus.')
  }
}

export type RecorderStorageIssue =
  { kind: 'unavailable' } | { kind: 'write_failed'; message: string; quotaExceeded: boolean }

export interface FieldRecorderCallbacks {
  onMeter: (reading: LiveMeterReading) => void
  onError: (message: string) => void
  onInterrupt?: (reason: 'limit' | 'disconnected') => void
  onInputChannels?: (channels: number) => void
  /** The crash-safe copy could not be kept; the take continues in memory only. */
  onStorageIssue?: (issue: RecorderStorageIssue) => void
}

/** How long to wait for the worklet to flush after a stop before finalizing from memory. */
export const STOP_REPLY_TIMEOUT_MS = 5_000

export async function listAudioInputs(): Promise<AudioInputOption[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return []
  const devices = await navigator.mediaDevices.enumerateDevices()
  return devices
    .filter((device) => device.kind === 'audioinput')
    .map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label || `Microphone ${index + 1}`,
    }))
}

interface WakeLockSentinelLike {
  release(): Promise<void>
  readonly released?: boolean
  addEventListener?(type: 'release', listener: () => void): void
}

/** Channels actually recorded: never more than the input delivers. */
export function effectiveRecordingChannels(requested: 1 | 2, inputChannels: number): 1 | 2 {
  return inputChannels > 0 && inputChannels < requested ? 1 : requested
}

export function pcmChunksToWavFile(
  chunks: readonly Int16Array[],
  sampleRate: number,
  channels: number,
  startedAt: Date,
): File {
  const wavBytes = wavParts(chunks, sampleRate, channels)
  return new File(wavBytes, buildFieldRecordingFilename(startedAt, 'wav'), {
    type: 'audio/wav',
  })
}

/** Rebuilds a take from its crash-safe copy. Returns null when no audio was stored. */
export async function recoverStoredTake(stored: StoredTake): Promise<FieldTake | null> {
  const lease = await claimStoredTake(stored)
  try {
    const chunks = await readStoredTakeChunks(stored.id)
    const channels = Math.max(1, stored.channels)
    const totalFrames = chunks.reduce((sum, chunk) => sum + Math.floor(chunk.length / channels), 0)
    if (totalFrames === 0) {
      await lease.release()
      return null
    }
    const startedAt = new Date(stored.startedAt)
    return {
      takeId: stored.id,
      lease,
      review: stored.review,
      file: pcmChunksToWavFile(chunks, stored.sampleRate, channels, startedAt),
      startedAt,
      durationMs: Math.round((totalFrames / stored.sampleRate) * 1000),
      sampleRate: stored.sampleRate,
      channels,
      mimeType: 'audio/wav',
      micLabel: stored.micLabel,
      levelStats: stored.levelStats,
      splOffsetDb: stored.splOffsetDb,
      markers: [...stored.markers],
      recovered: true,
      truncated: stored.status === 'recording',
    }
  } catch (error) {
    await lease.release()
    throw error
  }
}

export class FieldRecorderSession {
  private stream: MediaStream | null = null
  private context: AudioContext | null = null
  private workletNode: AudioWorkletNode | null = null
  private analyser: AnalyserNode | null = null
  private workletBlobUrl: string | null = null
  private silentSink: GainNode | null = null
  private mediaRecorder: MediaRecorder | null = null
  private webmChunks: Blob[] = []
  private pcmChunks: Int16Array[] = []
  private wakeLock: WakeLockSentinelLike | null = null
  private levelStats = createLevelStats()
  private startedAt: Date | null = null
  private pausedAccumMs = 0
  private pauseStartedAt: number | null = null
  private recordingChannels = 1
  private recordingFormat: CaptureFormat = 'wav'
  private micLabel = 'Default microphone'
  private fallbackTimer: number | null = null
  private stopResolver: ((take: FieldTake | null) => void) | null = null
  private lease?: TakeLease
  private recordedFrames = 0
  private chunkIndex = 0
  private persistQueue: Promise<void> = Promise.resolve()
  private persistenceBroken = false
  private inputChannels = 0
  private focus: AudioFocusClaim | null = null
  private readonly onVisibilityChange = () => {
    // Browsers drop the screen wake lock when the page is hidden; take it again on return.
    if (document.visibilityState === 'visible' && this.startedAt && !this.wakeLock) {
      void this.requestWakeLock()
    }
  }

  constructor(private readonly callbacks: FieldRecorderCallbacks) {}

  /** True when WAV capture is possible (the AudioWorklet path is running). */
  supportsLosslessCapture(): boolean {
    return this.workletNode !== null
  }

  /** Channels the input delivers, once the worklet has seen audio (0 before). */
  getInputChannels(): number {
    return this.inputChannels
  }

  getAnalyser(): AnalyserNode | null {
    return this.analyser
  }

  getSampleRate(): number {
    return this.context?.sampleRate ?? 48_000
  }

  getMicLabel(): string {
    return this.micLabel
  }

  /** The same session is reused on reopen. Bind a measurement to the live track
   * and its reported gain/processing settings, without storing device IDs. */
  calibrationInputGuard(): (() => boolean) | undefined {
    const track = this.stream?.getAudioTracks()[0]
    if (!track) return
    const settings = () => JSON.stringify(track.getSettings?.())
    const initial = settings()
    return () =>
      this.stream?.getAudioTracks()[0] === track &&
      track.readyState === 'live' &&
      track.enabled &&
      !track.muted &&
      this.context?.state === 'running' &&
      settings() === initial
  }

  /** The take store identity of the recording in progress, when one is being kept. */
  getTakeId(): string | null {
    return this.lease?.id ?? null
  }

  async openMonitor(options: {
    deviceId?: string
    channels?: 1 | 2
    rawAudio?: boolean
  }): Promise<{ micLabel: string; sampleRate: number }> {
    await this.close()
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new DOMException(
        'Microphone',
        globalThis.isSecureContext === false ? 'SecurityError' : 'NotSupportedError',
      )
    }
    if (globalThis.isSecureContext === false) throw new DOMException('HTTPS', 'SecurityError')
    const rawAudio = options.rawAudio ?? true
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
        channelCount: options.channels ?? 1,
        echoCancellation: !rawAudio,
        noiseSuppression: !rawAudio,
        autoGainControl: !rawAudio,
      },
    })
    this.stream = stream
    // While the microphone is open nothing else may play: a take must not capture playback.
    this.focus = claimAudioFocus('recorder', () => undefined, { lock: true })
    const track = stream.getAudioTracks()[0]
    if (!this.focus) {
      await this.close()
      throw new DOMException('Microphone', 'NotReadableError')
    }
    track?.addEventListener?.(
      'ended',
      () => {
        if (this.stream === stream) this.callbacks.onInterrupt?.('disconnected')
      },
      { once: true },
    )
    this.micLabel = track?.label || 'Default microphone'
    // The worklet reports the real count once audio flows; the track settings cover a take
    // started before that.
    this.inputChannels = track?.getSettings?.().channelCount ?? 0

    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) {
      return { micLabel: this.micLabel, sampleRate: 48_000 }
    }

    const context = new AudioCtx()
    this.context = context
    if (context.state === 'suspended') await context.resume().catch(() => undefined)

    const source = context.createMediaStreamSource(stream)
    const analyser = context.createAnalyser()
    analyser.fftSize = 2048
    analyser.smoothingTimeConstant = 0.72
    source.connect(analyser)
    this.analyser = analyser

    if (typeof AudioWorkletNode !== 'undefined' && context.audioWorklet) {
      try {
        const blobUrl = URL.createObjectURL(
          new Blob([CAPTURE_WORKLET_SOURCE], { type: 'text/javascript' }),
        )
        this.workletBlobUrl = blobUrl
        await context.audioWorklet.addModule(blobUrl)
        const worklet = new AudioWorkletNode(context, CAPTURE_WORKLET_PROCESSOR_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          // 'max' keeps the source's own channel count; 'explicit' up-mixed a mono mic to two.
          channelCountMode: 'max',
          processorOptions: {
            aWeighting: aWeightingFilter(context.sampleRate),
          },
        })
        worklet.onprocessorerror = () => this.callbacks.onInterrupt?.('disconnected')
        worklet.port.onmessage = ({ data }) => this.handleWorkletMessage(data)
        source.connect(worklet)
        // Route through a muted sink to destination so Safari/Chromium never suspend or GC
        // an unconnected AudioWorkletNode during background/screen-locked field capture.
        if (typeof context.createGain === 'function') {
          const sink = context.createGain()
          sink.gain.value = 0
          worklet.connect(sink)
          sink.connect(context.destination)
          this.silentSink = sink
        }
        this.workletNode = worklet
      } catch {
        // Fall back to AnalyserNode metering + MediaRecorder if AudioWorklet fails.
        this.startFallbackMetering(analyser)
      }
    } else {
      this.startFallbackMetering(analyser)
    }

    return { micLabel: this.micLabel, sampleRate: context.sampleRate }
  }

  private startFallbackMetering(analyser: AnalyserNode) {
    const buf = new Float32Array(analyser.fftSize)
    const poll = () => {
      analyser.getFloatTimeDomainData(buf)
      let peak = 0
      let sumSq = 0
      for (let i = 0; i < buf.length; i += 1) {
        const mag = Math.abs(buf[i]!)
        if (mag > peak) peak = mag
        sumSq += buf[i]! * buf[i]!
      }
      const rms = Math.sqrt(sumSq / buf.length)
      if (this.startedAt && this.pauseStartedAt === null) {
        this.levelStats.push(rms, false)
      }
      // The fallback analyser has no A-weighting filter: report plain RMS only,
      // never as an A-weighted level.
      this.callbacks.onMeter({
        peakDbfs: [toDbfs(peak)],
        rmsDbfs: [toDbfs(rms)],
        rmsADbfs: null,
        clip: [peak >= 0.999],
        recordedFrames: 0,
      })
    }
    this.fallbackTimer = window.setInterval(poll, 50)
  }

  private handleWorkletMessage(data: {
    type: string
    channels?: number
    peak?: number[]
    rms?: number[]
    rmsA?: number | null
    clip?: boolean[]
    recordedFrames?: number
    frames?: number
    data?: ArrayBuffer
  }) {
    if (data.type === 'format' && data.channels) {
      this.inputChannels = data.channels
      this.callbacks.onInputChannels?.(data.channels)
      return
    }
    if (data.type === 'limit') {
      this.callbacks.onInterrupt?.('limit')
      return
    }
    if (data.type === 'level') {
      if (this.startedAt && data.recordedFrames !== undefined)
        this.recordedFrames = data.recordedFrames
      if (this.startedAt && this.pauseStartedAt === null) {
        const aWeighted = data.rmsA !== null && data.rmsA !== undefined
        const rmsValue = data.rmsA ?? data.rms?.[0] ?? 0
        this.levelStats.push(rmsValue, aWeighted)
      }
      this.callbacks.onMeter({
        peakDbfs: (data.peak ?? [0]).map(toDbfs),
        rmsDbfs: (data.rms ?? [0]).map(toDbfs),
        rmsADbfs: data.rmsA !== null && data.rmsA !== undefined ? toDbfs(data.rmsA) : null,
        clip: data.clip ?? [false],
        recordedFrames: data.recordedFrames ?? 0,
      })
      return
    }
    if (data.type === 'chunk' && data.data) {
      const chunk = new Int16Array(data.data)
      this.pcmChunks.push(chunk)
      this.persistChunk(chunk, data.frames ?? Math.floor(chunk.length / this.recordingChannels))
      return
    }
    if (data.type === 'stopped' && this.stopResolver) {
      const resolve = this.stopResolver
      this.stopResolver = null
      resolve(this.finalizeWorkletTake(false))
    }
  }

  /** Appends the chunk to the crash-safe copy, in order; the first failure is reported once. */
  private persistChunk(chunk: Int16Array, frames: number) {
    const lease = this.lease
    if (!lease || this.persistenceBroken) return
    const index = this.chunkIndex
    this.chunkIndex += 1
    this.persistQueue = this.persistQueue
      .then(() => lease.append(index, frames, chunk.buffer as ArrayBuffer))
      .catch((caught: unknown) => {
        if (this.persistenceBroken) return
        this.persistenceBroken = true
        const failure = caught as { message?: string; quotaExceeded?: boolean }
        this.callbacks.onStorageIssue?.({
          kind: 'write_failed',
          message: failure.message ?? String(caught),
          quotaExceeded: Boolean(failure.quotaExceeded),
        })
      })
  }

  /**
   * Starts a take. Returns the channels actually recorded: a stereo request on a mono input
   * records mono. A WAV request without the AudioWorklet path is refused, never downgraded.
   */
  async startRecording(options: {
    channels: 1 | 2
    format: CaptureFormat
  }): Promise<{ channels: 1 | 2; seconds: number }> {
    if (!this.stream) throw new Error('Open microphone monitoring before starting recording.')
    if (options.format === 'wav' && !this.workletNode) throw new LosslessCaptureUnavailableError()
    const channels =
      options.format === 'wav'
        ? effectiveRecordingChannels(options.channels, this.inputChannels)
        : options.channels
    const budget = takeCapacity(
      this.getSampleRate(),
      channels,
      await navigator.storage?.estimate?.().catch(() => undefined),
    )
    if (budget.seconds < 3) throw new DOMException('Recording space', 'QuotaExceededError')
    const compressedMimeType =
      options.format === 'webm' ? selectCompressedRecorderMimeType() : undefined
    if (options.format === 'webm' && compressedMimeType === undefined)
      throw new DOMException('Compressed audio recording is not supported.', 'NotSupportedError')
    this.recordingChannels = channels
    this.recordingFormat = options.format
    this.pcmChunks = []
    this.webmChunks = []
    this.levelStats.reset()
    this.startedAt = new Date()
    this.pausedAccumMs = 0
    this.pauseStartedAt = null
    this.recordedFrames = 0
    this.chunkIndex = 0
    this.persistenceBroken = false
    this.persistQueue = Promise.resolve()

    await this.requestWakeLock()
    document.addEventListener('visibilitychange', this.onVisibilityChange)

    if (options.format === 'wav' && this.workletNode) {
      if (takeStoreAvailable()) {
        const takeId = createRandomUuid()
        try {
          this.lease = await beginStoredTake({
            id: takeId,
            startedAt: this.startedAt.toISOString(),
            sampleRate: this.getSampleRate(),
            channels,
            micLabel: this.micLabel,
            markers: [],
            splOffsetDb: null,
            levelStats: null,
          })
        } catch (caught) {
          const failure = caught as { message?: string; quotaExceeded?: boolean }
          this.callbacks.onStorageIssue?.({
            kind: 'write_failed',
            message: failure.message ?? String(caught),
            quotaExceeded: Boolean(failure.quotaExceeded),
          })
        }
      } else {
        this.callbacks.onStorageIssue?.({ kind: 'unavailable' })
      }
      this.workletNode.port.postMessage({
        type: 'record',
        channels,
        maxFrames: budget.seconds * this.getSampleRate(),
        chunkFrames: Math.round(this.getSampleRate() * 2),
      })
      return { channels, seconds: budget.seconds }
    }

    const recorder = compressedMimeType
      ? new MediaRecorder(this.stream, { mimeType: compressedMimeType })
      : new MediaRecorder(this.stream)
    let bytes = 0
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) this.webmChunks.push(event.data)
      bytes += event.data.size
      if (
        recorder.state === 'recording' &&
        (bytes >= budget.bytes || this.getElapsedMs() >= budget.seconds * 1000)
      )
        this.callbacks.onInterrupt?.('limit')
    }
    recorder.onerror = () => this.callbacks.onInterrupt?.('disconnected')
    this.mediaRecorder = recorder
    recorder.start(1000)
    return { channels, seconds: budget.seconds }
  }

  /** Keeps the markers of the take in progress with its crash-safe copy. */
  setTakeMarkers(markers: FieldMarker[]): void {
    const lease = this.lease
    if (!lease || this.persistenceBroken) return
    this.persistQueue = this.persistQueue
      .then(() => lease.update({ markers: [...markers] }))
      .catch(() => undefined)
  }

  pauseRecording(): void {
    if (!this.startedAt || this.pauseStartedAt !== null) return
    this.pauseStartedAt = Date.now()
    this.workletNode?.port.postMessage({ type: 'pause' })
    if (this.mediaRecorder?.state === 'recording') this.mediaRecorder.pause()
  }

  resumeRecording(): void {
    if (!this.startedAt || this.pauseStartedAt === null) return
    this.pausedAccumMs += Date.now() - this.pauseStartedAt
    this.pauseStartedAt = null
    this.workletNode?.port.postMessage({ type: 'resume' })
    if (this.mediaRecorder?.state === 'paused') this.mediaRecorder.resume()
  }

  getElapsedMs(): number {
    if (!this.startedAt) return 0
    if (this.recordingFormat === 'wav')
      return Math.round((this.recordedFrames * 1000) / this.getSampleRate())
    const now = this.pauseStartedAt ?? Date.now()
    return Math.max(0, now - this.startedAt.getTime() - this.pausedAccumMs)
  }

  async stopRecording(
    markers: FieldMarker[],
    splOffsetDb: number | null,
    options: { replyTimeoutMs?: number } = {},
  ): Promise<FieldTake | null> {
    const replyTimeoutMs = options.replyTimeoutMs ?? STOP_REPLY_TIMEOUT_MS
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    await this.releaseWakeLock()
    if (this.recordingFormat === 'wav' && this.workletNode) {
      const worklet = this.workletNode
      const take = await new Promise<FieldTake | null>((resolve) => {
        let settled = false
        const timer = window.setTimeout(() => {
          if (settled) return
          settled = true
          this.stopResolver = null
          // The worklet did not answer: keep every chunk already flushed.
          resolve(this.finalizeWorkletTake(true))
        }, replyTimeoutMs)
        this.stopResolver = (finalized) => {
          if (settled) return
          settled = true
          window.clearTimeout(timer)
          resolve(finalized)
        }
        worklet.port.postMessage({ type: 'stop' })
      })
      if (take) {
        take.markers = [...markers]
        take.splOffsetDb = splOffsetDb
      }
      const lease = this.lease
      this.lease = undefined
      await this.persistQueue
      if (lease) {
        if (take) {
          take.takeId = lease.id
          take.lease = lease
          if (!this.persistenceBroken)
            await lease
              .update({
                status: 'stopped',
                markers: [...markers],
                splOffsetDb,
                levelStats: take.levelStats,
              })
              .catch(() => this.callbacks.onStorageIssue?.({ kind: 'unavailable' }))
        } else await lease.release()
      }
      return take
    }

    if (this.mediaRecorder) {
      const recorder = this.mediaRecorder
      return new Promise((resolve) => {
        const finish = () => {
          const startedAt = this.startedAt ?? new Date()
          const durationMs = this.getElapsedMs()
          const mimeType = (recorder.mimeType || 'audio/webm').split(';')[0] ?? 'audio/webm'
          const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : 'webm'
          const blob = new Blob(this.webmChunks, { type: mimeType })
          this.startedAt = null
          this.mediaRecorder = null
          if (blob.size === 0) {
            resolve(null)
            return
          }
          const file = new File([blob], buildFieldRecordingFilename(startedAt, ext), {
            type: mimeType,
          })
          resolve({
            file,
            startedAt,
            durationMs,
            sampleRate: this.getSampleRate(),
            channels: this.recordingChannels,
            mimeType,
            micLabel: this.micLabel,
            levelStats: this.levelStats.summary(),
            splOffsetDb,
            markers: [...markers],
          })
        }
        if (recorder.state === 'inactive') finish()
        else {
          recorder.onstop = finish
          recorder.stop()
        }
      })
    }
    return null
  }

  private finalizeWorkletTake(truncated: boolean): FieldTake | null {
    const startedAt = this.startedAt ?? new Date()
    const sampleRate = this.getSampleRate()
    const channels = this.recordingChannels
    const chunks = this.pcmChunks
    this.startedAt = null
    // The File now holds the only copy of the audio; drop the chunk references.
    this.pcmChunks = []
    if (chunks.length === 0) return null

    const totalFrames = chunks.reduce((sum, chunk) => sum + Math.floor(chunk.length / channels), 0)
    if (totalFrames === 0) return null
    return {
      file: pcmChunksToWavFile(chunks, sampleRate, channels, startedAt),
      startedAt,
      durationMs: Math.round((totalFrames / sampleRate) * 1000),
      sampleRate,
      channels,
      mimeType: 'audio/wav',
      micLabel: this.micLabel,
      levelStats: this.levelStats.summary(),
      splOffsetDb: null,
      markers: [],
      ...(truncated ? { truncated: true } : {}),
    }
  }

  private async requestWakeLock(): Promise<void> {
    try {
      const nav = navigator as unknown as {
        wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> }
      }
      if (nav.wakeLock) {
        const sentinel = await nav.wakeLock.request('screen')
        this.wakeLock = sentinel
        sentinel.addEventListener?.('release', () => {
          if (this.wakeLock === sentinel) this.wakeLock = null
        })
      }
    } catch {
      // Wake Lock is best-effort.
    }
  }

  private async releaseWakeLock(): Promise<void> {
    if (!this.wakeLock) return
    try {
      await this.wakeLock.release()
    } catch {
      // Ignore release errors.
    }
    this.wakeLock = null
  }

  async close(): Promise<void> {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange)
    }
    if (this.fallbackTimer !== null) {
      window.clearInterval(this.fallbackTimer)
      this.fallbackTimer = null
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.onstop = null
      this.mediaRecorder.stop()
    }
    this.mediaRecorder = null
    const worklet = this.workletNode
    this.workletNode = null
    if (worklet) {
      worklet.onprocessorerror = null
      worklet.port.onmessage = null
      worklet.disconnect()
    }
    this.silentSink?.disconnect()
    this.silentSink = null
    this.analyser?.disconnect()
    this.analyser = null
    if (this.stopResolver) {
      const resolve = this.stopResolver
      this.stopResolver = null
      resolve(this.finalizeWorkletTake(true))
    }
    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl)
      this.workletBlobUrl = null
    }
    const context = this.context
    this.context = null
    const stream = this.stream
    this.stream = null
    this.inputChannels = 0
    this.focus?.release()
    this.focus = null
    this.startedAt = null
    this.pauseStartedAt = null
    // A take interrupted here keeps its crash-safe copy with status 'recording'.
    const lease = this.lease
    this.lease = undefined
    await this.releaseWakeLock()
    await context?.close().catch(() => undefined)
    stream?.getTracks().forEach((track) => track.stop())
    await this.persistQueue
    await lease?.release().catch(() => undefined)
  }
}
