import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cloneSeedItems,
  seedProjects,
  seedProjectTemplates,
  seedActivities,
  seedUsers,
} from '@cesta/testing'
import {
  BrowserLocalArchiveStateRepository,
  IndexedDbItemRepository,
  type LocalArchiveState,
} from '../src/index.js'

const state = (): LocalArchiveState => ({
  projects: structuredClone(seedProjects),
  projectTemplates: structuredClone(seedProjectTemplates),
  activities: structuredClone(seedActivities),
  attribution: structuredClone(seedUsers[0]!),
  workstation: '{}',
})
afterEach(() => vi.unstubAllGlobals())

describe('atomic browser Project restoration', () => {
  it('commits archive and Items together and preserves both on stale writes', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const name = `atomic-${crypto.randomUUID()}`
    const archive = new BrowserLocalArchiveStateRepository(name)
    const items = new IndexedDbItemRepository(name, `${name}-legacy`, [])
    const original = state()
    const saved = await archive.commitBundle(cloneSeedItems(), original, 0, name)
    expect(saved.revision).toBe(1)
    expect(await items.list()).toHaveLength(cloneSeedItems().length)
    const incoming = cloneSeedItems()[0]!
    incoming.title = 'Rejected stale restore'
    await expect(
      archive.commitBundle([incoming], { ...original, workstation: 'changed' }, 0, name),
    ).rejects.toThrow(/revision/i)
    expect(await archive.load(name)).toEqual(saved)
    expect((await items.get(incoming.id))?.title).not.toBe(incoming.title)
  })

  it('rejects scope changes and divergent Item imports without saving metadata', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const name = `scope-${crypto.randomUUID()}`
    const archive = new BrowserLocalArchiveStateRepository(name)
    const original = state()
    await expect(
      archive.commitBundle(cloneSeedItems(), original, 0, 'another-library'),
    ).rejects.toThrow(/archive changed/)
    expect(await archive.load(name)).toBeNull()
    const saved = await archive.commitBundle(cloneSeedItems(), original, 0, name)
    const changed = cloneSeedItems()[0]!
    changed.title = 'Conflicting import'
    await expect(
      archive.commitBundle([changed], { ...original, workstation: 'changed' }, 1, name),
    ).rejects.toThrow(/conflicts/)
    expect(await archive.load(name)).toEqual(saved)
  })
})
