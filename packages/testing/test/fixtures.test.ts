import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { collectItemIssues, deriveItemKind } from '@cesta/domain'
import { seedItems } from '../src/index.js'

describe('Antioquia seed archive', () => {
  it('contains valid listening-only, recording-only, and mixed Items', () => {
    const kinds = new Set(seedItems.map((item) => deriveItemKind(item)))
    expect(kinds).toEqual(new Set(['listening', 'recording', 'mixed']))
    expect(seedItems.flatMap(collectItemIssues)).toEqual([])
  })

  it('keeps capture and listening locations as separate assertions', () => {
    const water = seedItems.find((item) => item.title === 'Water channel beside the market')!
    expect(water.locations.map((location) => location.role)).toEqual(['capture', 'listening'])
    expect(water.locations[0]?.id).not.toBe(water.locations[1]?.id)
    expect(water.captureEvents[0]?.locationId).toBe(water.locations[0]?.id)
    expect(water.listeningRecords[0]?.locationId).toBe(water.locations[1]?.id)
  })

  it('keeps the synthetic public-domain media aligned with its checksum manifest', () => {
    const directory = new URL('../../../fixtures/public/demo/', import.meta.url)
    const manifest = readFileSync(new URL('manifest-sha256.txt', directory), 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(/\s+/, 2))

    for (const [expected, filename] of manifest) {
      expect(filename).toBeTruthy()
      const actual = createHash('sha256')
        .update(readFileSync(new URL(filename!, directory)))
        .digest('hex')
      expect(actual).toBe(expected)
    }
  })
})
