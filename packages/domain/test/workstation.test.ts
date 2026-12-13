import { describe, expect, it } from 'vitest'
import {
  assertValidListeningScore,
  assertValidWorkstationNote,
  collectListeningScoreIssues,
  collectWorkstationNoteIssues,
  createStableId,
  DomainInvariantError,
  SOUND_AUTOMATION_PARAMETERS,
  soundAutomationValueAt,
  WORKSTATION_TRACK_KINDS,
  type ListeningScore,
  type SoundTrack,
  type TextTrack,
  type TextTrackCue,
  type WorkstationNote,
} from '../src/index.js'

const workspaceId = createStableId(1_723_100_000_000)
const projectId = createStableId(1_723_100_000_001)
const userId = createStableId(1_723_100_000_002)
const noteId = createStableId(1_723_100_000_003)
const listeningRecordId = createStableId(1_723_100_000_004)
const audioAssetId = createStableId(1_723_100_000_005)

function noteFixture(): WorkstationNote {
  return {
    id: noteId,
    workspaceId,
    projectId,
    title: 'Attention score',
    body: 'Attend to the space between the two sounds.',
    language: 'en',
    tags: ['attention', 'memory'],
    createdByUserId: userId,
    createdAt: '2026-08-12T12:00:00.000Z',
    updatedAt: '2026-08-12T12:00:00.000Z',
    revision: 1,
  }
}

function scoreFixture(): ListeningScore {
  const scoreId = createStableId(1_723_100_001_000)
  const textTrackId = createStableId(1_723_100_001_001)
  const listeningTrackId = createStableId(1_723_100_001_002)
  const soundTrackId = createStableId(1_723_100_001_003)
  const volumeLaneId = createStableId(1_723_100_001_010)
  const panLaneId = createStableId(1_723_100_001_013)

  return {
    id: scoreId,
    workspaceId,
    projectId,
    title: 'Sound, place, memory, attention',
    description: 'A listening situation composed from three independent record types.',
    durationMs: 12_000,
    tracks: [
      {
        id: textTrackId,
        scoreId,
        kind: 'text',
        name: 'Text',
        order: 0,
        cues: [
          {
            id: createStableId(1_723_100_001_004),
            trackId: textTrackId,
            kind: 'text',
            order: 0,
            startMs: 0,
            durationMs: 2_000,
            noteId,
          },
        ],
      },
      {
        id: listeningTrackId,
        scoreId,
        kind: 'listening',
        name: 'Listening',
        order: 1,
        cues: [
          {
            id: createStableId(1_723_100_001_005),
            trackId: listeningTrackId,
            kind: 'listening',
            order: 0,
            startMs: 2_000,
            durationMs: 3_000,
            listeningRecordId,
          },
        ],
      },
      {
        id: soundTrackId,
        scoreId,
        kind: 'sound',
        name: 'Sound',
        order: 2,
        mixer: { gainDb: -2, pan: 0.15, muted: false, solo: false },
        automationLanes: [
          {
            id: volumeLaneId,
            trackId: soundTrackId,
            parameter: 'volume',
            interpolation: 'linear',
            order: 0,
            points: [
              {
                id: createStableId(1_723_100_001_011),
                laneId: volumeLaneId,
                order: 0,
                timeMs: 0,
                value: -12,
              },
              {
                id: createStableId(1_723_100_001_012),
                laneId: volumeLaneId,
                order: 1,
                timeMs: 4_000,
                value: 0,
              },
            ],
          },
          {
            id: panLaneId,
            trackId: soundTrackId,
            parameter: 'pan',
            interpolation: 'linear',
            order: 1,
            points: [],
          },
        ],
        cues: [
          {
            id: createStableId(1_723_100_001_006),
            trackId: soundTrackId,
            kind: 'sound',
            order: 0,
            startMs: 1_000,
            durationMs: 4_000,
            audioAssetId,
            sourceStartMs: 500,
            sourceEndMs: 4_500,
            fadeIn: { durationMs: 250, curve: 'qsin' },
            fadeOut: { durationMs: 500, curve: 'linear' },
          },
        ],
      },
    ],
    codedSilences: [
      {
        id: createStableId(1_723_100_001_007),
        scoreId,
        kind: 'coded_silence',
        label: 'Hold the absence',
        description: 'The score continues without substituting a silent Audio Asset.',
        order: 0,
        startMs: 6_000,
        durationMs: 2_000,
      },
    ],
    createdByUserId: userId,
    createdAt: '2026-08-12T12:00:00.000Z',
    updatedAt: '2026-08-12T12:00:00.000Z',
    revision: 1,
  }
}

