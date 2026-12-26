import 'fake-indexeddb/auto'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BrowserLocalArchiveStateRepository,
  IndexedDbItemRepository,
  browserMediaUri,
} from '@cesta/client'
import { createStableId, type Item } from '@cesta/domain'
import { stringifyItemSidecar } from '@cesta/export'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { CestaApp } from '../src/CestaApp.js'
import { useArchiveController } from '../src/app/useArchiveController.js'
import * as helpers from '../src/cestaAppHelpers.js'
import { CUSTOM_EXERCISES_STORAGE_KEY as key } from '../src/features/study/customExercisesStore.js'
import {
  exerciseRecovery,
  quarantineExercises,
  undoExerciseQuarantine,
} from '../src/features/study/exerciseRecovery.js'
import { recoveryCopies, storePendingArchive } from '../src/features/workstation/pendingArchive.js'
import { serializeWorkstationState } from '../src/features/workstation/store.js'

async function profile(items: Item[] = []) {
  const scope = createStableId()
  const repository = new IndexedDbItemRepository(scope, scope, items)
  const state = new BrowserLocalArchiveStateRepository(scope)
  const document = await state.save(
    {
      projects: seedProjects,
      activities: seedActivities,
      projectTemplates: [],
      attribution: { ...seedUsers[0]!, locale: 'en' },
      workstation: serializeWorkstationState({ notes: [], scores: [], scoreRuntime: [] }),
    },
    0,
  )
  const props = {
    workspace: seedWorkspace,
    projects: seedProjects,
    activities: seedActivities,
    users: seedUsers,
    repository,
    localStateRepository: state,
  }
  return { props, scope, repository, state, document }
}

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('sidecar preflight and read-only recovery', () => {
  it('explains mismatched references before a write, then permits a known context and retry', async () => {
    const { props, repository } = await profile()
    const write = vi.spyOn(repository, 'importSidecar')
    const { result } = renderHook(() => useArchiveController(props))
    await waitFor(() => expect(result.current.loading).toBe(false))
    const candidate = cloneSeedItems()[0]!
    const activity = seedActivities.find((row) => row.projectId !== candidate.projectId)!
    const importItem = (item: Item) =>
      act(async () => {
        const file = Object.assign(new File([], 'item.json'), {
          text: async () => stringifyItemSidecar(item),
        })
        await result.current.importSidecar(file)
      })
    await importItem({ ...candidate, activityId: activity.id })
    expect(result.current.error).toContain(activity.title.en)
    expect(result.current.error).toContain(activity.projectId)
    expect(result.current.error).toContain(candidate.projectId)
    await importItem({ ...candidate, projectId: createStableId(), activityId: undefined })
    expect(result.current.error).toContain('is missing')
    await importItem({ ...candidate, workspaceId: createStableId() })
    expect(result.current.error).toContain('workspace')
    await importItem({
      ...candidate,
      audioAssets: candidate.audioAssets.map((file) => ({
        ...file,
        storageUri: browserMediaUri(file.id),
      })),
    })
    expect(result.current.error).toContain('complete Project ZIP')
    expect(write).not.toHaveBeenCalled()
    expect(result.current.items).toHaveLength(0)
    await importItem(candidate)
    await importItem(candidate)
    expect(result.current.toast).toContain('Sidecar imported')
    expect(result.current.items.map((item) => item.id)).toEqual([candidate.id])
    expect(await repository.list()).toEqual(result.current.items)
    // An otherwise valid new Item must not reuse the previous Item's media IDs.
    const duplicate = JSON.parse(
      JSON.stringify(candidate).replaceAll(candidate.id, createStableId()),
    ) as Item
    await importItem(duplicate)
    expect(result.current.error).toContain('already in use')
    expect(write).toHaveBeenCalledTimes(2)
    expect(await repository.list()).toEqual(result.current.items)
  })

  it('offers a Spanish read-only review for a previously imported foreign Item in Settings', async () => {
    const item = {
      ...cloneSeedItems()[0]!,
      workspaceId: createStableId(),
      projectId: createStableId(),
    }
    const { props, state, document, repository } = await profile([item])
    const saved = await state.save(
      {
        ...document.value,
        attribution: { ...document.value.attribution, locale: 'es' },
      },
      document.revision,
    )
    window.history.replaceState({}, '', '?view=settings')
    render(<CestaApp {...props} />)
    const review = await screen.findByRole('button', {
      name: 'Revisar registros originales e identificadores',
    })
    expect(screen.getByText(new RegExp(item.workspaceId))).toHaveTextContent(item.projectId)
    fireEvent.click(review)
    expect(
      await screen.findByRole('button', { name: 'Descargar registros sin verificar' }),
    ).toBeEnabled()
    expect(await state.load()).toEqual(saved)
    expect(await repository.list()).toEqual([item])
  })

  it('exports the saved conflict, workstation and pending records on repeated failed opens without a write', async () => {
    const source = cloneSeedItems()
    source[0]!.projectId = createStableId()
    source[0]!.activityId = seedActivities[0]!.id
    const { props, repository, state, document, scope } = await profile(source)
    const before = await repository.list()
    storePendingArchive(scope, 'older-writer', 0, document.value)
    const copies = recoveryCopies(scope)
    const cleanup = vi.spyOn(state, 'cleanupQueue')
    const save = vi.spyOn(state, 'save')
    const download = vi.spyOn(helpers, 'downloadBytes').mockImplementation(() => undefined)
    render(<CestaApp {...props} />)
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await screen.findByRole('alert')).toHaveTextContent(source[0]!.id)
      fireEvent.click(screen.getByRole('button', { name: 'Review original records and IDs' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Download unverified records' }))
      const [bytes, filename] = download.mock.calls[attempt]!
      expect(filename).toBe('private-cesta-records.json')
      expect(JSON.parse(new TextDecoder().decode(bytes))).toMatchObject({
        document: JSON.parse(JSON.stringify(document)),
        items: JSON.parse(JSON.stringify(before)),
        recoveryCopies: copies.map(({ key, raw }) => ({ key, raw })),
        verified: false,
        omitted: ['media', 'preferences', 'recorderTakes'],
      })
      if (!attempt) fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    }
    expect(cleanup).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(await state.load()).toEqual(document)
    expect(await repository.list()).toEqual(before)
    expect(recoveryCopies(scope)).toEqual(copies)
  })
})

describe('exercise recovery', () => {
  it('discloses the affected entry, offers a separate raw download, and requires consent for quarantine and undo', async () => {
    const raw = '[ { "id": "future-format" } ]\n'
    const { props } = await profile()
    window.localStorage.setItem(key, raw)
    window.history.replaceState({}, '', '?view=settings')
    const download = vi.spyOn(helpers, 'downloadBytes').mockImplementation(() => undefined)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
    render(<CestaApp {...props} />)
    expect(await screen.findByText('#1 · future-format')).toBeVisible()
    const verified = screen.getByRole('button', { name: 'Download verified backup' })
    expect(verified).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Download raw exercises' }))
    expect(new TextDecoder().decode(download.mock.calls[0]![0])).toBe(raw)
    const isolate = screen.getByRole('button', { name: 'Quarantine unreadable exercises' })
    fireEvent.click(isolate)
    expect(window.localStorage.getItem(key)).toBe(raw)
    expect(exerciseRecovery()?.copies).toHaveLength(0)
    fireEvent.click(isolate)
    const undo = await screen.findByRole('button', { name: 'Undo exercise quarantine' })
    expect(window.localStorage.getItem(key)).toBe('[]')
    await waitFor(() => expect(verified).toBeEnabled())
    fireEvent.click(undo)
    expect(await screen.findByText('#1 · future-format')).toBeVisible()
    expect(window.localStorage.getItem(key)).toBe(raw)
    expect(confirm).toHaveBeenCalledTimes(3)
    expect(verified).toBeDisabled()
  })

  it('protects raw bytes on interruption and refuses to undo over newer work', () => {
    const raw = '{truncated'
    window.localStorage.setItem(key, raw)
    expect(exerciseRecovery()?.damaged?.rejected).toBeNull()
    const write = Storage.prototype.setItem
    const stop = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      name,
      value,
    ) {
      if (name === key) throw new Error('quota')
      write.call(this, name, value)
    })
    expect(() => quarantineExercises(raw)).toThrow('quota')
    expect(window.localStorage.getItem(key)).toBe(raw)
    expect(exerciseRecovery()?.copies[0]?.raw).toBe(raw)
    stop.mockRestore()
    quarantineExercises(raw)
    const copies = exerciseRecovery()!.copies
    expect(copies).toHaveLength(1)
    expect(copies[0]!.canUndo).toBe(true)
    const newer = '[{"id":"another writer"}]'
    window.localStorage.setItem(key, newer)
    expect(() => undoExerciseQuarantine(copies[0]!)).toThrow()
    expect(() => quarantineExercises(raw)).toThrow()
    expect(exerciseRecovery()?.copies[0]).toMatchObject({ raw, canUndo: false })
    expect(window.localStorage.getItem(key)).toBe(newer)
  })
})
