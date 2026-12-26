import { Bird, Download, MapPin, RotateCcw, Save, Trash2 } from 'lucide-react'
import type { RefObject } from 'react'
import type {
  Activity as CestaActivity,
  Locale,
  LocationPrivacy,
  Project,
  StableId,
} from '@cesta/domain'
import { getLocalizedText, translate } from '@cesta/i18n'
import { localeTag } from '../../utils.js'
import { CaptureAudienceFields } from '../create/CaptureAudienceFields.js'
import type { CaptureAudience, CaptureVisibility } from '../create/captureAudience.js'
import type { useTakeLocation } from './useTakeLocation.js'
import { FocusedAudio } from '../../playback/FocusedAudio.js'
import type { BirdnetAnalysisResult } from '../bioacoustics/birdnetLogic.js'
import { birdnetAnalysisAvailable } from '../bioacoustics/birdnetManifest.js'
import { formatWeightedLevel } from './levels.js'
import type { FieldTake } from './recorderEngine.js'
import { formatRecorderClock } from './liveMeterBus.js'

export interface RecorderReviewPanelProps {
  locale: Locale
  take: FieldTake
  previewUrl: string | undefined
  reviewHeadingRef: RefObject<HTMLHeadingElement | null>
  title: string
  onTitleChange: (value: string) => void
  projectId: StableId
  projects: Project[]
  onProjectChange: (id: StableId) => void
  activityId: string
  activities: CestaActivity[]
  onActivityChange: (id: string) => void
  notes: string
  onNotesChange: (value: string) => void
  audience: CaptureAudience
  activityLimit: boolean
  audienceLimit: CaptureVisibility
  onAudienceChange: (audience: CaptureAudience) => void
  locationPolicy: LocationPrivacy
  location: ReturnType<typeof useTakeLocation>
  onSaveWithoutLocation: () => void
  birdnetInstalled: boolean
  machineAllowed: boolean
  onMachineAllowedChange: (allowed: boolean) => void
  birdnetRunning: boolean
  birdnetResult: BirdnetAnalysisResult | null
  onRunBirdnet: () => void
  saving: boolean
  onDiscard: () => void
  onSave: () => void
  onUpdateMarkerLabel: (markerId: string, label: string) => void
  onRemoveMarker: (markerId: string) => void
}

