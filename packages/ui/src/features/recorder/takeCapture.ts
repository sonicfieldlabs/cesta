import type { CaptureEvent } from '@cesta/domain'
import type { FieldTake } from './recorderEngine.js'

/** What the capture event records about a recorder take, on every runtime. */
export function takeEquipment(
  take: Pick<FieldTake, 'micLabel' | 'levelStats' | 'splOffsetDb'>,
): CaptureEvent['equipment'] {
  return {
    recorder: 'Cesta Field Recorder',
    microphones: take.micLabel,
    ...(take.levelStats ? { levelStats: take.levelStats } : {}),
    ...(take.splOffsetDb !== null ? { splOffsetDb: take.splOffsetDb } : {}),
  }
}

export type CaptureDetails = Pick<CaptureEvent, 'equipment'> &
  Partial<Pick<CaptureEvent, 'startedAt'>>

/**
 * Adds what the recorder knows to a capture event native ingest built from the file alone: the
 * recorder's values win over the empty ones ingest writes, and fields ingest set stay.
 */
export function withCaptureDetails<Event extends Pick<CaptureEvent, 'equipment' | 'startedAt'>>(
  event: Event,
  details: CaptureDetails | undefined,
): Event {
  if (!details) return event
  return {
    ...event,
    ...(details.startedAt ? { startedAt: details.startedAt } : {}),
    equipment: { ...event.equipment, ...details.equipment },
  }
}
