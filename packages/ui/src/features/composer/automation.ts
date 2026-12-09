import {
  SOUND_AUTOMATION_LIMITS,
  soundAutomationValueAt,
  type SoundAutomationLane,
  type SoundAutomationParameter,
  type SoundAutomationPoint,
  type SoundTrack,
} from '@cesta/domain'

export interface EvaluatedSoundTrackMix {
  gainDb: number
  pan: number
}

export function evaluateSoundTrackMix(track: SoundTrack, timeMs: number): EvaluatedSoundTrackMix {
  const volumeLane = automationLane(track, 'volume')
  const panLane = automationLane(track, 'pan')
  return {
    gainDb: clamp(
      track.mixer.gainDb + soundAutomationValueAt(volumeLane ?? { points: [] }, timeMs, 0),
      SOUND_AUTOMATION_LIMITS.volume.min,
      SOUND_AUTOMATION_LIMITS.volume.max,
    ),
    pan: clamp(
      track.mixer.pan + soundAutomationValueAt(panLane ?? { points: [] }, timeMs, 0),
      SOUND_AUTOMATION_LIMITS.pan.min,
      SOUND_AUTOMATION_LIMITS.pan.max,
    ),
  }
}

export function automationLane(
  track: SoundTrack,
  parameter: SoundAutomationParameter,
): SoundAutomationLane | undefined {
  return track.automationLanes.find((lane) => lane.parameter === parameter)
}

export function sortAutomationPoints(
  points: readonly SoundAutomationPoint[],
): SoundAutomationPoint[] {
  return [...points]
    .sort((left, right) => left.timeMs - right.timeMs || left.order - right.order)
    .map((point, order) => ({ ...point, order }))
}

export function automationValueFromVerticalRatio(
  parameter: SoundAutomationParameter,
  ratio: number,
): number {
  const limits = SOUND_AUTOMATION_LIMITS[parameter]
  const bounded = clamp(ratio, 0, 1)
  return round(limits.max - bounded * (limits.max - limits.min), parameter)
}

export function automationValueToVerticalPercent(
  parameter: SoundAutomationParameter,
  value: number,
): number {
  const limits = SOUND_AUTOMATION_LIMITS[parameter]
  const bounded = clamp(value, limits.min, limits.max)
  return ((limits.max - bounded) / (limits.max - limits.min)) * 100
}

export function automationValueLabel(parameter: SoundAutomationParameter, value: number): string {
  if (parameter === 'volume') {
    const rounded = Math.round(value * 10) / 10
    return `${rounded >= 0 ? '+' : ''}${rounded} dB`
  }
  if (Math.abs(value) < 0.005) return 'C'
  return `${value < 0 ? 'L' : 'R'}${Math.round(Math.abs(value) * 100)}`
}

function round(value: number, parameter: SoundAutomationParameter): number {
  const precision = parameter === 'volume' ? 10 : 100
  return Math.round(value * precision) / precision
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
