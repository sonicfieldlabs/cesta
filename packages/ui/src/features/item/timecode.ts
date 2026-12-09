const TIMECODE_PART = /^\d+(\.\d+)?$/

export function parseTimecode(value: string): number | undefined {
  const parts = value.trim().split(':')
  if (parts.length < 1 || parts.length > 3 || parts.some((part) => part.trim() === '')) {
    return undefined
  }
  // Restrict parts to plain decimal notation; Number() would also accept
  // hex ('0x10') and exponent ('1e2') forms here.
  if (parts.some((part) => !TIMECODE_PART.test(part.trim()))) return undefined
  const numbers = parts.map(Number)
  if (numbers.some((part) => !Number.isFinite(part) || part < 0)) return undefined
  const seconds = numbers.at(-1)!
  if (parts.length > 1 && seconds >= 60) return undefined
  const minutes = parts.length > 1 ? numbers.at(-2)! : 0
  if (parts.length === 3 && minutes >= 60) return undefined
  const hours = parts.length === 3 ? numbers[0]! : 0
  return Math.round((hours * 3_600 + minutes * 60 + seconds) * 1_000)
}

export function formatTimecode(milliseconds: number): string {
  const safe = Math.max(0, Math.round(milliseconds))
  const hours = Math.floor(safe / 3_600_000)
  const minutes = Math.floor((safe % 3_600_000) / 60_000)
  const seconds = Math.floor((safe % 60_000) / 1_000)
  const millis = safe % 1_000
  const clock = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`
  return hours > 0 ? `${hours}:${clock}` : clock
}
