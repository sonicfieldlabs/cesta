import { Plus, Save, X } from 'lucide-react'
import { useState } from 'react'
import type { Locale } from '@cesta/domain'
import type { CustomExerciseInput } from './customExercisesStore.js'
import type { ExerciseCategory, ExerciseSetting, ListeningExercise } from './studyTypes.js'
import { translate } from '@cesta/i18n'
import { useModalFocusTrap } from '../../components/useModalFocusTrap.js'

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
  const [stepsText, setStepsText] = useState(
    initial ? initial.steps.map((step) => step[locale]).join('\n') : '',
  )
  const [promptsText, setPromptsText] = useState(
    initial ? initial.reflectionPrompts.map((prompt) => prompt[locale]).join('\n') : '',
  )
  const [tagsText, setTagsText] = useState(initial ? initial.tags.join(', ') : '')

  const dialogRef = useModalFocusTrap<HTMLDivElement>(true, onClose)

  const parsedSteps = stepsText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const parsedPrompts = promptsText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const parsedTags = tagsText
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)

  const isValid = title.trim().length > 0 && summary.trim().length > 0 && parsedSteps.length > 0

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (!isValid) return
    onSubmit({
      ...(initial ? { id: initial.id } : {}),
      language: locale,
      title: title.trim(),
      subtitle: subtitle.trim() || undefined,
      summary: summary.trim(),
      steps: parsedSteps,
      reflectionPrompts: parsedPrompts,
      category,
      setting,
      durationMinutes: Number(durationMinutes) || 10,
      author: author.trim() || translate(locale, 'facilitator'),
      citation: citation.trim() || undefined,
      tags: parsedTags,
    })
    onClose()
  }

  return (
    <div
      className="study-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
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
            onClick={onClose}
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

          <label className="study-field">
            <span>{translate(locale, 'procedureStepsOnePerLine')}</span>
            <textarea
              rows={4}
              value={stepsText}
              onChange={(event) => setStepsText(event.target.value)}
              placeholder={translate(locale, 'customExerciseStepsPlaceholder')}
              required
            />
          </label>

          <label className="study-field">
            <span>{translate(locale, 'reflectionPromptsOnePerLineOptional')}</span>
            <textarea
              rows={3}
              value={promptsText}
              onChange={(event) => setPromptsText(event.target.value)}
            />
          </label>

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
