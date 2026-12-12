import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { createStableId, createItemDraft, type Item } from '@cesta/domain'
import { InMemoryItemRepository } from '@cesta/client'
import { seedUsers, seedProjects, seedActivities, cloneSeedItems } from '@cesta/testing'
import { ItemEditor } from '../src/features/item/ItemEditor.js'
import { prepareBatch, commitBatch } from '../src/features/inbox/batch.js'
import { primaryPlace, currentListeningRecords, userName } from '../src/utils.js'
import { captureLocations } from '../src/features/create/location.js'

it('preserves multi-recordist capture evidence when only the title is changed', async () => {
  const item = cloneSeedItems()[0]!
  const event = item.captureEvents[0]!
  event.recordistIdentityIds = [seedUsers[0]!.actorId, createStableId()]
  event.equipment = { recorder: 'Studio recorder', custom: 'kept' }
  const before = structuredClone(item.captureEvents)
  const save = vi.fn(async (next: Item) => next)
  render(
    <ItemEditor
      item={item}
      projects={seedProjects}
      activities={seedActivities}
      users={seedUsers}
      currentUser={seedUsers[0]!}
      locale="en"
      onBack={vi.fn()}
      onSave={save}
      onSubmit={save}
      onExport={vi.fn()}
    />,
  )
  fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
    target: { value: 'New title' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(save).toHaveBeenCalledOnce())
  expect(save.mock.calls[0]![0].captureEvents).toEqual(before)
  expect(save.mock.calls[0]![0].rights).toEqual(item.rights)
})
it('retries only unchanged failed batch members', async () => {
  const items = cloneSeedItems().slice(0, 3)
  const repo = new InMemoryItemRepository(items)
  const rows = prepareBatch(items, { addTags: ['one'] }, seedUsers[0]!.actorId)
  const save = vi.spyOn(repo, 'save')
  const real = repo.save.bind(repo)
  save.mockRejectedValueOnce(new Error('quota')).mockRejectedValueOnce(new Error('offline'))
  const result = await commitBatch(repo, rows)
  expect(result.map((r) => r.status)).toEqual(['failed', 'failed', 'saved'])
  await real(
    { ...items[0]!, title: 'Elsewhere', revision: items[0]!.revision + 1 },
    items[0]!.revision,
  )
  save.mockClear()
  const retry = await commitBatch(repo, result)
  expect(retry.map((r) => r.status)).toEqual(['skipped', 'saved', 'saved'])
  expect(save).toHaveBeenCalledOnce()
  expect(retry[1]!.diff.tags?.before).toEqual(items[1]!.tags)
})
it('resolves actor IDs and separates current versions and location roles', () => {
  const actor = { ...seedUsers[0]!, actorId: createStableId() }
  const item = cloneSeedItems()[0]!
  const draft = createItemDraft({ ...item, createdByActorId: actor.actorId })
  expect(draft.provenance['/title']?.actorId).toBe(actor.actorId)
  expect(userName([actor], actor.actorId)).toEqual(userName([actor], actor.id))
  const first = item.listeningRecords[0]!
  const second = { ...first, id: createStableId(), revisesRecordId: first.id }
  const third = { ...second, id: createStableId(), revisesRecordId: second.id }
  item.listeningRecords = [first, second, third]
  expect(currentListeningRecords(item)).toEqual([third])
  expect(currentListeningRecords(item, true)).toHaveLength(3)
  for (const shape of [
    {
      type: 'LineString' as const,
      coordinates: [
        [0, 1],
        [2, 3],
      ] as [number, number][],
    },
    {
      type: 'Polygon' as const,
      coordinates: [
        [
          [0, 1],
          [2, 3],
          [0, 3],
          [0, 1],
        ],
      ] as [number, number][][],
    },
  ]) {
    item.locations = captureLocations(
      {
        mode: 'listening',
        projectId: item.projectId,
        title: 'Place',
        note: 'Water',
        place: 'Bay',
        date: '',
        visibility: 'private',
        rightsAcknowledged: true,
        picker: { source: 'manual', label: 'Bay', role: 'listening', privacy: 'hidden', shape },
      },
      item.createdAt,
    )
    expect(item.locations[0]?.geometry).toEqual(shape)
    expect(primaryPlace(item, 'capture')).toBe('—')
    expect(primaryPlace(item, 'listening')).toBe('Bay')
  }
})
