// @vitest-environment node
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BrowserLocalArchiveStateRepository,
  IndexedDbItemRepository,
  browserMediaInventory,
  browserMediaUri,
  clearPersistedBrowserAudio,
  registerBrowserAudio,
  type LocalArchiveState,
} from '@cesta/client'
import { createStableId } from '@cesta/domain'
import { createZip, readZip, sha256 } from '@cesta/export'
import { sourceReport } from '../src/features/composer/scoreReferences.js'
import { scorePackage } from '../src/features/composer/scorePackage.js'
import { parseWorkstationState, seedWorkstationState } from '../src/features/workstation/store.js'
import {
  seedUsers,
  cloneSeedItems,
  seedProjects,
  seedWorkspace,
  seedActivities,
} from '@cesta/testing'
import { PROJECT_BUNDLE_LIMITS } from '../src/app/archiveHelpers.js'
import {
  createBrowserBackup,
  readBrowserBackup,
  recoverInterruptedRestore,
  restoreBrowserBackup,
  restoreInProgress,
} from '../src/features/workstation/browserBackup.js'

async function setup(version = '0.3') {
  const entries = new Map<string, string>()
  vi.stubGlobal('window', {
    localStorage: {
      get length() {
        return entries.size
      },
      key: (i: number) => [...entries.keys()][i] ?? null,
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    },
  })
  const scope = createStableId()
  const repository = new IndexedDbItemRepository(scope, 'old-' + scope, [])
  const state = new BrowserLocalArchiveStateRepository(scope)
  const value: LocalArchiveState = {
    activities: [],
    projects: [],
    projectTemplates: [],
    attribution: seedUsers[0]!,
    workstation: JSON.stringify({
      format: 'cesta-workstation-state@' + version,
      notes: [],
      scores: [],
      scoreRuntime: [],
    }),
  }
  await repository.list()
  await state.save(value, 0, scope)
  const target = { scope, state, repository, revision: 1, previous: [] }
  const id = createStableId()
  await registerBrowserAudio(
    createStableId(),
    id,
    new File(['preserved recovery candidate'], 'clip.wav'),
  )
  entries.set('cesta.theme', 'dark')
  const backup = await createBrowserBackup([], value, await browserMediaInventory())
  await clearPersistedBrowserAudio()
  entries.set('cesta.theme', 'light')
  return { target, entries, id, backup, value }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await clearPersistedBrowserAudio()
  vi.unstubAllGlobals()
})

describe('workstation backup integrity and restart', () => {
  it.each(['0.2', '0.3'])(
    'restores workstation %s and unlinked media without losing recovery candidates',
    async (version) => {
      const { target, entries, id, backup, value } = await setup(version)
      await restoreBrowserBackup(await readBrowserBackup(backup), target)
      expect((await target.state.load())?.value.workstation).toEqual(value.workstation)
      expect((await browserMediaInventory())[0]?.assetId).toBe(id)
      expect(entries.get('cesta.theme')).toEqual('dark')
      expect(restoreInProgress(target.scope)).toBe(false)
    },
  )
  it.each(['archive.json', 'media/0.bin'])(
    'rejects a modified %s before it can touch storage',
    async (path) => {
      const { backup, target, entries } = await setup()
      const files = await readZip(backup, PROJECT_BUNDLE_LIMITS)
      files[path] = new Uint8Array(files[path]!.length)
      await expect(
        readBrowserBackup(await createZip(files, PROJECT_BUNDLE_LIMITS)),
      ).rejects.toThrow(/Invalid backup/)
      expect(await browserMediaInventory()).toHaveLength(0)
      expect((await target.state.load())?.revision).toBe(1)
      expect(entries.get('cesta.theme')).toEqual('light')
    },
  )
  it.each([false, true])(
    'reconciles the restore journal after a lost commit response (committed = %s)',
    async (committed) => {
      const { target, entries, backup } = await setup()
      const original = target.state.replaceArchive.bind(target.state)
      vi.spyOn(target.state, 'replaceArchive').mockImplementationOnce(async (...args) => {
        if (committed) await original(...args)
        throw new Error('lost commit response')
      })
      vi.spyOn(target.state, 'lastReplacement').mockRejectedValueOnce(
        new Error('storage unavailable'),
      )
      await expect(restoreBrowserBackup(await readBrowserBackup(backup), target)).rejects.toThrow(
        'storage unavailable',
      )
      expect(restoreInProgress(target.scope)).toBe(true)
      expect(await browserMediaInventory()).toHaveLength(1)
      const state = new BrowserLocalArchiveStateRepository(target.scope)
      expect(await recoverInterruptedRestore({ ...target, state })).toEqual(committed)
      expect(restoreInProgress(target.scope)).toBe(false)
      expect(await browserMediaInventory()).toHaveLength(committed ? 1 : 0)
      expect(entries.get('cesta.theme')).toEqual(committed ? 'dark' : 'light')
      expect((await state.load())?.revision).toBe(committed ? 2 : 1)
    },
  )
})

it('restores one verified score and its sources and refuses missing or changed references', async () => {
  const { target, value } = await setup()
  const item = cloneSeedItems().find((i) => i.audioAssets.length === 1)!
  const media = item.audioAssets[0]!
  const data = new Uint8Array([1, 2, 3, 4])
  media.sha256 = await sha256(data)
  media.fileSizeBytes = data.length
  media.storageUri = browserMediaUri(media.id)
  item.rights = {
    ...item.rights,
    consentStatus: 'granted',
    downloadPolicy: 'public_original',
    sensitivity: 'normal',
  }
  const { scores, notes, scoreRuntime } = seedWorkstationState({
    items: [item],
    users: seedUsers,
    workspace: seedWorkspace,
  })
  const score = scores[0]!
  const pack = () =>
    scorePackage(
      score,
      scoreRuntime[0],
      [item],
      notes,
      { ...value, projects: seedProjects, activities: seedActivities },
      'en',
    )
  expect(sourceReport(score, [], notes).some((row) => row.status === 'missing')).toBe(true)
  expect(
    sourceReport(
      score,
      [item],
      notes.map((n) => ({ ...n, revision: n.revision + 1 })),
    ).some((row) => row.status === 'changed'),
  ).toBe(true)
  await expect(pack()).rejects.toThrow('Files missing')
  await registerBrowserAudio(item.id, media.id, new File([data], 'recording.wav'))
  const zip = await pack()
  const verified = await readBrowserBackup(zip)
  expect(verified.snapshot.preferences).toEqual({})
  expect(verified.manifest.media[0]?.hash).toBe(media.sha256)
  await clearPersistedBrowserAudio()
  await restoreBrowserBackup(verified, target)
  const recovered = parseWorkstationState((await target.state.load())!.value.workstation)
  expect(recovered?.scores).toEqual([score])
  expect(recovered?.scoreRuntime).toEqual(scoreRuntime)
  expect(sourceReport(score, await target.repository.list(), recovered!.notes)).toEqual([])
  item.rights.downloadPolicy = 'none'
  await expect(pack()).rejects.toThrow('restrictions')
})
