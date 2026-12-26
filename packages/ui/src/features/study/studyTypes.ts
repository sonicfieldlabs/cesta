import type { CaptureAudience } from '../create/captureAudience.js'
import type { StableId } from '@cesta/domain'
import type { Locale } from '@cesta/domain'
import { otherLocale } from '@cesta/i18n'

export type ExerciseCategory =
  'soundscape' | 'deep_listening' | 'phenomenology' | 'field_practice' | 'critical_situated'

export type ExerciseSetting = 'anywhere' | 'outdoors' | 'indoors' | 'recorded_audio' | 'group'

/** A text in both languages. Custom exercises may hold an empty string for a language not written. */
export interface BilingualString {
  en: string
  es: string
}

/** The text in `locale`, or the other language's text when this one was not written. */
export function bilingualText(value: BilingualString, locale: Locale): string {
  return value[locale].trim() ? value[locale] : value[otherLocale(locale)]
}

export interface ListeningExercise {
  id: string
  origin: 'canonical' | 'custom'
  category: ExerciseCategory
  setting: ExerciseSetting
  durationMinutes: number
  title: BilingualString
  subtitle: BilingualString
  summary: BilingualString
  stepIds?: string[]
  promptIds?: string[]
  translationReview?: BilingualString[]
  steps: BilingualString[]
  reflectionPrompts: BilingualString[]
  author: string
  workTitle: string
  year: number
  citation: string
  relatedLexiconIds: string[]
  tags: string[]
}

export type LexiconDomain =
  'acoulogy' | 'ecology' | 'phenomenology' | 'situated' | 'centaur_machine'

export interface LexiconEntry {
  id: string
  term: BilingualString
  domain: LexiconDomain
  definition: BilingualString
  context: BilingualString
  references: string[]
  relatedExerciseIds: string[]
  relatedTermIds: string[]
}

export interface ExerciseResponsePayload extends CaptureAudience {
  exercise: ListeningExercise
  title: string
  projectId: StableId
  targetItemId?: StableId
  responseBody: string
  method: string
  conditions: string
  durationSec: number
}
