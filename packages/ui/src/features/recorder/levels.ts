// Live acoustic metrology for Cesta's Field Recorder:
// dBFS metering, IEC 61672 A-weighting digital biquad cascade, Leq/Lmax/L90
// take statistics, and per-microphone SPL calibration offset storage.

export const FLOOR_DB = -90

export interface AWeightingFilter {
  sections: Array<[number, number, number, number, number]>
  gain: number
}

export interface SpectrumBand {
  id: 'low' | 'mid' | 'high' | 'air'
  label: { readonly en: string; readonly es: string }
  fromHz: number
  toHz: number
  db: number | null
}

export interface LevelStatsSummary {
  leqDbfs: number
  maxDbfs: number
  l90Dbfs: number
  /** 'A' when every block was A-weighted; 'none' when any block fell back to unweighted RMS. */
  weighting: 'A' | 'none'
}

export interface MicCalibration {
  micLabel: string
  offsetDb: number
  referenceSplDb: number
  calibratedAt: string
  /** Weighting of the reading the offset was taken from. Older records carry none (A). */
  weighting?: 'A'
  /** Seconds the reading was averaged over. */
  windowSeconds?: number
}

/** Input limits for the approximate recorder, independent of microphone capability. */
export const MIN_REFERENCE_SPL = 1
export const MAX_REFERENCE_SPL = 160
export function parseReferenceSpl(value: string): number | null {
  if (!value.trim()) return null
  const reference = Number(value)
  return Number.isFinite(reference) &&
    reference >= MIN_REFERENCE_SPL &&
    reference <= MAX_REFERENCE_SPL
    ? reference
    : null
}

/** Seconds of A-weighted readings averaged for one calibration. */
export const CALIBRATION_WINDOW_SECONDS = 3
/** A reference tone is steady; readings spread wider than this are refused. */
export const CALIBRATION_MAX_SPREAD_DB = 2

export type CalibrationAverage =
  { ok: true; dbfsA: number } | { ok: false; reason: 'unweighted' | 'silent' | 'unsteady' }

/**
 * Power average of the A-weighted readings collected during a calibration window. Any unweighted
 * reading (fallback meter) refuses the calibration: an A-weighted offset taken from plain RMS would
 * mislabel every later level.
 */
export function averageCalibrationReadings(
  readings: ReadonlyArray<number | null>,
): CalibrationAverage {
  if (readings.some((reading) => reading === null)) return { ok: false, reason: 'unweighted' }
  const levels = readings.filter(
    (reading): reading is number =>
      reading !== null && Number.isFinite(reading) && reading > FLOOR_DB,
  )
  if (levels.length === 0 || levels.length < readings.length / 2) {
    return { ok: false, reason: 'silent' }
  }
  if (Math.max(...levels) - Math.min(...levels) > CALIBRATION_MAX_SPREAD_DB) {
    return { ok: false, reason: 'unsteady' }
  }
  const meanPower = levels.reduce((sum, db) => sum + Math.pow(10, db / 10), 0) / levels.length
  return { ok: true, dbfsA: 10 * Math.log10(meanPower) }
}

const CALIBRATION_STORAGE_KEY = 'cesta.recorder.calibrations.v1'
const A_CORNERS = [20.598997, 107.65265, 737.86223, 12194.217] as const

export const SPECTRUM_BANDS: ReadonlyArray<Omit<SpectrumBand, 'db'>> = [
  { id: 'low', label: { en: 'Low', es: 'Graves' }, fromHz: 20, toHz: 250 },
  { id: 'mid', label: { en: 'Mid', es: 'Medios' }, fromHz: 250, toHz: 2000 },
  { id: 'high', label: { en: 'High', es: 'Agudos' }, fromHz: 2000, toHz: 8000 },
  { id: 'air', label: { en: 'Air', es: 'Muy agudos' }, fromHz: 8000, toHz: 24_000 },
]

export function toDbfs(linearAmplitude: number): number {
  if (!(linearAmplitude > 0)) return FLOOR_DB
  return Math.max(FLOOR_DB, 20 * Math.log10(linearAmplitude))
}

