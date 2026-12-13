import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addListeningAnnotation, createStableId, updateItem } from '@cesta/domain'
import { deserializeItemSidecar, serializeItemSidecar } from '@cesta/export'
import { cloneSeedItems, seedIds } from '@cesta/testing'
import {
  InMemoryItemRepository,
  BrowserItemRepository,
  IndexedDbItemRepository,
  NativeItemRepository,
  type LibraryStatus,
  type NativeStorageBridge,
} from '../src/index.js'

describe('InMemoryItemRepository', () => {
  it('refuses stale and divergent imports while accepting identical content', async () => {
    const repository = new BrowserItemRepository('conflicts', cloneSeedItems(), memoryStorage())
    const current = (await repository.list())[0]!
    const next = updateItem(
      current,
      { title: 'New local work' },
      current.revision,
      new Date(),
      createStableId(),
    )
    await repository.save(next, current.revision)
    await expect(repository.importSidecar(serializeItemSidecar(current))).rejects.toThrow(
      /conflicts/,
    )
    await expect(
      repository.importSidecar(
        serializeItemSidecar({
          ...next,
          title: 'Incoming different work',
          revision: next.revision + 1,
        }),
      ),
    ).rejects.toThrow(/conflicts/)
    expect(await repository.importSidecar(serializeItemSidecar(next))).toEqual(next)
    expect((await repository.get(next.id))?.title).toBe('New local work')
  })

  it('guards machine history and original identity on whole-aggregate saves', async () => {
    const item = cloneSeedItems()[0]!
    item.listeningRecords.push({
      id: createStableId(),
      itemId: item.id,
      target: { type: 'item' },
      authorIdentityId: createStableId(),
      actorKind: 'agent',
      authorship: 'machine',
      body: 'Original machine evidence',
      language: 'en',
      visibility: 'private',
      statements: [],
      annotations: [],
      customFields: {},
      agentProvenance: {
        model: 'fixture',
        modelVersion: '1',
        providerOrRuntime: 'local',
        harness: 'test',
        executedAt: item.createdAt,
      },
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      revision: 1,
    })
    const repository = new InMemoryItemRepository([item])
    const changed = structuredClone(item)
    changed.revision++
    changed.listeningRecords.at(-1)!.body = 'Overwritten'
    await expect(repository.save(changed, item.revision)).rejects.toThrow(
      /protected archive history/,
    )
    changed.listeningRecords.pop()
    await expect(repository.save(changed, item.revision)).rejects.toThrow(
      /protected archive history/,
    )
    const replaced = structuredClone(item)
    replaced.revision++
    replaced.audioAssets[0]!.sha256 = (
      item.audioAssets[0]!.sha256.startsWith('a') ? 'b' : 'a'
    ).repeat(64)
    await expect(repository.save(replaced, item.revision)).rejects.toThrow(
      /protected archive history/,
    )
    expect(await repository.get(item.id)).toEqual(item)
  })
  it('filters across explicit composition and place facets', async () => {
    const repository = new InMemoryItemRepository(cloneSeedItems())
    const result = await repository.search({ kind: 'listening', place: 'Caldas' })
    expect(result.total).toBe(1)
    expect(result.items[0]?.title).toBe('Under the ceiba after rain')
  })

  it('keeps search ordering and returns independent copies after filtering', async () => {
    const repository = new InMemoryItemRepository(cloneSeedItems())
    const expected = (await repository.list()).filter((item) => item.tags.includes('water'))
    const result = await repository.search({ tag: 'water' })
    expect(result.items.map((item) => item.id)).toEqual(expected.map((item) => item.id))
    expect(result.total).toBe(expected.length)
    result.items[0]!.title = 'Changed only in the search result'
    expect((await repository.get(result.items[0]!.id))?.title).toBe(expected[0]?.title)
  })

  it('saves through optimistic revision checks', async () => {
    const repository = new InMemoryItemRepository(cloneSeedItems())
    const current = await repository.get(seedIds.itemWater)
    expect(current).not.toBeNull()
    const updated = updateItem(
      current!,
      { title: 'Revised title' },
      current!.revision,
      new Date(),
      createStableId(),
    )
    const saved = await repository.save(updated, current!.revision)
    expect(saved.title).toBe('Revised title')
    await expect(repository.save(updated, current!.revision)).rejects.toThrow(/Revision conflict/)
  })

  it('returns only records intersecting the requested geometry scope and viewport', async () => {
    const repository = new InMemoryItemRepository(cloneSeedItems())
    const exact = await repository.searchSpatial({
      bounds: { west: -75.79, south: 5.79, east: -75.78, north: 5.8 },
      scope: 'exact',
      roles: ['capture'],
    })
    expect(exact.items.some((item) => item.id === seedIds.itemWater)).toBe(true)

    const publicHidden = await repository.searchSpatial({
      bounds: { west: -76, south: 5, east: -75, north: 7 },
      scope: 'public',
      roles: ['capture'],
    })
    expect(
      publicHidden.items.some((item) =>
        item.locations.some((location) => location.privacy === 'hidden'),
      ),
    ).toBe(false)
  })
})

