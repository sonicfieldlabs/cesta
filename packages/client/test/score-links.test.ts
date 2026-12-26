import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createStableId, updateItem } from '@cesta/domain'
import { cloneSeedItems, seedActivities, seedProjects, seedUsers } from '@cesta/testing'
import {
  BrowserLocalArchiveStateRepository,
  IndexedDbItemRepository,
  ScoreReferenceError,
  persistBrowserAudio,
  readBrowserMediaBlob,
  closePooledDatabase,
} from '../src/index.js'

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', undefined)
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await closePooledDatabase()
})

async function setup() {
  const name = 'source-' + crypto.randomUUID()
  const seeds = cloneSeedItems()
  const first = new IndexedDbItemRepository(name, name, seeds)
  const second = new IndexedDbItemRepository(name, name, seeds)
  const state = new BrowserLocalArchiveStateRepository(name)
  const items = await first.list()
  const item = items.find((entry) => entry.audioAssets.length && entry.listeningRecords.length)!
  const record = item.listeningRecords[0]!
  const asset = item.audioAssets[0]!
  const document = (linked: boolean) => ({
    attribution: seedUsers[0]!,
    activities: seedActivities,
    projects: seedProjects,
    projectTemplates: [],
    workstation: JSON.stringify({
      format: 'cesta-workstation-state@0.3',
      notes: [],
      scoreRuntime: [],
      scores: linked
        ? ['First score', 'Second score'].map((title) => ({
            title,
            tracks: [
              {
                cues: [
                  { kind: 'listening', listeningRecordId: record.id },
                  { kind: 'sound', audioAssetId: asset.id },
                ],
              },
            ],
          }))
        : [],
    }),
  })
  await state.save(document(false), 0)
  return { first, second, state, document, items, item, asset, record }
}

it('rejects a stale confirmation at commit and preserves the newer Item and playable bytes', async () => {
  const { first, second, item, asset } = await setup()
  await persistBrowserAudio(item.id, asset.id, new Blob(['fixture']))
  const saved = await second.save(
    updateItem(item, { title: 'Updated elsewhere' }, item.revision, new Date(), createStableId()),
    item.revision,
  )
  await expect(first.remove(item.id, item.revision)).rejects.toThrow(/revision conflict/i)
  expect(await first.get(item.id)).toEqual(saved)
  expect(await (await readBrowserMediaBlob(asset.id))!.text()).toBe('fixture')
  await first.remove(item.id, saved.revision)
  expect(await second.get(item.id)).toBeNull()
  expect(await readBrowserMediaBlob(asset.id)).toBeNull()
})

it('protects references committed by another tab until all dependent cues are removed', async () => {
  const { first, state, document, items, item, record } = await setup()
  await state.save(document(true), 1, undefined, [], items)
  const removed = {
    ...item,
    revision: item.revision + 1,
    listeningRecords: item.listeningRecords.filter((r) => r.id !== record.id),
  }
  await expect(first.save(removed, item.revision)).rejects.toMatchObject({
    scores: ['First score', 'Second score'],
  })
  await expect(first.remove(item.id, item.revision)).rejects.toBeInstanceOf(ScoreReferenceError)
  expect(await first.get(item.id)).toEqual(item)
  await state.save(document(false), 2)
  await first.save(removed, item.revision)
  expect((await first.get(item.id))!.listeningRecords).toEqual(removed.listeningRecords)
})

it('refuses the reverse ordering when a removed Item remains in the score editor snapshot', async () => {
  const { second, state, document, items, item } = await setup()
  await second.remove(item.id, item.revision)
  await expect(state.save(document(true), 1, undefined, [], items)).rejects.toBeInstanceOf(
    ScoreReferenceError,
  )
  expect((await state.load())?.revision).toBe(1)
})

it('keeps private query snapshots isolated from mutations of list and search results', async () => {
  const { first, items, item } = await setup()
  const title = item.title
  items[items.indexOf(item)]!.title = 'Modified list'
  const results = await first.search({ text: title })
  expect(results.items).toHaveLength(1)
  results.items[0]!.title = 'Modified query result'
  expect((await first.search({ text: title })).items[0]?.title).toBe(title)
})