const DECIMAL_MARK = { en: '.', es: ',' } as const

/** Writes the decimal point of an already formatted number with the locale's mark. */
function withDecimalMark(text: string, locale: 'en' | 'es'): string {
  return text.replace('.', DECIMAL_MARK[locale])
}

export function formatDbfs(db: number, locale: 'en' | 'es' = 'en'): string {
  if (!Number.isFinite(db) || db <= FLOOR_DB) return '−∞ dBFS'
  const text = db.toFixed(1).replace('-', '−')
  return `${withDecimalMark(text, locale)} dBFS`
}

export function meterFraction(db: number, floor = -60): number {
  if (!Number.isFinite(db)) return 0
  return Math.max(0, Math.min(1, (db - floor) / -floor))
}

export function formatHz(hz: number | null, locale: 'en' | 'es' = 'en'): string {
  if (hz === null || !Number.isFinite(hz)) return '—'
  if (hz >= 1000) {
    const khz = (hz / 1000).toFixed(1)
    return `${withDecimalMark(khz, locale)} kHz`
  }
  return `${Math.round(hz)} Hz`
}

export function spectrumSummary(
  bins: Float32Array,
  sampleRate: number,
): { bands: SpectrumBand[]; dominantHz: number | null } {
  const count = bins.length
  const hzPerBin = sampleRate / 2 / Math.max(1, count)
  const bands: SpectrumBand[] = SPECTRUM_BANDS.map((band) => {
    const first = Math.max(1, Math.floor(band.fromHz / hzPerBin))
    const last = Math.min(count - 1, Math.ceil(band.toHz / hzPerBin))
    if (last < first) return { ...band, db: null }
    let power = 0
    for (let i = first; i <= last; i += 1) {
      power += Math.pow(10, bins[i]! / 10)
    }
    return { ...band, db: 10 * Math.log10(Math.max(power / (last - first + 1), 1e-12)) }
  })

  let peakIndex = -1
  let peakDb = -Infinity
  for (let i = Math.max(1, Math.floor(40 / hzPerBin)); i < count; i += 1) {
    if (bins[i]! > peakDb) {
      peakDb = bins[i]!
      peakIndex = i
    }
  }
  return {
    bands,
    dominantHz: peakIndex > 0 && peakDb > -96 ? Math.round(peakIndex * hzPerBin) : null,
  }
}

export function aWeightingCurveDb(frequencyHz: number): number {
  const f2 = frequencyHz * frequencyHz
  const [f1, f2c, f3, f4] = A_CORNERS.map((corner) => corner * corner) as [
    number,
    number,
    number,
    number,
  ]
  const ra = (f4 * f2 * f2) / ((f2 + f1) * Math.sqrt((f2 + f2c) * (f2 + f3)) * (f2 + f4))
  return 20 * Math.log10(ra) + 2.0
}

export function filterMagnitude(
  filter: AWeightingFilter,
  frequencyHz: number,
  sampleRate: number,
): number {
  const w = (2 * Math.PI * frequencyHz) / sampleRate
  const cos1 = Math.cos(w)
  const sin1 = Math.sin(w)
  const cos2 = Math.cos(2 * w)
  const sin2 = Math.sin(2 * w)
  let magnitude = filter.gain
  for (const [b0, b1, b2, a1, a2] of filter.sections) {
    const numRe = b0 + b1 * cos1 + b2 * cos2
    const numIm = -(b1 * sin1 + b2 * sin2)
    const denRe = 1 + a1 * cos1 + a2 * cos2
    const denIm = -(a1 * sin1 + a2 * sin2)
    magnitude *= Math.hypot(numRe, numIm) / Math.hypot(denRe, denIm)
  }
  return magnitude
}

/**
 * Generates three bilinear-transformed biquad sections approximating the
 * IEC 61672 A-weighting curve normalized to unity gain at 1 kHz. This is an
 * approximation of the standard curve, not a calibrated sound level meter.
 */