describe('BrowserItemRepository', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reloads time-coded annotations on their original listening record', async () => {
    const storage = memoryStorage()
    const repository = new BrowserItemRepository('cesta-m3', cloneSeedItems(), storage)
    const current = await repository.get(seedIds.itemWater)
    expect(current).not.toBeNull()
    const record = current!.listeningRecords[1]!
    const annotation = {
      id: createStableId(1_786_300_000_000),
      listeningRecordId: record.id,
      targetAssetId: current!.audioAssets[0]!.id,
      startMs: 32_400,
      endMs: 35_950,
      body: 'Voices cross the foreground during the second listening.',
      motivation: 'describing' as const,
      epistemicStatus: 'heard' as const,
      tags: ['voices'],
      createdAt: '2026-08-09T18:00:00.000Z',
      updatedAt: '2026-08-09T18:00:00.000Z',
    }
    const annotated = addListeningAnnotation(
      current!,
      record.id,
      annotation,
      current!.revision,
      record.authorIdentityId,
    )
    await repository.save(annotated, current!.revision)

    const reopened = new BrowserItemRepository('cesta-m3', cloneSeedItems(), storage)
    const restored = await reopened.get(seedIds.itemWater)
    const restoredRecord = restored?.listeningRecords.find(
      (candidate) => candidate.revisesRecordId === record.id,
    )

    expect(restoredRecord).toBeDefined()
    expect(restoredRecord?.annotations[0]).toMatchObject({
      startMs: 32_400,
      endMs: 35_950,
      body: annotation.body,
      listeningRecordId: restoredRecord!.id,
    })
    expect(restoredRecord?.annotations[0]?.id).not.toBe(annotation.id)
    expect(
      restored?.listeningRecords.find((candidate) => candidate.id === record.id)?.annotations,
    ).toEqual([])
    expect(restored?.listeningRecords[0]?.annotations).toHaveLength(1)
  })

  it('rolls back in-memory mutations when browser persistence fails', async () => {
    const storage = memoryStorage()
    storage.setItem = () => {
      throw new DOMException('Storage quota reached.', 'QuotaExceededError')
    }
    const repository = new BrowserItemRepository('cesta-failing-storage', cloneSeedItems(), storage)
    const current = await repository.get(seedIds.itemWater)
    expect(current).not.toBeNull()
    const updated = updateItem(
      current!,
      { title: 'Must not remain in memory' },
      current!.revision,
      new Date(),
      createStableId(),
    )

    await expect(repository.save(updated, current!.revision)).rejects.toThrow(/Storage quota/)
    expect(await repository.get(current!.id)).toEqual(current)
  })

  it('falls back to an in-memory session when access to window.localStorage is blocked', async () => {
    const blockedWindow = Object.defineProperty({}, 'localStorage', {
      get() {
        throw new DOMException('Storage access denied.', 'SecurityError')
      },
    })
    vi.stubGlobal('window', blockedWindow)

    const repository = new BrowserItemRepository('cesta-blocked-storage', cloneSeedItems())
    expect(await repository.list()).toHaveLength(cloneSeedItems().length)
  })

  it('salvages valid Items and quarantines the payload when one stored record is invalid', async () => {
    const storage = memoryStorage()
    const seeds = cloneSeedItems()
    const stored = cloneSeedItems() as unknown as Array<Record<string, unknown>>
    stored[0]!.id = 'not-a-stable-id'
    const raw = JSON.stringify(stored)
    storage.setItem('cesta-recovery', raw)

    const repository = new BrowserItemRepository('cesta-recovery', seeds, storage)
    expect(await repository.list()).toHaveLength(seeds.length - 1)
    expect(repository.recoveryNotice).toEqual({
      quarantineKey: 'cesta-recovery.quarantine',
      droppedCount: 1,
      reason: 'invalid_records',
    })
    expect(storage.getItem('cesta-recovery.quarantine')).toBe(raw)
  })

  it('quarantines an unreadable store instead of silently replacing it with seeds', async () => {
    const storage = memoryStorage()
    storage.setItem('cesta-broken', '{not json')

    const repository = new BrowserItemRepository('cesta-broken', cloneSeedItems(), storage)
    expect(await repository.list()).toHaveLength(cloneSeedItems().length)
    expect(repository.recoveryNotice?.reason).toBe('unreadable')
    expect(storage.getItem('cesta-broken.quarantine')).toBe('{not json')
  })
})

