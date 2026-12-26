import {
  applyCodedSilence,
  playMix,
  mixScore,
  ScoreCapacityError,
} from '../src/features/composer/scoreClock.js'
import { describe, expect, it, vi } from 'vitest'
import {
  createStableId,
  type ListeningScore,
  type SoundTrack,
  type SoundTrackCue,
  type StableId,
} from '@cesta/domain'
import { cloneSeedItems } from '@cesta/testing'
import type { SoundCueRuntime } from '../src/features/workstation/store.js'
import {
  collectScoreReferences,
  listeningReferenceEntries,
  cueIsAudible,
  soundCueIsAudible,
  soundCueVolume,
  trackIsAudible,
} from '../src/features/composer/playback.js'

const scoreId = createStableId(1_723_300_000_000)
const trackId = createStableId(1_723_300_000_001)
const cueId = createStableId(1_723_300_000_002)

function soundCue(overrides: Partial<SoundTrackCue> = {}): SoundTrackCue {
  return {
    id: cueId,
    trackId,
    kind: 'sound',
    order: 0,
    startMs: 1_000,
    durationMs: 10_000,
    audioAssetId: createStableId(1_723_300_000_003),
    sourceStartMs: 0,
    sourceEndMs: 10_000,
    ...overrides,
  }
}

function cueRuntime(overrides: Partial<SoundCueRuntime> = {}): SoundCueRuntime {
  return { cueId, gainDb: 0, muted: false, solo: false, normalized: false, ...overrides }
}

function soundTrack(overrides: Partial<SoundTrack['mixer']> = {}): SoundTrack {
  return {
    id: trackId,
    scoreId,
    kind: 'sound',
    name: 'Sound',
    order: 0,
    mixer: { gainDb: 0, pan: 0, muted: false, solo: false, ...overrides },
    automationLanes: [],
    cues: [],
  }
}

function audibleState() {
  return {
    playheadMs: 2_000,
    trackAudible: true,
    codedSilenceActive: false,
    assetResolved: true,
  }
}

describe.each([44_100, 48_000, 96_000])('coded silence at %i Hz', (sampleRate) => {
  it.each([1, 3, 6, 7, 100])(
    'keeps every authored sample quiet for %i ms in both channels',
    (durationMs) => {
      const channels = [0.5, -0.25].map((level) => new Float32Array(sampleRate).fill(level))
      const start = Math.ceil((200 * sampleRate) / 1000)
      const end = Math.ceil(((200 + durationMs) * sampleRate) / 1000)
      applyCodedSilence(
        {
          sampleRate,
          length: sampleRate,
          numberOfChannels: 2,
          getChannelData: (i) => channels[i]!,
        },
        [{ startMs: 200, durationMs }],
      )
      for (const data of channels) {
        expect(data.subarray(start, end).every((value) => value === 0)).toBe(true)
        expect(data.findIndex((value) => value === 0)).toBe(start)
        expect(data.lastIndexOf(0)).toBe(end - 1)
        expect(data.filter((value) => value === 0)).toHaveLength(end - start)
        expect(Math.abs(data[start - 1]!)).toBeLessThan(0.001)
        expect(Math.abs(data[end]!)).toBeLessThan(0.001)
      }
    },
  )

  it('merges unsorted touching and overlapping ranges, clipping at both ends and fading short gaps once', () => {
    const data = new Float32Array(sampleRate).fill(1)
    const silences = [
      { startMs: 4, durationMs: 4 },
      { startMs: 995, durationMs: 10 },
      { startMs: -1, durationMs: 5 },
      { startMs: 7, durationMs: 3 },
      { startMs: 11, durationMs: 1 },
    ]
    applyCodedSilence(
      { sampleRate, length: sampleRate, numberOfChannels: 1, getChannelData: () => data },
      silences,
    )
    const start = Math.ceil((10 * sampleRate) / 1000)
    const end = Math.ceil((11 * sampleRate) / 1000)
    expect(data.slice(0, start).every((value) => value === 0)).toBe(true)
    expect(data.slice(end, Math.ceil((12 * sampleRate) / 1000)).every((value) => value === 0)).toBe(
      true,
    )
    expect(data.slice(Math.ceil((995 * sampleRate) / 1000)).every((value) => value === 0)).toBe(
      true,
    )
    expect(data[sampleRate / 2]).toBe(1)
    for (let i = start; i < end; i++) {
      const distance = Math.min(i - start + 1, end - i)
      const gain = 0.5 * (1 - Math.cos((Math.PI * distance) / (Math.round(0.003 * sampleRate) + 1)))
      expect(data[i]).toBeCloseTo(gain, 6)
      expect(data[i]).toBeGreaterThan(0)
    }
    expect(silences[0]?.startMs).toBe(4)
  })
})

