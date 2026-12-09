import type { SituatedDateTime } from './types.js'

export function resolveTimeZone(timeZone?: string): string {
  if (timeZone) return timeZone
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/**
 * Formats an instant as a wall-clock string (`YYYY-MM-DDTHH:mm:ss`) in the given
 * IANA zone, defaulting to the user's zone. Use this for every "local time"
 * field: `Date#toISOString()` is UTC and must never be stored as local time.
 */
export function localDateTimeString(date: Date, timeZone?: string): string {
  const zone = resolveTimeZone(timeZone)
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(date)
  } catch {
    // An unknown zone identifier: fall back to the runtime's local wall clock.
    const pad = (value: number) => String(value).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
      date.getHours(),
    )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '00'
  // Some engines report midnight as "24" even with hourCycle h23.
  const hour = read('hour') === '24' ? '00' : read('hour')
  return `${read('year')}-${read('month')}-${read('day')}T${hour}:${read('minute')}:${read('second')}`
}

/**
 * A fully situated timestamp for an instant the user is present at: local
 * wall-clock time in their zone, the zone, and the UTC instant.
 */
export function situatedNow(
  date: Date,
  options: { timeZone?: string; source?: SituatedDateTime['source'] } = {},
): SituatedDateTime {
  const timeZone = resolveTimeZone(options.timeZone)
  return {
    local: localDateTimeString(date, timeZone),
    timeZone,
    utc: date.toISOString(),
    source: options.source ?? 'user',
    confirmed: true,
  }
}

/**
 * The wall-clock value to show for a stored situated time: its own `local`
 * when present, otherwise the UTC instant rendered in its own zone (or the
 * user's). Returns `YYYY-MM-DDTHH:mm` for `datetime-local` inputs.
 */
export function situatedLocalInputValue(value: SituatedDateTime | undefined): string {
  if (!value) return ''
  if (value.local) return value.local.slice(0, 16)
  if (!value.utc) return ''
  const parsed = new Date(value.utc)
  if (!Number.isFinite(parsed.getTime())) return ''
  return localDateTimeString(parsed, value.timeZone).slice(0, 16)
}

/**
 * The UTC instant of a wall-clock time (`YYYY-MM-DDTHH:mm` or with seconds) in an IANA zone.
 * Returns undefined for an unreadable value. A time skipped by a daylight-saving change resolves
 * to the instant after the gap; a repeated hour resolves to its first occurrence.
 */
export function zonedLocalToUtc(local: string, timeZone?: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(local.trim())
  if (!match) return undefined
  const [year, month, day, hour, minute, second] = match.slice(1).map((part) => Number(part ?? 0))
  const wall = Date.UTC(year!, month! - 1, day!, hour!, minute!, second ?? 0)
  if (!Number.isFinite(wall)) return undefined
  const zone = resolveTimeZone(timeZone)
  const offsetAt = (instant: number) => {
    const shown = localDateTimeString(new Date(instant), zone)
    const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(shown)
    if (!parts) return 0
    const [y, mo, d, h, mi, s] = parts.slice(1).map(Number)
    return Date.UTC(y!, mo! - 1, d!, h!, mi!, s!) - instant
  }
  // The zone's offsets a day either side cover both sides of any daylight-saving change.
  const oneDay = 86_400_000
  const guesses = [...new Set([wall - oneDay, wall, wall + oneDay].map(offsetAt))].map(
    (offset) => wall - offset,
  )
  const valid = guesses.filter((instant) => offsetAt(instant) === wall - instant)
  const instant = valid.length ? Math.min(...valid) : Math.max(...guesses)
  return new Date(instant).toISOString()
}

/** A user-entered wall-clock time in a zone, situated with its UTC instant. */
export function situatedFromLocal(
  local: string,
  timeZone?: string,
  source: SituatedDateTime['source'] = 'user',
): SituatedDateTime | undefined {
  const zone = resolveTimeZone(timeZone)
  const utc = zonedLocalToUtc(local, zone)
  if (!utc) return undefined
  return { local: local.trim(), timeZone: zone, utc, source, confirmed: true }
}
