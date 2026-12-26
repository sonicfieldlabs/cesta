// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addListeningRecord,
  collectItemIssues,
  createItemDraft,
  createStableId,
  type Item,
  type Project,
} from '@cesta/domain'
import { CANONICAL_EXERCISES } from '../src/features/study/canonicalExercises.js'
import { exerciseRecovery, quarantineExercises } from '../src/features/study/exerciseRecovery.js'
import {
  CUSTOM_EXERCISES_STORAGE_KEY,
  type CustomExerciseInput,
  deleteCustomExercise,
  ExerciseStorageError,
  exportCustomExercisesJson,
  applyCustomExerciseImport,
  parseCustomExercisesJson,
  planCustomExerciseImport,
  loadCustomExercises,
  saveCustomExercises,
  upsertCustomExercise,
} from '../src/features/study/customExercisesStore.js'
import { buildExerciseListeningRecord } from '../src/features/study/exerciseRecord.js'
import { STUDY_LEXICON } from '../src/features/study/studyLexicon.js'
import { StudyView } from '../src/features/study/StudyView.js'
import { bilingualText, type ExerciseResponsePayload } from '../src/features/study/studyTypes.js'

const WORKSPACE_ID = createStableId(1000)
const PROJECT_ID = createStableId(1001)
const USER_ID = createStableId(1002)
const ACTOR_ID = createStableId(1003)

const SAMPLE_PROJECTS: Project[] = [
  {
    id: PROJECT_ID,
    workspaceId: WORKSPACE_ID,
    slug: 'study-notebook',
    title: { en: 'Listening Study Notebook', es: 'Cuaderno de Estudio' },
    description: { en: 'Field listening studies', es: 'Estudios de escucha en campo' },
    status: 'active',
    defaultLanguage: 'en',
    defaultVisibility: 'private',
    defaultLocationPrivacy: 'area_only',
    createdByUserId: USER_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 1,
  },
]

function makeSampleItem(title = 'Dawn porch recording'): Item {
  return createItemDraft({
    workspaceId: WORKSPACE_ID,
    projectId: PROJECT_ID,
    ownerUserId: USER_ID,
    createdByUserId: USER_ID,
    title,
    summary: 'Existing item in archive',
    visibility: 'private',
    language: 'en',
    rights: {
      license: 'All rights reserved',
      consentStatus: 'not_required',
      sensitivity: 'normal',
      publicationAllowed: false,
      machineProcessingAllowed: false,
      publicLocationPolicy: 'area_only',
    },
  })
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
})

