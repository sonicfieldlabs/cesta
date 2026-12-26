import type { Item, ListeningScore, StableId, WorkstationNote } from '@cesta/domain'
export function sourceReport(score: ListeningScore, items: Item[], notes: WorkstationNote[]) {
  const records = new Map(items.flatMap((i) => i.listeningRecords.map((r) => [r.id, r] as const)))
  const audio = new Map(items.flatMap((i) => i.audioAssets.map((a) => [a.id, a] as const)))
  const text = new Map(notes.map((n) => [n.id, n]))
  const result: {
    track: StableId
    cue: StableId
    source: StableId
    status: 'missing' | 'changed'
  }[] = []
  for (const track of score.tracks)
    for (const cue of track.cues) {
      const id =
        cue.kind === 'sound'
          ? cue.audioAssetId
          : cue.kind === 'text'
            ? cue.noteId
            : cue.listeningRecordId
      const actual =
        cue.kind === 'sound'
          ? audio.get(id)?.sha256
          : cue.kind === 'text'
            ? text.get(id)?.revision
            : records.get(id)?.revision
      const expected = cue.kind === 'sound' ? cue.sourceSha256 : cue.sourceRevision
      if (actual === undefined || (expected !== undefined && expected !== actual))
        result.push({
          track: track.id,
          cue: cue.id,
          source: id,
          status: actual === undefined ? 'missing' : 'changed',
        })
    }
  return result
}

export function listeningDependencies(scores: ListeningScore[]) {
  const titles = new Map<StableId, Set<string>>()
  for (const score of scores) {
    for (const track of score.tracks) {
      if (track.kind !== 'listening') continue
      for (const cue of track.cues) {
        const linked = titles.get(cue.listeningRecordId) ?? new Set<string>()
        linked.add(score.title)
        titles.set(cue.listeningRecordId, linked)
      }
    }
  }
  return titles
}

export function dependsOnItem(score: ListeningScore, item: Item) {
  return score.tracks.some((track) =>
    track.cues.some((cue) =>
      cue.kind === 'sound'
        ? item.audioAssets.some((a) => a.id === cue.audioAssetId)
        : cue.kind === 'listening' &&
          item.listeningRecords.some((r) => r.id === cue.listeningRecordId),
    ),
  )
}
