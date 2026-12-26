import { otherLocale } from '@cesta/i18n'
import type {
  BilingualString,
  ExerciseCategory,
  ExerciseSetting,
  ListeningExercise,
} from './studyTypes.js'
import type { Locale } from '@cesta/domain'
import { createRandomUuid } from '../../utils.js'

export const CUSTOM_EXERCISES_STORAGE_KEY = 'cesta.study.customExercises.v1'

export interface CustomExerciseInput {
  id?: string
  /** The language the text fields are written in. The other language is kept, never copied. */
  language: Locale
  title: string
  subtitle?: string
  summary: string
  stepIds?: string[]
  promptIds?: string[]
  steps: string[]
  reflectionPrompts: string[]
  category: ExerciseCategory
  setting: ExerciseSetting
  durationMinutes: number
  author: string
  citation?: string
  tags?: string[]
}

export function readCustomExercises() {
  try {
    const raw = JSON.parse(
      window.localStorage.getItem(CUSTOM_EXERCISES_STORAGE_KEY) ?? '[]',
    ) as unknown
    if (!Array.isArray(raw)) throw new Error()
    const exercises = raw.flatMap((entry) => {
      const checked = validateExercise(entry)
      return checked.ok ? [checked.exercise] : []
    })
    // A partial list can be used for listening and export, but writing it back
    // would lose the original representation of the unreadable entries.
    return { exercises, writable: exercises.length === raw.length }
  } catch {
    return { exercises: [], writable: false }
  }
}
export function loadCustomExercises(): ListeningExercise[] {
  return readCustomExercises().exercises
}
function requireExercises() {
  const state = readCustomExercises()
  if (!state.writable) throw new ExerciseStorageError([])
  return state.exercises
}

export class ExerciseStorageError extends Error {
  constructor(readonly draft: readonly ListeningExercise[]) {
    super('Exercise changes were not persisted.')
  }
}

export function saveCustomExercises(exercises: readonly ListeningExercise[]): void {
  try {
    const storage = window.localStorage
    if (!readCustomExercises().writable || exercises.some((entry) => !validateExercise(entry).ok))
      throw new Error()
    const data = JSON.stringify(exercises)
    storage.setItem(CUSTOM_EXERCISES_STORAGE_KEY, data)
    if (storage.getItem(CUSTOM_EXERCISES_STORAGE_KEY) !== data) throw new Error()
  } catch {
    throw new ExerciseStorageError(exercises)
  }
}

export function upsertCustomExercise(
  input: CustomExerciseInput,
  backup: ListeningExercise[] = [],
): ListeningExercise[] {
  const state = readCustomExercises()
  const existing = state.writable || state.exercises.length ? state.exercises : backup
  const id = input.id?.trim() || `custom-${createRandomUuid()}`
  const previous = existing.find((entry) => entry.id === id)
  const language = input.language
  const written = (value: string, before?: BilingualString): BilingualString => {
    const next: BilingualString = { en: before?.en ?? '', es: before?.es ?? '' }
    next[language] = value
    return next
  }
  const review = [...(previous?.translationReview ?? [])]
  function writeRows(
    values: string[],
    ids: string[] | undefined,
    before: BilingualString[] = [],
    previousIds: string[] = [],
  ) {
    const rows: BilingualString[] = []
    const keys: string[] = []
    const used = new Set<number>()
    const other = otherLocale(language)
    values.forEach((line, index) => {
      const value = line.trim()
      const key = ids?.[index]
      // Legacy callers have no row IDs. Match unchanged text, or fill a
      // completely untranslated list in order only when counts agree.
      const match = key
        ? previousIds.indexOf(key)
        : before.findIndex((row, i) => !used.has(i) && row[language] === value && !!value)
      const position =
        match >= 0
          ? match
          : !ids && values.length === before.length && before.every((row) => !row[language])
            ? index
            : -1
      const old = used.has(position) ? undefined : before[position]
      if (!value && !old?.[other]) return
      if (old) used.add(position)
      rows.push(written(value, old))
      keys.push((old && previousIds[position]) || key || createRandomUuid())
    })
    before.forEach((row, i) => {
      if (!used.has(i) && row[other]) review.push(row)
    })
    return { rows, keys }
  }
  const steps = writeRows(input.steps, input.stepIds, previous?.steps, previous?.stepIds)
  const prompts = writeRows(
    input.reflectionPrompts,
    input.promptIds,
    previous?.reflectionPrompts,
    previous?.promptIds,
  )
  const summary = input.summary.trim()
  const exercise: ListeningExercise = {
    id,
    origin: 'custom',
    category: input.category,
    setting: input.setting,
    durationMinutes: Math.max(1, Math.min(180, Math.round(input.durationMinutes) || 10)),
    title: written(input.title.trim(), previous?.title),
    subtitle: written(input.subtitle?.trim() || summary.slice(0, 90), previous?.subtitle),
    summary: written(summary, previous?.summary),
    steps: steps.rows,
    stepIds: steps.keys,
    reflectionPrompts: prompts.rows,
    promptIds: prompts.keys,
    ...(review.length ? { translationReview: review } : {}),
    author: input.author.trim() || 'Facilitator',
    workTitle: input.citation?.trim() || 'Local workshop / syllabus',
    year: previous?.year ?? new Date().getFullYear(),
    citation:
      input.citation?.trim() ||
      `${input.author.trim() || 'Facilitator'} (${new Date().getFullYear()}).`,
    relatedLexiconIds: previous?.relatedLexiconIds ?? [],
    tags: [...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))],
  }
  const index = existing.findIndex((entry) => entry.id === id)
  const next =
    index >= 0
      ? existing.map((entry, i) => (i === index ? exercise : entry))
      : [exercise, ...existing]
  if (!state.writable) throw new ExerciseStorageError(next)
  saveCustomExercises(next)
  return next
}