describe('audio clock transport', () => {
  function clock(sampleRate = 48_000) {
    const source = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      loop: false,
    }
    const context = { currentTime: 3, sampleRate, createBufferSource: () => source }
    const play = (offset: number, loop = false) =>
      playMix(
        context as unknown as AudioContext,
        { duration: 5, sampleRate } as AudioBuffer,
        offset,
        loop,
        vi.fn(),
      )
    return { context, source, play }
  }
  it('schedules a seek with a 25 ms lead and ignores frame stalls', () => {
    const { context, source, play } = clock()
    const mix = play(500)
    expect(source.start).toHaveBeenCalledWith(3.025, 0.5)
    expect(mix.position()).toBe(500)
    context.currentTime = 6.025
    expect(mix.position()).toBeCloseTo(3500)
    context.currentTime = 20
    expect(mix.position()).toBe(5000)
    mix.stop()
    expect(source.stop).toHaveBeenCalledOnce()
    expect(source.disconnect).toHaveBeenCalledOnce()
  })
  it('starts a 44.1 kHz loop and seek on complete frames', () => {
    const { source, play } = clock(44_100)
    const mix = play(101, true)
    expect(source.start).toHaveBeenCalledWith((3 * 44_100 + 1103) / 44_100, 4455 / 44_100)
    expect(mix.position()).toBeCloseTo(4455 / 44.1)
  })
  it('loops in the audio engine and tracks the position over multiple cycles', () => {
    const { context, source, play } = clock()
    const mix = play(4000, true)
    expect(source.loop).toBe(true)
    context.currentTime = 16.025
    expect(mix.position()).toBeCloseTo(2000)
  })
  it('rejects an oversized timeline before allocating an audio graph', async () => {
    const score = { durationMs: 3600000, tracks: [] } as unknown as ListeningScore
    await expect(
      mixScore(score, vi.fn(), vi.fn(), new AbortController().signal),
    ).rejects.toBeInstanceOf(ScoreCapacityError)
  })
  it('applies stored curve shapes in both directions', () => {
    const cue = soundCue({
      fadeIn: { durationMs: 1000, curve: 'qsin' },
      fadeOut: { durationMs: 1000, curve: 'exp' },
    })
    expect(soundCueVolume(cue, cueRuntime(), 500, 0)).toBeCloseTo(Math.SQRT1_2)
    expect(soundCueVolume(cue, cueRuntime(), cue.durationMs - 500, 0)).toBeCloseTo(
      Math.pow(0.1, 2.5),
    )
  })
})

