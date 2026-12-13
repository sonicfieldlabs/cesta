import { describe, expect, it, vi } from 'vitest'
import { createStableId, type Item } from '@cesta/domain'
import {
  createRandomUuid,
  currentListeningRecords,
  formatBytes,
  formatDate,
  localDateKey,
  preservedOriginalBytes,
} from '../src/utils.js'
import { collectExistingIds } from '../src/cestaAppHelpers.js'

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

  it('returns an em-dash from formatDate when given an invalid date string', () => {
    expect(formatDate(undefined, 'en')).toBe('—')
    expect(formatDate('not-a-date', 'en')).toBe('—')
    expect(formatDate('2026-08-15T12:00:00Z', 'en', true)).toContain('2026')
  })

  it('generates RFC 4122 UUIDs via getRandomValues when crypto.randomUUID is unavailable', () => {
    const originalCrypto = globalThis.crypto
    vi.stubGlobal('crypto', {
      getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto),
    })
    try {
      const uuid = createRandomUuid()
      expect(uuid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('includes item attachment IDs in collectExistingIds for bundle collision checks', () => {
    const attachmentId = createStableId(1_723_000_000_601)
    const item = {
      id: createStableId(1_723_000_000_600),
      locations: [],
      audioAssets: [],
      attachments: [{ id: attachmentId }],
      editRecipes: [],
      captureEvents: [],
      listeningRecords: [],
    } as unknown as Item
    const ids = collectExistingIds([], [], [], [item])
    expect(ids.has(attachmentId)).toBe(true)
  })
})
