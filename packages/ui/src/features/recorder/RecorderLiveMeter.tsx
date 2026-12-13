import { memo, useEffect, useRef, useState } from 'react'
import type { Locale } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { LEVEL_BLOCK_MS } from './captureWorkletSource.js'
import {
  FLOOR_DB,
  formatDbfs,
  formatHz,
  formatWeightedLevel,
  meterFraction,
  spectrumSummary,
  type MicCalibration,
  type SpectrumBand,
} from './levels.js'
import type { CaptureFormat, FieldRecorderSession, LiveMeterReading } from './recorderEngine.js'
import { takeCapacity } from './wavEncoder.js'
import { formatRecorderClock, type LiveMeterBus, type RecorderMeterPhase } from './liveMeterBus.js'

const VISUALIZER_WIDTH = 760
const VISUALIZER_HEIGHT = 148

const INITIAL_METER: LiveMeterReading = {
  rmsDbfs: [FLOOR_DB],
  peakDbfs: [FLOOR_DB],
  rmsADbfs: null,
  clip: [false],
  recordedFrames: 0,
}

export interface RecorderLiveMeterProps {
  locale: Locale
  phase: RecorderMeterPhase
  format: CaptureFormat
  channels: 1 | 2
  sampleRate: number
  limit: number | undefined
  space: StorageEstimate | undefined
  calibration: MicCalibration | null
  meterBus: LiveMeterBus
  getSession: () => FieldRecorderSession | null
}

/**
 * Isolated live telemetry, spectrum canvas, level meters, and elapsed clock.
 * Owns all high-frequency metering/RAF state so 20 Hz updates do not re-render
 * the rest of FieldRecorderView.
 */
