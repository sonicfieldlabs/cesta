import { FocusedAudio } from '../../playback/FocusedAudio.js'
import { Mic, RotateCcw, Square } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Locale } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { claimAudioFocus, type AudioFocusClaim } from '../../playback/audioFocus.js'
import { recorderMessage } from '../recorder/recorderMessage.js'
import { TAKE_BYTES } from '../recorder/wavEncoder.js'
import { localeTag } from '../../utils.js'

export interface RecordedTake {
  file: File
  startedAt: Date
  durationMs: number
  mimeType: string
}

interface RecorderFieldProps {
  locale: Locale
  take?: RecordedTake
  onBusyChange?: (busy: boolean) => void
  onCapture: (take: RecordedTake) => void
  onDiscard: () => void
}

const CANDIDATE_FORMATS: ReadonlyArray<{ mimeType: string; extension: string }> = [
  { mimeType: 'audio/webm;codecs=opus', extension: 'webm' },
  { mimeType: 'audio/webm', extension: 'webm' },
  { mimeType: 'audio/mp4', extension: 'm4a' },
  { mimeType: 'audio/ogg;codecs=opus', extension: 'ogg' },
  { mimeType: 'audio/aac', extension: 'aac' },
]

function recorderSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined'
  )
}

function pickFormat(): { mimeType: string; extension: string } | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  return CANDIDATE_FORMATS.find((candidate) => MediaRecorder.isTypeSupported(candidate.mimeType))
}

