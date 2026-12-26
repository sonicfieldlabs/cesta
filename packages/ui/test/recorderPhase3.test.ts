// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  averageCalibrationReadings,
  CALIBRATION_MAX_SPREAD_DB,
  parseReferenceSpl,
} from '../src/features/recorder/levels.js'
import { effectiveRecordingChannels } from '../src/features/recorder/recorderEngine.js'
import { frequencyToSlider, sliderToFrequency } from '../src/features/item/audioEq.js'

describe('recorder channels', () => {
  it('records mono when a stereo take is asked of a mono input', () => {
    expect(effectiveRecordingChannels(2, 1)).toBe(1)
    expect(effectiveRecordingChannels(2, 2)).toBe(2)
    expect(effectiveRecordingChannels(1, 2)).toBe(1)
    // Before the input reports its channels, the request stands.
    expect(effectiveRecordingChannels(2, 0)).toBe(2)
  })
})

describe('SPL calibration window', () => {
  it('requires an explicit finite reference in the supported range', () => {
    for (const value of ['', '   ', 'NaN', 'Infinity', '94dB', '-1', '0', '0.99', '160.1']) {
      expect(parseReferenceSpl(value)).toBeNull()
    }
    for (const value of [1, 94.5, 160]) expect(parseReferenceSpl(String(value))).toBe(value)
  })

  it('power-averages steady A-weighted readings', () => {
    const result = averageCalibrationReadings([-30, -30.5, -29.5, -30])
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.dbfsA).toBeCloseTo(-29.99, 1)
  })

  it('refuses unweighted readings, silence and an unsteady reference', () => {
    expect(averageCalibrationReadings([-30, null, -30])).toEqual({
      ok: false,
      reason: 'unweighted',
    })
    expect(averageCalibrationReadings([-90, -90, -90])).toEqual({ ok: false, reason: 'silent' })
    expect(averageCalibrationReadings([])).toEqual({ ok: false, reason: 'silent' })
    expect(averageCalibrationReadings([-30, -30 - CALIBRATION_MAX_SPREAD_DB - 0.5])).toEqual({
      ok: false,
      reason: 'unsteady',
    })
  })
})

describe('logarithmic EQ frequency sliders', () => {
  it('spreads decades evenly and round-trips frequencies', () => {
    expect(frequencyToSlider(20, 20, 20_000)).toBe(0)
    expect(frequencyToSlider(200, 20, 20_000)).toBe(333)
    expect(frequencyToSlider(2_000, 20, 20_000)).toBe(667)
    expect(frequencyToSlider(20_000, 20, 20_000)).toBe(1000)
    for (const hz of [31.5, 125, 1_000, 8_000]) {
      const back = sliderToFrequency(frequencyToSlider(hz, 20, 20_000), 20, 20_000)
      expect(Math.abs(back - hz) / hz).toBeLessThan(0.01)
    }
  })
})