export function deleteCustomExercise(id: string): ListeningExercise[] {
  const next = requireExercises().filter((entry) => entry.id !== id)
  saveCustomExercises(next)
  return next
}

export function exportCustomExercisesJson(exercises: readonly ListeningExercise[]): string {
  return JSON.stringify(
    {
      format: 'cesta-listening-exercises@1',
      exportedAt: new Date().toISOString(),
      exercises,
    },
    null,
    2,
  )
}

export interface RejectedExercise {
  /** Position in the imported list, from 1. */
  position: number
  id?: string
  reason: string
}

export interface ParsedExerciseFile {
  exercises: ListeningExercise[]
  rejected: RejectedExercise[]
}

/** Reads an exported exercises file. Each entry is checked on its own; bad ones are listed. */
export function parseCustomExercisesJson(jsonText: string): ParsedExerciseFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    throw new Error('The file is not valid JSON.')
  }
  const incoming = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === 'object' &&
        'exercises' in parsed &&
        Array.isArray((parsed as { exercises: unknown }).exercises)
      ? (parsed as { exercises: unknown[] }).exercises
      : null
  if (!incoming) throw new Error('The file has no list of exercises.')
  const exercises: ListeningExercise[] = []
  const rejected: RejectedExercise[] = []
  const seen = new Set<string>()
  incoming.forEach((entry, index) => {
    const checked = validateExercise(entry)
    if (!checked.ok) {
      rejected.push({ position: index + 1, ...idOf(entry), reason: checked.reason })
    } else if (seen.has(checked.exercise.id)) {
      rejected.push({
        position: index + 1,
        id: checked.exercise.id,
        reason: 'appears more than once',
      })
    } else {
      seen.add(checked.exercise.id)
      exercises.push(checked.exercise)
    }
  })
  return { exercises, rejected }
}

export interface ExerciseImportPlan {
  added: ListeningExercise[]
  /** Imported exercises whose id is taken by a different local exercise. */
  conflicts: ListeningExercise[]
  /** Imported exercises identical to the local one. */
  unchanged: ListeningExercise[]
}

export function planCustomExerciseImport(
  existing: readonly ListeningExercise[],
  incoming: readonly ListeningExercise[],
): ExerciseImportPlan {
  const byId = new Map(existing.map((entry) => [entry.id, entry]))
  const plan: ExerciseImportPlan = { added: [], conflicts: [], unchanged: [] }
  for (const entry of incoming) {
    const local = byId.get(entry.id)
    if (!local) plan.added.push(entry)
    else if (JSON.stringify(local) === JSON.stringify(entry)) plan.unchanged.push(entry)
    else plan.conflicts.push(entry)
  }
  return plan
}

/**
 * Applies an import plan: new exercises are added; exercises whose id is already used are
 * replaced only when `replaceConflicts` is true (the person was asked).
 */
export function applyCustomExerciseImport(
  plan: ExerciseImportPlan,
  replaceConflicts: boolean,
): ListeningExercise[] {
  const existing = requireExercises()
  const replacements = new Map(
    (replaceConflicts ? plan.conflicts : []).map((entry) => [entry.id, entry]),
  )
  const present = new Set(existing.map((entry) => entry.id))
  const next = [
    // An exercise added since the plan was made is not added twice.
    ...plan.added.filter((entry) => !present.has(entry.id)),
    ...existing.map((entry) => replacements.get(entry.id) ?? entry),
  ]
  saveCustomExercises(next)
  return next
}

const CATEGORIES = new Set<ExerciseCategory>([
  'soundscape',
  'deep_listening',
  'phenomenology',
  'field_practice',
  'critical_situated',
])
const SETTINGS = new Set<ExerciseSetting>([
  'anywhere',
  'outdoors',
  'indoors',
  'recorded_audio',
  'group',
])
const MAX_TEXT = 20_000
const MAX_LIST = 100