export const RecorderLiveMeter = memo(function RecorderLiveMeter({
  locale,
  phase,
  format,
  channels,
  sampleRate,
  limit,
  space,
  calibration,
  meterBus,
  getSession,
}: RecorderLiveMeterProps) {
  const [meter, setMeter] = useState<LiveMeterReading>(INITIAL_METER)
  const [bands, setBands] = useState<SpectrumBand[]>([])
  const [dominantHz, setDominantHz] = useState<number | null>(null)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [prevPhase, setPrevPhase] = useState<RecorderMeterPhase>(phase)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const phaseRef = useRef<RecorderMeterPhase>(phase)

  if (phase !== prevPhase) {
    setPrevPhase(phase)
    if (phase === 'idle') {
      setBands([])
      setDominantHz(null)
      setElapsedMs(0)
    } else if (phase === 'recording' && prevPhase !== 'paused') {
      setElapsedMs(0)
    }
  }

  useEffect(() => {
    phaseRef.current = phase
  }, [phase])

  useEffect(() => {
    return meterBus.subscribe(setMeter)
  }, [meterBus])

  useEffect(() => {
    if (phase !== 'recording' && phase !== 'paused') return
    const timer = window.setInterval(() => {
      const session = getSession()
      if (session) setElapsedMs(session.getElapsedMs())
    }, 200)
    return () => window.clearInterval(timer)
  }, [getSession, phase])

  useEffect(() => {
    if (phase === 'idle' || phase === 'review') return
    const canvas = canvasRef.current
    const session = getSession()
    if (!canvas || !session) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const analyser = session.getAnalyser()
    if (!analyser) return

    const freqData = new Float32Array(analyser.frequencyBinCount)
    const timeData = new Float32Array(analyser.fftSize)
    let tickCount = 0
    const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    const width = canvas.clientWidth || VISUALIZER_WIDTH
    const height = canvas.clientHeight || VISUALIZER_HEIGHT
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)

    let rafId = 0
    const draw = () => {
      if (phaseRef.current === 'idle' || phaseRef.current === 'review') return
      analyser.getFloatFrequencyData(freqData)
      analyser.getFloatTimeDomainData(timeData)

      ctx.fillStyle = '#141513'
      ctx.fillRect(0, 0, width, height)

      const barCount = 64
      const barWidth = width / barCount
      ctx.fillStyle = 'rgba(127, 212, 183, 0.25)'
      for (let i = 0; i < barCount; i += 1) {
        const binIndex = Math.floor(Math.pow(i / barCount, 2) * (freqData.length * 0.6))
        const db = freqData[binIndex] ?? -100
        const norm = Math.max(0, Math.min(1, (db + 96) / 96))
        const barH = norm * height
        ctx.fillRect(i * barWidth, height - barH, Math.max(1, barWidth - 1), barH)
      }

      ctx.beginPath()
      ctx.strokeStyle = phaseRef.current === 'recording' ? '#e26a5b' : '#7fd4b7'
      ctx.lineWidth = 1.6
      const step = Math.max(1, Math.floor(timeData.length / width))
      for (let x = 0; x < Math.ceil(width); x += 1) {
        const sample = timeData[x * step] ?? 0
        const y = height * 0.5 - sample * (height * 0.42)
        if (x === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.stroke()

      tickCount += 1
      if (tickCount % 6 === 0) {
        const summary = spectrumSummary(freqData, session.getSampleRate())
        setBands(summary.bands)
        setDominantHz(summary.dominantHz)
      }

      rafId = window.requestAnimationFrame(draw)
    }

    rafId = window.requestAnimationFrame(draw)
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [getSession, phase, sampleRate, channels])

  // The fallback (non-worklet) meter has no A-weighting filter and reports plain RMS only.
  const liveLevelUnweighted = meter.rmsADbfs === null && (meter.rmsDbfs[0] ?? FLOOR_DB) > FLOOR_DB

  return (
    <>
      <p role={limit && limit * 1000 - elapsedMs < 30000 ? 'alert' : undefined}>
        {translate(locale, 'recorderRemaining', {
          time: formatRecorderClock(
            Math.max(
              0,
              limit === undefined
                ? 1000 * takeCapacity(sampleRate, channels, space).seconds
                : 1000 * limit - elapsedMs,
            ),
          ),
        })}
      </p>
      {format === 'webm' && <p>{translate(locale, 'recorderCompressedRisk')}</p>}
      <canvas
        ref={canvasRef}
        className="recorder-visualizer"
        width={VISUALIZER_WIDTH}
        height={VISUALIZER_HEIGHT}
        role="img"
        aria-label={translate(locale, 'liveWaveformAndSpectrum')}
      />

      <div className="recorder-meters">
        {meter.peakDbfs.map((peakDb, idx) => (
          <div className="recorder-meter-row" key={idx}>
            <span className="recorder-meter-label">
              {meter.peakDbfs.length > 1 ? (idx === 0 ? 'L' : 'R') : 'IN'}
            </span>
            <div className="recorder-meter-track">
              <div
                className="recorder-meter-rms"
                style={{
                  width: `${Math.round(meterFraction(meter.rmsDbfs[idx] ?? FLOOR_DB) * 100)}%`,
                }}
              />
              <div
                className="recorder-meter-peak"
                style={{ left: `${Math.round(meterFraction(peakDb) * 100)}%` }}
              />
            </div>
            <span className="recorder-meter-readout">{formatDbfs(peakDb, locale)}</span>
            {meter.clip[idx] && <span className="recorder-clip-badge">CLIP</span>}
          </div>
        ))}
      </div>

      <div className="recorder-telemetry">
        <div>
          <small>
            {translate(
              locale,
              liveLevelUnweighted ? 'recorderLevelUnweighted' : 'recorderLevelA',
            ).replace('{ms}', String(Math.round(LEVEL_BLOCK_MS)))}
          </small>
          <strong>
            {formatWeightedLevel(
              liveLevelUnweighted ? meter.rmsDbfs[0] : meter.rmsADbfs,
              // An A-weighted calibration offset does not apply to an unweighted reading.
              liveLevelUnweighted ? null : (calibration?.offsetDb ?? null),
              locale,
              liveLevelUnweighted ? 'none' : 'A',
            )}
          </strong>
        </div>
        <div>
          <small>{translate(locale, 'dominantFreq')}</small>
          <strong>{formatHz(dominantHz, locale)}</strong>
        </div>
        <div>
          <small>{translate(locale, 'sampleRate')}</small>
          <strong>{(sampleRate / 1000).toFixed(1)} kHz</strong>
        </div>
        <div>
          <small>{translate(locale, 'recorderElapsed')}</small>
          <strong className="recorder-clock">{formatRecorderClock(elapsedMs)}</strong>
        </div>
      </div>

      {bands.length > 0 && (
        <div className="recorder-bands">
          {bands.map((band) => (
            <div key={band.id} className="recorder-band">
              <span>{band.label[locale]}</span>
              <div className="recorder-band__bar">
                <span
                  style={{
                    width: `${Math.round(meterFraction(band.db ?? FLOOR_DB, -80) * 100)}%`,
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  )
})