describe('NativeItemRepository', () => {
  it('reloads the same validated sidecar returned by the local database bridge', async () => {
    const sidecars = [serializeItemSidecar(cloneSeedItems()[0]!)]
    const status: LibraryStatus = {
      path: '/tmp/Cesta Library',
      manifest: {
        formatVersion: '0.1.0',
        libraryId: seedIds.workspace,
        createdAt: '2026-08-09T00:00:00.000Z',
        updatedAt: '2026-08-09T00:00:00.000Z',
      },
      itemCount: 1,
      pendingJobCount: 0,
    }
    const bridge: NativeStorageBridge = {
      async getActiveLibrary() {
        return status
      },
      async listItemSidecars() {
        return structuredClone(sidecars)
      },
      async saveItemSidecar(value) {
        const item = await deserializeItemSidecar(value)
        const index = sidecars.findIndex((candidate) => candidate.id === item.id)
        if (index >= 0) sidecars[index] = serializeItemSidecar(item)
        else sidecars.push(serializeItemSidecar(item))
        return structuredClone(sidecars[index >= 0 ? index : sidecars.length - 1])
      },
      async querySpatialItemSidecars() {
        return structuredClone(sidecars)
      },
    }
    const repository = new NativeItemRepository(bridge, [])
    const first = await repository.list()
    const updated = updateItem(
      first[0]!,
      { title: 'Persisted native title' },
      first[0]!.revision,
      new Date(),
      createStableId(),
    )
    await repository.save(updated, first[0]!.revision)

    const reopened = await repository.reload()
    expect(reopened).toHaveLength(1)
    expect(reopened[0]?.id).toBe(first[0]?.id)
    expect(reopened[0]?.title).toBe('Persisted native title')
  })

  it('delegates viewport searches to the native spatial query without listing the library', async () => {
    const item = cloneSeedItems()[0]!
    const sidecar = serializeItemSidecar({ ...item, tags: [...item.tags, 'Écouté'] })
    let listCalls = 0
    let spatialCalls = 0
    const bridge: NativeStorageBridge = {
      async getActiveLibrary() {
        return {
          path: '/tmp/Cesta Library',
          manifest: {
            formatVersion: '0.1.0',
            libraryId: seedIds.workspace,
            createdAt: '2026-08-09T00:00:00.000Z',
            updatedAt: '2026-08-09T00:00:00.000Z',
          },
          itemCount: 10_000,
          pendingJobCount: 0,
        }
      },
      async listItemSidecars() {
        listCalls += 1
        return []
      },
      async saveItemSidecar(value) {
        return value
      },
      async querySpatialItemSidecars(query) {
        spatialCalls += 1
        expect(query.text).toBeUndefined()
        return [sidecar]
      },
    }
    const repository = new NativeItemRepository(bridge, [])
    const result = await repository.searchSpatial({
      bounds: { west: -76, south: 5, east: -75, north: 6 },
      scope: 'exact',
      text: 'ÉCOUTÉ',
    })
    expect(result.total).toBe(1)
    expect(spatialCalls).toBe(1)
    expect(listCalls).toBe(0)
  })
})

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() {
      return values.size
    },
    clear() {
      values.clear()
    },
    getItem(key) {
      return values.get(key) ?? null
    },
    key(index) {
      return [...values.keys()][index] ?? null
    },
    removeItem(key) {
      values.delete(key)
    },
    setItem(key, value) {
      values.set(key, value)
    },
  }
}

