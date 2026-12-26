import {
  RevisionConflictError,
  type AcousticEnvironment,
  type AudioAsset,
  type ListeningRecord,
  type Locale,
  type Location,
  type RecordingCategory,
  type StableId,
  type UserProfile,
} from '@cesta/domain'
import { ScoreReferenceError } from '@cesta/client'
import { translate, type MessageKey } from '@cesta/i18n'

export const RECORDING_CATEGORIES: readonly RecordingCategory[] = [
  'soundscape',
  'bioacoustics',
  'testimony',
  'interview',
  'traditional_music',
  'craft_work',
  'public_space',
  'water_weather',
  'experiment',
  'other',
]

export const ACOUSTIC_ENVIRONMENTS: readonly AcousticEnvironment[] = [
  'natural',
  'rural',
  'urban',
  'indoor',
  'mixed',
]

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function recordActorId(record: ListeningRecord, currentUser: UserProfile): StableId {
  // Older local fixtures used the user ID as the listening identity. Preserve
  // their editability while all new records use the distinct actor ID.
  return record.authorIdentityId === currentUser.id ? currentUser.id : currentUser.actorId
}

export function formatMilliseconds(value: number): string {
  const minutes = Math.floor(value / 60_000)
  const seconds = ((value % 60_000) / 1000).toFixed(3).padStart(6, '0')
  return `${minutes}:${seconds}`
}

export function locationRoleText(role: Location['role'], locale: Locale): string {
  const labels: Record<Location['role'], MessageKey> = {
    capture: 'locationRoleCapture',
    listening: 'locationRoleListening',
    activity_route: 'locationRoleActivityRoute',
    representative: 'locationRoleRepresentative',
    publication: 'locationRolePublication',
    source_described: 'locationRoleSourceDescribed',
    other: 'locationRoleOther',
  }
  return translate(locale, labels[role])
}

export function locationSourceText(source: Location['source'], locale: Locale): string {
  const labels: Record<Location['source'], MessageKey> = {
    manual: 'locationSourceManual',
    device: 'locationSourceDevice',
    embedded: 'locationSourceEmbedded',
    import: 'locationSourceImport',
    inherited: 'locationSourceInherited',
  }
  return translate(locale, labels[source])
}

export function locationPrivacyText(privacy: Location['privacy'], locale: Locale): string {
  const labels: Record<Location['privacy'], MessageKey> = {
    exact: 'locationPrivacyExact',
    blurred: 'locationPrivacyBlurred',
    area_only: 'locationPrivacyAreaOnly',
    hidden: 'locationPrivacyHidden',
  }
  return translate(locale, labels[privacy])
}

export function recordingCategoryText(category: RecordingCategory, locale: Locale): string {
  const labels: Record<RecordingCategory, MessageKey> = {
    soundscape: 'recordingCategorySoundscape',
    bioacoustics: 'recordingCategoryBioacoustics',
    testimony: 'recordingCategoryTestimony',
    interview: 'recordingCategoryInterview',
    traditional_music: 'recordingCategoryTraditionalMusic',
    craft_work: 'recordingCategoryCraftWork',
    public_space: 'recordingCategoryPublicSpace',
    water_weather: 'recordingCategoryWaterWeather',
    experiment: 'recordingCategoryExperiment',
    other: 'recordingCategoryOther',
  }
  return translate(locale, labels[category])
}

export function acousticEnvironmentText(env: AcousticEnvironment, locale: Locale): string {
  const labels: Record<AcousticEnvironment, MessageKey> = {
    natural: 'acousticEnvironmentNatural',
    rural: 'acousticEnvironmentRural',
    urban: 'acousticEnvironmentUrban',
    indoor: 'acousticEnvironmentIndoor',
    mixed: 'acousticEnvironmentMixed',
  }
  return translate(locale, labels[env])
}

export function assetRoleText(role: AudioAsset['role'], locale: Locale): string {
  const labels: Record<AudioAsset['role'], MessageKey> = {
    original: 'assetRoleOriginal',
    preservation_master: 'assetRolePreservationMaster',
    alternate: 'assetRoleAlternate',
    attachment: 'assetRoleAttachment',
    edited_derivative: 'assetRoleEditedDerivative',
    web_preview: 'assetRoleWebPreview',
    channel_preview: 'assetRoleChannelPreview',
    excerpt: 'assetRoleExcerpt',
    external_reference: 'assetRoleExternalReference',
  }
  return translate(locale, labels[role])
}

/** The Item was saved somewhere else after this editor loaded it. */
export class ItemChangedElsewhereError extends Error {
  override readonly name = 'ItemChangedElsewhereError'
  constructor() {
    super('This Item was saved elsewhere after it was opened.')
  }
}

/** One message per cause: a conflict with a save made elsewhere reads the same however found. */
export function editorErrorMessage(
  caught: unknown,
  locale: Locale,
  fallback: MessageKey = 'unableToSaveItem',
): string {
  if (caught instanceof ScoreReferenceError) {
    return translate(locale, 'scoreSourcesConflict') + ' ' + caught.scores.join(' · ')
  }
  if (caught instanceof ItemChangedElsewhereError || caught instanceof RevisionConflictError) {
    return translate(locale, 'itemChangedElsewhere')
  }
  return caught instanceof Error ? caught.message : translate(locale, fallback)
}
