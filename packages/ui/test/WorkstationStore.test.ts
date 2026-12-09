import { describe, expect, it } from 'vitest'
import {
  assertValidListeningScore,
  assertValidWorkstationNote,
  isStableId,
  type StableId,
} from '@cesta/domain'
import { cloneSeedItems, seedUsers, seedWorkspace } from '@cesta/testing'
import {
  LEGACY_COMPOSITIONS_STORAGE_KEY,
  LEGACY_NOTES_STORAGE_KEY,
  LEGACY_WORKSTATION_STATE_STORAGE_KEY,
  LISTENING_SCORE_RUNTIME_STORAGE_KEY,
  LISTENING_SCORES_STORAGE_KEY,
  WORKSTATION_NOTES_STORAGE_KEY,
  WORKSTATION_STATE_QUARANTINE_KEY,
  WORKSTATION_STATE_STORAGE_KEY,
  createWorkstationRecoveryReport,
  loadWorkstationState,
  resolveAudioAsset,
  resolveListeningRecord,
  saveWorkstationState,
  seedWorkstationState,
  type WorkstationSources,
  type WorkstationStorage,
} from '../src/features/workstation/index.js'

class MemoryStorage implements WorkstationStorage {
  readonly values = new Map<string, string>()

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value)
  }
}

function sources(): WorkstationSources {
  return {
    items: cloneSeedItems(),
    users: structuredClone(seedUsers),
    workspace: structuredClone(seedWorkspace),
  }
}

