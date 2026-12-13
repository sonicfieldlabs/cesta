import { FileText, Headphones, Plus, Trash2 } from 'lucide-react'
import { memo, useState, type CSSProperties, type PointerEvent } from 'react'
import type { MediaSources } from '@cesta/client'
import {
  SOUND_AUTOMATION_LIMITS,
  type AudioAsset,
  type Item,
  type Locale,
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
import { translate } from '@cesta/i18n'
import { formatDuration } from '../../utils.js'
import {
  automationValueFromVerticalRatio,
  automationValueLabel,
  automationValueToVerticalPercent,
} from './automation.js'
import {
  automationParameterLabel,
  clampNumber,
  cueItemId,
  cueLabel,
  formatSignedDb,
  resolveLayerMedia,
  round,
  TRACK_COLORS,
  trackKindLabel,
  truncate,
  type AudioEntry,
  type ListeningEntry,
} from './composerHelpers.js'
import { trackIsAudible } from './playback.js'

export function ScoreTitleInput({
  title,
  locale,
  onCommit,
}: {
  title: string
  locale: Locale
  onCommit: (title: string) => void
}) {
  const [draft, setDraft] = useState(title)
  const commit = () => {
    const next = draft.trim()
    if (!next) setDraft(title)
    else if (next !== title) onCommit(next)
  }
  return (
    <input
      aria-label={translate(locale, 'compositionTitle')}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          setDraft(title)
          event.currentTarget.blur()
        }
      }}
    />
  )
}

