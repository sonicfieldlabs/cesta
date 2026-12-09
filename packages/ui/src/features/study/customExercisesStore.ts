import type {
  BilingualString,
  ExerciseCategory,
  ExerciseSetting,
  ListeningExercise,
} from './studyTypes.js'
import type { Locale } from '@cesta/domain'

const CUSTOM_EXERCISES_STORAGE_KEY = 'cesta.study.customExercises.v1'

export interface CustomExerciseInput {
  id?: string
  /** The language the text fields are written in. The other language is kept, never copied. */
  language: Locale
  title: string
  subtitle?: string
  summary: string
  steps: string[]
  reflectionPrompts: string[]
  category: ExerciseCategory
  setting: ExerciseSetting
  durationMinutes: number
  author: string
  citation?: string
  tags?: string[]
}

export function loadCustomExercises(): ListeningExercise[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return []
    const raw = window.localStorage.getItem(CUSTOM_EXERCISES_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((entry) => {
      const checked = validateExercise(entry)
      return checked.ok ? [checked.exercise] : []
    })
  } catch {
    return []
  }
}

/**
 * Stores the exercises. Stored entries that do not pass validation (written by an older version)
 * are not shown, but they are kept in storage rather than dropped by this write.
 */
export function saveCustomExercises(exercises: readonly ListeningExercise[]): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const ids = new Set(exercises.map((entry) => entry.id))
      let unreadable: unknown[] = []
      try {
        const stored = JSON.parse(
          window.localStorage.getItem(CUSTOM_EXERCISES_STORAGE_KEY) ?? '[]',
        ) as unknown
        if (Array.isArray(stored)) {
          unreadable = stored.filter(
            (entry) => !validateExercise(entry).ok && !ids.has(idOf(entry).id ?? ''),
          )
        }
      } catch {
        unreadable = []
      }
      window.localStorage.setItem(
        CUSTOM_EXERCISES_STORAGE_KEY,
        JSON.stringify([...exercises, ...unreadable]),
      )
    }
  } catch {
    // Ignore storage restrictions.
  }
}

export function upsertCustomExercise(input: CustomExerciseInput): ListeningExercise[] {
  const existing = loadCustomExercises()
  const id = input.id?.trim() || `custom-${crypto.randomUUID()}`
  const cleanSteps = input.steps.map((s) => s.trim()).filter(Boolean)
  const cleanPrompts = input.reflectionPrompts.map((p) => p.trim()).filter(Boolean)
  const previous = existing.find((entry) => entry.id === id)
  const language = input.language
  const written = (value: string, before?: BilingualString): BilingualString => {
    const next: BilingualString = { en: before?.en ?? '', es: before?.es ?? '' }
    next[language] = value
    return next
  }
  // Steps and prompts in the other language stay only while they still line up one to one.
  const writtenList = (values: string[], before?: BilingualString[]): BilingualString[] =>
    values.map((value, index) =>
      written(value, before && before.length === values.length ? before[index] : undefined),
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
    steps: writtenList(cleanSteps, previous?.steps),
    reflectionPrompts: writtenList(cleanPrompts, previous?.reflectionPrompts),
    author: input.author.trim() || 'Facilitator',
    workTitle: input.citation?.trim() || 'Local workshop / syllabus',
    year: new Date().getFullYear(),
    citation:
      input.citation?.trim() ||
      `${input.author.trim() || 'Facilitator'} (${new Date().getFullYear()}).`,
    relatedLexiconIds: [],
    tags: [...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))],
  }
  const index = existing.findIndex((entry) => entry.id === id)
  const next =
    index >= 0
      ? existing.map((entry, i) => (i === index ? exercise : entry))
      : [exercise, ...existing]
  saveCustomExercises(next)
  return next
}

export function deleteCustomExercise(id: string): ListeningExercise[] {
  const next = loadCustomExercises().filter((entry) => entry.id !== id)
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
  const existing = loadCustomExercises()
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
  const duration = Number(raw.durationMinutes)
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
  const author = text(raw.author)
  if (author === null || !author.trim()) return { ok: false, reason: 'missing author' }
  const workTitle = raw.workTitle === undefined ? '' : text(raw.workTitle)
  const citation = raw.citation === undefined ? '' : text(raw.citation)
  if (workTitle === null || citation === null) return { ok: false, reason: 'invalid citation' }
  const year = raw.year === undefined ? new Date().getFullYear() : Number(raw.year)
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
