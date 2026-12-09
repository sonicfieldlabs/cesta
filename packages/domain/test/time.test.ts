import { describe, expect, it } from 'vitest'
import {
  localDateTimeString,
  situatedFromLocal,
  situatedLocalInputValue,
  situatedNow,
  zonedLocalToUtc,
} from '../src/index.js'

describe('situated time helpers', () => {
  const instant = new Date('2026-12-07T23:30:15.000Z')

  it('renders the wall clock of the requested zone, never the UTC digits', () => {
    expect(localDateTimeString(instant, 'America/Bogota')).toBe('2026-12-07T18:30:15')
    expect(localDateTimeString(instant, 'Europe/Madrid')).toBe('2026-12-08T00:30:15')
    expect(localDateTimeString(instant, 'UTC')).toBe('2026-12-07T23:30:15')
  })

  it('builds a situated timestamp with matching local, zone and utc', () => {
    const situated = situatedNow(instant, { timeZone: 'America/Bogota' })
    expect(situated).toEqual({
      local: '2026-12-07T18:30:15',
      timeZone: 'America/Bogota',
      utc: '2026-12-07T23:30:15.000Z',
      source: 'user',
      confirmed: true,
    })
  })

  it('shows a stored utc-only time in its own zone for datetime-local inputs', () => {
    expect(
      situatedLocalInputValue({
        utc: '2026-12-07T23:30:15.000Z',
        timeZone: 'America/Bogota',
        source: 'ingest',
        confirmed: false,
      }),
    ).toBe('2026-12-07T18:30')
    expect(
      situatedLocalInputValue({ local: '2026-12-07T18:30:15', source: 'user', confirmed: true }),
    ).toBe('2026-12-07T18:30')
    expect(situatedLocalInputValue(undefined)).toBe('')
  })

  it('falls back to the runtime clock for an unknown zone instead of throwing', () => {
    expect(localDateTimeString(instant, 'Not/AZone')).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/,
    )
  })
})

describe('wall-clock times in a zone', () => {
  it('reads a local time in the zone it belongs to, not the computer running the code', () => {
    expect(zonedLocalToUtc('2026-03-14T06:30', 'America/Bogota')).toBe('2026-03-14T11:30:00.000Z')
    expect(zonedLocalToUtc('2026-07-01T09:00', 'Europe/Madrid')).toBe('2026-07-01T07:00:00.000Z')
    expect(zonedLocalToUtc('2026-01-15T09:00:30', 'Europe/Madrid')).toBe('2026-01-15T08:00:30.000Z')
    expect(zonedLocalToUtc('2026-07-01T09:00', 'Asia/Kolkata')).toBe('2026-07-01T03:30:00.000Z')
  })

  it('resolves daylight-saving gaps and repeats deterministically', () => {
    // 02:30 does not exist in Madrid on 29 March 2026; it resolves after the gap.
    expect(zonedLocalToUtc('2026-03-29T02:30', 'Europe/Madrid')).toBe('2026-03-29T01:30:00.000Z')
    // 02:30 happens twice on 25 October 2026; the first occurrence is used.
    expect(zonedLocalToUtc('2026-10-25T02:30', 'Europe/Madrid')).toBe('2026-10-25T00:30:00.000Z')
  })

  it('rejects unreadable values', () => {
    expect(zonedLocalToUtc('yesterday', 'UTC')).toBeUndefined()
    expect(zonedLocalToUtc('2026-12-08', 'UTC')).toBeUndefined()
  })

  it('keeps the original zone when a capture time is edited', () => {
    const edited = situatedFromLocal('2026-03-14T07:45', 'America/Bogota')!
    expect(edited).toMatchObject({
      local: '2026-03-14T07:45',
      timeZone: 'America/Bogota',
      utc: '2026-03-14T12:45:00.000Z',
      source: 'user',
      confirmed: true,
    })
    expect(situatedLocalInputValue(edited)).toBe('2026-03-14T07:45')
  })
})