describe('soundCueIsAudible', () => {
  it('is inaudible when the referenced asset cannot be resolved', () => {
    expect(soundCueIsAudible(soundCue(), cueRuntime(), audibleState())).toBe(true)
    expect(
      soundCueIsAudible(soundCue(), cueRuntime(), { ...audibleState(), assetResolved: false }),
    ).toBe(false)
  })

  it('lets an active coded silence override an otherwise audible cue', () => {
    expect(
      soundCueIsAudible(soundCue(), cueRuntime(), {
        ...audibleState(),
        codedSilenceActive: true,
      }),
    ).toBe(false)
  })

  it('treats cue windows as start-inclusive and end-exclusive', () => {
    expect(
      soundCueIsAudible(soundCue(), cueRuntime(), { ...audibleState(), playheadMs: 999 }),
    ).toBe(false)
    expect(
      soundCueIsAudible(soundCue(), cueRuntime(), { ...audibleState(), playheadMs: 1_000 }),
    ).toBe(true)
    expect(
      soundCueIsAudible(soundCue(), cueRuntime(), { ...audibleState(), playheadMs: 11_000 }),
    ).toBe(false)
  })

  it('ignores cue-level solo while honoring cue mute and track state', () => {
    // A migrated solo:true cue must not silence its unsoloed neighbors.
    expect(cueIsAudible(cueRuntime({ solo: true }))).toBe(true)
    expect(cueIsAudible(cueRuntime({ solo: false }))).toBe(true)
    expect(cueIsAudible(cueRuntime({ muted: true, solo: true }))).toBe(false)
    expect(soundCueIsAudible(soundCue(), cueRuntime({ muted: true }), audibleState())).toBe(false)
    expect(
      soundCueIsAudible(soundCue(), cueRuntime(), { ...audibleState(), trackAudible: false }),
    ).toBe(false)
  })

  it('honors track-level mixer solo exactly as before', () => {
    expect(trackIsAudible(soundTrack({ solo: true }), true)).toBe(true)
    expect(trackIsAudible(soundTrack({ solo: false }), true)).toBe(false)
    expect(trackIsAudible(soundTrack({ solo: false }), false)).toBe(true)
    expect(trackIsAudible(soundTrack({ muted: true, solo: true }), true)).toBe(false)
  })
})

describe('soundCueVolume', () => {
  it('applies the normalization preview only when normalization is on', () => {
    const cue = soundCue()
    const stored = cueRuntime({ normalized: false, normalizationGainDb: -6 })
    expect(soundCueVolume(cue, stored, 5_000, 0)).toBe(1)
    const applied = cueRuntime({ normalized: true, normalizationGainDb: -6 })
    expect(soundCueVolume(cue, applied, 5_000, 0)).toBeCloseTo(Math.pow(10, -6 / 20))
  })

  it('keeps fade math unchanged at cue boundaries', () => {
    const cue = soundCue({
      fadeIn: { durationMs: 2_000, curve: 'linear' },
      fadeOut: { durationMs: 2_000, curve: 'linear' },
    })
    const runtime = cueRuntime()
    expect(soundCueVolume(cue, runtime, 0, 0)).toBe(0)
    expect(soundCueVolume(cue, runtime, 1_000, 0)).toBeCloseTo(0.5)
    expect(soundCueVolume(cue, runtime, 5_000, 0)).toBe(1)
    expect(soundCueVolume(cue, runtime, 9_000, 0)).toBeCloseTo(0.5)
    expect(soundCueVolume(cue, runtime, 10_000, 0)).toBe(0)
    expect(soundCueVolume(cue, runtime, 5_000, -6)).toBeCloseTo(Math.pow(10, -6 / 20))
  })
})