export const SemanticTrackHeader = memo(function SemanticTrackHeader({
  track,
  index,
  locale,
  selectedCue,
  selectedTrack,
  playing,
  trackSoloActive,
  noteById,
  listeningById,
  audioById,
  onSelect,
  onSelectTrack,
  onOpenItem,
  onUpdateMixer,
  onAddAutomationPoint,
  onRemoveTrack,
}: {
  track: WorkstationTrack
  index: number
  locale: Locale
  selectedCue?: WorkstationCue
  selectedTrack: boolean
  playing: boolean
  trackSoloActive: boolean
  noteById: Map<StableId, WorkstationNote>
  listeningById: Map<StableId, ListeningEntry>
  audioById: Map<StableId, AudioEntry>
  onSelect: (cue: WorkstationCue) => void
  onSelectTrack: (trackId: StableId) => void
  onOpenItem: (id: StableId) => void
  onUpdateMixer: (trackId: StableId, update: Partial<SoundTrack['mixer']>) => void
  onAddAutomationPoint: (trackId: StableId, parameter: SoundAutomationParameter) => void
  onRemoveTrack: (trackId: StableId) => void
}) {
  const selectedInTrack = selectedTrack || selectedCue?.trackId === track.id
  const trackAudible = track.kind === 'sound' && trackIsAudible(track, trackSoloActive)
  return (
    <article
      className="daw-track-header semantic-track-header"
      data-selected={selectedInTrack}
      data-track-kind={track.kind}
      data-muted={track.kind === 'sound' && track.mixer.muted}
      style={{ '--track-color': TRACK_COLORS[track.kind] } as CSSProperties}
    >
      <button
        className="daw-track-title"
        type="button"
        onClick={() => {
          if (track.kind === 'sound') onSelectTrack(track.id)
          else if (track.cues[0]) onSelect(track.cues[0])
        }}
      >
        <span>{String(index + 1).padStart(2, '0')}</span>
        <strong>{track.name}</strong>
      </button>
      <span className="semantic-track-kind">{trackKindLabel(track.kind, locale)}</span>
      {track.kind === 'sound' ? (
        <div
          className="daw-track-mixer"
          aria-label={`${track.name} ${translate(locale, 'mixerChannel')}`}
        >
          <div className="daw-mixer-switches">
            <button
              type="button"
              aria-label={`${translate(locale, 'mute')} ${track.name}`}
              aria-pressed={track.mixer.muted}
              data-active={track.mixer.muted}
              onClick={() => onUpdateMixer(track.id, { muted: !track.mixer.muted })}
            >
              M
            </button>
            <button
              type="button"
              aria-label={`Solo ${track.name}`}
              aria-pressed={track.mixer.solo}
              data-active={track.mixer.solo}
              onClick={() => onUpdateMixer(track.id, { solo: !track.mixer.solo })}
            >
              S
            </button>
            <span className="daw-meter" data-active={playing && trackAudible} aria-hidden="true">
              {Array.from({ length: 5 }, (_, meterIndex) => (
                <i key={meterIndex} />
              ))}
            </span>
          </div>
          <label className="daw-mixer-control">
            <span>{translate(locale, 'volume')}</span>
            <input
              type="range"
              min={SOUND_AUTOMATION_LIMITS.volume.min}
              max={SOUND_AUTOMATION_LIMITS.volume.max}
              step="0.5"
              value={track.mixer.gainDb}
              aria-label={`${translate(locale, 'volume')} ${track.name}`}
              onChange={(event) => onUpdateMixer(track.id, { gainDb: Number(event.target.value) })}
            />
            <output>{formatSignedDb(track.mixer.gainDb)}</output>
          </label>
          <label className="daw-mixer-control">
            <span>{translate(locale, 'pan')}</span>
            <input
              type="range"
              min={SOUND_AUTOMATION_LIMITS.pan.min}
              max={SOUND_AUTOMATION_LIMITS.pan.max}
              step="0.01"
              value={track.mixer.pan}
              aria-label={`${translate(locale, 'pan')} ${track.name}`}
              onChange={(event) => onUpdateMixer(track.id, { pan: Number(event.target.value) })}
            />
            <output>{automationValueLabel('pan', track.mixer.pan)}</output>
          </label>
          <div className="daw-automation-actions">
            <button
              type="button"
              onClick={() => onAddAutomationPoint(track.id, 'volume')}
              aria-label={`+ Vol · ${translate(locale, 'addVolumePointTo')} ${track.name}`}
            >
              + Vol
            </button>
            <button
              type="button"
              onClick={() => onAddAutomationPoint(track.id, 'pan')}
              aria-label={`+ Pan · ${translate(locale, 'addPanPointTo')} ${track.name}`}
            >
              + Pan
            </button>
            <span>
              {track.cues.length}{' '}
              {translate(locale, track.cues.length === 1 ? 'cueWord' : 'cueWords')}
            </span>
            {track.cues.length === 0 ? (
              <button
                type="button"
                className="daw-remove-track"
                onClick={() => onRemoveTrack(track.id)}
                aria-label={`${translate(locale, 'removeEmptyTrack')} ${track.name}`}
              >
                <Trash2 aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="semantic-track-summary">
          {track.kind === 'text' ? (
            <FileText aria-hidden="true" />
          ) : (
            <Headphones aria-hidden="true" />
          )}
          <span>
            {track.cues.length} {translate(locale, 'timedCues')}
          </span>
          {track.cues.slice(0, 2).map((cue) => {
            const itemId = cueItemId(cue, listeningById, audioById)
            return (
              <button
                type="button"
                key={cue.id}
                onClick={() => onSelect(cue)}
                onDoubleClick={() => itemId && onOpenItem(itemId)}
              >
                {truncate(cueLabel(cue, noteById, listeningById, audioById, locale), 28)}
              </button>
            )
          })}
        </div>
      )}
    </article>
  )
})

export const AutomationLaneEditor = memo(function AutomationLaneEditor({
  track,
  lane,
  durationMs,
  locale,
  selectedPointId,
  onAddPoint,
  onSelectPoint,
  onUpdatePoint,
  onRemovePoint,
  onBeginDrag,
}: {
  track: SoundTrack
  lane: SoundAutomationLane
  durationMs: number
  locale: Locale
  selectedPointId?: StableId
  onAddPoint: (
    trackId: StableId,
    parameter: SoundAutomationParameter,
    timeMs?: number,
    value?: number,
  ) => void
  onSelectPoint: (trackId: StableId, laneId: StableId, point: SoundAutomationPoint) => void
  onUpdatePoint: (
    trackId: StableId,
    laneId: StableId,
    pointId: StableId,
    values: { timeMs?: number; value?: number },
  ) => void
  onRemovePoint: (trackId: StableId, laneId: StableId, pointId: StableId) => void
  onBeginDrag: (
    event: PointerEvent<HTMLButtonElement>,
    track: SoundTrack,
    lane: SoundAutomationLane,
    point: SoundAutomationPoint,
  ) => void
}) {
  const label = automationParameterLabel(lane.parameter, locale)
  const points = lane.points
    .map(
      (point) =>
        `${(point.timeMs / durationMs) * 100},${automationValueToVerticalPercent(lane.parameter, point.value)}`,
    )
    .join(' ')
  return (
    <div
      className="daw-automation-lane"
      data-parameter={lane.parameter}
      role="group"
      aria-label={`${track.name} ${label}`}
      onDoubleClick={(event) => {
        if (event.target !== event.currentTarget) return
        const bounds = event.currentTarget.getBoundingClientRect()
        onAddPoint(
          track.id,
          lane.parameter,
          ((event.clientX - bounds.left) / bounds.width) * durationMs,
          automationValueFromVerticalRatio(
            lane.parameter,
            (event.clientY - bounds.top) / bounds.height,
          ),
        )
      }}
    >
      <div className="daw-automation-lane-heading">
        <span>{label}</span>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            onAddPoint(track.id, lane.parameter)
          }}
          aria-label={translate(locale, 'addPointAtThePlayhead')}
        >
          +
        </button>
      </div>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {points ? (
          <polyline points={points} vectorEffect="non-scaling-stroke" />
        ) : (
          <line x1="0" y1="50" x2="100" y2="50" />
        )}
      </svg>
      {lane.points.map((point) => (
        <button
          type="button"
          className="daw-automation-point"
          key={point.id}
          data-selected={point.id === selectedPointId}
          style={{
            left: `${(point.timeMs / durationMs) * 100}%`,
            top: `${automationValueToVerticalPercent(lane.parameter, point.value)}%`,
          }}
          title={`${formatDuration(point.timeMs)} · ${automationValueLabel(lane.parameter, point.value)}`}
          aria-label={`${label}, ${formatDuration(point.timeMs)}, ${automationValueLabel(lane.parameter, point.value)}`}
          onClick={(event) => {
            event.stopPropagation()
            onSelectPoint(track.id, lane.id, point)
          }}
          onPointerDown={(event) => onBeginDrag(event, track, lane, point)}
          onKeyDown={(event) => {
            const timeStep = event.shiftKey ? 1_000 : 100
            const valueStep = lane.parameter === 'volume' ? 0.5 : 0.05
            if (event.key === 'Delete' || event.key === 'Backspace') {
              event.preventDefault()
              onRemovePoint(track.id, lane.id, point.id)
            } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault()
              onUpdatePoint(track.id, lane.id, point.id, {
                timeMs: point.timeMs + (event.key === 'ArrowLeft' ? -timeStep : timeStep),
              })
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault()
              onUpdatePoint(track.id, lane.id, point.id, {
                value: point.value + (event.key === 'ArrowUp' ? valueStep : -valueStep),
              })
            }
          }}
        />
      ))}
    </div>
  )
})

