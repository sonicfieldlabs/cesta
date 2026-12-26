import { otherLocale } from '@cesta/i18n'
import {
  createStableId,
  situatedNow,
  type Item,
  type ListeningRecord,
  type Locale,
  type StableId,
} from '@cesta/domain'
import { reviewedVisibility } from '../create/captureAudience.js'
import { bilingualText } from './studyTypes.js'
import type { ExerciseResponsePayload } from './studyTypes.js'

export interface BuildExerciseRecordOptions {
  item: Item
  payload: ExerciseResponsePayload
  authorIdentityId: StableId
  locale: Locale
  now?: Date
}

export function buildExerciseListeningRecord({
  item,
  payload,
  authorIdentityId,
  locale,
  now = new Date(),
}: BuildExerciseRecordOptions): ListeningRecord {
  const timestamp = now.toISOString()
  const { exercise } = payload

  return {
    id: createStableId(now.getTime()),
    itemId: item.id,
    target: { type: 'item' },
    authorIdentityId,
    actorKind: 'human',
    authorship: 'human',
    title: bilingualText(exercise.title, locale),
    body: payload.responseBody,
    language: locale,
    listenedAt: situatedNow(now),
    method: payload.method,
    ...(payload.conditions ? { context: payload.conditions } : {}),
    visibility: reviewedVisibility(item.visibility, payload.recordVisibility),
    epistemicSummary: ['heard', 'response'],
    statements: [],
    annotations: [],
    customFields: {
      'cesta:exercise': {
        id: exercise.id,
        origin: exercise.origin,
        titleLanguage: exercise.title[locale].trim() ? locale : otherLocale(locale),
        title: bilingualText(exercise.title, locale),
        author: exercise.author,
        workTitle: exercise.workTitle,
        year: exercise.year,
        citation: exercise.citation,
        category: exercise.category,
        durationSec: payload.durationSec,
        // A custom exercise exists only on the device that made it; the record carries its full
        // text so exports and other devices can read what was practised.
        ...(exercise.origin === 'custom'
          ? {
              definition: {
                setting: exercise.setting,
                durationMinutes: exercise.durationMinutes,
                title: exercise.title,
                subtitle: exercise.subtitle,
                summary: exercise.summary,
                steps: exercise.steps,
                reflectionPrompts: exercise.reflectionPrompts,
                tags: exercise.tags,
              },
            }
          : {}),
      },
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    revision: 1,
  }
}