function formatElapsed(milliseconds: number): string {
  const totalSeconds = Math.floor(milliseconds / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function takeFilename(startedAt: Date, extension: string): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  const stamp = `${startedAt.getFullYear()}${pad(startedAt.getMonth() + 1)}${pad(
    startedAt.getDate(),
  )}-${pad(startedAt.getHours())}${pad(startedAt.getMinutes())}${pad(startedAt.getSeconds())}`
  return `cesta-recording-${stamp}.${extension}`
}

export function RecorderField({
  locale,
  take,
  onCapture,
  onDiscard,
  onBusyChange,
}: RecorderFieldProps) {
  const [recording, setRecording] = useState(false)
  const [requesting, setRequesting] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [level, setLevel] = useState(0)
  const [error, setError] = useState('')

  const recorderRef = useRef<MediaRecorder | undefined>(undefined)
  const streamRef = useRef<MediaStream | undefined>(undefined)
  const chunksRef = useRef<Blob[]>([])
  const startedAtRef = useRef<Date | undefined>(undefined)
  const tickRef = useRef<number | undefined>(undefined)
  const audioContextRef = useRef<AudioContext | undefined>(undefined)
  const meterFrameRef = useRef<number | undefined>(undefined)
  const mountedRef = useRef(false)
  const requestIdRef = useRef(0)

  const focus = useRef<AudioFocusClaim | null>(null)
  useEffect(() => {
    onBusyChange?.(requesting || recording)
    return () => onBusyChange?.(false)
  }, [requesting, recording, onBusyChange])
  const supported = recorderSupported()

  const previewUrl = useMemo(() => (take ? URL.createObjectURL(take.file) : undefined), [take])

  useEffect(() => {
    if (!previewUrl) return
    return () => URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      requestIdRef.current += 1
      teardown()
    }
  }, [])

  function teardown() {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.ondataavailable = null
      recorderRef.current.onstop = null
      recorderRef.current.stop()
    }
    recorderRef.current = undefined
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = undefined
    focus.current?.release()
    focus.current = null
    if (tickRef.current !== undefined) window.clearInterval(tickRef.current)
    tickRef.current = undefined
    if (meterFrameRef.current !== undefined) cancelAnimationFrame(meterFrameRef.current)
    meterFrameRef.current = undefined
    void audioContextRef.current?.close().catch(() => undefined)
    audioContextRef.current = undefined
  }

  function watchLevel(stream: MediaStream) {
    try {
      const AudioContextImpl =
        window.AudioContext ??
        (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AudioContextImpl) return
      const context = new AudioContextImpl()
      audioContextRef.current = context
      const analyser = context.createAnalyser()
      analyser.fftSize = 512
      context.createMediaStreamSource(stream).connect(analyser)
      const samples = new Uint8Array(analyser.fftSize)
      const measure = () => {
        analyser.getByteTimeDomainData(samples)
        let sum = 0
        for (const sample of samples) {
          const centered = (sample - 128) / 128
          sum += centered * centered
        }
        setLevel(Math.min(1, Math.sqrt(sum / samples.length) * 2.4))
        meterFrameRef.current = requestAnimationFrame(measure)
      }
      meterFrameRef.current = requestAnimationFrame(measure)
    } catch {
      // The level meter is cosmetic; recording continues without it.
    }
  }

  async function start() {
    setError('')
    const format = pickFormat()
    if (!supported || !format) {
      setError(translate(locale, 'recorderUnsupported'))
      return
    }
    const requestId = ++requestIdRef.current
    setRequesting(true)
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (error) {
      if (mountedRef.current && requestId === requestIdRef.current) {
        setRequesting(false)
        setError(recorderMessage(locale, error))
      }
      return
    }
    if (!mountedRef.current || requestId !== requestIdRef.current) {
      stream.getTracks().forEach((track) => track.stop())
      return
    }
    setRequesting(false)
    try {
      streamRef.current = stream
      focus.current = claimAudioFocus('recorder', () => undefined, { lock: true })
      if (!focus.current) {
        teardown()
        setError(translate(locale, 'recorderOccupied'))
        return
      }
      let bytes = 0
      stream.getAudioTracks?.()[0]?.addEventListener?.(
        'ended',
        () => {
          if (streamRef.current === stream) {
            setError(translate(locale, 'recorderDisconnect'))
            stop()
          }
        },
        { once: true },
      )
      chunksRef.current = []
      const startedAt = new Date()
      startedAtRef.current = startedAt
      const recorder = new MediaRecorder(stream, { mimeType: format.mimeType })
      recorderRef.current = recorder
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data)
        bytes += event.data.size
        if (bytes >= TAKE_BYTES && recorder.state === 'recording') {
          setError(translate(locale, 'recorderLimit'))
          stop()
        }
      }
      recorder.onstop = () => {
        const durationMs = Date.now() - startedAt.getTime()
        const mimeType = recorder.mimeType || format.mimeType
        const blob = new Blob(chunksRef.current, { type: mimeType.split(';')[0] })
        teardown()
        setRecording(false)
        setLevel(0)
        if (blob.size === 0) {
          setError(translate(locale, 'recorderNoAudio'))
          return
        }
        const file = new File([blob], takeFilename(startedAt, format.extension), {
          type: blob.type,
          lastModified: Date.now(),
        })
        onCapture({ file, startedAt, durationMs, mimeType: blob.type })
      }
      recorder.onerror = () => {
        teardown()
        setRecording(false)
        setLevel(0)
        setError(translate(locale, 'recorderFailed'))
      }
      watchLevel(stream)
      setElapsedMs(0)
      tickRef.current = window.setInterval(() => {
        setElapsedMs(Date.now() - startedAt.getTime())
      }, 250)
      recorder.start(1000)
      setRecording(true)
    } catch {
      teardown()
      setRecording(false)
      setLevel(0)
      setError(translate(locale, 'recorderFailed'))
    }
  }

  function stop() {
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') recorder.stop()
  }

  if (take) {
    return (
      <div className="recorder-field recorder-field--take">
        <div className="recorder-take">
          <div className="recorder-take-meta">
            <strong>{take.file.name}</strong>
            <span>
              {formatElapsed(take.durationMs)} ·{' '}
              {take.startedAt.toLocaleString(localeTag(locale), {
                dateStyle: 'medium',
                timeStyle: 'short',
              })}
            </span>
          </div>
          {previewUrl && <FocusedAudio controls src={previewUrl} preload="metadata" />}
          <button
            className="text-button recorder-discard"
            type="button"
            onClick={() => {
              if (
                window.confirm(
                  translate(locale, 'recorderUnsavedDiscard', {
                    time: formatElapsed(take.durationMs),
                  }),
                )
              )
                onDiscard()
            }}
          >
            <RotateCcw aria-hidden="true" />
            {translate(locale, 'discardRecording')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="recorder-field">
      <small>{translate(locale, 'recorderCompressedRisk')}</small>
      {recording ? (
        <div className="recorder-live">
          <span className="recorder-dot" aria-hidden="true" />
          <span className="recorder-elapsed">{formatElapsed(elapsedMs)}</span>
          <span className="recorder-meter" aria-hidden="true">
            <span style={{ width: `${Math.round(level * 100)}%` }} />
          </span>
          <button className="recorder-stop" type="button" onClick={stop}>
            <Square aria-hidden="true" />
            {translate(locale, 'stopRecording')}
          </button>
        </div>
      ) : (
        <button
          className="recorder-start"
          type="button"
          onClick={() => void start()}
          disabled={requesting || !supported}
        >
          <Mic aria-hidden="true" />
          {requesting
            ? translate(locale, 'requestingMicrophone')
            : translate(locale, 'recordFromMicrophone')}
        </button>
      )}
      {!supported && <small>{translate(locale, 'recorderUnsupported')}</small>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
