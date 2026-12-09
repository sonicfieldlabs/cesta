import { describe, expect, it } from 'vitest'
import { takeEquipment, withCaptureDetails } from '../src/features/recorder/takeCapture.js'

const levelStats = { leqDbfs: -32.5, maxDbfs: -6.1, l90Dbfs: -48.2, weighting: 'A' as const }

describe('recorder take metadata on the desktop capture event', () => {
  it('records the microphone, level statistics with their weighting and the SPL offset', () => {
    expect(takeEquipment({ micLabel: 'Usb mic', levelStats, splOffsetDb: 94.2 })).toEqual({
      recorder: 'Cesta Field Recorder',
      microphones: 'Usb mic',
      levelStats,
      splOffsetDb: 94.2,
    })
    expect(takeEquipment({ micLabel: 'Built-in', levelStats: null, splOffsetDb: null })).toEqual({
      recorder: 'Cesta Field Recorder',
      microphones: 'Built-in',
    })
  })

  it('adds the take details to the event native ingest built from the file', () => {
    const ingested = {
      id: 'capture-1',
      equipment: { container: 'wav' },
      startedAt: undefined,
    }
    const merged = withCaptureDetails(ingested, {
      startedAt: {
        utc: '2026-12-07T05:30:00.000Z',
        timeZone: 'America/Bogota',
        source: 'user' as const,
        confirmed: true,
      },
      equipment: takeEquipment({ micLabel: 'Usb mic', levelStats, splOffsetDb: 94.2 }),
    })
    expect(merged).toMatchObject({
      id: 'capture-1',
      startedAt: {
        utc: '2026-12-07T05:30:00.000Z',
        timeZone: 'America/Bogota',
        source: 'user' as const,
        confirmed: true,
      },
      equipment: {
        container: 'wav',
        microphones: 'Usb mic',
        levelStats: { weighting: 'A' },
        splOffsetDb: 94.2,
      },
    })
    expect(withCaptureDetails(ingested, undefined)).toBe(ingested)
  })
})
