import { otherLocale } from '@cesta/i18n'
import { Plus, Save, X } from 'lucide-react'
import { useState } from 'react'
import type { Locale } from '@cesta/domain'
import {
  ExerciseStorageError,
  exportCustomExercisesJson,
  type CustomExerciseInput,
} from './customExercisesStore.js'
import type {
  BilingualString,
  ExerciseCategory,
  ExerciseSetting,
  ListeningExercise,
} from './studyTypes.js'
import { translate } from '@cesta/i18n'
import { useModalFocusTrap } from '../../components/useModalFocusTrap.js'
import { useDraftDialog } from '../../components/draftGuard.js'
import { createRandomUuid } from '../../utils.js'

export interface CustomExerciseModalProps {
  initial?: ListeningExercise
  locale: Locale
  onClose: () => void
  onSubmit: (input: CustomExerciseInput) => void
}

const CATEGORIES: { value: ExerciseCategory; en: string; es: string }[] = [
  { value: 'soundscape', en: 'Soundscape & Ecology', es: 'Paisaje sonoro y ecología' },
  { value: 'deep_listening', en: 'Deep Listening', es: 'Escucha profunda' },
  { value: 'phenomenology', en: 'Phenomenology & Modes', es: 'Fenomenología y modos' },
  { value: 'field_practice', en: 'Field Practice', es: 'Práctica de campo' },
  { value: 'critical_situated', en: 'Critical & Situated', es: 'Escucha crítica y situada' },
]

const SETTINGS: { value: ExerciseSetting; en: string; es: string }[] = [
  { value: 'anywhere', en: 'Anywhere', es: 'Cualquier lugar' },
  { value: 'outdoors', en: 'Outdoors', es: 'Exterior' },
  { value: 'indoors', en: 'Indoors', es: 'Interior' },
  { value: 'recorded_audio', en: 'Recorded audio', es: 'Audio grabado' },
  { value: 'group', en: 'Group session', es: 'Sesión grupal' },
]