export function aWeightingFilter(sampleRate: number): AWeightingFilter {
  const pole = (frequency: number) => {
    const warped =
      2 * sampleRate * Math.tan((Math.PI * Math.min(frequency, sampleRate * 0.45)) / sampleRate)
    return (2 * sampleRate - warped) / (2 * sampleRate + warped)
  }
  const [p1, p2, p3, p4] = A_CORNERS.map(pole) as [number, number, number, number]
  const sections: Array<[number, number, number, number, number]> = [
    [1, -2, 1, -2 * p1, p1 * p1],
    [1, -2, 1, -(p2 + p3), p2 * p3],
    [1, 2, 1, -2 * p4, p4 * p4],
  ]
  const filter: AWeightingFilter = { sections, gain: 1 }
  filter.gain = 1 / filterMagnitude(filter, 1000, sampleRate)
  return filter
}

export function createLevelStats() {
  let power = 0
  let count = 0
  let max = -Infinity
  let unweightedSeen = false
  const histogram = new Uint32Array(241) // -120 to 0 dB in 0.5 dB bins

  return {
    push(rms: number, aWeighted = true) {
      if (!(rms >= 0)) return
      if (!aWeighted) unweightedSeen = true
      const db = toDbfs(rms)
      power += rms * rms
      count += 1
      if (db > max) max = db
      const bin = Math.max(0, Math.min(240, Math.round((db + 120) * 2)))
      histogram[bin] = histogram[bin]! + 1
    },
    summary(): LevelStatsSummary | null {
      if (count === 0) return null
      let seen = 0
      let l90 = -120
      for (let bin = 0; bin < histogram.length; bin += 1) {
        seen += histogram[bin]!
        if (seen >= count * 0.1) {
          l90 = bin / 2 - 120
          break
        }
      }
      const round1 = (value: number) => Math.round(value * 10) / 10
      return {
        leqDbfs: round1(toDbfs(Math.sqrt(power / count))),
        maxDbfs: round1(max),
        l90Dbfs: round1(l90),
        weighting: unweightedSeen ? 'none' : 'A',
      }
    },
    reset() {
      power = 0
      count = 0
      max = -Infinity
      unweightedSeen = false
      histogram.fill(0)
    },
  }
}

export function formatWeightedLevel(
  dbfsA: number | null | undefined,
  offsetDb: number | null = null,
  locale: 'en' | 'es' = 'en',
  weighting: 'A' | 'none' = 'A',
): string {
  if (dbfsA === null || dbfsA === undefined || !Number.isFinite(dbfsA) || dbfsA <= FLOOR_DB) {
    return '—'
  }
  const value = offsetDb === null ? dbfsA : dbfsA + offsetDb
  const formatted = value.toFixed(1).replace('-', '−')
  const localized = withDecimalMark(formatted, locale)
  if (weighting === 'none') {
    return offsetDb === null ? `${localized} dBFS` : `${localized} dB SPL`
  }
  return offsetDb === null ? `${localized} dBFS(A)` : `${localized} dB(A) SPL`
}

export function loadMicCalibrations(): Record<string, MicCalibration> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {}
    const raw = window.localStorage.getItem(CALIBRATION_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, MicCalibration>
  } catch {
    return {}
  }
}

export function saveMicCalibration(calibration: MicCalibration): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    const all = loadMicCalibrations()
    all[calibration.micLabel] = calibration
    window.localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(all))
  } catch {
    // Ignore storage quota / private-mode restrictions.
  }
}

export function clearMicCalibration(micLabel: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    const all = loadMicCalibrations()
    delete all[micLabel]
    window.localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(all))
  } catch {
    // Ignore storage errors.
  }
}

export function getMicCalibration(micLabel: string): MicCalibration | null {
  const found = loadMicCalibrations()[micLabel]
  if (
    !found ||
    !Number.isFinite(found.offsetDb) ||
    parseReferenceSpl(String(found.referenceSplDb)) === null
  )
    return null
  return found
}