type Checked = { ok: true; exercise: ListeningExercise } | { ok: false; reason: string }

function idOf(value: unknown): { id?: string } {
  return value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string'
    ? { id: (value as { id: string }).id }
    : {}
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length <= MAX_TEXT ? value : null
}

function numericField(value: unknown) {
  return typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN
}

/** A bilingual text; a missing language stays empty (shown in the other language), never copied. */
function bilingual(value: unknown): BilingualString | null {
  if (!value || typeof value !== 'object') return null
  const { en, es } = value as { en?: unknown; es?: unknown }
  const english = en === undefined ? undefined : text(en)
  const spanish = es === undefined ? undefined : text(es)
  if (english === null || spanish === null) return null
  if (!english?.trim() && !spanish?.trim()) return null
  return { en: english ?? '', es: spanish ?? '' }
}

function bilingualList(value: unknown): BilingualString[] | null {
  if (!Array.isArray(value) || value.length > MAX_LIST) return null
  const list = value.map(bilingual)
  return list.every((entry): entry is BilingualString => entry !== null) ? list : null
}

function stringList(value: unknown): string[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_LIST) return null
  return value.every((entry) => typeof entry === 'string' && entry.length <= 200) ? value : null
}

/** Checks every field of an exercise from storage or a file and returns a clean copy. */
export function validateExercise(value: unknown): Checked {
  if (!value || typeof value !== 'object') return { ok: false, reason: 'not an object' }
  const raw = value as Record<string, unknown>
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!id || id.length > 200) return { ok: false, reason: 'missing or invalid id' }
  if (!CATEGORIES.has(raw.category as ExerciseCategory)) {
    return { ok: false, reason: 'unknown category' }
  }
  if (!SETTINGS.has(raw.setting as ExerciseSetting)) return { ok: false, reason: 'unknown setting' }
  const duration = numericField(raw.durationMinutes)
  if (!Number.isFinite(duration) || duration < 1 || duration > 180) {
    return { ok: false, reason: 'duration must be 1 to 180 minutes' }
  }
  const title = bilingual(raw.title)
  if (!title) return { ok: false, reason: 'missing title' }
  const summary = bilingual(raw.summary)
  if (!summary) return { ok: false, reason: 'missing summary' }
  const subtitle = raw.subtitle === undefined ? summary : bilingual(raw.subtitle)
  if (!subtitle) return { ok: false, reason: 'invalid subtitle' }
  const steps = bilingualList(raw.steps)
  if (!steps || steps.length === 0) return { ok: false, reason: 'needs at least one step' }
  const prompts = raw.reflectionPrompts === undefined ? [] : bilingualList(raw.reflectionPrompts)
  if (!prompts) return { ok: false, reason: 'invalid reflection prompts' }
  const rowIds = (rawIds: unknown, length: number) => {
    const ids =
      rawIds === undefined ? Array.from({ length }, (_, i) => 'legacy-' + i) : stringList(rawIds)
    return ids &&
      ids.length === length &&
      ids.every((id) => id.trim()) &&
      new Set(ids).size === length
      ? ids
      : null
  }
  const stepIds = rowIds(raw.stepIds, steps.length)
  const promptIds = rowIds(raw.promptIds, prompts.length)
  const review = raw.translationReview === undefined ? [] : bilingualList(raw.translationReview)
  if (!stepIds || !promptIds || !review) return { ok: false, reason: 'invalid translation rows' }
  const author = text(raw.author)
  if (author === null || !author.trim()) return { ok: false, reason: 'missing author' }
  const workTitle = raw.workTitle === undefined ? '' : text(raw.workTitle)
  const citation = raw.citation === undefined ? '' : text(raw.citation)
  if (workTitle === null || citation === null) return { ok: false, reason: 'invalid citation' }
  const year = raw.year === undefined ? new Date().getFullYear() : numericField(raw.year)
  if (!Number.isInteger(year) || year < 1000 || year > 9999) {
    return { ok: false, reason: 'invalid year' }
  }
  const relatedLexiconIds = stringList(raw.relatedLexiconIds)
  const tags = stringList(raw.tags)
  if (!relatedLexiconIds || !tags) return { ok: false, reason: 'invalid tags or related terms' }
  return {
    ok: true,
    exercise: {
      id,
      origin: 'custom',
      category: raw.category as ExerciseCategory,
      setting: raw.setting as ExerciseSetting,
      durationMinutes: Math.round(duration),
      title,
      subtitle,
      summary,
      steps,
      stepIds,
      promptIds,
      ...(review.length ? { translationReview: review } : {}),
      reflectionPrompts: prompts,
      author,
      workTitle,
      year,
      citation,
      relatedLexiconIds,
      tags,
    },
  }
}