describe('workstation record types', () => {
  it('defines only text, listening, and sound track kinds', () => {
    expect(WORKSTATION_TRACK_KINDS).toEqual(['text', 'listening', 'sound'])
    expect(SOUND_AUTOMATION_PARAMETERS).toEqual(['volume', 'pan'])
  })

  it('keeps coded silence separate and accepts a valid three-kind score', () => {
    const score = scoreFixture()

    expect(collectListeningScoreIssues(score)).toEqual([])
    expect(assertValidListeningScore(score)).toBe(score)
    expect(score.codedSilences[0]).toMatchObject({ kind: 'coded_silence' })
    expect(score.tracks.map((track) => track.cues[0]?.kind)).toEqual(['text', 'listening', 'sound'])
  })

  it('validates standalone Notes without treating them as Listening Records', () => {
    const note = noteFixture()
    expect(collectWorkstationNoteIssues(note)).toEqual([])
    expect(assertValidWorkstationNote(note)).toBe(note)

    const invalid = { ...note, body: ' ', tags: ['attention', 'attention'], revision: 0 }
    expect(collectWorkstationNoteIssues({ ...note, body: '' })).toEqual([])
    expect(collectWorkstationNoteIssues(invalid).join(' ')).toContain('tags must be unique')
    expect(() => assertValidWorkstationNote(invalid)).toThrowError(DomainInvariantError)

    const validAttachment = {
      id: createStableId(1_723_000_000_250),
      itemId: note.id,
      kind: 'image' as const,
      originalFilename: 'sketch.png',
      storageUri: 'browser-media://sketch',
      mimeType: 'image/png',
      fileSizeBytes: 512,
      sha256: 'c'.repeat(64),
      visibility: 'private' as const,
      order: 0,
      isCover: true,
      createdAt: '2026-08-12T12:00:00.000Z',
    }
    expect(collectWorkstationNoteIssues({ ...note, attachments: [validAttachment] })).toEqual([])

    const badAttachmentsNote = {
      ...note,
      attachments: [
        { ...validAttachment, sha256: 'not-a-hash', fileSizeBytes: -5, width: 0 },
        {
          ...validAttachment,
          id: createStableId(1_723_000_000_251),
          itemId: createStableId(1_723_000_000_252),
          order: -1,
          isCover: true,
        },
      ],
    }
    const attachmentIssues = collectWorkstationNoteIssues(badAttachmentsNote).join(' ')
    expect(attachmentIssues).toContain('SHA-256 checksum')
    expect(attachmentIssues).toContain('invalid file size')
    expect(attachmentIssues).toContain('dimensions must be positive integers')
    expect(attachmentIssues).toContain('points to a different Workstation Note')
    expect(attachmentIssues).toContain('non-negative integer')
    expect(attachmentIssues).toContain('more than one Media Attachment as cover')
  })
})

