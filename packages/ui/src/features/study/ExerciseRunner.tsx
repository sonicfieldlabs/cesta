import { BookOpen, Clock, Pause, Play, RotateCcw, Save, Sparkles, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { CaptureAudienceFields } from '../create/CaptureAudienceFields.js'
import { reviewedVisibility, type CaptureAudience } from '../create/captureAudience.js'
import { captureDefaults, type Item, type Locale, type Project, type StableId } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { useModalFocusTrap } from '../../components/useModalFocusTrap.js'
import { useDraftGuard } from '../../components/draftGuard.js'
import { projectName } from '../../utils.js'
import {
  bilingualText,
  type ExerciseResponsePayload,
  type LexiconEntry,
  type ListeningExercise,
} from './studyTypes.js'

export interface ExerciseRunnerProps {
  exercise: ListeningExercise
  projects: Project[]
  items: Item[]
  locale: Locale
  lexiconIndex: ReadonlyMap<string, LexiconEntry>
  onClose: () => void
  onOpenLexiconTerm?: (termId: string) => void
  onSave?: (payload: ExerciseResponsePayload) => Promise<void> | void
}

const LISTENING_METHODS = [
  { id: 'in_situ', en: 'In situ (direct environment)', es: 'In situ (entorno directo)' },
  {
    id: 'headphones',
    en: 'Headphones (recorded playback)',
    es: 'Audífonos (reproducción grabada)',
  },
  {
    id: 'loudspeakers',
    en: 'Loudspeakers / room playback',
    es: 'Altavoces / reproducción en sala',
  },
  { id: 'group_discussion', en: 'Group listening & dialogue', es: 'Escucha grupal y diálogo' },
  { id: 'studio_monitors', en: 'Studio monitors', es: 'Monitores de estudio' },
] as const

export function ExerciseRunner({
  exercise,
  projects,
  items,
  locale,
  lexiconIndex,
  onClose,
  onOpenLexiconTerm,
  onSave,
}: ExerciseRunnerProps) {
  const defaultTargetSeconds = Math.max(60, exercise.durationMinutes * 60)
  // The timer counts wall-clock time: a throttled or backgrounded tab does not slow it down.
  const [accumulatedMs, setAccumulatedMs] = useState(0)
  const [runningSince, setRunningSince] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [confirmingClose, setConfirmingClose] = useState(false)

  const [audience, setAudience] = useState<CaptureAudience>({})
  const [destination, setDestination] = useState<'new' | 'existing'>('new')
  const [projectId, setProjectId] = useState<StableId>(projects[0]?.id ?? ('' as StableId))
  const [targetItemId, setTargetItemId] = useState<StableId>(items[0]?.id ?? ('' as StableId))
  const [title, setTitle] = useState(() => bilingualText(exercise.title, locale))
  const [method, setMethod] = useState<string>(
    exercise.setting === 'recorded_audio'
      ? 'headphones'
      : exercise.setting === 'group'
        ? 'group_discussion'
        : 'in_situ',
  )
  const [conditions, setConditions] = useState('')
  const [responseBody, setResponseBody] = useState('')
  const [saving, setSaving] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const timerRunning = runningSince !== null
  const elapsedMs = accumulatedMs + (runningSince !== null ? Math.max(0, now - runningSince) : 0)
  const elapsedSec = Math.floor(elapsedMs / 1000)

  useEffect(() => {
    if (runningSince === null) return
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [runningSince])

  function toggleTimer() {
    const at = Date.now()
    setNow(at)
    if (runningSince === null) {
      setRunningSince(at)
    } else {
      setAccumulatedMs((total) => total + Math.max(0, at - runningSince))
      setRunningSince(null)
    }
  }

  function resetTimer() {
    setRunningSince(null)
    setAccumulatedMs(0)
    setNow(Date.now())
  }

  const hasTypedResponse = responseBody.trim().length > 0 || conditions.trim().length > 0
  useDraftGuard(hasTypedResponse, onClose, saving)

  /** Closing asks first when a response has been typed and not saved. */
  function requestClose() {
    if (hasTypedResponse) setConfirmingClose(true)
    else onClose()
  }

  // Escape first dismisses the discard question, then asks before discarding a typed response.
  const dialogRef = useModalFocusTrap<HTMLDivElement>(true, () => {
    if (confirmingClose) setConfirmingClose(false)
    else requestClose()
  })

  const remainingSec = Math.max(0, defaultTargetSeconds - elapsedSec)
  const completedTarget = elapsedSec >= defaultTargetSeconds
  const relatedTerms = exercise.relatedLexiconIds
    .map((id) => lexiconIndex.get(id))
    .filter((entry): entry is LexiconEntry => Boolean(entry))

  const target = items.find((item) => item.id === targetItemId)
  const effectiveProjectId =
    destination === 'existing' ? (target?.projectId ?? projectId) : projectId

  const project = projects.find((candidate) => candidate.id === effectiveProjectId)
  const limit = captureDefaults(project).visibility
  const itemVisibility =
    destination === 'existing' ? target?.visibility : reviewedVisibility(limit, audience.visibility)

  const canSave =
    Boolean(onSave) &&
    responseBody.trim().length > 0 &&
    Boolean(project) &&
    (destination === 'new' ? title.trim().length > 0 : Boolean(target)) &&
    !saving

  function insertPrompt(promptText: string) {
    setResponseBody((current) => {
      const prefix = current.trim().length > 0 ? `${current.trim()}\n\n` : ''
      return `${prefix}— ${promptText}\n`
    })
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (!canSave || !onSave) return
    setSaving(true)
    setErrorMessage(null)
    try {
      await onSave({
        exercise,
        title: title.trim() || bilingualText(exercise.title, locale),
        projectId: effectiveProjectId,
        ...(destination === 'new' && audience.visibility
          ? { visibility: reviewedVisibility(limit, audience.visibility) }
          : {}),
        recordVisibility: reviewedVisibility(
          itemVisibility ?? 'private',
          audience.recordVisibility,
        ),
        ...(destination === 'existing' && targetItemId ? { targetItemId } : {}),
        responseBody: responseBody.trim(),
        method,
        conditions: conditions.trim(),
        durationSec: Math.floor(
          (accumulatedMs + (runningSince !== null ? Math.max(0, Date.now() - runningSince) : 0)) /
            1000,
        ),
      })
      onClose()
    } catch (caught) {
      setErrorMessage(
        caught instanceof Error
          ? caught.message
          : translate(locale, 'couldNotSaveTheListeningResponse'),
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="study-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose()
      }}
    >
      <div
        ref={dialogRef}
        className="study-modal study-runner-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="exercise-runner-title"
      >
        <header className="study-modal__header">
          <div>
            <div className="study-card__badges">
              <span className="study-badge study-badge--origin">
                {exercise.origin === 'canonical'
                  ? translate(locale, 'canonicalLiterature')
                  : translate(locale, 'customExercise')}
              </span>
              <span className="study-badge">
                <Clock aria-hidden="true" />
                {exercise.durationMinutes} min
              </span>
              <span className="study-badge">
                {exercise.author} ({exercise.year})
              </span>
            </div>
            <h2 id="exercise-runner-title">{bilingualText(exercise.title, locale)}</h2>
            <p className="study-runner__subtitle">{bilingualText(exercise.subtitle, locale)}</p>
          </div>
          <button
            className="icon-button"
            type="button"
            onClick={requestClose}
            aria-label={translate(locale, 'closeExercise')}
          >
            <X aria-hidden="true" />
          </button>
        </header>

        {confirmingClose && (
          <div className="study-runner__confirm" role="alertdialog" aria-live="assertive">
            <p>{translate(locale, 'studyDiscardResponse')}</p>
            <button className="button button--quiet" type="button" onClick={onClose}>
              {translate(locale, 'studyDiscard')}
            </button>
            <button
              className="button button--primary"
              type="button"
              autoFocus
              onClick={() => setConfirmingClose(false)}
            >
              {translate(locale, 'studyKeepWriting')}
            </button>
          </div>
        )}

        <div className="study-runner__grid">
          <div className="study-runner__guide">
            <section className="study-timer" aria-label={translate(locale, 'listeningTimer')}>
              <div className="study-timer__readout">
                <span className="study-timer__label">
                  {completedTarget
                    ? translate(locale, 'suggestedTimeReached')
                    : translate(locale, 'remainingTime')}
                </span>
                <strong className="study-timer__clock" data-testid="exercise-timer-clock">
                  {completedTarget ? formatClock(elapsedSec) : formatClock(remainingSec)}
                </strong>
                <small>
                  {translate(locale, 'elapsed')}: {formatClock(elapsedSec)}
                </small>
              </div>
              <div className="study-timer__controls">
                <button className="button button--primary" type="button" onClick={toggleTimer}>
                  {timerRunning ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
                  {timerRunning
                    ? translate(locale, 'pause')
                    : elapsedSec > 0
                      ? translate(locale, 'resume')
                      : translate(locale, 'startSession')}
                </button>
                <button className="button button--quiet" type="button" onClick={resetTimer}>
                  <RotateCcw aria-hidden="true" />
                  {translate(locale, 'reset')}
                </button>
              </div>
            </section>

            <section className="study-runner__section">
              <h3>{translate(locale, 'procedure')}</h3>
              <ol className="study-steps-list">
                {exercise.steps.map((step, index) => (
                  <li key={`${exercise.id}-step-${index}`}>{bilingualText(step, locale)}</li>
                ))}
              </ol>
            </section>

            {exercise.reflectionPrompts.length > 0 && (
              <section className="study-runner__section">
                <h3>{translate(locale, 'reflectionPrompts')}</h3>
                <p className="study-muted-hint">{translate(locale, 'clickAnyPromptToInsertIt')}</p>
                <div className="study-prompt-chips">
                  {exercise.reflectionPrompts.map((prompt, index) => (
                    <button
                      key={`${exercise.id}-prompt-${index}`}
                      type="button"
                      className="study-prompt-chip"
                      onClick={() => insertPrompt(bilingualText(prompt, locale))}
                    >
                      <Sparkles aria-hidden="true" />
                      <span>{bilingualText(prompt, locale)}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <section className="study-runner__section study-citation-box">
              <h3>
                <BookOpen aria-hidden="true" />
                {translate(locale, 'bibliographicSource')}
              </h3>
              <p>{exercise.citation}</p>
              {relatedTerms.length > 0 && (
                <div className="study-chip-row">
                  {relatedTerms.map((term) => (
                    <button
                      key={term.id}
                      type="button"
                      className="study-link-chip"
                      onClick={() => onOpenLexiconTerm?.(term.id)}
                    >
                      {term.term[locale]}
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>

          <form className="study-runner__form" onSubmit={handleSubmit}>
            <h3>{translate(locale, 'recordListeningToYourLibrary')}</h3>
            <p className="study-muted-hint">{translate(locale, 'exerciseNotesAreSavedAsA')}</p>

            <div
              className="study-destination-toggle"
              role="radiogroup"
              aria-label={translate(locale, 'recordDestination')}
            >
              <label className={`study-radio-pill ${destination === 'new' ? 'is-active' : ''}`}>
                <input
                  type="radio"
                  name="exercise-destination"
                  value="new"
                  checked={destination === 'new'}
                  onChange={() => {
                    setAudience({})
                    setDestination('new')
                  }}
                />
                <span>{translate(locale, 'createNewListeningItem')}</span>
              </label>
              <label
                className={`study-radio-pill ${destination === 'existing' ? 'is-active' : ''} ${items.length === 0 ? 'is-disabled' : ''}`}
              >
                <input
                  type="radio"
                  name="exercise-destination"
                  value="existing"
                  disabled={items.length === 0}
                  checked={destination === 'existing'}
                  onChange={() => {
                    setAudience({})
                    setDestination('existing')
                  }}
                />
                <span>{translate(locale, 'attachToExistingItem')}</span>
              </label>
            </div>

            {destination === 'new' ? (
              <>
                <label className="study-field">
                  <span>{translate(locale, 'project')}</span>
                  <select
                    value={projectId}
                    onChange={(event) => {
                      setAudience({})
                      setProjectId(event.target.value as StableId)
                    }}
                  >
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {projectName(projects, project.id, locale)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="study-field">
                  <span>{translate(locale, 'itemTitle')}</span>
                  <input
                    type="text"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    required
                  />
                </label>
              </>
            ) : (
              <label className="study-field">
                <span>{translate(locale, 'targetItem')}</span>
                {!target && (
                  <strong role="alert">{translate(locale, 'exerciseTargetMissing')}</strong>
                )}
                <select
                  value={targetItemId}
                  onChange={(event) => {
                    setAudience({})
                    setTargetItemId(event.target.value as StableId)
                  }}
                >
                  {!target && (
                    <option disabled value={targetItemId}>
                      {translate(locale, 'exerciseTargetMissing')}
                    </option>
                  )}
                  {items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="study-field-row">
              <label className="study-field">
                <span>{translate(locale, 'listeningMethod')}</span>
                <select value={method} onChange={(event) => setMethod(event.target.value)}>
                  {LISTENING_METHODS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option[locale]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="study-field">
                <span>{translate(locale, 'conditionsSetting')}</span>
                <input
                  type="text"
                  value={conditions}
                  onChange={(event) => setConditions(event.target.value)}
                  placeholder={translate(locale, 'eGOpenWindowQuietMorning')}
                />
              </label>
            </div>

            <label className="study-field">
              <span>{translate(locale, 'listeningNotesAndObservations')}</span>
              <textarea
                rows={8}
                value={responseBody}
                onChange={(event) => setResponseBody(event.target.value)}
                placeholder={translate(locale, 'describeWhatYouHeardShiftsIn')}
                required
              />
            </label>

            {(destination === 'new' || target) && (
              <CaptureAudienceFields
                locale={locale}
                className="study-field"
                limit={limit}
                attachedTo={destination === 'existing' ? target?.visibility : undefined}
                audience={audience}
                onChange={setAudience}
                disabled={saving}
                hasRecord
              />
            )}

            {errorMessage && (
              <p className="study-error-banner" role="alert">
                {errorMessage}
              </p>
            )}

            <div className="study-modal__actions">
              <button className="button button--quiet" type="button" onClick={requestClose}>
                {translate(locale, 'cancel')}
              </button>
              <button className="button button--primary" type="submit" disabled={!canSave}>
                <Save aria-hidden="true" />
                {saving ? translate(locale, 'saving') : translate(locale, 'saveToLibrary')}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  )
}

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds))
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}