describe('Phase 4 — Canonical Listening Exercises & Study Lexicon data integrity', () => {
  it('provides 15 bilingual canonical exercises with citations and valid lexicon cross-links', () => {
    expect(CANONICAL_EXERCISES.length).toBeGreaterThanOrEqual(15)
    const lexiconIds = new Set(STUDY_LEXICON.map((entry) => entry.id))
    const seenIds = new Set<string>()

    for (const exercise of CANONICAL_EXERCISES) {
      expect(seenIds.has(exercise.id)).toBe(false)
      seenIds.add(exercise.id)
      expect(exercise.origin).toBe('canonical')
      expect(exercise.title.en.trim().length).toBeGreaterThan(3)
      expect(exercise.title.es.trim().length).toBeGreaterThan(3)
      expect(exercise.summary.en.trim().length).toBeGreaterThan(10)
      expect(exercise.summary.es.trim().length).toBeGreaterThan(10)
      expect(exercise.steps.length).toBeGreaterThanOrEqual(3)
      expect(exercise.reflectionPrompts.length).toBeGreaterThanOrEqual(1)
      expect(exercise.citation.trim().length).toBeGreaterThan(10)
      expect(exercise.author.trim().length).toBeGreaterThan(2)
      expect(exercise.year).toBeGreaterThanOrEqual(1960)
      expect(exercise.year).toBeLessThanOrEqual(2026)

      for (const lexId of exercise.relatedLexiconIds) {
        expect(lexiconIds.has(lexId)).toBe(true)
      }
    }
  })

  it('provides a universal bilingual Study Lexicon with valid cross-links to terms and exercises', () => {
    expect(STUDY_LEXICON.length).toBeGreaterThanOrEqual(25)
    const termIds = new Set(STUDY_LEXICON.map((entry) => entry.id))
    const exerciseIds = new Set(CANONICAL_EXERCISES.map((entry) => entry.id))

    for (const entry of STUDY_LEXICON) {
      expect(entry.term.en.trim().length).toBeGreaterThan(1)
      expect(entry.term.es.trim().length).toBeGreaterThan(1)
      expect(entry.definition.en.trim().length).toBeGreaterThan(15)
      expect(entry.definition.es.trim().length).toBeGreaterThan(15)
      expect(entry.references.length).toBeGreaterThanOrEqual(1)

      for (const relatedId of entry.relatedTermIds) {
        expect(termIds.has(relatedId)).toBe(true)
      }
      for (const exId of entry.relatedExerciseIds) {
        expect(exerciseIds.has(exId)).toBe(true)
      }
    }
  })

  it('persists, edits, deletes, exports, and re-imports custom facilitator exercises', () => {
    const created = upsertCustomExercise({
      language: 'en',
      title: 'Subway Platform Harmonics',
      summary: 'Listen to standing waves between concrete pillars.',
      steps: ['Stand near the center column.', 'Note resonances before a train arrives.'],
      reflectionPrompts: ['Which pitch lasted longest?'],
      category: 'field_practice',
      setting: 'indoors',
      durationMinutes: 12,
      author: 'Prof. Rivera',
      citation: 'Acoustic Fieldwork Seminar 2026',
      tags: ['transit', 'resonance'],
    })
    expect(created).toHaveLength(1)
    expect(loadCustomExercises()).toHaveLength(1)

    const exported = exportCustomExercisesJson(created)
    window.localStorage.clear()
    expect(loadCustomExercises()).toHaveLength(0)

    const parsed = parseCustomExercisesJson(exported)
    expect(parsed.rejected).toEqual([])
    const reimported = applyCustomExerciseImport(
      planCustomExerciseImport(loadCustomExercises(), parsed.exercises),
      false,
    )
    expect(reimported).toHaveLength(1)
    expect(reimported[0]?.id).toMatch(/^custom-[0-9a-f-]{36}$/)
    expect(reimported[0]?.title.en).toBe('Subway Platform Harmonics')

    const remaining = deleteCustomExercise(reimported[0]!.id)
    expect(remaining).toHaveLength(0)
  })

  it('lists each invalid imported exercise and never replaces one by id without being asked', () => {
    const [mine] = upsertCustomExercise({
      language: 'en',
      title: 'Mine',
      summary: 'My version.',
      steps: ['Listen.'],
      reflectionPrompts: [],
      category: 'soundscape',
      setting: 'anywhere',
      durationMinutes: 5,
      author: 'Me',
    })
    const theirs = { ...mine!, title: { en: 'Theirs', es: 'Suyo' } }
    const fresh = { ...mine!, id: 'custom-fresh', title: { en: 'Fresh', es: 'Nuevo' } }
    const file = JSON.stringify({
      exercises: [
        theirs,
        fresh,
        { ...fresh, id: 'custom-bad-category', category: 'astrology' },
        { ...fresh, id: 'custom-no-steps', steps: [] },
        'not an exercise',
        fresh,
      ],
    })
    const parsed = parseCustomExercisesJson(file)
    expect(parsed.exercises.map((entry) => entry.id)).toEqual([mine!.id, 'custom-fresh'])
    expect(parsed.rejected).toEqual([
      { position: 3, id: 'custom-bad-category', reason: 'unknown category' },
      { position: 4, id: 'custom-no-steps', reason: 'needs at least one step' },
      { position: 5, reason: 'not an object' },
      { position: 6, id: 'custom-fresh', reason: 'appears more than once' },
    ])
    const plan = planCustomExerciseImport(loadCustomExercises(), parsed.exercises)
    expect(plan.conflicts.map((entry) => entry.id)).toEqual([mine!.id])
    expect(plan.added.map((entry) => entry.id)).toEqual(['custom-fresh'])

    const kept = applyCustomExerciseImport(plan, false)
    expect(kept.find((entry) => entry.id === mine!.id)?.title.en).toBe('Mine')
    const replaced = applyCustomExerciseImport(plan, true)
    expect(replaced.find((entry) => entry.id === mine!.id)?.title.en).toBe('Theirs')
    expect(replaced.filter((entry) => entry.id === 'custom-fresh')).toHaveLength(1)
  })

  it('preserves the exact original exercise text until explicit quarantine for every write path', () => {
    const input: CustomExerciseInput = {
      language: 'en',
      title: 'New',
      summary: 'New one.',
      steps: ['Listen.'],
      reflectionPrompts: [],
      category: 'soundscape',
      setting: 'anywhere',
      durationMinutes: 5,
      author: 'Me',
    }
    const [saved] = upsertCustomExercise(input)
    const raw = `[ ${JSON.stringify(saved)}, {"id":"custom-legacy","large":9007199254740993,"value":1e400} ]\n`
    window.localStorage.setItem(CUSTOM_EXERCISES_STORAGE_KEY, raw)
    const readable = loadCustomExercises()
    expect(readable).toEqual([saved])
    const plan = planCustomExerciseImport(readable, [{ ...saved!, id: 'custom-other' }])
    for (const write of [
      () => upsertCustomExercise(input),
      () => upsertCustomExercise({ ...input, id: saved!.id, title: 'Updated' }),
      () => deleteCustomExercise(saved!.id),
      () => applyCustomExerciseImport(plan, false),
      () => saveCustomExercises(readable),
    ]) {
      expect(write).toThrow(ExerciseStorageError)
      expect(window.localStorage.getItem(CUSTOM_EXERCISES_STORAGE_KEY)).toBe(raw)
    }
    expect(exerciseRecovery()?.copies).toHaveLength(0)
    quarantineExercises(raw)
    expect(upsertCustomExercise(input)).toHaveLength(2)
    expect(exerciseRecovery()?.copies[0]).toMatchObject({ raw, canUndo: false })
  })

  it('keeps the English and Spanish text of a custom exercise separate', () => {
    const [english] = upsertCustomExercise({
      language: 'en',
      title: 'Night walk',
      summary: 'Walk after dark.',
      steps: ['Walk.', 'Stop.'],
      reflectionPrompts: [],
      category: 'field_practice',
      setting: 'outdoors',
      durationMinutes: 20,
      author: 'Me',
    })
    expect(english!.title).toEqual({ en: 'Night walk', es: '' })
    expect(bilingualText(english!.title, 'es')).toBe('Night walk')

    const [both] = upsertCustomExercise({
      id: english!.id,
      language: 'es',
      title: 'Paseo nocturno',
      summary: 'Caminar de noche.',
      steps: ['Camina.', 'Para.'],
      reflectionPrompts: [],
      category: 'field_practice',
      setting: 'outdoors',
      durationMinutes: 20,
      author: 'Me',
    })
    expect(both!.title).toEqual({ en: 'Night walk', es: 'Paseo nocturno' })
    expect(both!.steps).toEqual([
      { en: 'Walk.', es: 'Camina.' },
      { en: 'Stop.', es: 'Para.' },
    ])

    const [fewer] = upsertCustomExercise({
      id: english!.id,
      language: 'es',
      title: 'Paseo nocturno',
      summary: 'Caminar de noche.',
      steps: ['Camina sin parar.'],
      reflectionPrompts: [],
      category: 'field_practice',
      setting: 'outdoors',
      durationMinutes: 20,
      author: 'Me',
    })
    expect(fewer!.steps).toEqual([{ en: '', es: 'Camina sin parar.' }])
    expect(fewer!.translationReview).toEqual(both!.steps)
    expect(loadCustomExercises()[0]?.translationReview).toEqual(both!.steps)
    expect(fewer!.summary).toEqual({ en: 'Walk after dark.', es: 'Caminar de noche.' })
  })

  it('keeps linked translations through reordering, insertion, export and blocked writes', () => {
    const input = {
      language: 'en',
      title: 'A',
      summary: 'B',
      steps: ['One', 'Two'],
      reflectionPrompts: [],
      category: 'soundscape',
      setting: 'anywhere',
      durationMinutes: 5,
      author: 'Me',
    } as const
    const initial = upsertCustomExercise({
      ...input,
      steps: [...input.steps],
      reflectionPrompts: [],
    })[0]!
    const revised = upsertCustomExercise({
      ...input,
      id: initial.id,
      language: 'es',
      steps: ['Dos', 'Nuevo', 'Uno'],
      stepIds: [initial.stepIds![1]!, 'new', initial.stepIds![0]!],
      reflectionPrompts: [],
    })[0]!
    expect(revised.steps.map((row) => row.en)).toEqual(['Two', '', 'One'])
    expect(
      parseCustomExercisesJson(exportCustomExercisesJson([revised])).exercises[0]?.stepIds,
    ).toEqual(revised.stepIds)
    const failed = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    try {
      expect(() => deleteCustomExercise(initial.id)).toThrow(/not persisted/)
    } finally {
      failed.mockRestore()
    }
    expect(loadCustomExercises()[0]?.steps).toEqual(revised.steps)
  })
  it('carries a custom exercise text in the record it produces', () => {
    const [exercise] = upsertCustomExercise({
      language: 'en',
      title: 'Bridge drones',
      summary: 'Listen under the bridge.',
      steps: ['Stand under the span.'],
      reflectionPrompts: ['What changed when a truck passed?'],
      category: 'field_practice',
      setting: 'outdoors',
      durationMinutes: 8,
      author: 'Workshop',
    })
    const draft = makeSampleItem('Bridge')
    const record = buildExerciseListeningRecord({
      item: draft,
      payload: {
        exercise: exercise!,
        title: 'Bridge',
        projectId: PROJECT_ID,
        responseBody: 'Low hum, then a rattle.',
        method: 'in_situ',
        conditions: '',
        durationSec: 480,
      },
      authorIdentityId: ACTOR_ID,
      locale: 'es',
    })
    expect(record.title).toBe('Bridge drones')
    expect(record.customFields['cesta:exercise']).toMatchObject({
      titleLanguage: 'en',
      title: 'Bridge drones',
      definition: {
        steps: [{ en: 'Stand under the span.', es: '' }],
        reflectionPrompts: [{ en: 'What changed when a truck passed?', es: '' }],
      },
    })
  })

  it('builds a domain-valid ListeningRecord that yields a clean listening-only Item', () => {
    const draft = makeSampleItem('Sound Inventory — Patio')
    const exercise = CANONICAL_EXERCISES[0]!
    const payload: ExerciseResponsePayload = {
      exercise,
      title: draft.title,
      projectId: PROJECT_ID,
      responseBody: 'Heard distant highway hum, two doves, refrigerator compressor cycling off.',
      method: 'in_situ',
      conditions: 'Open courtyard, 07:15',
      durationSec: 605,
    }
    const record = buildExerciseListeningRecord({
      item: draft,
      payload,
      authorIdentityId: ACTOR_ID,
      locale: 'en',
    })
    const updated = addListeningRecord(draft, record)

    expect(updated.derivedKind).toBe('listening')
    expect(collectItemIssues(updated)).toEqual([])
    expect(record.actorKind).toBe('human')
    expect(record.authorship).toBe('human')
    expect(record.epistemicSummary).toEqual(['heard', 'response'])
    expect(record.customFields['cesta:exercise']).toMatchObject({
      id: exercise.id,
      author: exercise.author,
      durationSec: 605,
    })
  })
})

