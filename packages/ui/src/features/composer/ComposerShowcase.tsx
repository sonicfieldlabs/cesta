import { AudioLines, Headphones, Layers3 } from 'lucide-react'
import type { MouseEvent, RefObject } from 'react'
import type {
  CodedSilence,
  ListeningScore,
  ListeningTrackCue,
  Locale,
  SoundTrackCue,
  StableId,
  TextTrackCue,
  WorkstationCue,
  WorkstationNote,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { formatDuration } from '../../utils.js'
import {
  cueLabel,
  showcaseStateLabel,
  TRACK_COLORS,
  type AudioEntry,
  type ListeningEntry,
} from './composerHelpers.js'
import { WaveformGlyph } from './ComposerSubcomponents.js'

export interface ComposerShowcaseProps {
  active: ListeningScore
  locale: Locale
  durationMs: number
  playheadMs: number
  showcaseState: 'coded-silence' | 'sound-active' | 'natural-silence'
  showcaseAudibleSoundCues: SoundTrackCue[]
  activeMixerChannelCount: number
  activeTextCues: TextTrackCue[]
  activeListeningCues: ListeningTrackCue[]
  activeSilences: CodedSilence[]
  allCues: WorkstationCue[]
  noteById: Map<StableId, WorkstationNote>
  listeningById: Map<StableId, ListeningEntry>
  audioById: Map<StableId, AudioEntry>
  mediaErrors: Record<string, string>
  showcaseTimeRef: RefObject<HTMLTimeElement | null>
  showcasePlayheadRef: RefObject<HTMLSpanElement | null>
  onOpenItem: (id: StableId) => void
  onSeek: (event: MouseEvent<HTMLButtonElement>) => void
  onSeekTo: (ms: number) => void
}

export function ComposerShowcase({
  active,
  locale,
  durationMs,
  playheadMs,
  showcaseState,
  showcaseAudibleSoundCues,
  activeMixerChannelCount,
  activeTextCues,
  activeListeningCues,
  activeSilences,
  allCues,
  noteById,
  listeningById,
  audioById,
  mediaErrors,
  showcaseTimeRef,
  showcasePlayheadRef,
  onOpenItem,
  onSeek,
  onSeekTo,
}: ComposerShowcaseProps) {
  return (
    <div className="composer-showcase workstation-showcase">
      <div className="showcase-heading">
        <div>
          <Layers3 aria-hidden="true" />
          <h2>{active.title}</h2>
        </div>
        <p>{translate(locale, 'theScoreHoldsTextListeningSound')}</p>
      </div>

      <div className="showcase-live-state" data-state={showcaseState}>
        <span>{showcaseStateLabel(showcaseState, locale)}</span>
        <time ref={showcaseTimeRef}>{formatDuration(playheadMs)}</time>
      </div>

      <div className="showcase-mix-state" aria-label={translate(locale, 'activeMix')}>
        <span>
          {showcaseAudibleSoundCues.length}{' '}
          {showcaseAudibleSoundCues.length === 1
            ? translate(locale, 'audibleSource')
            : translate(locale, 'audibleSources')}
        </span>
        <span>
          {activeMixerChannelCount}{' '}
          {activeMixerChannelCount === 1
            ? translate(locale, 'openChannel')
            : translate(locale, 'openChannels')}
        </span>
        <span>{translate(locale, 'automatedStereoField')}</span>
      </div>

      <div className="showcase-active-content" aria-live="polite" aria-atomic="true">
        {activeTextCues.map((cue) => {
          const note = noteById.get(cue.noteId)
          return note ? (
            <article className="showcase-text-cue" key={cue.id}>
              {note.title ? <h3>{note.title}</h3> : null}
              <p>{note.body}</p>
            </article>
          ) : null
        })}
        {activeListeningCues.map((cue) => {
          const entry = listeningById.get(cue.listeningRecordId)
          return entry ? (
            <button
              className="showcase-listening-cue"
              type="button"
              key={cue.id}
              onClick={() => onOpenItem(entry.item.id)}
            >
              <Headphones aria-hidden="true" />
              <span>
                <strong>{entry.record.title ?? entry.item.title}</strong>
                <small>{entry.record.body}</small>
              </span>
            </button>
          ) : null
        })}
        {activeSilences.map((silence) => (
          <article className="showcase-coded-silence" key={silence.id}>
            <strong>{silence.label}</strong>
            {silence.description ? <p>{silence.description}</p> : null}
          </article>
        ))}
        {activeTextCues.length === 0 &&
        activeListeningCues.length === 0 &&
        activeSilences.length === 0 ? (
          <p className="showcase-empty-moment">
            {showcaseState === 'sound-active'
              ? translate(locale, 'soundOccupiesThisMomentWithoutOverlaid')
              : translate(locale, 'theTimelineContinuesInNaturalSilence')}
          </p>
        ) : null}
      </div>

      {Object.values(mediaErrors).length > 0 ? (
        <div className="showcase-media-warning" role="status">
          <strong>{translate(locale, 'unavailableSources')}</strong>
          <span>{[...new Set(Object.values(mediaErrors))].join(' ')}</span>
        </div>
      ) : null}

      <button
        className="showcase-canvas"
        type="button"
        onClick={onSeek}
        aria-label={translate(locale, 'combinedTimeline')}
      >
        {allCues.map((cue, index) => (
          <span
            className="showcase-layer"
            data-kind={cue.kind}
            key={cue.id}
            style={{
              left: `${(cue.startMs / durationMs) * 100}%`,
              width: `${(cue.durationMs / durationMs) * 100}%`,
              color: TRACK_COLORS[cue.kind],
            }}
          >
            {cue.kind === 'sound' ? <WaveformGlyph seed={index} /> : null}
          </span>
        ))}
        {active.codedSilences.map((silence) => (
          <span
            className="showcase-silence-marker"
            key={silence.id}
            style={{
              left: `${(silence.startMs / durationMs) * 100}%`,
              width: `${(silence.durationMs / durationMs) * 100}%`,
            }}
          />
        ))}
        <span
          ref={showcasePlayheadRef}
          className="composer-playhead"
          style={{ left: `${(playheadMs / durationMs) * 100}%` }}
        />
      </button>

      <div className="showcase-cues">
        {allCues.map((cue) => (
          <button type="button" key={cue.id} onClick={() => onSeekTo(cue.startMs)}>
            <span style={{ background: TRACK_COLORS[cue.kind] }} />
            <strong>{cueLabel(cue, noteById, listeningById, audioById, locale)}</strong>
            <small>
              {formatDuration(cue.startMs)}–{formatDuration(cue.startMs + cue.durationMs)}
            </small>
          </button>
        ))}
      </div>
      <p className="showcase-note">
        <AudioLines aria-hidden="true" />
        {translate(locale, 'liveViewCestaPlaysTheSources')}
      </p>
    </div>
  )
}