describe('native Library scope at the IPC boundary', () => {
  it('rejects a Library switch before mutating an Item and passes the captured ID to storage', async () => {
    const item = cloneSeedItems()[0]!
    let libraryId = 'synthetic-library-one'
    const saved = vi.fn(async (value: unknown, _revision?: number, expectedLibraryId?: string) => {
      expect(expectedLibraryId).toBe(libraryId)
      return value
    })
    const bridge: NativeStorageBridge = {
      async getActiveLibrary() {
        return {
          path: '/synthetic/library',
          manifest: {
            formatVersion: '0.1.0',
            libraryId,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt,
          },
          itemCount: 1,
          pendingJobCount: 0,
        }
      },
      async listItemSidecars(expectedLibraryId) {
        expect(expectedLibraryId).toBe(libraryId)
        return [serializeItemSidecar(item)]
      },
      saveItemSidecar: saved,
      async querySpatialItemSidecars() {
        return []
      },
    }
    const repository = new NativeItemRepository(bridge, [])
    await repository.list()
    const next = updateItem(
      item,
      { title: 'Scope checked' },
      item.revision,
      new Date(),
      createStableId(),
    )
    await repository.save(next, item.revision)
    expect(saved).toHaveBeenCalledTimes(1)
    libraryId = 'synthetic-library-two'
    await expect(
      repository.save(
        updateItem(next, { title: 'Wrong Library' }, next.revision, new Date(), createStableId()),
        next.revision,
      ),
    ).rejects.toThrow(/Library changed/)
    expect(saved).toHaveBeenCalledTimes(1)
  })
})

describe('IndexedDbItemRepository quarantine', () => {
  it('keeps an invalid stored record aside instead of failing the whole archive', async () => {
    const { openArchiveDatabase, transactionDone } = await import('../src/indexeddb.js')
    const seeds = cloneSeedItems()
    const name = `cesta.quarantine.${Date.now()}`
    const repository = new IndexedDbItemRepository(name, `${name}.legacy`, seeds, memoryStorage())
    expect(await repository.list()).toHaveLength(seeds.length)

    const database = await openArchiveDatabase(name)
    const transaction = database.transaction('items', 'readwrite')
    const completed = transactionDone(transaction)
    transaction.objectStore('items').put({ id: seeds[0]!.id, title: 'broken record' })
    await completed
    database.close()

    const items = await repository.list()
    expect(items).toHaveLength(seeds.length - 1)
    expect(items.some((item) => item.id === seeds[0]!.id)).toBe(false)
    expect(repository.quarantined).toHaveLength(1)
    expect(repository.quarantined[0]).toMatchObject({ id: seeds[0]!.id })
    expect(repository.recoveryNotice).toEqual({
      quarantineKey: `${name}/items`,
      droppedCount: 1,
      reason: 'invalid_records',
    })
    expect((await repository.search({})).items).toHaveLength(seeds.length - 1)
    // Direct get() on a corrupt stored record must quarantine and return null rather than throwing.
    expect(await repository.get(seeds[0]!.id)).toBeNull()
  })

  it('pools IndexedDB archive connections and deduplicates concurrent NativeItemRepository hydrate()', async () => {
    const { openArchiveDatabase, closePooledDatabase } = await import('../src/indexeddb.js')
    const name = `cesta.pool.${Date.now()}`
    const first = await openArchiveDatabase(name)
    const second = await openArchiveDatabase(name)
    expect(first).toBe(second)
    await closePooledDatabase(name)

    const seeds = cloneSeedItems()
    let listCalls = 0
    const bridge = {
      getActiveLibrary: async () => ({
        path: '/tmp/cesta',
        manifest: {
          formatVersion: '1',
          libraryId: 'lib-dedup',
          createdAt: '2026-08-10T00:00:00.000Z',
          updatedAt: '2026-08-10T00:00:00.000Z',
        },
        itemCount: 0,
        pendingJobCount: 0,
      }),
      listItemSidecars: async () => {
        listCalls += 1
        await new Promise((resolve) => setTimeout(resolve, 15))
        return []
      },
      saveItemSidecar: async (value: unknown) => value,
      querySpatialItemSidecars: async () => [],
    }
    const nativeRepo = new NativeItemRepository(bridge, seeds)
    await Promise.all([nativeRepo.list(), nativeRepo.list(), nativeRepo.get(seeds[0]!.id)])
    expect(listCalls).toBe(1)
  })
})
