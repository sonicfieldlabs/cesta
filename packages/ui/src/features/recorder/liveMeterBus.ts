import type { LiveMeterReading } from './recorderEngine.js'

export type RecorderMeterPhase = 'idle' | 'monitoring' | 'recording' | 'paused' | 'review'

export interface LiveMeterBus {
  emit: (reading: LiveMeterReading) => void
  subscribe: (listener: (reading: LiveMeterReading) => void) => () => void
}

export function createLiveMeterBus(): LiveMeterBus {
  const listeners = new Set<(reading: LiveMeterReading) => void>()
  return {
    emit(reading) {
      for (const listener of listeners) listener(reading)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export function formatRecorderClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = String(totalSec % 60).padStart(2, '0')
  return hours > 0
    ? `${hours}:${String(mins).padStart(2, '0')}:${secs}`
    : `${String(mins).padStart(2, '0')}:${secs}`
}