export function CustomExerciseModal({
  initial,
  locale,
  onClose,
  onSubmit,
}: CustomExerciseModalProps) {
  const [title, setTitle] = useState(initial?.title[locale] ?? '')
  const [subtitle, setSubtitle] = useState(initial?.subtitle[locale] ?? '')
  const [category, setCategory] = useState<ExerciseCategory>(initial?.category ?? 'field_practice')
  const [setting, setSetting] = useState<ExerciseSetting>(initial?.setting ?? 'anywhere')
  const [durationMinutes, setDurationMinutes] = useState(String(initial?.durationMinutes ?? 10))
  const [author, setAuthor] = useState(initial?.author ?? '')
  const [citation, setCitation] = useState(initial?.citation ?? '')
  const [summary, setSummary] = useState(initial?.summary[locale] ?? '')
  const [steps, setSteps] = useState(() => makeRows(initial?.steps, initial?.stepIds, locale))
  const [prompts, setPrompts] = useState(() =>
    makeRows(initial?.reflectionPrompts, initial?.promptIds, locale),
  )
  const [failedDraft, setFailedDraft] = useState<string>()
  const [tagsText, setTagsText] = useState(initial ? initial.tags.join(', ') : '')

  const close = useDraftDialog(
    locale,
    {
      title,
      subtitle,
      category,
      setting,
      durationMinutes,
      author,
      citation,
      summary,
      steps,
      prompts,
      tagsText,
    },
    false,
    onClose,
  )
  const dialogRef = useModalFocusTrap<HTMLDivElement>(true, close)

  const parsedSteps = splitRows(steps)
  const parsedPrompts = splitRows(prompts)
  const parsedTags = tagsText
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)

  const isValid =
    title.trim().length > 0 &&
    summary.trim().length > 0 &&
    parsedSteps.some((row) => row.value.trim())

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (!isValid) return
    try {
      onSubmit({
        ...(initial ? { id: initial.id } : {}),
        language: locale,
        title: title.trim(),
        subtitle: subtitle.trim() || undefined,
        summary: summary.trim(),
        steps: parsedSteps.map((row) => row.value),
        stepIds: parsedSteps.map((row) => row.id),
        reflectionPrompts: parsedPrompts.map((row) => row.value),
        promptIds: parsedPrompts.map((row) => row.id),
        category,
        setting,
        durationMinutes: Number(durationMinutes) || 10,
        author: author.trim() || translate(locale, 'facilitator'),
        citation: citation.trim() || undefined,
        tags: parsedTags,
      })
    } catch (error) {
      if (!(error instanceof ExerciseStorageError)) throw error
      setFailedDraft(exportCustomExercisesJson(error.draft))
      return
    }
    onClose()
  }

  return (
    <div
      className="study-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div
        ref={dialogRef}
        className="study-modal study-custom-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="custom-exercise-modal-title"
      >
        <header className="study-modal__header">
          <div>
            <span className="eyebrow">{translate(locale, 'localSyllabusOrWorkshop')}</span>
            <h2 id="custom-exercise-modal-title">
              {initial
                ? translate(locale, 'editCustomExercise')
                : translate(locale, 'newCustomListeningExercise')}
            </h2>
          </div>
          <button
            className="icon-button"
            type="button"
            onClick={close}
            aria-label={translate(locale, 'close')}
          >
            <X aria-hidden="true" />
          </button>
        </header>

        <form className="study-custom-form" onSubmit={handleSubmit}>
          <p className="study-custom-form__language">
            {translate(locale, 'customExerciseLanguageNote')}
          </p>
          <label className="study-field">
            <span>{translate(locale, 'title')}</span>
            <input
              type="text"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={translate(locale, 'eGThresholdListeningAroundThe')}
              required
            />
          </label>

          <label className="study-field">
            <span>{translate(locale, 'subtitleOptional')}</span>
            <input
              type="text"
              value={subtitle}
              onChange={(event) => setSubtitle(event.target.value)}
              placeholder={translate(locale, 'briefPedagogicalFocus')}
            />
          </label>

          <div className="study-field-row study-field-row--three">
            <label className="study-field">
              <span>{translate(locale, 'category')}</span>
              <select
                value={category}
                onChange={(event) => setCategory(event.target.value as ExerciseCategory)}
              >
                {CATEGORIES.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option[locale]}
                  </option>
                ))}
              </select>
            </label>
            <label className="study-field">
              <span>{translate(locale, 'setting')}</span>
              <select
                value={setting}
                onChange={(event) => setSetting(event.target.value as ExerciseSetting)}
              >
                {SETTINGS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option[locale]}
                  </option>
                ))}
              </select>
            </label>
            <label className="study-field">
              <span>{translate(locale, 'durationMin')}</span>
              <input
                type="number"
                min={1}
                max={180}
                value={durationMinutes}
                onChange={(event) => setDurationMinutes(event.target.value)}
              />
            </label>
          </div>

          <div className="study-field-row">
            <label className="study-field">
              <span>{translate(locale, 'authorFacilitator')}</span>
              <input
                type="text"
                value={author}
                onChange={(event) => setAuthor(event.target.value)}
                placeholder={translate(locale, 'nameOrCollective')}
              />
            </label>
            <label className="study-field">
              <span>{translate(locale, 'citationOrSyllabusOptional')}</span>
              <input
                type="text"
                value={citation}
                onChange={(event) => setCitation(event.target.value)}
                placeholder={translate(locale, 'courseGuideOrBibliographicSource')}
              />
            </label>
          </div>

          <label className="study-field">
            <span>{translate(locale, 'poolFieldSummary')}</span>
            <textarea
              rows={2}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              required
            />
          </label>

          <TranslationRows
            locale={locale}
            label={translate(locale, 'procedureStepsOnePerLine')}
            rows={steps}
            change={setSteps}
          />
          <TranslationRows
            locale={locale}
            label={translate(locale, 'reflectionPromptsOnePerLineOptional')}
            rows={prompts}
            change={setPrompts}
          />
          {initial?.translationReview?.length ? (
            <details>
              <summary>{translate(locale, 'exerciseReview')}</summary>
              {initial.translationReview.map((row, i) => (
                <p key={i}>
                  {row.en} / {row.es}
                </p>
              ))}
            </details>
          ) : null}
          {failedDraft && (
            <div role="alert">
              {translate(locale, 'exerciseStorage')}{' '}
              <a
                download="cesta-draft.json"
                href={'data:application/json;charset=utf-8,' + encodeURIComponent(failedDraft)}
              >
                {translate(locale, 'exerciseDownload')}
              </a>
            </div>
          )}
          <label className="study-field">
            <span>{translate(locale, 'tagsCommaSeparated')}</span>
            <input
              type="text"
              value={tagsText}
              onChange={(event) => setTagsText(event.target.value)}
              placeholder="fieldwork, syllabus, listening"
            />
          </label>

          <div className="study-modal__actions">
            <button className="button button--quiet" type="button" onClick={onClose}>
              {translate(locale, 'cancel')}
            </button>
            <button className="button button--primary" type="submit" disabled={!isValid}>
              {initial ? <Save aria-hidden="true" /> : <Plus aria-hidden="true" />}
              {initial ? translate(locale, 'saveChanges') : translate(locale, 'createExercise')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

type Row = { id: string; value: string; other: string }
const newRow = (): Row => ({ id: createRandomUuid(), value: '', other: '' })
function makeRows(
  values: BilingualString[] | undefined,
  ids: string[] | undefined,
  locale: Locale,
): Row[] {
  return values?.length
    ? values.map((row, i) => ({
        id: ids?.[i] ?? 'legacy-' + i,
        value: row[locale],
        other: row[otherLocale(locale)],
      }))
    : [newRow()]
}
function splitRows(rows: Row[]) {
  return rows.flatMap((row) =>
    row.value.split('\n').map((value, i) => ({ value, id: i ? '' : row.id })),
  )
}
function TranslationRows({
  rows,
  change,
  label,
  locale,
}: {
  rows: Row[]
  change: (next: Row[]) => void
  label: string
  locale: Locale
}) {
  return (
    <fieldset className="study-field">
      <legend>{label}</legend>
      {rows.map((row, i) => (
        <div key={row.id}>
          {row.other && <p lang={otherLocale(locale)}>{row.other}</p>}
          <textarea
            rows={2}
            aria-label={label + ' ' + (i + 1)}
            value={row.value}
            onChange={(event) =>
              change(rows.map((r) => (r === row ? { ...r, value: event.target.value } : r)))
            }
          />
          {i > 0 && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                const next = rows.slice()
                next.splice(i, 1)
                next.splice(i - 1, 0, row)
                change(next)
              }}
            >
              {translate(locale, 'exerciseMoveRow')} {i + 1}
            </button>
          )}
          <button
            type="button"
            className="text-button"
            onClick={() => change(rows.filter((r) => r !== row))}
          >
            {translate(locale, 'remove')} {i + 1}
          </button>
        </div>
      ))}
      <button type="button" className="text-button" onClick={() => change([...rows, newRow()])}>
        {translate(locale, 'exerciseAddRow')}
      </button>
    </fieldset>
  )
}
