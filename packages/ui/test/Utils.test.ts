import { describe, expect, it } from 'vitest'
import type { Item } from '@cesta/domain'
import {
  currentListeningRecords,
  formatBytes,
  localDateKey,
  preservedOriginalBytes,
} from '../src/utils.js'

describe('shared archive helpers', () => {
  it('keys dates by the local calendar day, not the UTC day', () => {
    // A local-time ISO string must stay on its own calendar day in every
    // timezone; the old UTC key shifted evening captures across midnight.
    expect(localDateKey('2026-08-15T20:00:00')).toBe('2026-08-15')
    expect(localDateKey('2026-08-15T00:30:00')).toBe('2026-08-15')
    expect(localDateKey(undefined)).toBe('')
    expect(localDateKey('not a date')).toBe('')
  })

  it('formats byte counts with binary units', () => {
    expect(formatBytes(0, 'en')).toBe('0 B')
    expect(formatBytes(512, 'en')).toBe('512 B')
    expect(formatBytes(1024, 'en')).toBe('1 KB')
    expect(formatBytes(1536, 'en')).toBe('1.5 KB')
    expect(formatBytes(5 * 1024 ** 2, 'en')).toBe('5 MB')
  })

  it('returns only the head of each listening-record revision chain', () => {
    const item = {
      listeningRecords: [
        { id: 'urn:uuid:a', revisesRecordId: undefined },
        { id: 'urn:uuid:b', revisesRecordId: 'urn:uuid:a' },
        { id: 'urn:uuid:c', revisesRecordId: undefined },
      ],
    } as unknown as Item
    expect(currentListeningRecords(item).map((record) => record.id)).toEqual([
      'urn:uuid:b',
      'urn:uuid:c',
    ])
  })

  it('deduplicates preserved originals by content hash', () => {
    const items = [
      {
        audioAssets: [
          { role: 'original', sha256: 'aa', fileSizeBytes: 100 },
          { role: 'web_preview', sha256: 'bb', fileSizeBytes: 10 },
        ],
      },
      { audioAssets: [{ role: 'original', sha256: 'aa', fileSizeBytes: 100 }] },
      { audioAssets: [{ role: 'original', sha256: 'cc', fileSizeBytes: 25 }] },
    ] as unknown as Item[]
    expect(preservedOriginalBytes(items)).toBe(125)
  })
})
