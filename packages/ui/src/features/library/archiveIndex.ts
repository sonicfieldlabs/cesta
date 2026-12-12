import type { Item } from '@cesta/domain'
import { itemEventDate, currentListeningRecords } from '../../utils.js'

/** Per mounted Library. Sort once and defer building the text index until a search. */
export function orderLibrary(items: readonly Item[]) {
  return items
    .map((item) => {
      const time = Date.parse(itemEventDate(item))
      return { item, time: Number.isFinite(time) ? time : -Infinity }
    })
    .sort((a, b) => b.time - a.time || a.item.id.localeCompare(b.item.id))
    .map((row) => row.item)
}

export function librarySearchText(item: Item, history: boolean) {
  return [
    item.title,
    item.summary,
    ...item.tags,
    ...currentListeningRecords(item, history).flatMap((record) => [record.title, record.body]),
    ...item.locations.map((location) => location.label),
  ]
    .join(' ')
    .toLocaleLowerCase()
}

/** Tied to one immutable ordering and history setting, including across query clears. */
export function createTextFilter(ordered: readonly Item[], history: boolean) {
  let index: string[] | undefined
  return (position: number, normalized: string) => {
    index ??= ordered.map((item) => librarySearchText(item, history))
    return index[position]?.includes(normalized) ?? false
  }
}
