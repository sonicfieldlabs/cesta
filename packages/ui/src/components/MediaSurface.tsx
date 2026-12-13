import { FocusedAudio } from '../playback/FocusedAudio.js'
import { Pause, Play, ShieldCheck, Volume2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Annotation, AudioAsset, Locale } from '@cesta/domain'
import type { MediaSources } from '@cesta/client'
import { translate } from '@cesta/i18n'
import { formatDuration, formatSampleRate } from '../utils.js'

interface MediaSurfaceProps {
  asset: AudioAsset
  locale: Locale
  mediaBaseUrl?: string
  sources?: MediaSources
  annotations?: Annotation[]
  compact?: boolean
  seekRequest?: { ms: number; nonce: number }
}

const EMPTY_ANNOTATIONS: Annotation[] = []

export function MediaSurface({
  asset,
  locale,
  sources,
  annotations = EMPTY_ANNOTATIONS,
  compact = false,
  seekRequest,
}: MediaSurfaceProps) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const audioUrl = sources?.audioUrl
  const waveformUrl = sources?.waveformUrl
  const spectrogramUrl = sources?.spectrogramUrl
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState((asset.durationMs ?? 0) / 1000)
  const [volume, setVolume] = useState(0.72)
  const [speed, setSpeed] = useState(1)
  const [attempt, retry] = useState(0)
  const [missing, setMissing] = useState<string[]>([])
  const imageFailed = (url: string) => setMissing((previous) => [...previous, url])
  const [playbackError, setPlaybackError] = useState(false)

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    audio.volume = volume
    audio.playbackRate = speed
  }, [speed, volume])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio || !audioUrl) return
    function failed() {
      setPlaying(false)
      setPlaybackError(true)
    }
    // Cached failures can arrive before the first passive effect.
    audio.addEventListener('error', failed)
    if (audio.error) failed()
    return () => audio.removeEventListener('error', failed)
  }, [audioUrl])
  const lastSeekNonce = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!seekRequest || !audioUrl) return
    if (lastSeekNonce.current === seekRequest.nonce) return
    const audio = audioRef.current
    if (!audio) return
    lastSeekNonce.current = seekRequest.nonce
    const targetSec = Math.max(0, seekRequest.ms / 1_000)
    const maxSec = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration
    audio.currentTime = maxSec > 0 ? Math.min(maxSec, targetSec) : targetSec
    setCurrentTime(audio.currentTime)
    void audio.play().catch(() => undefined)
  }, [seekRequest, audioUrl, duration])

  async function togglePlayback() {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) {
      try {
        await audio.play()
      } catch {
        // Autoplay policy or an unreachable source; the button stays on
        // "play" because the onPlay event never fired.
        setPlaybackError(true)
      }
    } else {
      audio.pause()
    }
  }

  function setSeekTime(nextTime: number) {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = Math.max(0, Math.min(duration, nextTime))
    setCurrentTime(audio.currentTime)
  }

  function seek(event: React.MouseEvent<HTMLButtonElement>) {
    if (event.detail === 0) return
    const rectangle = event.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (event.clientX - rectangle.left) / rectangle.width))
    setSeekTime(ratio * duration)
  }

  function seekWithKeyboard(event: React.KeyboardEvent<HTMLButtonElement>) {
    const step = event.shiftKey ? 10 : 5
    const next =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? currentTime + step
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? currentTime - step
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? duration
              : undefined
    if (next === undefined) return
    event.preventDefault()
    setSeekTime(next)
  }

  const progress = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0
  // The playhead and annotation regions must share one duration basis or the
  // markers drift against the sweep.
  const timelineDurationMs = Math.max(1, duration > 0 ? duration * 1_000 : (asset.durationMs ?? 1))

  return (
    <div className={compact ? 'media-surface media-surface--compact' : 'media-surface'}>
      <FocusedAudio
        ref={audioRef}
        {...(audioUrl ? { src: audioUrl } : {})}
        preload="metadata"
        onLoadedMetadata={(event) => {
          setPlaybackError(false)
          const audio = event.currentTarget
          setDuration(Number.isFinite(audio.duration) ? audio.duration : duration)
          audio.currentTime = 0
          setCurrentTime(0)
        }}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onPlay={() => {
          setPlaying(true)
          setPlaybackError(false)
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />

      {!compact && (
        <div className="asset-heading">
          <div>
            <strong>
              {translate(locale, 'original')} · {asset.originalFilename}
            </strong>
            <span>
              {(asset.container ?? 'WAV').toUpperCase()} ·{' '}
              {asset.sampleRateHz ? formatSampleRate(asset.sampleRateHz) : '—'} ·{' '}
              {asset.bitDepth ? `${asset.bitDepth}-bit` : '—'} ·{' '}
              {asset.channels === 2
                ? translate(locale, 'stereo')
                : asset.channels && asset.channels > 0
                  ? `${asset.channels} ${translate(locale, 'channelsShort')}`
                  : '—'}{' '}
              · {formatDuration(asset.durationMs)}
            </span>
          </div>
          {asset.ingestStatus === 'ready' &&
            audioUrl &&
            !asset.storageUri.startsWith('fixture://') && (
              <div className="preservation-state">
                <ShieldCheck aria-hidden="true" />
                {translate(locale, 'originalPreserved')}
              </div>
            )}
        </div>
      )}

      <button
        className="waveform-button"
        type="button"
        role="slider"
        onClick={seek}
        onKeyDown={seekWithKeyboard}
        disabled={!audioUrl}
        aria-label={translate(locale, 'seekWaveform')}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration * 1000)}
        aria-valuenow={Math.round(currentTime * 1000)}
        aria-valuetext={`${formatDuration(currentTime * 1000)} / ${formatDuration(duration * 1000)}`}
      >
        {waveformUrl && !missing.includes(waveformUrl) ? (
          <img
            key={attempt}
            onError={() => imageFailed(waveformUrl)}
            src={waveformUrl}
            alt={`${translate(locale, 'waveformFor')} ${asset.originalFilename}`}
          />
        ) : (
          <span className="waveform-placeholder" aria-hidden="true" />
        )}
        {!compact && (
          <>
            {annotations.map((annotation, index) => {
              const startPercent = Math.min(
                100,
                Math.max(0, (annotation.startMs / timelineDurationMs) * 100),
              )
              const endPercent = Math.min(
                100,
                Math.max(
                  startPercent,
                  ((annotation.endMs ?? annotation.startMs) / timelineDurationMs) * 100,
                ),
              )
              return (
                <span key={annotation.id} aria-hidden="true">
                  <span
                    className="annotation-region"
                    style={{
                      left: `${startPercent}%`,
                      width: `${Math.max(0.45, endPercent - startPercent)}%`,
                    }}
                  />
                  <span
                    className="annotation-number"
                    style={{ left: `${Math.min(97, startPercent + 0.7)}%` }}
                  >
                    {index + 1}
                  </span>
                </span>
              )
            })}
          </>
        )}
        <span className="playhead" style={{ left: `${progress}%` }} />
      </button>

      {!compact && spectrogramUrl && !missing.includes(spectrogramUrl) && (
        <div className="spectrogram-frame">
          <img
            key={attempt}
            onError={() => imageFailed(spectrogramUrl)}
            src={spectrogramUrl}
            alt={`${translate(locale, 'spectrogramFor')} ${asset.originalFilename}`}
          />
          <span className="playhead" style={{ left: `${progress}%` }} />
        </div>
      )}

      <div className="media-controls">
        <button className="play-button" type="button" onClick={togglePlayback} disabled={!audioUrl}>
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          <span className="sr-only">{translate(locale, playing ? 'pause' : 'play')}</span>
        </button>
        <span className="time-readout">
          {formatDuration(currentTime * 1000)} <i>/</i> {formatDuration(duration * 1000)}
        </span>
        {missing.some((url) => url === waveformUrl || url === spectrogramUrl) && (
          <span role="status">
            {translate(locale, 'visualsUnavailable')}{' '}
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setMissing([])
                retry((n) => n + 1)
              }}
            >
              {translate(locale, 'retry')}
            </button>
          </span>
        )}
        {playbackError && (
          <span className="media-playback-error" role="alert">
            {translate(locale, 'audioPlaybackFailed')}
            <button
              type="button"
              className="text-button"
              onClick={() => {
                audioRef.current?.load()
                void togglePlayback()
              }}
            >
              {translate(locale, 'retryAudio')}
            </button>
          </span>
        )}
        {!audioUrl && (
          <span className="media-playback-error">{translate(locale, 'mediaUnavailable')}</span>
        )}
        {!compact && (
          <>
            <div className="control-progress" aria-hidden="true">
              <span style={{ width: `${progress}%` }} />
            </div>
            <Volume2 aria-hidden="true" className="volume-icon" />
            <input
              className="volume-control"
              aria-label={translate(locale, 'volume')}
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={volume}
              onChange={(event) => setVolume(Number(event.target.value))}
            />
            <select
              aria-label={translate(locale, 'playbackSpeed')}
              className="speed-control"
              value={speed}
              onChange={(event) => setSpeed(Number(event.target.value))}
            >
              <option value="0.75">0.75×</option>
              <option value="1">1×</option>
              <option value="1.25">1.25×</option>
            </select>
          </>
        )}
      </div>
    </div>
  )
}
