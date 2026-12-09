import { CalendarDays, LocateFixed, LockKeyhole, MapPin, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Activity, Locale, Project, StableId } from '@cesta/domain'
import { getLocalizedText, translate } from '@cesta/i18n'
import { localeTag, toLocalDateTimeValue } from '../../utils.js'
import { MapPicker } from '../map/MapPicker.js'
import { RecorderField, type RecordedTake } from './RecorderField.js'
import { useModalFocusTrap } from '../../components/useModalFocusTrap.js'

export type NewItemMode = 'listening' | 'recording' | 'both'

export interface CapturedCoordinates {
  latitude: number
  longitude: number
  accuracyM: number
  capturedAt: string
}

export interface NewItemFormValue {
  mode: NewItemMode
  projectId: StableId
  activityId?: StableId
  title: string
  note: string
  date: string
  place: string
  coordinates?: CapturedCoordinates
  visibility: 'private' | 'project'
  rightsAcknowledged: boolean
  file?: File
}

interface CreateItemDialogProps {
  projects: Project[]
  activities: Activity[]
  locale: Locale
  onClose: () => void
  onCreate: (value: NewItemFormValue, intent: 'draft' | 'create') => Promise<void>
  onCreateProject?: (title: string) => Project | undefined
}

export function CreateItemDialog({
  projects,
  activities,
  locale,
  onClose,
  onCreate,
  onCreateProject,
}: CreateItemDialogProps) {
  const initialProject = projects[0]
  const [mode, setMode] = useState<NewItemMode>('listening')
  const [selectedProjectId, setSelectedProjectId] = useState<StableId | undefined>(
    initialProject?.id,
  )
  const projectId =
    selectedProjectId && projects.some((project) => project.id === selectedProjectId)
      ? selectedProjectId
      : projects[0]?.id
  const [quickProjectTitle, setQuickProjectTitle] = useState('')
  const matchingActivities = useMemo(
    () => activities.filter((activity) => activity.projectId === projectId),
    [activities, projectId],
  )
  const [activityId, setActivityId] = useState<StableId | undefined>(matchingActivities[0]?.id)
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [date, setDate] = useState(() => toLocalDateTimeValue(new Date()))
  const [place, setPlace] = useState('')
  const [coordinates, setCoordinates] = useState<CapturedCoordinates>()
  const [visibility, setVisibility] = useState<'private' | 'project'>('project')
  const [rightsAcknowledged, setRightsAcknowledged] = useState(false)
  const [file, setFile] = useState<File>()
  const [take, setTake] = useState<RecordedTake>()
  const [locating, setLocating] = useState(false)
  const [showMapPicker, setShowMapPicker] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  const dialogRef = useModalFocusTrap<HTMLElement>(true, onClose)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const requiresNote = mode === 'listening' || mode === 'both'
  const requiresFile = mode === 'recording' || mode === 'both'
  const valid =
    Boolean(projectId) &&
    title.trim().length > 0 &&
    (!requiresNote || note.trim().length > 0) &&
    (!requiresFile || Boolean(file)) &&
    rightsAcknowledged

  async function persist(intent: 'draft' | 'create') {
    if (!projectId || (intent === 'create' && !valid)) return
    setSaving(true)
    setError('')
    try {
      await onCreate(
        {
          mode,
          projectId,
          ...(activityId ? { activityId } : {}),
          title:
            title.trim() ||
            `${translate(locale, 'untitledListening')}, ${new Date().toLocaleDateString(
              localeTag(locale),
              { day: 'numeric', month: 'short', year: 'numeric' },
            )}`,
          note: note.trim(),
          date,
          place: place.trim(),
          ...(coordinates ? { coordinates } : {}),
          visibility,
          rightsAcknowledged,
          ...(mode !== 'listening' && file ? { file } : {}),
        },
        intent,
      )
      onClose()
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : translate(locale, 'unableToCreateTheItem'),
      )
      setSaving(false)
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    await persist('create')
  }

  function detectLocation() {
    if (!navigator.geolocation) {
      setError(translate(locale, 'geolocationUnavailable'))
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      ({ coords, timestamp }) => {
        if (!mounted.current) return
        if (
          !Number.isFinite(coords.latitude) ||
          !Number.isFinite(coords.longitude) ||
          Math.abs(coords.latitude) > 90 ||
          Math.abs(coords.longitude) > 180
        ) {
          setError(translate(locale, 'geolocationUnavailable'))
          setLocating(false)
          return
        }
        setCoordinates({
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracyM: coords.accuracy,
          capturedAt: new Date(timestamp).toISOString(),
        })
        setError('')
        setLocating(false)
      },
      () => {
        if (!mounted.current) return
        setError(translate(locale, 'geolocationDenied'))
        setLocating(false)
      },
      { enableHighAccuracy: false, timeout: 8_000 },
    )
  }

  function captureTake(nextTake: RecordedTake) {
    setTake(nextTake)
    setFile(nextTake.file)
    // The recorder knows exactly when capture started; carry the real
    // timestamp into the event date.
    setDate(toLocalDateTimeValue(nextTake.startedAt))
  }

  function discardTake() {
    setTake(undefined)
    setFile(undefined)
  }

  return (
    <div className="dialog-backdrop capture-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="capture-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-item-title"
        tabIndex={-1}
      >
        <header className="capture-topbar">
          <span className="wordmark">Cesta</span>
          <button
            className="icon-button"
            type="button"
            onClick={onClose}
            aria-label={translate(locale, 'close')}
          >
            <X aria-hidden="true" />
          </button>
        </header>
        <form onSubmit={submit}>
          <div className="capture-content">
            <div className="capture-heading">
              <h2 id="new-item-title">
                {mode === 'recording'
                  ? translate(locale, 'newRecording')
                  : mode === 'both'
                    ? translate(locale, 'newRecordingAndListening')
                    : translate(locale, 'newListeningNote')}
              </h2>
              <p>
                {mode === 'recording'
                  ? translate(locale, 'recordFromTheMicrophoneOrAttach')
                  : translate(locale, 'listeningStandalone')}
              </p>
            </div>

            <div className="mode-control" aria-label={translate(locale, 'itemCreationMode')}>
              {(['listening', 'recording', 'both'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  data-selected={mode === value}
                  onClick={() => {
                    setMode(value)
                    if (value === 'listening') {
                      // Audio captured before switching must not silently
                      // attach to a listening-only Item.
                      setTake(undefined)
                      setFile(undefined)
                    }
                  }}
                >
                  {translate(locale, value === 'listening' ? 'listeningNote' : value)}
                </button>
              ))}
            </div>

            {projects.length === 0 ? (
              <div className="field field--wide">
                <span>{translate(locale, 'project')}</span>
                <p className="field-hint">{translate(locale, 'thisLibraryHasNoProjectsYet')}</p>
                {onCreateProject && (
                  <div className="inline-actions">
                    <input
                      value={quickProjectTitle}
                      onChange={(event) => setQuickProjectTitle(event.target.value)}
                      placeholder={translate(locale, 'nameYourFirstProject')}
                      aria-label={translate(locale, 'addProject')}
                    />
                    <button
                      className="button button--quiet"
                      type="button"
                      disabled={!quickProjectTitle.trim()}
                      onClick={() => {
                        const created = onCreateProject(quickProjectTitle.trim())
                        if (created) {
                          setSelectedProjectId(created.id)
                          setQuickProjectTitle('')
                        }
                      }}
                    >
                      {translate(locale, 'createProject')}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <label className="field field--wide">
                <span>{translate(locale, 'project')}</span>
                <select
                  required
                  value={projectId}
                  onChange={(event) => {
                    const nextProject = event.target.value as StableId
                    setSelectedProjectId(nextProject)
                    setActivityId(
                      activities.find((activity) => activity.projectId === nextProject)?.id,
                    )
                  }}
                >
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {getLocalizedText(project.title, locale)}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="field field--wide">
              <span>{translate(locale, 'activity')}</span>
              <select
                value={activityId ?? ''}
                onChange={(event) =>
                  setActivityId(event.target.value ? (event.target.value as StableId) : undefined)
                }
              >
                <option value="">—</option>
                {matchingActivities.map((activity) => (
                  <option key={activity.id} value={activity.id}>
                    {getLocalizedText(activity.title, locale)}
                  </option>
                ))}
              </select>
            </label>

            <label className="field field--wide">
              <span>{translate(locale, 'title')}</span>
              <input
                required
                data-modal-initial-focus
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>

            {requiresNote && (
              <label className="field field--wide">
                <span>{translate(locale, 'listeningNote')}</span>
                <textarea
                  required
                  rows={5}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
            )}

            {requiresFile && (
              <div className="field field--wide recorder-block">
                <span>{translate(locale, 'recording')}</span>
                <RecorderField
                  locale={locale}
                  take={take}
                  onCapture={captureTake}
                  onDiscard={discardTake}
                />
                {!take && (
                  <label className="recorder-upload">
                    <span>{translate(locale, 'orAttachAudioFile')}</span>
                    <input
                      type="file"
                      accept="audio/*"
                      onChange={(event) => {
                        setTake(undefined)
                        setFile(event.target.files?.[0])
                      }}
                    />
                    <small>{translate(locale, 'audioReferenceWarning')}</small>
                  </label>
                )}
              </div>
            )}

            <label className="field field--wide field--icon">
              <span>{translate(locale, 'dateAndTime')}</span>
              <div>
                <input
                  type="datetime-local"
                  value={date}
                  onChange={(event) => setDate(event.target.value)}
                />
                <CalendarDays aria-hidden="true" />
              </div>
              <small>{translate(locale, 'entered')}</small>
            </label>
            <label className="field field--wide field--icon">
              <span>
                {mode === 'recording'
                  ? translate(locale, 'recordingPlace')
                  : translate(locale, 'listeningPlace')}
              </span>
              <div>
                <input value={place} onChange={(event) => setPlace(event.target.value)} />
                <LocateFixed aria-hidden="true" />
              </div>
            </label>
            {coordinates && (
              <p className="capture-location-status">
                {translate(locale, 'locationCapturedPrivately')}
                <button type="button" onClick={() => setCoordinates(undefined)}>
                  {translate(locale, 'remove')}
                </button>
              </p>
            )}
            <div className="inline-actions">
              <button
                className="location-button"
                type="button"
                onClick={detectLocation}
                disabled={locating}
              >
                <LocateFixed aria-hidden="true" />
                {locating ? translate(locale, 'locating') : translate(locale, 'useCurrentLocation')}
              </button>
              <button
                className="location-button"
                type="button"
                onClick={() => setShowMapPicker((open) => !open)}
              >
                <MapPin aria-hidden="true" />
                {showMapPicker
                  ? translate(locale, 'hideMapPicker')
                  : translate(locale, 'searchOrPickOnMap')}
              </button>
            </div>
            {showMapPicker && (
              <div className="field field--wide">
                <MapPicker
                  locale={locale}
                  showRoleSelector={false}
                  showPrivacySelector={false}
                  value={{
                    label: place,
                    ...(coordinates
                      ? {
                          latitude: coordinates.latitude,
                          longitude: coordinates.longitude,
                          accuracyM: coordinates.accuracyM,
                        }
                      : {}),
                    privacy: visibility === 'private' ? 'hidden' : 'blurred',
                    role: mode === 'recording' ? 'capture' : 'listening',
                    source: coordinates ? 'device' : 'manual',
                  }}
                  onChange={(next) => {
                    setPlace(next.label)
                    if (next.latitude !== undefined && next.longitude !== undefined) {
                      setCoordinates({
                        latitude: next.latitude,
                        longitude: next.longitude,
                        accuracyM: next.accuracyM ?? 25,
                        capturedAt: new Date().toISOString(),
                      })
                    } else {
                      setCoordinates(undefined)
                    }
                  }}
                />
              </div>
            )}

            <label className="field field--wide">
              <span>{translate(locale, 'visibility')}</span>
              <select
                value={visibility}
                onChange={(event) => setVisibility(event.target.value as typeof visibility)}
              >
                <option value="project">{translate(locale, 'project')}</option>
                <option value="private">{translate(locale, 'private')}</option>
              </select>
            </label>

            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={rightsAcknowledged}
                onChange={(event) => setRightsAcknowledged(event.target.checked)}
              />
              <span>{translate(locale, 'rightsAcknowledgement')}</span>
            </label>

            <p className="capture-local-note">
              <LockKeyhole aria-hidden="true" />
              {translate(locale, 'draftLocalNote')}
            </p>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
          </div>

          <footer className="capture-actions">
            <button
              className="button button--quiet"
              type="button"
              onClick={() => persist('draft')}
              disabled={saving || !projectId}
            >
              {translate(locale, 'saveDraft')}
            </button>
            <button className="button button--primary" type="submit" disabled={!valid || saving}>
              {saving ? translate(locale, 'saving') : translate(locale, 'createItem')}
            </button>
          </footer>
        </form>
      </section>
    </div>
  )
}
