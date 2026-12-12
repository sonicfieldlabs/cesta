import { it, expect, vi } from 'vitest'
import { cloneSeedItems } from '@cesta/testing'
import { situatedLocalInputValue } from '@cesta/domain'
import { mergeItems } from '../src/app/mergeItems.js'
import { orderLibrary, librarySearchText } from '../src/features/library/archiveIndex.js'
import { followPlayhead } from '../src/features/composer/scoreClock.js'
import {
  capturePatch,
  captureHasChanges,
  stringField,
  editorDirty,
} from '../src/features/item/captureDraft.js'
import { compareByEventDateDesc } from '../src/utils.js'

it('keeps unchanged identities, ignores late revisions and sorts new rows by update time', () => {
  const rows = cloneSeedItems()
  const first = rows[0]!,
    second = rows[1]!,
    last = rows[2]!
  const saved = { ...second, updatedAt: '2099-01-01T00:00:00.000Z', revision: second.revision + 1 }
  const result = mergeItems([first, second], [saved, last])
  expect(result[0]).toBe(saved)
  expect(result.find((row) => row.id === first.id)).toBe(first)
  expect(mergeItems(result, [second])).toEqual(result)
  expect(result).toHaveLength(3)
})
it('indexes the same ordering and keeps historical text out of current searches', () => {
  const items = cloneSeedItems()
  expect(orderLibrary(items)).toEqual([...items].sort(compareByEventDateDesc))
  const item = items.find((row) => row.listeningRecords.length >= 2)!
  const a = item.listeningRecords[0]!,
    b = item.listeningRecords[1]!
  const revised = {
    ...item,
    listeningRecords: [
      { ...a, body: 'HiddenRevision' },
      { ...b, revisesRecordId: a.id },
    ],
  }
  expect(librarySearchText(revised, false)).not.toContain('hiddenrevision')
  expect(librarySearchText(revised, true)).toContain('hiddenrevision')
})
it('samples the audio clock, throttles UI frames and cancels stale ticks', () => {
  let tick: FrameRequestCallback = () => {}
  const update = vi.fn()
  const stop = followPlayhead(() => 600, update, {
    requestAnimationFrame(cb) {
      tick = cb
      return 3
    },
    cancelAnimationFrame: vi.fn(),
  })
  tick(0)
  tick(8)
  tick(45)
  stop()
  tick(91)
  expect(update.mock.calls).toEqual([[600], [600]])
})
it('keeps capture draft checks and field patches consistent', () => {
  const event = cloneSeedItems().flatMap((item) => item.captureEvents)[0]!
  const actor = event.recordistIdentityIds[0]!
  const draft = {
    captureLocal: situatedLocalInputValue(event.startedAt),
    recordistId: actor,
    recorder: stringField(event.equipment, 'recorder'),
    microphones: stringField(event.equipment, 'microphones'),
    fieldContext: event.fieldContext ?? '',
  }
  expect(captureHasChanges(event, actor, draft)).toBe(false)
  const changed = { ...draft, fieldContext: 'New field context' }
  expect(captureHasChanges(event, actor, changed)).toBe(true)
  expect(capturePatch(event, actor, changed, 'en')).toEqual({ fieldContext: changed.fieldContext })
  expect(editorDirty(false, false, true)).toBe(true)
  expect(editorDirty(false, true, false)).toBe(true)
  expect(editorDirty(false, false, false)).toBe(false)
})