describe('collectScoreReferences', () => {
  it('keeps superseded Listening IDs resolvable for existing score cues', () => {
    const item = cloneSeedItems().find((candidate) => candidate.listeningRecords.length > 0)!
    const earlier = item.listeningRecords[0]!
    const current = {
      ...earlier,
      id: createStableId(1_723_300_000_099),
      revisesRecordId: earlier.id,
      body: 'Revised listening',
    }
    item.listeningRecords = [earlier, current]
    const entries = listeningReferenceEntries([item])
    expect(entries.get(earlier.id)?.record.body).toBe(earlier.body)
    expect(entries.get(current.id)?.record.body).toBe('Revised listening')
    const now = new Date().toISOString()
    const listeningTrackId = createStableId(1_723_300_000_100)
    const score: ListeningScore = {
      id: scoreId,
      workspaceId: createStableId(1_723_300_000_101),
      title: 'Historical Listening score',
      durationMs: 10_000,
      tracks: [
        {
          id: listeningTrackId,
          scoreId,
          kind: 'listening',
          name: 'Listening',
          order: 0,
          cues: [
            {
              id: createStableId(1_723_300_000_102),
              trackId: listeningTrackId,
              kind: 'listening',
              order: 0,
              startMs: 0,
              durationMs: 5_000,
              listeningRecordId: earlier.id,
            },
          ],
        },
      ],
      codedSilences: [],
      createdByUserId: createStableId(1_723_300_000_103),
      createdAt: now,
      updatedAt: now,
      revision: 1,
    }
    expect(
      collectScoreReferences(score, {
        resolveNote: () => undefined,
        resolveListeningRecord: (id) => entries.get(id)?.record,
        resolveAudioAsset: () => undefined,
      }).listeningRecords,
    ).toEqual([earlier])
  })

  it('collects deduped references across every track of each kind', () => {
    const items = cloneSeedItems()
    const soundItem = items.find((item) => item.audioAssets.length > 0)!
    const asset = soundItem.audioAssets[0]!
    const listeningItem = items.find((item) => item.listeningRecords.length > 0)!
    const record = listeningItem.listeningRecords[0]!
    const now = new Date().toISOString()
    const note = {
      id: createStableId(1_723_300_000_010),
      workspaceId: createStableId(1_723_300_000_011),
      body: 'Listening note',
      language: 'en' as const,
      tags: [],
      createdByUserId: createStableId(1_723_300_000_012),
      createdAt: now,
      updatedAt: now,
      revision: 1,
    }
    const missingId = createStableId(1_723_300_000_013)
    const textCue = (id: StableId, ownTrackId: StableId, noteId: StableId) => ({
      id,
      trackId: ownTrackId,
      kind: 'text' as const,
      order: 0,
      startMs: 0,
      durationMs: 1_000,
      noteId,
    })
    const trackIds = Array.from({ length: 6 }, (_, index) =>
      createStableId(1_723_300_000_020 + index),
    ) as [StableId, StableId, StableId, StableId, StableId, StableId]
    const score: ListeningScore = {
      id: scoreId,
      workspaceId: createStableId(1_723_300_000_011),
      title: 'Score',
      durationMs: 60_000,
      tracks: [
        {
          id: trackIds[0],
          scoreId,
          kind: 'text',
          name: 'Text',
          order: 0,
          cues: [textCue(createStableId(1_723_300_000_030), trackIds[0], note.id)],
        },
        {
          id: trackIds[1],
          scoreId,
          kind: 'text',
          name: 'Text 2',
          order: 1,
          cues: [
            textCue(createStableId(1_723_300_000_031), trackIds[1], note.id),
            textCue(createStableId(1_723_300_000_032), trackIds[1], missingId),
          ],
        },
        {
          id: trackIds[2],
          scoreId,
          kind: 'listening',
          name: 'Listening',
          order: 2,
          cues: [
            {
              id: createStableId(1_723_300_000_033),
              trackId: trackIds[2],
              kind: 'listening',
              order: 0,
              startMs: 0,
              durationMs: 1_000,
              listeningRecordId: record.id,
            },
          ],
        },
        {
          id: trackIds[3],
          scoreId,
          kind: 'listening',
          name: 'Listening 2',
          order: 3,
          cues: [
            {
              id: createStableId(1_723_300_000_034),
              trackId: trackIds[3],
              kind: 'listening',
              order: 0,
              startMs: 2_000,
              durationMs: 1_000,
              listeningRecordId: record.id,
            },
          ],
        },
        {
          ...soundTrack(),
          id: trackIds[4],
          order: 4,
          cues: [soundCue({ trackId: trackIds[4], audioAssetId: asset.id })],
        },
        {
          ...soundTrack(),
          id: trackIds[5],
          name: 'Sound 2',
          order: 5,
          cues: [
            soundCue({
              id: createStableId(1_723_300_000_035),
              trackId: trackIds[5],
              audioAssetId: asset.id,
            }),
          ],
        },
      ],
      codedSilences: [],
      createdByUserId: createStableId(1_723_300_000_012),
      createdAt: now,
      updatedAt: now,
      revision: 1,
    }

    const references = collectScoreReferences(score, {
      resolveNote: (id) => (id === note.id ? note : undefined),
      resolveListeningRecord: (id) => (id === record.id ? record : undefined),
      resolveAudioAsset: (id) => (id === asset.id ? asset : undefined),
    })
    expect(references.notes).toEqual([note])
    expect(references.listeningRecords).toEqual([record])
    expect(references.audioAssets).toEqual([asset])
  })
})
