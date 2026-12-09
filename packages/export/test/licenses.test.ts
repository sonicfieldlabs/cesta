import { describe, expect, it } from 'vitest'
import { cloneSeedItems, seedIds, seedProjects } from '@cesta/testing'
import type { Item } from '@cesta/domain'
import {
  createPublicItemProjection,
  createPublicProjectDataset,
  deserializeItemSidecar,
  projectItemsCsv,
  publicItemsCsv,
  serializeItemSidecar,
} from '../src/index.js'

// A record saved by an earlier version, with the display spelling instead of the identifier.
function legacyLicensed(license: string): Item {
  const item = cloneSeedItems().find((candidate) => candidate.id === seedIds.itemWater)!
  return {
    ...item,
    status: 'published',
    visibility: 'public',
    publishedAt: '2026-08-10T20:00:00.000Z',
    rights: { ...item.rights, license, publicationAllowed: true, consentStatus: 'granted' },
  }
}

describe('licence boundaries', () => {
  it('writes identifiers to sidecars and reads legacy spellings as identifiers', async () => {
    const sidecar = serializeItemSidecar(legacyLicensed('CC BY 4.0'))
    expect(sidecar.rights.license).toBe('CC-BY-4.0')
    const legacySidecar = { ...sidecar, rights: { ...sidecar.rights, license: 'CC BY-NC 4.0' } }
    expect((await deserializeItemSidecar(legacySidecar)).rights.license).toBe('CC-BY-NC-4.0')
  })

  it('keeps a custom licence as written', () => {
    const sidecar = serializeItemSidecar(legacyLicensed('Community protocol v2'))
    expect(sidecar.rights.license).toBe('Community protocol v2')
  })

  it('shows the label next to the identifier in the public dataset and CSV', () => {
    const item = legacyLicensed('CC BY 4.0')
    // A projection stored before identifiers: it still holds the display spelling.
    const stored = createPublicItemProjection(item)
    stored.rights = { ...stored.rights, license: 'CC BY 4.0' }
    delete stored.rights.licenseLabel
    const dataset = createPublicProjectDataset(
      { ...seedProjects[0]!, id: item.projectId },
      [stored],
      '2026-08-10T21:00:00.000Z',
    )
    expect(dataset.items[0]!.rights).toMatchObject({
      license: 'CC-BY-4.0',
      licenseLabel: { en: 'CC BY 4.0', es: 'CC BY 4.0' },
    })
    const csv = publicItemsCsv(dataset.items)
    expect(csv.split('\n')[0]).toContain('license,license_label,')
    expect(csv).toContain('CC-BY-4.0,CC BY 4.0,')
    expect(projectItemsCsv([item])).toContain('CC-BY-4.0')
  })
})