export function RecorderReviewPanel({
  locale,
  take,
  previewUrl,
  reviewHeadingRef,
  title,
  onTitleChange,
  projectId,
  projects,
  onProjectChange,
  activityId,
  activities,
  onActivityChange,
  notes,
  onNotesChange,
  audience,
  activityLimit,
  audienceLimit,
  onAudienceChange,
  locationPolicy,
  location,
  onSaveWithoutLocation,
  birdnetInstalled,
  machineAllowed,
  onMachineAllowedChange,
  birdnetRunning,
  birdnetResult,
  onRunBirdnet,
  saving,
  onDiscard,
  onSave,
  onUpdateMarkerLabel,
  onRemoveMarker,
}: RecorderReviewPanelProps) {
  const { coordinates, previous, locating } = location
  const fix = coordinates ?? previous
  const disabled = saving || birdnetRunning || !title.trim() || !projectId
  return (
    <section className="recorder-panel recorder-review">
      <div className="section-heading">
        <h2 ref={reviewHeadingRef} tabIndex={-1}>
          {translate(locale, 'reviewAndSaveTake')}
        </h2>
        <button
          type="button"
          className="button button--quiet"
          disabled={saving || birdnetRunning}
          onClick={onDiscard}
        >
          <RotateCcw aria-hidden="true" /> {translate(locale, 'discardRecording')}
        </button>
      </div>

      {previewUrl && <FocusedAudio controls src={previewUrl} className="recorder-review__audio" />}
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
          <strong>{formatRecorderClock(take.durationMs)}</strong>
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
                <code>{formatRecorderClock(marker.offsetMs)}</code>
                <input
                  value={marker.label}
                  onChange={(event) => onUpdateMarkerLabel(marker.id, event.target.value)}
                />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={translate(locale, 'remove')}
                  onClick={() => onRemoveMarker(marker.id)}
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
          <input value={title} onChange={(event) => onTitleChange(event.target.value)} />
        </label>
        <label className="field">
          <span>{translate(locale, 'project')}</span>
          <select
            disabled={saving}
            value={projectId}
            onChange={(event) => onProjectChange(event.target.value as StableId)}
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
          <select
            disabled={saving}
            value={activityId}
            onChange={(event) => onActivityChange(event.target.value)}
          >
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
            disabled={locating || saving || birdnetRunning}
            onClick={location.capture}
          >
            <MapPin aria-hidden="true" />
            {translate(locale, 'useCurrentLocation')}
          </button>
          <div role="status">
            {locating && <p>{translate(locale, 'locating')}</p>}
            {fix && (
              <p>
                {translate(
                  locale,
                  coordinates ? 'recorderLocationSelected' : 'recorderLocationPrevious',
                )}{' '}
                · {fix.lat.toFixed(5)}, {fix.lng.toFixed(5)} ·{' '}
                {fix.accuracyM !== undefined && <>±{fix.accuracyM} m · </>}
                {fix.capturedAt
                  ? new Date(fix.capturedAt).toLocaleString(localeTag(locale))
                  : translate(locale, 'recorderLocationUnknownTime')}
              </p>
            )}
            {coordinates && (
              <p>
                {translate(locale, 'recorderLocationPolicy', {
                  policy: translate(
                    locale,
                    locationPolicy === 'area_only' ? 'areaOnly' : locationPolicy,
                  ),
                })}
              </p>
            )}
          </div>
          {location.error && <small role="alert">{translate(locale, location.error)}</small>}
          {(fix || locating) && (
            <button
              type="button"
              className="button button--quiet"
              disabled={saving || birdnetRunning}
              onClick={() => location.reset()}
            >
              {translate(locale, 'recorderRemoveLocation')}
            </button>
          )}
        </div>
      </div>

      <label className="field field--wide">
        <span>{translate(locale, 'listeningNote')}</span>
        <textarea
          rows={3}
          value={notes}
          onChange={(event) => onNotesChange(event.target.value)}
          placeholder={translate(locale, 'fieldContextPlaceholder')}
        />
      </label>

      <div className="recorder-config-grid">
        <CaptureAudienceFields
          locale={locale}
          className="field"
          activity={activityLimit}
          limit={audienceLimit}
          audience={audience}
          onChange={onAudienceChange}
          disabled={saving}
          hasRecord={Boolean(notes.trim() || take.markers.length)}
        />
      </div>

      <div className="recorder-review__actions">
        {birdnetAnalysisAvailable() && birdnetInstalled && (
          <>
            <label>
              <input
                type="checkbox"
                checked={machineAllowed}
                disabled={birdnetRunning || saving}
                onChange={(event) => onMachineAllowedChange(event.target.checked)}
              />
              {translate(locale, 'birdnetOptIn')}
            </label>
            <button
              type="button"
              className="button button--quiet"
              disabled={birdnetRunning || !machineAllowed || saving}
              onClick={onRunBirdnet}
            >
              <Bird aria-hidden="true" />
              {birdnetRunning
                ? translate(locale, 'analyzingWithBirdnet24')
                : translate(locale, 'analyzeBirdsBirdnet24')}
            </button>
          </>
        )}
        {(locating || coordinates) && (
          <button
            type="button"
            className="button button--quiet"
            disabled={disabled}
            onClick={onSaveWithoutLocation}
          >
            {translate(locale, 'recorderSaveWithoutLocation')}
          </button>
        )}
        <button
          type="button"
          className="button button--primary"
          disabled={disabled || locating}
          onClick={onSave}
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
  )
}