export const SemanticCueClip = memo(function SemanticCueClip({
  cue,
  index,
  selected,
  pixelsPerSecond,
  visualMode,
  locale,
  noteById,
  listeningById,
  audioById,
  mediaBaseUrl,
  resolveMediaSources,
  onPointerDown,
  onSelect,
}: {
  cue: WorkstationCue
  index: number
  selected: boolean
  pixelsPerSecond: number
  visualMode: 'waveform' | 'spectrogram'
  locale: Locale
  noteById: Map<StableId, WorkstationNote>
  listeningById: Map<StableId, ListeningEntry>
  audioById: Map<StableId, AudioEntry>
  mediaBaseUrl: string
  resolveMediaSources?: (item: Item, asset: AudioAsset) => MediaSources
  onPointerDown: (event: PointerEvent<HTMLElement>, cue: WorkstationCue) => void
  onSelect: (cue: WorkstationCue) => void
}) {
  const label = cueLabel(cue, noteById, listeningById, audioById, locale)
  const audioEntry = cue.kind === 'sound' ? audioById.get(cue.audioAssetId) : undefined
  const media = audioEntry
    ? resolveLayerMedia(audioEntry.item, audioEntry.asset, mediaBaseUrl, resolveMediaSources)
    : undefined
  const visualUrl =
    visualMode === 'spectrogram'
      ? (media?.spectrogramUrl ?? media?.waveformUrl)
      : media?.waveformUrl
  const fadeInPercent =
    cue.kind === 'sound' && cue.fadeIn
      ? Math.min(100, (cue.fadeIn.durationMs / cue.durationMs) * 100)
      : 0
  const fadeOutPercent =
    cue.kind === 'sound' && cue.fadeOut
      ? Math.min(100, (cue.fadeOut.durationMs / cue.durationMs) * 100)
      : 0

  return (
    <div
      className="daw-clip semantic-cue-clip"
      role="button"
      tabIndex={0}
      data-selected={selected}
      data-kind={cue.kind}
      data-visual={visualMode}
      style={
        {
          left: (cue.startMs / 1_000) * pixelsPerSecond,
          width: Math.max(28, (cue.durationMs / 1_000) * pixelsPerSecond),
          '--track-color': TRACK_COLORS[cue.kind],
          '--fade-in': `${fadeInPercent}%`,
          '--fade-out': `${fadeOutPercent}%`,
        } as CSSProperties
      }
      aria-description={translate(locale, 'cueTimingHint')}
      onPointerDown={(event) => onPointerDown(event, cue)}
      onFocus={() => onSelect(cue)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          onSelect(cue)
        }
      }}
    >
      <div className="daw-clip-label">
        <strong>{label}</strong>{' '}
        <span>
          {formatDuration(cue.startMs)} · {formatDuration(cue.durationMs)}
        </span>
      </div>
      {cue.kind === 'sound' ? <WaveformGlyph seed={index} /> : null}
      {cue.kind === 'text' ? (
        <p className="semantic-cue-copy">{truncate(noteById.get(cue.noteId)?.body ?? '', 180)}</p>
      ) : null}
      {cue.kind === 'listening' ? (
        <p className="semantic-cue-copy">
          {truncate(listeningById.get(cue.listeningRecordId)?.record.body ?? '', 180)}
        </p>
      ) : null}
      {visualUrl ? (
        <img
          className="daw-clip-visual"
          src={visualUrl}
          alt=""
          draggable={false}
          onError={(event) => {
            event.currentTarget.hidden = true
          }}
        />
      ) : null}
      {cue.kind === 'sound' ? (
        <svg
          className="daw-fade-envelope"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polyline
            points={`0,98 ${fadeInPercent},5 ${100 - fadeOutPercent},5 100,98`}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      ) : null}
    </div>
  )
})