describe('Listening Score invariants', () => {
  it('requires non-negative whole-millisecond timing and positive durations', () => {
    const score = scoreFixture()
    const textTrack = score.tracks[0] as TextTrack
    textTrack.cues[0]!.startMs = -1
    textTrack.cues[0]!.durationMs = 0
    score.codedSilences[0]!.startMs = 1.5
    score.codedSilences[0]!.durationMs = -10
    score.durationMs = 0

    const issues = collectListeningScoreIssues(score).join(' ')
    expect(issues).toContain('start must be a non-negative whole millisecond')
    expect(issues).toContain('duration must be a positive whole millisecond')
    expect(() => assertValidListeningScore(score)).toThrowError(DomainInvariantError)
  })

  it('rejects cues whose kind or parent does not match their Track', () => {
    const score = scoreFixture()
    const textTrack = score.tracks[0] as TextTrack
    const soundTrack = score.tracks[2] as SoundTrack
    const soundCue = structuredClone(soundTrack.cues[0]!)
    textTrack.cues = [soundCue as unknown as TextTrackCue]

    const issues = collectListeningScoreIssues(score).join(' ')
    expect(issues).toContain('points to a different Track')
    expect(issues).toContain('kind sound is incompatible with text Track')
  })

  it('requires aggregate IDs and sibling orders to be unique and ordered', () => {
    const score = scoreFixture()
    const textTrack = score.tracks[0] as TextTrack
    const listeningTrack = score.tracks[1]!
    listeningTrack.id = textTrack.id
    listeningTrack.order = textTrack.order
    listeningTrack.cues[0]!.id = textTrack.cues[0]!.id
    textTrack.cues.push({
      ...textTrack.cues[0]!,
      id: createStableId(1_723_100_001_009),
    })
    score.codedSilences.push({
      ...score.codedSilences[0]!,
      id: createStableId(1_723_100_001_008),
      label: 'Another coded absence',
    })

    const issues = collectListeningScoreIssues(score).join(' ')
    expect(issues).toContain('repeats the ID')
    expect(issues).toContain('Track order 0 is repeated')
    expect(issues).toContain(`Cue in Track ${textTrack.id} order 0 is repeated`)
    expect(issues).toContain('Coded Silence order 0 is repeated')
  })

  it('rejects invalid source ranges and fades', () => {
    const score = scoreFixture()
    const soundTrack = score.tracks[2] as SoundTrack
    const cue = soundTrack.cues[0]!
    cue.sourceStartMs = -100
    cue.sourceEndMs = 2_000
    cue.fadeIn = { durationMs: 5_000, curve: 'linear' }
    cue.fadeOut = { durationMs: 2_000, curve: 'exp' }

    const issues = collectListeningScoreIssues(score).join(' ')
    expect(issues).toContain('source start must be a non-negative whole millisecond')
    expect(issues).toContain('duration must match its source range')
    expect(issues).toContain('fade-in must fit within the cue duration')
    expect(issues).toContain('fades must not overlap')
  })

  it('keeps every timed entity inside the score duration', () => {
    const score = scoreFixture()
    score.durationMs = 6_500

    expect(collectListeningScoreIssues(score).join(' ')).toContain(
      'extends beyond the Listening Score duration',
    )
  })

  it('validates mixer and automation ranges, parents, ordering, and unique times', () => {
    const score = scoreFixture()
    const soundTrack = score.tracks[2] as SoundTrack
    soundTrack.mixer.pan = 1.5
    const volumeLane = soundTrack.automationLanes[0]!
    volumeLane.points[1]!.timeMs = volumeLane.points[0]!.timeMs
    volumeLane.points[1]!.value = 18
    volumeLane.points[1]!.laneId = soundTrack.automationLanes[1]!.id

    const issues = collectListeningScoreIssues(score).join(' ')
    expect(issues).toContain('mixer pan must be between -1 and 1')
    expect(issues).toContain('repeats point time')
    expect(issues).toContain('volume value must be between -60 and 12 dB')
    expect(issues).toContain('points to a different Automation Lane')
  })

  it('evaluates automation linearly and holds its endpoints', () => {
    const score = scoreFixture()
    const lane = (score.tracks[2] as SoundTrack).automationLanes[0]!

    expect(soundAutomationValueAt(lane, -1)).toBe(-12)
    expect(soundAutomationValueAt(lane, 2_000)).toBe(-6)
    expect(soundAutomationValueAt(lane, 8_000)).toBe(0)
    expect(soundAutomationValueAt({ points: [] }, 2_000, -3)).toBe(-3)
  })
})
