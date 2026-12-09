import { describe, expect, it } from 'vitest'
import { cloneSeedItems, seedIds } from '@cesta/testing'
import { projectItemsCsv, publicItemsCsv, createPublicItemProjection } from '../src/index.js'
import type { Item } from '@cesta/domain'

function publishedSeed(): Item {
  const item = cloneSeedItems().find((candidate) => candidate.id === seedIds.itemWater)!
  return {
    ...item,
    status: 'published',
    visibility: 'public',
    publishedAt: '2026-08-10T20:00:00.000Z',
    rights: { ...item.rights, publicationAllowed: true, consentStatus: 'granted' },
  }
}

describe('CSV exports', () => {
  it('neutralizes spreadsheet formula injection in project CSV cells', () => {
    const item = cloneSeedItems()[0]!
    item.title = '=HYPERLINK("https://example.test","open")'
    item.tags = ['@cmd', 'normal']
    const csv = projectItemsCsv([item])

    expect(csv).not.toContain('\n=HYPERLINK')
    expect(csv).toContain(`"'=HYPERLINK(""https://example.test"",""open"")"`)
    expect(csv).toContain("'@cmd|normal")
  })

  it('keeps numeric-looking values unescaped while quoting stays intact', () => {
    const item = cloneSeedItems()[0]!
    item.title = '-42.5'
    item.summary = 'a summary, with a comma'
    const csv = projectItemsCsv([item])

    expect(csv).toContain('-42.5')
    expect(csv).not.toContain("'-42.5")
    expect(csv).toContain('"a summary, with a comma"')
  })

  it('applies the same guard to the public dataset CSV', () => {
    const item = publishedSeed()
    item.title = '=1+1'
    const csv = publicItemsCsv([createPublicItemProjection(item)])
    expect(csv).toContain("'=1+1")
  })
})
