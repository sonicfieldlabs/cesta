import type { Item, ListeningScore, StableId } from '@cesta/domain'
import type { RevisionedLocalArchiveState } from './local-state.js'
import { requestValue } from './indexeddb.js'

export class ScoreReferenceError extends Error {
  constructor(readonly scores: string[]) {
    super('Review the referenced sources in Composer before continuing. ' + scores.join(' · '))
  }
}

function itemSources(item: Item): Set<string> {
  return new Set([
    ...item.audioAssets.map((asset) => 'sound/' + asset.id),
    ...item.listeningRecords.map((record) => 'listening/' + record.id),
  ])
}

// This is a read-only index, never a parser that repairs or rewrites the stored envelope.
function scoreLinks(workstation: string): Map<string, Set<string>> {
  const envelope = JSON.parse(workstation) as { format: string; scores: ListeningScore[] }
  if (
    !['cesta-workstation-state@0.2', 'cesta-workstation-state@0.3'].includes(envelope.format) ||
    !Array.isArray(envelope.scores)
  )
    throw new Error('Cannot verify the stored score references.')
  const links = new Map<string, Set<string>>()
  for (const score of envelope.scores) {
    for (const track of score.tracks) {
      for (const cue of track.cues) {
        if (cue.kind === 'text') continue
        const source =
          cue.kind === 'sound' ? 'sound/' + cue.audioAssetId : 'listening/' + cue.listeningRecordId
        const titles = links.get(source) ?? new Set<string>()
        titles.add(score.title)
        links.set(source, titles)
      }
    }
  }
  return links
}

export async function protectScoreSources(store: IDBObjectStore, current: Item, next?: Item) {
  const removed = itemSources(current)
  if (next) for (const key of itemSources(next)) removed.delete(key)
  if (!removed.size) return
  const doc = await requestValue<RevisionedLocalArchiveState | undefined>(
    store.transaction.objectStore('state').get('archive'),
  )
  if (!doc) return
  const links = scoreLinks(doc.value.workstation)
  const affected = new Set<string>()
  for (const key of removed) for (const title of links.get(key) ?? []) affected.add(title)
  if (affected.size) throw new ScoreReferenceError([...affected])
}

// A deletion can win the transaction race before a score is committed in another tab.
// Check only newly added links so an existing broken score remains repairable.
export async function protectNewLinks(
  store: IDBObjectStore,
  previous: string,
  proposed: string,
  items?: readonly Item[],
) {
  if (previous === proposed) return
  const links = scoreLinks(proposed)
  if (!links.size) return
  for (const key of scoreLinks(previous).keys()) links.delete(key)
  if (!links.size) return

  // The in-memory snapshot only narrows the database reads. Always check durable values.
  let sources: (Item | undefined)[]
  if (items) {
    const ids = new Set<StableId>()
    for (const item of items) {
      if (
        item.audioAssets.some((a) => links.has('sound/' + a.id)) ||
        item.listeningRecords.some((r) => links.has('listening/' + r.id))
      )
        ids.add(item.id)
    }
    sources = await Promise.all([...ids].map((id) => requestValue<Item | undefined>(store.get(id))))
  } else {
    // Manual recovery has no current Item snapshot.
    sources = await requestValue<Item[]>(store.getAll())
  }
  for (const item of sources)
    if (item && !item.deletedAt) {
      for (const key of itemSources(item)) links.delete(key)
      if (!links.size) return
    }
  throw new ScoreReferenceError([...new Set([...links.values()].flatMap((titles) => [...titles]))])
}
