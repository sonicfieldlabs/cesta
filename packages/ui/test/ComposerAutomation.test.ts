import { describe, expect, it } from 'vitest'
import { createStableId, type SoundTrack } from '@cesta/domain'
import {
  automationValueFromVerticalRatio,
  automationValueLabel,
  automationValueToVerticalPercent,
  evaluateSoundTrackMix,
  sortAutomationPoints,
} from '../src/features/composer/automation.js'

function soundTrack(): SoundTrack {
  const scoreId = createStableId(1_723_200_000_000)
  const trackId = createStableId(1_723_200_000_001)
  const volumeLaneId = createStableId(1_723_200_000_002)
  const panLaneId = createStableId(1_723_200_000_003)
  return {
    id: trackId,
    scoreId,
    kind: 'sound',
    name: 'Field left',
    order: 0,
    mixer: { gainDb: -3, pan: 0.1, muted: false, solo: false },
    automationLanes: [
      {
        id: volumeLaneId,
        trackId,
        parameter: 'volume',
        interpolation: 'linear',
        order: 0,
        points: [
          {
            id: createStableId(1_723_200_000_004),
            laneId: volumeLaneId,
            order: 0,
            timeMs: 0,
            value: -6,
          },
          {
            id: createStableId(1_723_200_000_005),
            laneId: volumeLaneId,
            order: 1,
            timeMs: 10_000,
            value: 0,
          },
        ],
      },
      {
        id: panLaneId,
        trackId,
        parameter: 'pan',
        interpolation: 'linear',
        order: 1,
        points: [
          {
            id: createStableId(1_723_200_000_006),
            laneId: panLaneId,
            order: 0,
            timeMs: 0,
            value: -0.5,
          },
          {
            id: createStableId(1_723_200_000_007),
            laneId: panLaneId,
            order: 1,
            timeMs: 10_000,
            value: 0.5,
          },
        ],
      },
    ],
    cues: [],
  }
}

describe('Composer automation helpers', () => {
  it('combines static mixer trim with interpolated volume and pan automation', () => {
    expect(evaluateSoundTrackMix(soundTrack(), 5_000)).toEqual({ gainDb: -6, pan: 0.1 })
  })

  it('sorts points deterministically and rewrites contiguous orders', () => {
    const points = soundTrack().automationLanes[0]!.points
    expect(sortAutomationPoints([points[1]!, points[0]!]).map((point) => point.order)).toEqual([
      0, 1,
    ])
    expect(sortAutomationPoints([points[1]!, points[0]!]).map((point) => point.timeMs)).toEqual([
      0, 10_000,
    ])
  })

  it('maps lane geometry and labels to bounded domain values', () => {
    expect(automationValueFromVerticalRatio('pan', 0)).toBe(1)
    expect(automationValueFromVerticalRatio('pan', 1)).toBe(-1)
    expect(automationValueToVerticalPercent('volume', -24)).toBeCloseTo(50)
    expect(automationValueLabel('pan', -0.42)).toBe('L42')
    expect(automationValueLabel('volume', 1.25)).toBe('+1.3 dB')
  })
})
