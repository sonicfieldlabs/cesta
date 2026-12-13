import {
  ExternalLink,
  MapPin,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import type { Locale, StableId } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import {
  PLAYBACK_BLOCKED_BY_RECORDER,
  nextPlaybackRate,
  playbackStore,
  usePlaybackState,
} from './playbackStore.js'

export interface MiniPlayerProps {
  locale: Locale
  onOpenItem: (itemId: StableId) => void
  onShowOnMap?: (itemId: StableId) => void
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const whole = Math.floor(seconds)
  const mins = Math.floor(whole / 60)
  const secs = String(whole % 60).padStart(2, '0')
  return `${mins}:${secs}`
}

export function MiniPlayer({ locale, onOpenItem, onShowOnMap }: MiniPlayerProps) {
  const state = usePlaybackState()
  const track = state.currentTrack
  if (!track) return null

  const hasPrev = state.queueIndex > 0
  const hasNext = state.queueIndex >= 0 && state.queueIndex + 1 < state.queue.length
  const nextSpeed = nextPlaybackRate(state.playbackRate)
  // Until the media reports its length the range has nothing to seek over.
  const durationKnown = Number.isFinite(state.duration) && state.duration > 0

  return (
    <aside
      className="mini-player"
      aria-label={translate(locale, 'nowPlaying')}
      data-playing={state.isPlaying}
    >
      <div className="mini-player__transport">
        <button
          type="button"
          className="icon-button"
          aria-label={translate(locale, 'previousTrack')}
          disabled={!hasPrev && state.currentTime <= 3}
          onClick={() => playbackStore.previous()}
        >
          <SkipBack aria-hidden="true" />
        </button>
        <button
          type="button"
          className="button button--primary mini-player__play"
          aria-label={translate(locale, state.isPlaying || state.isLoading ? 'pause' : 'play')}
          onClick={() => playbackStore.togglePlayPause()}
        >
          {state.isPlaying || state.isLoading ? (
            <Pause aria-hidden="true" />
          ) : (
            <Play aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={translate(locale, 'nextTrack')}
          disabled={!hasNext}
          onClick={() => playbackStore.next()}
        >
          <SkipForward aria-hidden="true" />
        </button>
      </div>

      <div className="mini-player__track">
        <div className="mini-player__meta">
          <strong title={track.title}>{track.title}</strong>
          {state.error ? (
            <small role="alert">
              {translate(
                locale,
                state.error === PLAYBACK_BLOCKED_BY_RECORDER ? 'queueBlocked' : 'mediaUnavailable',
              )}
            </small>
          ) : state.isLoading ? (
            <small role="status">{translate(locale, 'queuePending')}</small>
          ) : (
            track.subtitle && <small>{track.subtitle}</small>
          )}
          {state.queue.length > 1 && (
            <select
              className="mini-player__queue-badge"
              aria-label={translate(locale, 'queueJump')}
              value={state.queueIndex}
              onChange={(event) => {
                const entry = state.queue[Number(event.target.value)]
                if (entry) playbackStore.playTrack(entry, [...state.queue])
              }}
            >
              {state.queue.map((entry, i) => (
                <option key={entry.itemId + entry.assetId} value={i}>
                  {i + 1}/{state.queue.length} {translate(locale, 'queueCount')} · {entry.title}
                  {state.availability.get(entry) === 'pending'
                    ? ' · ' + translate(locale, 'queuePending')
                    : state.availability.get(entry) === 'missing'
                      ? ' · ' + translate(locale, 'mediaUnavailable')
                      : ''}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="mini-player__scrub">
          <span>{formatClock(state.currentTime)}</span>
          <input
            type="range"
            min={0}
            max={durationKnown ? state.duration : 0}
            step="any"
            disabled={!durationKnown}
            value={durationKnown ? Math.min(state.duration, state.currentTime) : 0}
            aria-label={translate(locale, 'seekWaveform')}
            onChange={(event) => playbackStore.seek(Number(event.target.value))}
          />
          <span>{formatClock(state.duration)}</span>
        </div>
      </div>

      <div className="mini-player__actions">
        <button
          type="button"
          className="icon-button"
          aria-label={translate(locale, 'continuousPlay')}
          aria-pressed={state.continuous}
          data-active={state.continuous}
          title={translate(locale, 'continuousPlay')}
          onClick={() => playbackStore.setContinuous(!state.continuous)}
        >
          <Repeat aria-hidden="true" />
        </button>
        <button
          type="button"
          className="button button--quiet mini-player__speed"
          aria-label={translate(locale, 'playbackSpeed')}
          onClick={() => playbackStore.setPlaybackRate(nextSpeed)}
        >
          {state.playbackRate}×
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={translate(locale, 'mute')}
          aria-pressed={state.muted}
          onClick={() => playbackStore.toggleMute()}
        >
          {state.muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
        </button>
        <input
          type="range"
          className="mini-player__volume"
          min={0}
          max={1}
          step={0.05}
          value={state.muted ? 0 : state.volume}
          aria-label={translate(locale, 'volume')}
          onChange={(event) => {
            const nextVolume = Number(event.target.value)
            if (state.muted && nextVolume > 0) playbackStore.toggleMute()
            playbackStore.setVolume(nextVolume)
          }}
        />
        <button
          type="button"
          className="button button--quiet"
          onClick={() => onOpenItem(track.itemId)}
        >
          <ExternalLink aria-hidden="true" /> {translate(locale, 'openItem')}
        </button>
        {track.hasLocation && onShowOnMap && (
          <button
            type="button"
            className="button button--quiet"
            onClick={() => onShowOnMap(track.itemId)}
          >
            <MapPin aria-hidden="true" /> {translate(locale, 'showOnMap')}
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={translate(locale, 'stopPlayback')}
          onClick={() => playbackStore.stop()}
        >
          <X aria-hidden="true" />
        </button>
      </div>
    </aside>
  )
}
