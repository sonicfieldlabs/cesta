import type {
  Activity,
  ActorKind,
  AudioAsset,
  Item,
  ListeningRecord,
  Locale,
  Project,
  StableId,
  UserProfile,
} from '@cesta/domain'
import { getLocalizedText, translate, type MessageKey } from '@cesta/i18n'

/** BCP-47 tags shared by every date and number rendering in the UI. */
export const LOCALE_TAGS = { en: 'en-GB', es: 'es-CO' } as const

export function localeTag(locale: Locale): string {
  return LOCALE_TAGS[locale]
}

export function formatDuration(milliseconds?: number): string {
  const seconds = Math.max(0, Math.round((milliseconds ?? 0) / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>()
const numberFormatters = new Map<string, Intl.NumberFormat>()

function getDateFormatter(locale: Locale, short: boolean): Intl.DateTimeFormat {
  const key = `${locale}:${short ? 's' : 'l'}`
  let formatter = dateFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(localeTag(locale), {
      day: 'numeric',
      month: short ? 'short' : 'long',
      year: 'numeric',
    })
    dateFormatters.set(key, formatter)
  }
  return formatter
}

function getNumberFormatter(locale: Locale, maxFractionDigits: number): Intl.NumberFormat {
  const key = `${locale}:${maxFractionDigits}`
  let formatter = numberFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(localeTag(locale), {
      maximumFractionDigits: maxFractionDigits,
    })
    numberFormatters.set(key, formatter)
  }
  return formatter
}

export function formatDate(value: string | undefined, locale: Locale, short = false): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return '—'
  return getDateFormatter(locale, short).format(date)
}

/**
 * Generates an RFC 4122 UUID string without requiring `crypto.randomUUID`
 * (which browsers omit in non-secure HTTP contexts such as LAN workshops).
 */
export function createRandomUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * The viewer's LOCAL calendar day (YYYY-MM-DD) for a timestamp. Date-range
 * filters must compare this key rather than the UTC day, so evening captures
 * stay inside the same day shown by local date pickers and tables.
 */
export function localDateKey(value: string | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return ''
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function formatBytes(value: number, locale: Locale): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  return `${getNumberFormatter(locale, index === 0 ? 0 : 1).format(value / 1024 ** index)} ${units[index]}`
}

export function formatSampleRate(valueHz: number): string {
  return `${Math.round(valueHz / 100) / 10} kHz`
}

/** Listening records not superseded by a later revision (heads of each revision chain). */
export function currentListeningRecords(item: Item, includeHistory = false): ListeningRecord[] {
  if (includeHistory) return item.listeningRecords
  const revisedIds = new Set(
    item.listeningRecords.flatMap((record) =>
      record.revisesRecordId ? [record.revisesRecordId] : [],
    ),
  )
  return item.listeningRecords.filter((record) => !revisedIds.has(record.id))
}

export function primaryAudioAsset(item: Item): AudioAsset | undefined {
  return item.audioAssets.find((asset) => asset.role === 'original') ?? item.audioAssets[0]
}

/** Total size of preserved originals, deduplicated by content hash. */
export function preservedOriginalBytes(items: readonly Item[]): number {
  const originals = new Map<string, number>()
  for (const item of items) {
    for (const asset of item.audioAssets) {
      if (asset.role === 'original' && !originals.has(asset.sha256)) {
        originals.set(asset.sha256, asset.fileSizeBytes)
      }
    }
  }
  return [...originals.values()].reduce((total, bytes) => total + bytes, 0)
}

export function projectName(projects: Project[], id: StableId, locale: Locale): string {
  const project = projects.find((candidate) => candidate.id === id)
  return project ? getLocalizedText(project.title, locale) : '—'
}

export function activityName(
  activities: Activity[],
  id: StableId | undefined,
  locale: Locale,
): string {
  if (!id) return '—'
  const activity = activities.find((candidate) => candidate.id === id)
  return activity ? getLocalizedText(activity.title, locale) : '—'
}

export function userName(users: UserProfile[], id: StableId): string {
  return (
    users.find((candidate) => candidate.actorId === id)?.displayName ??
    users.find((candidate) => candidate.id === id)?.displayName ??
    id
  )
}

export function primaryPlace(item: Item, role?: 'capture' | 'listening'): string {
  return (
    item.locations.find((location) => (role ? location.role === role : true))?.label ??
    (!role ? item.locations[0]?.label : undefined) ??
    '—'
  )
}

/**
 * When the Item's event happened: the capture time someone entered, else the time embedded in
 * the recording, else the first listening, else when the Item was created.
 */
export function itemEventDate(item: Item): string {
  const captured = item.captureEvents.find((event) => event.startedAt?.utc)?.startedAt?.utc
  const recorded = item.audioAssets.find((asset) => asset.embeddedCreatedAt?.utc)?.embeddedCreatedAt
    ?.utc
  const listened = currentListeningRecords(item).find((record) => record.listenedAt?.utc)
    ?.listenedAt?.utc
  return captured ?? recorded ?? listened ?? item.createdAt
}

/** Newest event first; Items whose dates cannot be read sort last, then by id for stability. */
export function compareByEventDateDesc(left: Item, right: Item): number {
  const a = Date.parse(itemEventDate(left))
  const b = Date.parse(itemEventDate(right))
  if (Number.isNaN(a) !== Number.isNaN(b)) return Number.isNaN(a) ? 1 : -1
  if (!Number.isNaN(a) && a !== b) return b - a
  return left.id.localeCompare(right.id)
}

/** `datetime-local` value for a Date, in the viewer's own timezone. */
export function toLocalDateTimeValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`
}

/** Lowercase ASCII kebab-case slug for filenames, anchors, and custom field keys. */
export function slugify(value: string): string {
  return value
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

const ACTOR_KIND_KEYS: Record<ActorKind, MessageKey> = {
  human: 'actorKindHuman',
  collective: 'actorKindCollective',
  agent: 'actorKindAgent',
  hybrid: 'actorKindHybrid',
}

export function actorKindLabel(kind: ActorKind, locale: Locale): string {
  return translate(locale, ACTOR_KIND_KEYS[kind])
}
