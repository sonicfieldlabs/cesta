import {
  AudioLines,
  BookOpen,
  Clock,
  Database,
  Download,
  Edit3,
  FileText,
  Globe2,
  Headphones,
  LibraryBig,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import type { AudioAsset, Item, Locale, Project, StableId } from '@cesta/domain'
import { otherLocale, translate } from '@cesta/i18n'
import {
  currentListeningRecords,
  formatBytes,
  formatDuration,
  formatSampleRate,
  primaryAudioAsset,
  projectName,
} from '../../utils.js'
import { CANONICAL_EXERCISES } from './canonicalExercises.js'
import { CustomExerciseModal } from './CustomExerciseModal.js'
import {
  applyCustomExerciseImport,
  deleteCustomExercise,
  exportCustomExercisesJson,
  loadCustomExercises,
  readCustomExercises,
  parseCustomExercisesJson,
  planCustomExerciseImport,
  upsertCustomExercise,
  type CustomExerciseInput,
  type ExerciseImportPlan,
  type RejectedExercise,
} from './customExercisesStore.js'
import { ExerciseRunner } from './ExerciseRunner.js'
import { STUDY_LEXICON } from './studyLexicon.js'
import {
  bilingualText,
  type ExerciseCategory,
  type ExerciseResponsePayload,
  type ExerciseSetting,
  type LexiconDomain,
  type LexiconEntry,
  type ListeningExercise,
} from './studyTypes.js'

export type StudyDestination = 'sounds' | 'listening'
export type StudyTab = 'exercises' | 'lexicon' | 'archive'

export interface StudyViewProps {
  items: Item[]
  projects: Project[]
  locale: Locale
  onOpenItem: (id: StableId) => void
  onNavigate?: (destination: StudyDestination) => void
  onSaveExerciseResponse?: (payload: ExerciseResponsePayload) => Promise<void> | void
  initialTab?: StudyTab
}

const CATEGORY_LABELS: Record<ExerciseCategory | 'all', { en: string; es: string }> = {
  all: { en: 'All', es: 'Todos' },
  soundscape: { en: 'Soundscape', es: 'Paisaje sonoro' },
  deep_listening: { en: 'Deep Listening', es: 'Escucha profunda' },
  phenomenology: { en: 'Phenomenology', es: 'Fenomenología' },
  field_practice: { en: 'Field Practice', es: 'Práctica de campo' },
  critical_situated: { en: 'Critical & Situated', es: 'Crítica y situada' },
}

const SETTING_LABELS: Record<ExerciseSetting, { en: string; es: string }> = {
  anywhere: { en: 'Anywhere', es: 'Cualquier lugar' },
  outdoors: { en: 'Outdoors', es: 'Exterior' },
  indoors: { en: 'Indoors', es: 'Interior' },
  recorded_audio: { en: 'Recorded audio', es: 'Audio grabado' },
  group: { en: 'Group', es: 'Grupal' },
}

const LEXICON_DOMAIN_LABELS: Record<LexiconDomain | 'all', { en: string; es: string }> = {
  all: { en: 'All domains', es: 'Todos los dominios' },
  acoulogy: { en: 'Acoulogy', es: 'Acústica y acoulogía' },
  ecology: { en: 'Acoustic Ecology', es: 'Ecología acústica' },
  phenomenology: { en: 'Phenomenology', es: 'Fenomenología' },
  situated: { en: 'Situated & Ethics', es: 'Situada y ética' },
  centaur_machine: { en: 'Machine & Epistemics', es: 'Máquina y epistémica' },
}

export function StudyView({
  items,
  projects,
  locale,
  onOpenItem,
  onNavigate,
  onSaveExerciseResponse,
  initialTab = 'exercises',
}: StudyViewProps) {
  const [activeTab, setActiveTab] = useState<StudyTab>(initialTab)

  // Exercises state
  const [exerciseQuery, setExerciseQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<ExerciseCategory | 'all'>('all')
  const [customOnly, setCustomOnly] = useState(false)
  const [initialState] = useState(readCustomExercises)
  const [customExercises, setCustomExercises] = useState(initialState.exercises)
  const [runningExercise, setRunningExercise] = useState<ListeningExercise | null>(null)
  const [editingCustom, setEditingCustom] = useState<ListeningExercise | undefined>(undefined)
  const [showCustomModal, setShowCustomModal] = useState(false)
  const [importFeedback, setImportFeedback] = useState<string | null>(null)
  const [pendingImport, setPendingImport] = useState<{
    plan: ExerciseImportPlan
    rejected: RejectedExercise[]
  } | null>(null)
  const importInputRef = useRef<HTMLInputElement>(null)

  // Lexicon state
  const [lexiconQuery, setLexiconQuery] = useState('')
  const [domainFilter, setDomainFilter] = useState<LexiconDomain | 'all'>('all')
  const [focusedTermId, setFocusedTermId] = useState<string | null>(null)

  // Archive study state
  const [archiveQuery, setArchiveQuery] = useState('')
  const [projectId, setProjectId] = useState('all')

  const allExercises = useMemo(
    () => [...customExercises, ...CANONICAL_EXERCISES],
    [customExercises],
  )

  const exerciseIndex = useMemo(
    () => new Map(allExercises.map((entry) => [entry.id, entry])),
    [allExercises],
  )

  const lexiconIndex = useMemo(
    () => new Map<string, LexiconEntry>(STUDY_LEXICON.map((entry) => [entry.id, entry])),
    [],
  )

  const filteredExercises = useMemo(() => {
    const q = exerciseQuery.trim().toLocaleLowerCase()
    return allExercises.filter((exercise) => {
      if (customOnly && exercise.origin !== 'custom') return false
      if (categoryFilter !== 'all' && exercise.category !== categoryFilter) return false
      if (!q) return true
      const searchable = [
        exercise.title.en,
        exercise.title.es,
        exercise.subtitle.en,
        exercise.subtitle.es,
        exercise.summary.en,
        exercise.summary.es,
        exercise.author,
        exercise.workTitle,
        exercise.citation,
        ...exercise.tags,
      ]
        .join(' ')
        .toLocaleLowerCase()
      return searchable.includes(q)
    })
  }, [allExercises, categoryFilter, customOnly, exerciseQuery])

  const filteredLexicon = useMemo(() => {
    const q = lexiconQuery.trim().toLocaleLowerCase()
    return STUDY_LEXICON.filter((entry) => {
      if (focusedTermId) return entry.id === focusedTermId
      if (domainFilter !== 'all' && entry.domain !== domainFilter) return false
      if (!q) return true
      const searchable = [
        entry.term.en,
        entry.term.es,
        entry.definition.en,
        entry.definition.es,
        entry.context.en,
        entry.context.es,
        ...entry.references,
      ]
        .join(' ')
        .toLocaleLowerCase()
      return searchable.includes(q)
    })
  }, [domainFilter, focusedTermId, lexiconQuery])

  const [evidenceLimit, setEvidenceLimit] = useState(50)

  const filteredItems = useMemo(() => {
    const normalizedQuery = archiveQuery.trim().toLocaleLowerCase()
    return items.filter((item) => {
      if (projectId !== 'all' && item.projectId !== projectId) return false
      if (!normalizedQuery) return true
      const searchable = [
        item.title,
        item.summary,
        ...item.tags,
        ...item.audioAssets.map((asset) => asset.originalFilename),
        ...item.listeningRecords.flatMap((record) => [
          record.title,
          record.body,
          record.context,
          record.method,
          ...record.statements.map((statement) => statement.body),
        ]),
      ]
        .filter((value): value is string => Boolean(value))
        .join(' ')
        .toLocaleLowerCase()
      return searchable.includes(normalizedQuery)
    })
  }, [archiveQuery, items, projectId])

  const audioAssets = filteredItems.flatMap((item) => item.audioAssets)
  const originals = audioAssets.filter((asset) => asset.role === 'original')
  const soundItems = filteredItems.filter((item) => item.audioAssets.length > 0)
  const listeningRecords = filteredItems.flatMap((item) => currentListeningRecords(item))
  const knownDurations = audioAssets.flatMap((asset) =>
    asset.durationMs === undefined ? [] : [asset.durationMs],
  )
  const totalKnownDuration = knownDurations.reduce((total, duration) => total + duration, 0)
  const originalBytes = originals.reduce((total, asset) => total + asset.fileSizeBytes, 0)
  const sampleRates = uniqueNumbers(audioAssets.flatMap((asset) => asset.sampleRateHz ?? []))
  const bitDepths = uniqueNumbers(audioAssets.flatMap((asset) => asset.bitDepth ?? []))
  const channelCounts = uniqueNumbers(audioAssets.flatMap((asset) => asset.channels ?? []))

  function jumpToLexiconTerm(termId: string) {
    setRunningExercise(null)
    setActiveTab('lexicon')
    setDomainFilter('all')
    setLexiconQuery('')
    setFocusedTermId(termId)
  }

  function handleSaveCustomExercise(input: CustomExerciseInput) {
    const next = upsertCustomExercise(input, customExercises)
    setCustomExercises(next)
    setImportFeedback(
      next.find((entry) => entry.id === input.id)?.translationReview?.length
        ? translate(locale, 'exerciseReview')
        : null,
    )
  }

  function handleDeleteCustomExercise(id: string) {
    try {
      setCustomExercises(deleteCustomExercise(id))
    } catch {
      setImportFeedback(translate(locale, 'exerciseStorage'))
    }
  }

  function handleExportCustom() {
    if (customExercises.length === 0) return
    const json = exportCustomExercisesJson(customExercises)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `cesta-listening-exercises-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  function importFeedbackText(
    plan: ExerciseImportPlan,
    replaced: boolean,
    rejected: readonly RejectedExercise[],
  ): string {
    const summary = translate(locale, 'studyImportSummary')
      .replace('{added}', String(plan.added.length))
      .replace('{replaced}', String(replaced ? plan.conflicts.length : 0))
      .replace('{kept}', String(plan.unchanged.length + (replaced ? 0 : plan.conflicts.length)))
    if (rejected.length === 0) return summary
    const details = rejected
      .map((entry) => `#${entry.position}${entry.id ? ` (${entry.id})` : ''}: ${entry.reason}`)
      .join('; ')
    return `${summary} ${translate(locale, 'studyImportRejected')
      .replace('{count}', String(rejected.length))
      .replace('{details}', details)}`
  }

  function finishImport(
    plan: ExerciseImportPlan,
    replaceConflicts: boolean,
    rejected: readonly RejectedExercise[],
  ) {
    try {
      setCustomExercises(applyCustomExerciseImport(plan, replaceConflicts))
    } catch {
      setImportFeedback(translate(locale, 'exerciseStorage'))
      return
    }
    setPendingImport(null)
    setImportFeedback(importFeedbackText(plan, replaceConflicts, rejected))
  }

  async function handleImportCustomFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const parsed = parseCustomExercisesJson(await file.text())
      if (parsed.exercises.length === 0) {
        setImportFeedback(
          parsed.rejected.length > 0
            ? `${translate(locale, 'studyImportNothingValid')} ${translate(
                locale,
                'studyImportRejected',
              )
                .replace('{count}', String(parsed.rejected.length))
                .replace(
                  '{details}',
                  parsed.rejected.map((entry) => `#${entry.position}: ${entry.reason}`).join('; '),
                )}`
            : translate(locale, 'studyImportNothingValid'),
        )
        return
      }
      const plan = planCustomExerciseImport(loadCustomExercises(), parsed.exercises)
      if (plan.conflicts.length > 0) {
        setPendingImport({ plan, rejected: parsed.rejected })
        setImportFeedback(null)
        return
      }
      finishImport(plan, false, parsed.rejected)
    } catch {
      setImportFeedback(translate(locale, 'couldNotReadTheJsonFile'))
    }
  }

  const connections = [
    {
      name: 'Study Lexicon',
      icon: FileText,
      status: translate(locale, 'lexiconTermCountOffline', { termCount: STUDY_LEXICON.length }),
      description: translate(locale, 'builtInBilingualGlossaryGroundedIn'),
    },
    {
      name: 'Sonic Field',
      icon: Globe2,
      status: translate(locale, 'notConfigured'),
      description: translate(locale, 'articlesPracticesAndEditorialContextNo'),
    },
    {
      name: 'Vault',
      icon: Database,
      status: translate(locale, 'notConfigured'),
      description: translate(locale, 'privateResearchMaterialNoConnectionIs'),
    },
    {
      name: 'Library',
      icon: LibraryBig,
      status: translate(locale, 'notConfigured'),
      description: translate(locale, 'booksJournalsAndMethodologiesNoCatalog'),
    },
  ] as const

  return (
    <section className="standard-page study-page">
      <header className="page-heading">
        <div>
          <span className="eyebrow">{translate(locale, 'pedagogyLexiconAndResearch')}</span>
          <h1>{translate(locale, 'study')}</h1>
          <p>{translate(locale, 'practiceListeningExercisesFromFoundationalLiterature')}</p>
        </div>
        {onNavigate && (
          <div className="heading-actions">
            <button
              className="button button--quiet"
              type="button"
              onClick={() => onNavigate('sounds')}
            >
              <AudioLines aria-hidden="true" />
              {translate(locale, 'sounds')}
            </button>
            <button
              className="button button--quiet"
              type="button"
              onClick={() => onNavigate('listening')}
            >
              <Headphones aria-hidden="true" />
              {translate(locale, 'listenings')}
            </button>
          </div>
        )}
      </header>

      <div className="study-tabs" role="tablist" aria-label={translate(locale, 'studySections')}>
        <button
          role="tab"
          type="button"
          aria-selected={activeTab === 'exercises'}
          className={`study-tab ${activeTab === 'exercises' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('exercises')}
        >
          <Headphones aria-hidden="true" />
          <span>{translate(locale, 'listeningExercises')}</span>
          <span className="study-tab__count">{allExercises.length}</span>
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={activeTab === 'lexicon'}
          className={`study-tab ${activeTab === 'lexicon' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('lexicon')}
        >
          <BookOpen aria-hidden="true" />
          <span>{translate(locale, 'studyLexicon')}</span>
          <span className="study-tab__count">{STUDY_LEXICON.length}</span>
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={activeTab === 'archive'}
          className={`study-tab ${activeTab === 'archive' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('archive')}
        >
          <Database aria-hidden="true" />
          <span>{translate(locale, 'archiveEvidence')}</span>
          <span className="study-tab__count">{items.length}</span>
        </button>
      </div>

      {activeTab === 'exercises' && (
        <div role="tabpanel" className="study-panel">
          <div className="study-toolbar">
            <div className="search-field">
              <Search aria-hidden="true" />
              <input
                value={exerciseQuery}
                onChange={(event) => setExerciseQuery(event.target.value)}
                placeholder={translate(locale, 'searchByAuthorWorkPracticeOr')}
                aria-label={translate(locale, 'searchForStudy')}
              />
            </div>
            <div className="study-toolbar__actions">
              <button
                className="button button--primary"
                type="button"
                onClick={() => {
                  setEditingCustom(undefined)
                  setShowCustomModal(true)
                }}
              >
                <Plus aria-hidden="true" />
                {translate(locale, 'newExercise')}
              </button>
              {customExercises.length > 0 && (
                <button className="button button--quiet" type="button" onClick={handleExportCustom}>
                  <Download aria-hidden="true" />
                  {translate(locale, 'exportJson')}
                </button>
              )}
              <button
                className="button button--quiet"
                type="button"
                onClick={() => importInputRef.current?.click()}
              >
                <Upload aria-hidden="true" />
                {translate(locale, 'importJson')}
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept="application/json,.json"
                className="sr-only"
                aria-label={translate(locale, 'importExercisesJsonFile')}
                onChange={handleImportCustomFile}
              />
            </div>
          </div>

          {!initialState.available && <p role="alert">{translate(locale, 'exerciseReadFailed')}</p>}
          {importFeedback && (
            <p role="status" className="study-feedback-banner">
              {importFeedback}
            </p>
          )}
          {pendingImport && (
            <div className="study-feedback-banner study-import-confirm" role="alertdialog">
              <p>
                {translate(locale, 'studyImportConflicts').replace(
                  '{ids}',
                  pendingImport.plan.conflicts
                    .map((entry) => bilingualText(entry.title, locale))
                    .join(', '),
                )}
              </p>
              <button
                className="button button--quiet"
                type="button"
                onClick={() => finishImport(pendingImport.plan, true, pendingImport.rejected)}
              >
                {translate(locale, 'studyImportReplace')}
              </button>
              <button
                className="button button--primary"
                type="button"
                onClick={() => finishImport(pendingImport.plan, false, pendingImport.rejected)}
              >
                {translate(locale, 'studyImportKeepMine')}
              </button>
            </div>
          )}

          <div
            className="study-pill-row"
            role="group"
            aria-label={translate(locale, 'filterByTradition')}
          >
            {(Object.keys(CATEGORY_LABELS) as (ExerciseCategory | 'all')[]).map((cat) => (
              <button
                key={cat}
                type="button"
                className={`study-pill ${categoryFilter === cat ? 'is-active' : ''}`}
                onClick={() => setCategoryFilter(cat)}
              >
                {CATEGORY_LABELS[cat][locale]}
              </button>
            ))}
            {customExercises.length > 0 && (
              <button
                type="button"
                className={`study-pill ${customOnly ? 'is-active' : ''}`}
                onClick={() => setCustomOnly((prev) => !prev)}
              >
                {translate(locale, 'customOnlyCustomExerciseCount', {
                  customExerciseCount: customExercises.length,
                })}
              </button>
            )}
          </div>

          <div className="study-card-grid">
            {filteredExercises.map((exercise) => {
              const relatedTerms = exercise.relatedLexiconIds
                .map((id) => lexiconIndex.get(id))
                .filter((entry): entry is LexiconEntry => Boolean(entry))

              return (
                <article key={exercise.id} className="study-card">
                  <div className="study-card__badges">
                    <span className="study-badge study-badge--origin">
                      {exercise.origin === 'canonical'
                        ? CATEGORY_LABELS[exercise.category][locale]
                        : translate(locale, 'custom')}
                    </span>
                    <span className="study-badge">
                      <Clock aria-hidden="true" />
                      {exercise.durationMinutes} min
                    </span>
                    <span className="study-badge">{SETTING_LABELS[exercise.setting][locale]}</span>
                  </div>

                  <h2 className="study-card__title">{bilingualText(exercise.title, locale)}</h2>
                  <p className="study-card__subtitle">{bilingualText(exercise.subtitle, locale)}</p>
                  <p className="study-card__summary">{bilingualText(exercise.summary, locale)}</p>

                  <p className="study-card__citation">
                    <strong>{exercise.author}</strong> ({exercise.year}) · {exercise.citation}
                  </p>

                  {relatedTerms.length > 0 && (
                    <div className="study-chip-row">
                      {relatedTerms.map((term) => (
                        <button
                          key={term.id}
                          type="button"
                          className="study-link-chip"
                          onClick={() => jumpToLexiconTerm(term.id)}
                        >
                          {term.term[locale]}
                        </button>
                      ))}
                    </div>
                  )}

                  <footer className="study-card__footer">
                    <button
                      className="button button--primary"
                      type="button"
                      onClick={() => setRunningExercise(exercise)}
                    >
                      <Play aria-hidden="true" />
                      {translate(locale, 'startExercise')}
                    </button>
                    {exercise.origin === 'custom' && (
                      <div className="study-card__custom-actions">
                        <button
                          className="icon-button"
                          type="button"
                          aria-label={translate(locale, 'editExercise')}
                          onClick={() => {
                            setEditingCustom(exercise)
                            setShowCustomModal(true)
                          }}
                        >
                          <Edit3 aria-hidden="true" />
                        </button>
                        <button
                          className="icon-button"
                          type="button"
                          aria-label={translate(locale, 'deleteExercise')}
                          onClick={() => handleDeleteCustomExercise(exercise.id)}
                        >
                          <Trash2 aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </footer>
                </article>
              )
            })}
          </div>

          {filteredExercises.length === 0 && (
            <div className="empty-state">
              <p>{translate(locale, 'noExercisesMatchThisFilter')}</p>
            </div>
          )}
        </div>
      )}

      {activeTab === 'lexicon' && (
        <div role="tabpanel" className="study-panel">
          <div className="study-toolbar">
            <div className="search-field">
              <Search aria-hidden="true" />
              <input
                value={lexiconQuery}
                onChange={(event) => {
                  setFocusedTermId(null)
                  setLexiconQuery(event.target.value)
                }}
                placeholder={translate(locale, 'searchConceptsDefinitionsOrAuthorsAcousmatic')}
                aria-label={translate(locale, 'searchStudyLexicon')}
              />
            </div>
            {focusedTermId && (
              <button
                className="button button--quiet"
                type="button"
                onClick={() => setFocusedTermId(null)}
              >
                {translate(locale, 'showAllTerms')}
              </button>
            )}
          </div>

          <div
            className="study-pill-row"
            role="group"
            aria-label={translate(locale, 'filterByDomain')}
          >
            {(Object.keys(LEXICON_DOMAIN_LABELS) as (LexiconDomain | 'all')[]).map((domain) => (
              <button
                key={domain}
                type="button"
                className={`study-pill ${!focusedTermId && domainFilter === domain ? 'is-active' : ''}`}
                onClick={() => {
                  setFocusedTermId(null)
                  setDomainFilter(domain)
                }}
              >
                {LEXICON_DOMAIN_LABELS[domain][locale]}
              </button>
            ))}
          </div>

          <p className="study-lexicon-attribution">
            {translate(locale, 'offlineUniversalGlossaryGroundedInPublished')}
          </p>

          <div className="study-lexicon-grid">
            {filteredLexicon.map((entry) => {
              const secondaryLocale = otherLocale(locale)
              const showSecondary =
                entry.term[secondaryLocale].toLocaleLowerCase() !==
                entry.term[locale].toLocaleLowerCase()
              const linkedTerms = entry.relatedTermIds
                .map((id) => lexiconIndex.get(id))
                .filter((item): item is LexiconEntry => Boolean(item))
              const linkedExercises = entry.relatedExerciseIds
                .map((id) => exerciseIndex.get(id))
                .filter((item): item is ListeningExercise => Boolean(item))

              return (
                <article
                  key={entry.id}
                  className={`study-lexicon-card ${focusedTermId === entry.id ? 'is-focused' : ''}`}
                >
                  <header className="study-lexicon-card__header">
                    <div>
                      <h2>
                        {entry.term[locale]}
                        {showSecondary && (
                          <span className="study-lexicon-card__alt">
                            {' '}
                            ({entry.term[secondaryLocale]})
                          </span>
                        )}
                      </h2>
                    </div>
                    <span className="study-badge study-badge--origin">
                      {LEXICON_DOMAIN_LABELS[entry.domain][locale]}
                    </span>
                  </header>

                  <p className="study-lexicon-card__def">{entry.definition[locale]}</p>
                  <p className="study-lexicon-card__context">{entry.context[locale]}</p>

                  {entry.references.length > 0 && (
                    <ul className="study-lexicon-card__refs">
                      {entry.references.map((ref) => (
                        <li key={ref}>{ref}</li>
                      ))}
                    </ul>
                  )}

                  {(linkedTerms.length > 0 || linkedExercises.length > 0) && (
                    <footer className="study-lexicon-card__links">
                      {linkedTerms.length > 0 && (
                        <div className="study-chip-row">
                          <span className="study-chip-label">{translate(locale, 'related')}</span>
                          {linkedTerms.map((term) => (
                            <button
                              key={term.id}
                              type="button"
                              className="study-link-chip"
                              onClick={() => setFocusedTermId(term.id)}
                            >
                              {term.term[locale]}
                            </button>
                          ))}
                        </div>
                      )}
                      {linkedExercises.length > 0 && (
                        <div className="study-chip-row">
                          <span className="study-chip-label">{translate(locale, 'practice')}</span>
                          {linkedExercises.map((ex) => (
                            <button
                              key={ex.id}
                              type="button"
                              className="study-link-chip study-link-chip--exercise"
                              onClick={() => setRunningExercise(ex)}
                            >
                              <Play aria-hidden="true" />
                              {bilingualText(ex.title, locale)}
                            </button>
                          ))}
                        </div>
                      )}
                    </footer>
                  )}
                </article>
              )
            })}
          </div>

          {filteredLexicon.length === 0 && (
            <div className="empty-state">
              <p>{translate(locale, 'noLexiconEntriesMatchThisSearch')}</p>
            </div>
          )}
        </div>
      )}

      {activeTab === 'archive' && (
        <div role="tabpanel" className="study-panel">
          <div className="search-field">
            <Search aria-hidden="true" />
            <input
              value={archiveQuery}
              onChange={(event) => setArchiveQuery(event.target.value)}
              placeholder={translate(locale, 'searchTheLocalArchiveSourcesPlaces')}
              aria-label={translate(locale, 'searchForStudy')}
            />
            <SlidersHorizontal aria-hidden="true" />
          </div>

          <div className="filter-band" role="group" aria-label={translate(locale, 'studyFilters')}>
            <div className="select-filters">
              <label>
                <span className="sr-only">{translate(locale, 'project')}</span>
                <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                  <option value="all">{translate(locale, 'allProjects')}</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {projectName(projects, project.id, locale)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <span>
              {filteredItems.length} {translate(locale, 'itemsInSelection')}
            </span>
          </div>

          <section aria-labelledby="study-measurements-heading">
            <header className="section-heading">
              <div>
                <h2 id="study-measurements-heading">
                  {translate(locale, 'measurableTechnicalEvidence')}
                </h2>
                <span>{translate(locale, 'assetMetadataOnlyTheseValuesDo')}</span>
              </div>
            </header>
            <div className="settings-list">
              <article>
                <AudioLines aria-hidden="true" />
                <div>
                  <h2>{translate(locale, 'soundMaterial')}</h2>
                  <p>
                    {soundItems.length} {translate(locale, 'itemsWithAudio')} · {audioAssets.length}{' '}
                    {translate(locale, 'audioAssets')} · {originals.length}{' '}
                    {translate(locale, 'preservedOriginals')}
                  </p>
                </div>
                <span>{formatBytes(originalBytes, locale)}</span>
              </article>
              <article>
                <Database aria-hidden="true" />
                <div>
                  <h2>{translate(locale, 'knownDuration')}</h2>
                  <p>
                    {translate(locale, 'knownDurationCountOfAudioAssetCountAssetsDeclareDuration', {
                      knownDurationCount: knownDurations.length,
                      audioAssetCount: audioAssets.length,
                    })}
                  </p>
                </div>
                <span>{knownDurations.length ? formatDuration(totalKnownDuration) : '—'}</span>
              </article>
              <article>
                <SlidersHorizontal aria-hidden="true" />
                <div>
                  <h2>{translate(locale, 'declaredProperties')}</h2>
                  <p>
                    {translate(locale, 'sampleRates')}:{' '}
                    {sampleRates.length ? sampleRates.map(formatSampleRate).join(' · ') : '—'}
                    <br />
                    {translate(locale, 'bitDepths')}:{' '}
                    {bitDepths.length ? bitDepths.map((value) => `${value}-bit`).join(' · ') : '—'}
                  </p>
                </div>
                <span>
                  {channelCounts.length
                    ? `${channelCounts.join(' · ')} ${translate(locale, 'studyChannels')}`
                    : '—'}
                </span>
              </article>
            </div>
          </section>

          <section aria-labelledby="study-interpretation-heading">
            <header className="section-heading">
              <div>
                <h2 id="study-interpretation-heading">
                  {translate(locale, 'interpretiveRecords')}
                </h2>
                <span>{translate(locale, 'listeningsRetainAuthorshipSituationAndEpistemic')}</span>
              </div>
            </header>
            <div className="item-table-wrap">
              <table className="item-table">
                <thead>
                  <tr>
                    <th>{translate(locale, 'item')}</th>
                    <th>{translate(locale, 'technicalEvidence')}</th>
                    <th>{translate(locale, 'currentListenings')}</th>
                    <th>{translate(locale, 'project')}</th>
                    <th aria-label={translate(locale, 'actions')} />
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.slice(0, evidenceLimit).map((item) => {
                    const asset = primaryAudioAsset(item)
                    const records = currentListeningRecords(item)
                    return (
                      <tr key={item.id}>
                        <td className="title-cell" data-label={translate(locale, 'item')}>
                          <button type="button" onClick={() => onOpenItem(item.id)}>
                            <strong>{item.title}</strong>
                            <span className="listening-only-preview">
                              {item.tags.join(' · ') || '—'}
                            </span>
                          </button>
                        </td>
                        <td data-label={translate(locale, 'technicalEvidence')}>
                          {asset
                            ? technicalAssetLabel(asset, locale)
                            : translate(locale, 'noAudio')}
                        </td>
                        <td data-label={translate(locale, 'currentListenings')}>
                          <strong>{records.length}</strong>
                          {records[0] && (
                            <>
                              <br />
                              <small>“{records[0].body}”</small>
                            </>
                          )}
                        </td>
                        <td data-label={translate(locale, 'project')}>
                          {projectName(projects, item.projectId, locale)}
                        </td>
                        <td>
                          <button
                            className="text-button"
                            type="button"
                            onClick={() => onOpenItem(item.id)}
                          >
                            {translate(locale, 'attachmentOpen')}
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {filteredItems.length > evidenceLimit && (
                <div className="library-pagination">
                  <button
                    type="button"
                    className="button button--quiet"
                    onClick={() => setEvidenceLimit((limit) => limit + 50)}
                  >
                    {translate(locale, 'showMoreVisibleItemCountOfFilteredItemCount', {
                      visibleItemCount: Math.min(evidenceLimit, filteredItems.length),
                      filteredItemCount: filteredItems.length,
                    })}
                  </button>
                </div>
              )}
              {filteredItems.length === 0 && (
                <div className="empty-state">
                  <p>{translate(locale, 'noLocalItemsMatchThisSearch')}</p>
                </div>
              )}
            </div>
            <footer className="library-status">
              <span>
                {listeningRecords.length} {translate(locale, 'currentRecordsInSelection')}
              </span>
              <i>·</i>
              <span>{translate(locale, 'measurementsAreNotConvertedIntoInterpretations')}</span>
            </footer>
          </section>

          <section aria-labelledby="study-connections-heading">
            <header className="section-heading">
              <div>
                <h2 id="study-connections-heading">{translate(locale, 'researchConnections')}</h2>
                <span>{translate(locale, 'noExternalSearchesRunAutomatically')}</span>
              </div>
            </header>
            <div className="settings-list">
              {connections.map(({ name, icon: Icon, description, status }) => (
                <article key={name}>
                  <Icon aria-hidden="true" />
                  <div>
                    <h2>{name}</h2>
                    <p>{description}</p>
                  </div>
                  <span>{status}</span>
                </article>
              ))}
            </div>
          </section>
        </div>
      )}

      {runningExercise && (
        <ExerciseRunner
          exercise={runningExercise}
          projects={projects}
          items={items}
          locale={locale}
          lexiconIndex={lexiconIndex}
          onClose={() => setRunningExercise(null)}
          onOpenLexiconTerm={jumpToLexiconTerm}
          onSave={onSaveExerciseResponse}
        />
      )}

      {showCustomModal && (
        <CustomExerciseModal
          initial={editingCustom}
          locale={locale}
          onClose={() => {
            setShowCustomModal(false)
            setEditingCustom(undefined)
          }}
          onSubmit={handleSaveCustomExercise}
        />
      )}
    </section>
  )
}

function uniqueNumbers(values: number[]): number[] {
  return [...new Set(values)].sort((left, right) => left - right)
}

function technicalAssetLabel(asset: AudioAsset, locale: Locale): string {
  const parts = [
    asset.container?.toLocaleUpperCase() ?? asset.mimeType.split('/').at(-1)?.toLocaleUpperCase(),
    asset.sampleRateHz ? formatSampleRate(asset.sampleRateHz) : undefined,
    asset.bitDepth ? `${asset.bitDepth}-bit` : undefined,
    asset.channels ? `${asset.channels} ${translate(locale, 'studyChannels')}` : undefined,
    asset.durationMs === undefined ? undefined : formatDuration(asset.durationMs),
  ]
  return parts.filter((value): value is string => Boolean(value)).join(' · ') || '—'
}
