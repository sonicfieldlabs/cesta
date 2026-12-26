import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createStableId, type Item } from '@cesta/domain'
import { serializeItemSidecar } from '@cesta/export'
import { cloneSeedItems, seedActivities, seedProjects, seedUsers } from '@cesta/testing'
import {
  browserMediaUri,
  BrowserLocalArchiveStateRepository,
  IndexedDbItemRepository,
  closePooledDatabase,
  persistBrowserAudio,
  readBrowserMediaBlob,
} from '../src/index.js'

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal('navigator', {})
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await closePooledDatabase()
})

const candidate = () =>
  cloneSeedItems().find((item) => item.audioAssets.length && item.listeningRecords.length)!
async function setup(seeds: Item[] = [], notes: unknown[] = []) {
  const name = 'sidecar-' + crypto.randomUUID()
  const first = new IndexedDbItemRepository(name, name, seeds)
  const second = new IndexedDbItemRepository(name, name, seeds)
  const state = new BrowserLocalArchiveStateRepository(name)
  await first.list()
  await state.save(
    {
      attribution: seedUsers[0]!,
      activities: seedActivities,
      projects: seedProjects,
      projectTemplates: [],
      workstation: JSON.stringify({ format: 'cesta-workstation-state@0.3', notes, scores: [] }),
    },
    0,
  )
  return { first, second, state }
}

it('rejects a sidecar whose owner ID is a Note and never sweeps sibling Note attachments in an older profile', async () => {
  const item = candidate()
  const id = createStableId()
  const notes = [{ id: item.id, attachments: [{ id, itemId: item.id }] }]
  const { first } = await setup([], notes)
  await persistBrowserAudio(item.id, id, new Blob(['private Note bytes']))
  await expect(first.importSidecar(serializeItemSidecar(item), 1)).rejects.toThrow(/already in use/)
  expect(await first.list()).toEqual([])
  const legacy = await setup([item], notes)
  await legacy.first.remove(item.id, item.revision)
  expect(await (await readBrowserMediaBlob(id))!.text()).toBe('private Note bytes')
})

it('rejects overlapping media and Listening IDs even when both tabs preflight an empty archive without Web Locks', async () => {
  const { first, second, state } = await setup()
  const item = candidate()
  const duplicate = JSON.parse(JSON.stringify(item).replaceAll(item.id, createStableId())) as Item
  const results = await Promise.allSettled([
    first.importSidecar(serializeItemSidecar(item), 1),
    second.importSidecar(serializeItemSidecar(duplicate), 1),
  ])
  expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(await first.list()).toHaveLength(1)
  const loser = results[0]!.status === 'rejected' ? item : duplicate
  const uniqueAudio = JSON.parse(
    JSON.stringify(loser).replaceAll(item.audioAssets[0]!.id, createStableId()),
  ) as Item
  await expect(first.importSidecar(serializeItemSidecar(uniqueAudio), 1)).rejects.toThrow(
    /already in use/,
  )
  const saved = await state.load()
  await expect(state.commitBundle([loser], saved!.value, 1)).rejects.toThrow(/already in use/)
  expect(await state.load()).toEqual(saved)
  expect(await second.list()).toHaveLength(1)
})

it('cannot resurrect a deleted Item after checking its browser bytes before the transaction', async () => {
  const item = candidate()
  const file = item.audioAssets[0]!
  file.storageUri = browserMediaUri(file.id)
  const { first, second } = await setup([item])
  await persistBrowserAudio(item.id, file.id, new Blob(['fixture']))
  const value = serializeItemSidecar(item)
  expect(await first.importSidecar(value, 1)).toEqual(item)
  expect(await readBrowserMediaBlob(file.id)).not.toBeNull()
  await second.remove(item.id, item.revision)
  await expect(first.importSidecar(value, 1)).rejects.toThrow(/complete Project ZIP/)
  expect(await first.list()).toEqual([])
  expect(await readBrowserMediaBlob(file.id)).toBeNull()
})