describe('Workstation store', () => {
  it('seeds one score with text, listening, and sound tracks plus coded silence', () => {
    const state = seedWorkstationState(sources())
    const score = state.scores[0]!

    expect(score.title).toBe('Recorrido de aguas y alturas')
    expect(score.tracks.map((track) => track.kind)).toEqual(['text', 'listening', 'sound'])
    expect(score.codedSilences).toHaveLength(1)
    expect(score.codedSilences[0]?.kind).toBe('coded_silence')
    expect(state.notes.length).toBeGreaterThan(0)
    state.notes.forEach(assertValidWorkstationNote)
    expect(assertValidListeningScore(score)).toBe(score)

    const textTrack = score.tracks.find((track) => track.kind === 'text')
    const listeningTrack = score.tracks.find((track) => track.kind === 'listening')
    const soundTrack = score.tracks.find((track) => track.kind === 'sound')
    expect(state.notes.some((note) => note.id === textTrack?.cues[0]?.noteId)).toBe(true)
    expect(
      resolveListeningRecord(sources().items, listeningTrack!.cues[0]!.listeningRecordId),
    ).toBeDefined()
    expect(resolveAudioAsset(sources().items, soundTrack!.cues[0]!.audioAssetId)).toBeDefined()
  })

  it('round-trips the workstation through one atomic versioned envelope', () => {
    const storage = new MemoryStorage()
    const seeded = seedWorkstationState(sources())

    saveWorkstationState(storage, seeded)

    expect(storage.getItem(WORKSTATION_STATE_STORAGE_KEY)).not.toBeNull()
    expect(storage.getItem(WORKSTATION_NOTES_STORAGE_KEY)).toBeNull()
    expect(storage.getItem(LISTENING_SCORES_STORAGE_KEY)).toBeNull()
    expect(storage.getItem(LISTENING_SCORE_RUNTIME_STORAGE_KEY)).toBeNull()
    expect(loadWorkstationState(storage, sources())).toEqual(seeded)
    expect(JSON.parse(storage.getItem(WORKSTATION_STATE_STORAGE_KEY)!).format).toBe(
      'cesta-workstation-state@0.3',
    )
  })

  it('salvages the remaining records and quarantines the envelope when one entry is invalid', () => {
    const storage = new MemoryStorage()
    const seeded = seedWorkstationState(sources())
    saveWorkstationState(storage, seeded)
    const envelope = JSON.parse(storage.getItem(WORKSTATION_STATE_STORAGE_KEY)!) as {
      notes: Array<Record<string, unknown>>
    }
    envelope.notes[0]!.revision = -1
    const raw = JSON.stringify(envelope)
    storage.setItem(WORKSTATION_STATE_STORAGE_KEY, raw)

    const report = createWorkstationRecoveryReport()
    const loaded = loadWorkstationState(storage, sources(), report)

    expect(loaded.notes).toHaveLength(seeded.notes.length - 1)
    expect(loaded.notes.some((note) => note.id === seeded.notes[0]!.id)).toBe(false)
    expect(loaded.scores).toEqual(seeded.scores)
    expect(report.droppedNotes).toBe(1)
    expect(report.quarantineKey).toBe(WORKSTATION_STATE_QUARANTINE_KEY)
    expect(storage.getItem(WORKSTATION_STATE_QUARANTINE_KEY)).toBe(raw)
  })

  it('quarantines an unreadable envelope before falling back to seeds', () => {
    const storage = new MemoryStorage()
    storage.setItem(WORKSTATION_STATE_STORAGE_KEY, '{not json')

    const report = createWorkstationRecoveryReport()
    const loaded = loadWorkstationState(storage, sources(), report)

    expect(loaded.scores.length).toBeGreaterThan(0)
    expect(report.quarantineKey).toBe(WORKSTATION_STATE_QUARANTINE_KEY)
    expect(storage.getItem(WORKSTATION_STATE_QUARANTINE_KEY)).toBe('{not json')
  })

  it('retains a cleared note and its score references across reload', () => {
    const storage = new MemoryStorage()
    const seeded = seedWorkstationState(sources())
    const blanked = structuredClone(seeded)
    blanked.notes[0]!.body = ''

    // A note cleared to blank mid-edit must not block saving everything else.
    expect(() => saveWorkstationState(storage, blanked)).not.toThrow()

    const loaded = loadWorkstationState(storage, sources())
    expect(loaded.notes.find((note) => note.id === seeded.notes[0]!.id)?.body).toBe('')
    expect(loaded.scores).toEqual(seeded.scores)
  })

  it('leaves the previous durable envelope unchanged if a save is invalid', () => {
    const storage = new MemoryStorage()
    const state = seedWorkstationState(sources())
    saveWorkstationState(storage, state)
    const before = storage.getItem(WORKSTATION_STATE_STORAGE_KEY)
    state.scores[0]!.durationMs = -1
    expect(() => saveWorkstationState(storage, state)).toThrow(/invalid records/)
    expect(storage.getItem(WORKSTATION_STATE_STORAGE_KEY)).toBe(before)
  })

  it('migrates the atomic v0.2 envelope with default mixer and automation channels', () => {
    const storage = new MemoryStorage()
    const seeded = seedWorkstationState(sources())
    const legacyScores = structuredClone(seeded.scores) as unknown as Array<Record<string, unknown>>
    for (const score of legacyScores) {
      const tracks = score.tracks as Array<Record<string, unknown>>
      for (const track of tracks) {
        if (track.kind !== 'sound') continue
        delete track.mixer
        delete track.automationLanes
      }
    }
    storage.setItem(
      LEGACY_WORKSTATION_STATE_STORAGE_KEY,
      JSON.stringify({
        format: 'cesta-workstation-state@0.2',
        notes: seeded.notes,
        scores: legacyScores,
        scoreRuntime: seeded.scoreRuntime,
      }),
    )

    const migrated = loadWorkstationState(storage, sources())
    const soundTrack = migrated.scores[0]!.tracks.find((track) => track.kind === 'sound')!
    expect(soundTrack.mixer).toEqual({ gainDb: 0, pan: 0, muted: false, solo: false })
    expect(soundTrack.automationLanes.map((lane) => lane.parameter)).toEqual(['volume', 'pan'])
    expect(assertValidListeningScore(migrated.scores[0]!)).toBe(migrated.scores[0])
  })

  it('uses one browser write so a failed save cannot create a mixed workstation generation', () => {
    const seeded = seedWorkstationState(sources())
    const writes: string[] = []
    const storage: WorkstationStorage = {
      getItem: () => null,
      setItem(key) {
        writes.push(key)
        throw new DOMException('Storage quota reached.', 'QuotaExceededError')
      },
    }

    expect(() => saveWorkstationState(storage, seeded)).toThrow(/Storage quota/)
    expect(writes).toEqual([WORKSTATION_STATE_STORAGE_KEY])
  })

  it('migrates legacy notes and audio layers without losing timing, fades, or gain state', () => {
    const storage = new MemoryStorage()
    const input = sources()
    const item = input.items.find((candidate) => candidate.audioAssets.length > 0)!
    const asset = item.audioAssets[0]!
    storage.setItem(
      LEGACY_NOTES_STORAGE_KEY,
      JSON.stringify([
        {
          id: 'legacy-note-1',
          title: 'Threshold memory',
          body: 'The room remains audible after the rehearsal ends.',
          projectId: item.projectId,
          createdAt: '2026-08-02T10:00:00.000Z',
          updatedAt: '2026-08-03T11:00:00.000Z',
        },
      ]),
    )
    storage.setItem(
      LEGACY_COMPOSITIONS_STORAGE_KEY,
      JSON.stringify([
        {
          id: 'legacy-composition-1',
          title: 'Legacy field score',
          projectId: item.projectId,
          createdAt: '2026-08-02T10:00:00.000Z',
          updatedAt: '2026-08-03T11:00:00.000Z',
          layers: [
            {
              id: 'legacy-layer-1',
              itemId: item.id,
              assetId: asset.id,
              startSeconds: 12.5,
              trimStartSeconds: 1.25,
              durationSeconds: 18.5,
              fadeInSeconds: 2,
              fadeOutSeconds: 3,
              gainDb: -4.5,
              muted: true,
              solo: false,
              normalized: true,
              normalizationGainDb: 1.75,
              color: '#607bb2',
            },
          ],
        },
      ]),
    )

    const state = loadWorkstationState(storage, input)
    const score = state.scores[0]!
    const soundTrack = score.tracks.find((track) => track.kind === 'sound')
    const cue = soundTrack!.cues[0]!

    expect(isStableId(state.notes[0]?.id)).toBe(true)
    expect(state.notes[0]).toMatchObject({
      title: 'Threshold memory',
      body: 'The room remains audible after the rehearsal ends.',
      workspaceId: input.workspace.id,
      projectId: item.projectId,
      revision: 1,
    })
    expect(score.title).toBe('Legacy field score')
    expect(score.codedSilences).toHaveLength(1)
    expect(cue).toMatchObject({
      audioAssetId: asset.id,
      startMs: 12_500,
      sourceStartMs: 1_250,
      sourceEndMs: 19_750,
      durationMs: 18_500,
      fadeIn: { durationMs: 2_000, curve: 'linear' },
      fadeOut: { durationMs: 3_000, curve: 'linear' },
    })
    expect(state.scoreRuntime[0]?.soundCues[0]).toMatchObject({
      cueId: cue.id,
      gainDb: -4.5,
      muted: true,
      solo: false,
      normalized: true,
      normalizationGainDb: 1.75,
      color: '#607bb2',
    })
    expect(assertValidListeningScore(score)).toBe(score)
  })

  it('falls back to deterministic seeds when current and legacy storage are malformed', () => {
    const storage = new MemoryStorage()
    storage.setItem(WORKSTATION_NOTES_STORAGE_KEY, '{not-json')
    storage.setItem(LISTENING_SCORES_STORAGE_KEY, JSON.stringify({ tracks: [] }))
    storage.setItem(LEGACY_NOTES_STORAGE_KEY, JSON.stringify([{ body: '' }]))
    storage.setItem(LEGACY_COMPOSITIONS_STORAGE_KEY, 'not-json')

    const first = loadWorkstationState(storage, sources())
    const second = loadWorkstationState(storage, sources())

    expect(first).toEqual(second)
    expect(first.notes.length).toBeGreaterThan(0)
    expect(first.scores[0]?.title).toBe('Recorrido de aguas y alturas')
  })

  it('resolves exact listening and audio sources across Items with an optional Item constraint', () => {
    const items = sources().items
    const listeningItem = items.find((item) => item.listeningRecords.length > 0)!
    const soundItem = items.find((item) => item.audioAssets.length > 0)!
    const recordId = listeningItem.listeningRecords[0]!.id
    const assetId = soundItem.audioAssets[0]!.id
    const wrongItemId = items.find((item) => item.id !== listeningItem.id)!.id

    expect(resolveListeningRecord(items, recordId)).toMatchObject({
      item: { id: listeningItem.id },
    })
    expect(resolveListeningRecord(items, recordId, wrongItemId)).toBeUndefined()
    expect(resolveAudioAsset(items, assetId, soundItem.id)).toMatchObject({
      item: { id: soundItem.id },
      asset: { id: assetId },
    })
    expect(
      resolveAudioAsset(items, 'urn:uuid:01980000-0000-7000-8000-ffffffffffff' as StableId),
    ).toBeUndefined()
  })
})