describe('Phase 4 — StudyView UI, ExerciseRunner, CustomExerciseModal & Lexicon cross-links', () => {
  it('offers recovery instructions and allows listening and partial export while edits are blocked', () => {
    const exercise = { ...CANONICAL_EXERCISES[0], id: 'custom-readable', origin: 'custom' }
    const raw = JSON.stringify([exercise, null])
    window.localStorage.setItem(CUSTOM_EXERCISES_STORAGE_KEY, raw)
    render(<StudyView items={[]} projects={SAMPLE_PROJECTS} locale="en" onOpenItem={vi.fn()} />)
    expect(screen.getByRole('alert')).toHaveTextContent(/Settings → Backup and recovery/)
    for (const name of ['New exercise', 'Import JSON', 'Edit exercise', 'Delete exercise'])
      expect(screen.getByRole('button', { name })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Export JSON' })).toBeEnabled()
    expect(screen.getAllByRole('button', { name: /Start exercise/i })[0]).toBeEnabled()
    expect(window.localStorage.getItem(CUSTOM_EXERCISES_STORAGE_KEY)).toBe(raw)
  })

  it('renders Exercises, Lexicon, and Archive tabs and filters canonical exercises', () => {
    const item = makeSampleItem()
    render(<StudyView items={[item]} projects={SAMPLE_PROJECTS} locale="en" onOpenItem={vi.fn()} />)

    expect(screen.getByRole('tab', { name: /Listening Exercises/i })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.getByText(/Sound List & Polysemous Classification/i)).toBeInTheDocument()

    // Filter by Deep Listening category
    const filterGroup = screen.getByRole('group', { name: /Filter by tradition/i })
    fireEvent.click(within(filterGroup).getByRole('button', { name: 'Deep Listening' }))
    expect(screen.getByText(/Native — Walking Until Your Feet Become Ears/i)).toBeInTheDocument()
    expect(screen.queryByText(/Sound List & Polysemous Classification/i)).not.toBeInTheDocument()

    // Switch to Archive Evidence tab and verify preserved archive metrics
    fireEvent.click(screen.getByRole('tab', { name: /Archive Evidence/i }))
    expect(screen.getByText(/Measurable technical evidence/i)).toBeInTheDocument()
    expect(screen.getByText('Dawn porch recording')).toBeInTheDocument()
  })

  it('runs a guided exercise, inserts a reflection prompt, and calls onSaveExerciseResponse', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(
      <StudyView
        items={[makeSampleItem()]}
        projects={SAMPLE_PROJECTS}
        locale="en"
        onOpenItem={vi.fn()}
        onSaveExerciseResponse={onSave}
      />,
    )

    const startButtons = screen.getAllByRole('button', { name: /Start exercise/i })
    fireEvent.click(startButtons[0]!)

    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByTestId('exercise-timer-clock')).toBeInTheDocument()

    const textarea = screen.getByLabelText(/Listening notes and observations/i)
    fireEvent.change(textarea, {
      target: { value: 'Listened for 10 minutes on the balcony; air conditioner masked birds.' },
    })

    const conditionsInput = screen.getByLabelText(/Conditions \/ setting/i)
    fireEvent.change(conditionsInput, { target: { value: 'Balcony at dusk' } })

    fireEvent.click(screen.getByRole('button', { name: /Save to Library/i }))

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1)
    })
    const payload = onSave.mock.calls[0]?.[0] as ExerciseResponsePayload
    expect(payload.exercise.id).toBe(CANONICAL_EXERCISES[0]?.id)
    expect(payload.conditions).toBe('Balcony at dusk')
    expect(payload.responseBody).toContain('air conditioner masked birds')
  })

  it('cross-links between Exercises and Study Lexicon and creates custom exercises', () => {
    render(
      <StudyView
        items={[makeSampleItem()]}
        projects={SAMPLE_PROJECTS}
        locale="en"
        onOpenItem={vi.fn()}
      />,
    )

    // Click a related lexicon chip from an exercise card -> switches to Lexicon tab focused on that term
    const lexiconChips = screen.getAllByRole('button', {
      name: /Soundmark|Keynote|Acoustic horizon/i,
    })
    fireEvent.click(lexiconChips[0]!)

    expect(screen.getByRole('tab', { name: /Study Lexicon/i })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.getByRole('button', { name: /Show all terms/i })).toBeInTheDocument()

    // Click a "Practice" exercise chip inside the lexicon entry -> opens ExerciseRunner
    const practiceChips = screen.getAllByRole('button', {
      name: /Sound List|Acoustic Horizon|Structured Soundwalk/i,
    })
    fireEvent.click(practiceChips[0]!)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Close exercise/i }))

    // Switch back to Exercises and create a custom exercise
    fireEvent.click(screen.getByRole('tab', { name: /Listening Exercises/i }))
    fireEvent.click(screen.getByRole('button', { name: /New exercise/i }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/^Title$/i), {
      target: { value: 'Rain on Corrugated Roof' },
    })
    fireEvent.change(screen.getByLabelText(/^Summary$/i), {
      target: { value: 'Track changes in droplet density over five minutes.' },
    })
    fireEvent.change(screen.getByLabelText(/Procedure steps/i), {
      target: { value: 'Sit beneath the eaves.\nCount texture shifts.' },
    })
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    try {
      fireEvent.click(screen.getByRole('button', { name: /Create exercise/i }))
      expect(screen.getByRole('alert')).toHaveTextContent(/could not be saved/i)
      expect(screen.getByLabelText(/^Title$/i)).toHaveValue('Rain on Corrugated Roof')
      const url = screen.getByRole('link', { name: 'Export draft' }).getAttribute('href')!
      expect(
        parseCustomExercisesJson(decodeURIComponent(url.slice(url.indexOf(',') + 1))).exercises[0]
          ?.title.en,
      ).toBe('Rain on Corrugated Roof')
    } finally {
      blocked.mockRestore()
    }
    fireEvent.click(screen.getByRole('button', { name: /Create exercise/i }))

    expect(screen.getByText('Rain on Corrugated Roof')).toBeInTheDocument()
    expect(loadCustomExercises()).toHaveLength(1)
  })
})
