import { describe, expect, it } from 'vitest'
import type { Item } from '@cesta/domain'
import { seedItems, seedProjects } from '@cesta/testing'
import {
  createItemProjection,
  HostedWorkflow,
  MemoryObjectStore,
  type HostedStore,
  type ItemProjection,
} from '../src/index.js'

function publicItem(source: Item, title: string): ItemProjection {
  return createItemProjection({
    ...source,
    title,
    status: 'published',
    visibility: 'public',
    publishedAt: source.updatedAt,
    rights: { ...source.rights, publicationAllowed: true },
  })
}

describe('public dataset archive cache', () => {
  it('reuses the archive while the dataset is unchanged and rebuilds when an Item leaves', async () => {
    const project = { ...seedProjects[0]! }
    let items = [publicItem(seedItems[0]!, 'First'), publicItem(seedItems[0]!, 'Second')]
    items[1] = { ...items[1]!, id: seedItems[1]!.id }
    let reads = 0
    const store = {
      getPublicProject: async () => project,
      listPublicItems: async () => {
        reads += 1
        return items
      },
    } as unknown as HostedStore
    const workflow = new HostedWorkflow(store, new MemoryObjectStore())

    const first = await workflow.exportStaticPublicDataset(project.id)
    const again = await workflow.exportStaticPublicDataset(project.id)
    expect(again).toBe(first)
    expect(reads).toBe(2)

    // Unpublishing does not raise the newest remaining updatedAt; the content digest still changes.
    items = [items[0]!]
    const rebuilt = await workflow.exportStaticPublicDataset(project.id)
    expect(rebuilt).not.toBe(first)
    expect(rebuilt.sha256).not.toBe(first.sha256)
    expect(rebuilt.dataset.items.map((item) => item.title)).toEqual(['First'])
  })
})

describe('public routes read stored projections through the licence identifiers', () => {
  it('serves a projection stored with a display spelling as the identifier and its label', async () => {
    const project = { ...seedProjects[0]! }
    const stored = publicItem(seedItems[0]!, 'Stored before identifiers')
    const legacy: ItemProjection = {
      ...stored,
      rights: { ...stored.rights, license: 'All rights reserved' },
    }
    const store = {
      getPublicProject: async () => project,
      getPublicItem: async () => structuredClone(legacy),
      listPublicItems: async () => [structuredClone(legacy)],
    } as unknown as HostedStore
    const workflow = new HostedWorkflow(store, new MemoryObjectStore())

    const item = await workflow.getPublicItem(legacy.id)
    expect(item.rights.license).toBe('all-rights-reserved')
    expect(item.rights.licenseLabel).toEqual({
      en: 'All rights reserved',
      es: 'Todos los derechos reservados',
    })
    const page = await workflow.getPublicProject(project.id)
    expect(page.items[0]?.rights.license).toBe('all-rights-reserved')
    // Nothing was written back: the stored record keeps its spelling until its next save.
    expect(legacy.rights.license).toBe('All rights reserved')
  })
})