export const ArchiveEntryButton = memo(function ArchiveEntryButton({
  title,
  meta,
  badge,
  ariaLabel,
  kind,
  referenceId,
  onAdd,
}: {
  title: string
  meta: string
  badge: string
  ariaLabel: string
  kind: WorkstationTrackKind
  referenceId: StableId
  onAdd: (kind: WorkstationTrackKind, referenceId: StableId) => void
}) {
  return (
    <button
      type="button"
      className="composer-archive-entry"
      onClick={() => onAdd(kind, referenceId)}
    >
      <span>{badge}</span>
      <strong>{title}</strong>
      <small>{meta}</small>
      <span className="sr-only">{ariaLabel}</span>
      <Plus aria-hidden="true" />
    </button>
  )
})

export const DawTimelineTicks = memo(function DawTimelineTicks({
  duration,
  zoom,
}: {
  duration: number
  zoom: number
}) {
  const step = zoom >= 1.8 ? 5 : 10
  const ticks = Array.from({ length: Math.floor(duration / step) + 1 }, (_, index) => index * step)
  return (
    <span className="daw-ruler-ticks" aria-hidden="true">
      {ticks.map((seconds) => (
        <i key={seconds} style={{ left: `${(seconds / duration) * 100}%` }}>
          {formatDuration(seconds * 1_000)}
        </i>
      ))}
    </span>
  )
})

export const DawTimeBands = memo(function DawTimeBands({
  duration,
  zoom,
}: {
  duration: number
  zoom: number
}) {
  const step = zoom >= 1.8 ? 5 : 10
  const count = Math.ceil(duration / step)
  return (
    <span className="daw-time-bands" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <i
          key={index}
          style={{
            left: `${((index * step) / duration) * 100}%`,
            width: `${(step / duration) * 100}%`,
          }}
        />
      ))}
    </span>
  )
})

export const WaveformGlyph = memo(function WaveformGlyph({ seed }: { seed: number }) {
  const points = Array.from({ length: 44 }, (_, index) => {
    const x = (index / 43) * 100
    const amplitude = 8 + ((index * 17 + seed * 13) % 23)
    const direction = index % 2 ? 1 : -1
    return `${x.toFixed(2)},${(50 + direction * amplitude).toFixed(2)}`
  }).join(' ')
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
})

export function NumberField({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string
  value: number
  min: number
  max?: number
  onChange: (value: number) => void
}) {
  // Clearing the input to retype must not immediately clamp the value to the
  // minimum; the empty state lives locally and commits on blur.
  const [draft, setDraft] = useState<string>()
  return (
    <label>
      <span>{label}</span>
      <input
        type="number"
        aria-label={label}
        min={min}
        {...(max === undefined ? {} : { max })}
        step="0.1"
        value={draft ?? round(value)}
        onChange={(event) => {
          const next = event.target.value
          if (next === '' || Number.isNaN(Number(next))) {
            setDraft(next)
            return
          }
          setDraft(undefined)
          onChange(clampNumber(Number(next), min, max))
        }}
        onBlur={() => setDraft(undefined)}
      />
    </label>
  )
}
