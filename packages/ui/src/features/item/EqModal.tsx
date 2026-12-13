import { RotateCcw, Sliders, X } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import type { Locale, ParametricEqOperation } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import {
  clampEqFrequency,
  clampEqGain,
  clampEqQ,
  computeEqCurveDb,
  createDefaultEq,
  EQ_PRESETS,
  frequencyToSlider,
  LOG_SLIDER_STEPS,
  sliderToFrequency,
  type EqPresetId,
} from './audioEq.js'
import type { StereoSpectrumAnalyser } from './audioAnalysis.js'
import { useModalFocusTrap } from '../../components/useModalFocusTrap.js'

const MIN_FREQ = 20
const MAX_FREQ = 20_000
const LOG_MIN = Math.log10(MIN_FREQ)
const LOG_MAX = Math.log10(MAX_FREQ)
const DB_RANGE = 18
const CANVAS_WIDTH = 640
const CANVAS_HEIGHT = 180
const CURVE_FREQUENCIES = (() => {
  const frequencies = new Float32Array(CANVAS_WIDTH)
  for (let x = 0; x < CANVAS_WIDTH; x += 1) {
    frequencies[x] = Math.pow(10, LOG_MIN + (x / (CANVAS_WIDTH - 1)) * (LOG_MAX - LOG_MIN))
  }
  return frequencies
})()

export interface EqModalProps {
  eq: ParametricEqOperation
  bypassed: boolean
  locale: Locale
  analyser?: StereoSpectrumAnalyser | null
  isPlaying?: boolean
  onChange: (next: ParametricEqOperation) => void
  onToggleBypass: (bypassed: boolean) => void
  onClose: () => void
}

function freqToX(freq: number, width: number): number {
  return (
    ((Math.log10(Math.max(MIN_FREQ, Math.min(MAX_FREQ, freq))) - LOG_MIN) / (LOG_MAX - LOG_MIN)) *
    width
  )
}

function dbToY(db: number, height: number): number {
  return height * (0.5 - db / (DB_RANGE * 2))
}

export function EqModal({
  eq,
  bypassed,
  locale,
  analyser,
  isPlaying = false,
  onChange,
  onToggleBypass,
  onClose,
}: EqModalProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // The response only changes with the EQ, not on every spectrum frame.
  const curve = useMemo(() => computeEqCurveDb(eq, CURVE_FREQUENCIES), [eq])
  // Keep latest EQ curve, bands, and bypass state in a ref so slider drags do
  // not tear down the rAF spectrum loop or reallocate the FFT buffer each tick.
  const paintStateRef = useRef({ curve, bands: eq.bands, bypassed })
  const drawFrameRef = useRef<(() => void) | null>(null)

  const dialogRef = useModalFocusTrap<HTMLDivElement>(true, onClose)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let frameId = 0
    const width = CANVAS_WIDTH
    const height = CANVAS_HEIGHT
    // Draw in CSS pixels on a backing store sized for the display's pixel ratio.
    const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    if (canvas.width !== width * ratio || canvas.height !== height * ratio) {
      canvas.width = width * ratio
      canvas.height = height * ratio
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    const spectrumBuf = analyser ? new Float32Array(analyser.binCount) : null

    const paint = () => {
      const {
        curve: currentCurve,
        bands: currentBands,
        bypassed: isBypassed,
      } = paintStateRef.current
      ctx.clearRect(0, 0, width, height)
      ctx.fillStyle = '#141513'
      ctx.fillRect(0, 0, width, height)

      // Frequency grid lines
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'
      ctx.lineWidth = 1
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace'
      ctx.fillStyle = 'rgba(255, 255, 255, 0.48)'
      for (const freq of [50, 100, 200, 500, 1000, 2000, 5000, 10_000]) {
        const x = Math.round(freqToX(freq, width)) + 0.5
        ctx.beginPath()
        ctx.moveTo(x, 0)
        ctx.lineTo(x, height)
        ctx.stroke()
        const label = freq >= 1000 ? `${freq / 1000}k` : String(freq)
        ctx.fillText(label, x + 3, height - 6)
      }

      // dB grid lines
      for (const db of [-12, -6, 0, 6, 12]) {
        const y = Math.round(dbToY(db, height)) + 0.5
        ctx.strokeStyle = db === 0 ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.07)'
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(width, y)
        ctx.stroke()
        if (db !== 0) ctx.fillText(`${db > 0 ? '+' : ''}${db}`, 5, y - 3)
      }

      // Live stereo FFT spectrum when playing
      if (analyser && spectrumBuf && isPlaying) {
        analyser.readPowerDb(spectrumBuf)
        const nyquist = analyser.sampleRate / 2
        ctx.beginPath()
        ctx.moveTo(0, height)
        for (let i = 1; i < spectrumBuf.length; i += 1) {
          const freq = (i / spectrumBuf.length) * nyquist
          if (freq < MIN_FREQ || freq > MAX_FREQ) continue
          const x = freqToX(freq, width)
          const normalized = Math.max(0, Math.min(1, (spectrumBuf[i]! + 96) / 96))
          const y = height * (1 - normalized)
          ctx.lineTo(x, y)
        }
        ctx.lineTo(width, height)
        ctx.closePath()
        ctx.fillStyle = 'rgba(130, 198, 174, 0.24)'
        ctx.fill()
      }

      // EQ magnitude curve
      ctx.beginPath()
      for (let x = 0; x < width; x += 1) {
        const db = isBypassed ? 0 : Math.max(-DB_RANGE, Math.min(DB_RANGE, currentCurve[x]!))
        const y = dbToY(db, height)
        if (x === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.strokeStyle = isBypassed ? 'rgba(255, 255, 255, 0.35)' : '#7fd4b7'
      ctx.lineWidth = 2
      ctx.stroke()

      // Band nodes
      if (!isBypassed) {
        for (const band of currentBands) {
          if (!band.enabled) continue
          const cx = freqToX(band.frequencyHz, width)
          const cy = dbToY(band.gainDb, height)
          ctx.beginPath()
          ctx.arc(cx, cy, 4.5, 0, Math.PI * 2)
          ctx.fillStyle = '#f2ede4'
          ctx.fill()
          ctx.strokeStyle = '#141513'
          ctx.lineWidth = 1.5
          ctx.stroke()
        }
      }
    }

    drawFrameRef.current = paint

    const tick = () => {
      paint()
      if (analyser && isPlaying) {
        frameId = window.requestAnimationFrame(tick)
      }
    }

    tick()
    return () => {
      drawFrameRef.current = null
      if (frameId) window.cancelAnimationFrame(frameId)
    }
  }, [analyser, isPlaying])

  useEffect(() => {
    paintStateRef.current = { curve, bands: eq.bands, bypassed }
    // When idle (no rAF loop running), repaint once when the EQ curve or bypass toggles.
    if (!(analyser && isPlaying)) {
      drawFrameRef.current?.()
    }
  }, [analyser, bypassed, curve, eq.bands, isPlaying])

  function applyPreset(presetId: EqPresetId) {
    onChange(EQ_PRESETS[presetId]())
  }

  function updateBand(index: number, patch: Partial<ParametricEqOperation['bands'][number]>) {
    onChange({
      ...eq,
      bands: eq.bands.map((band, i) => (i === index ? { ...band, ...patch } : band)),
    })
  }

  return (
    <div
      ref={dialogRef}
      className="eq-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={translate(locale, 'parametricEq')}
      onClick={onClose}
    >
      <div className="eq-modal" onClick={(event) => event.stopPropagation()}>
        <header className="eq-modal__header">
          <div className="eq-modal__title">
            <Sliders aria-hidden="true" />
            <div>
              <h3>{translate(locale, 'parametricEq')}</h3>
              <small>
                {translate(locale, 'highPassBandCountPeakingBandsLow', {
                  bandCount: eq.bands.length,
                })}
              </small>
            </div>
          </div>
          <div className="eq-modal__header-actions">
            <label className="rights-toggle">
              <input
                type="checkbox"
                checked={bypassed}
                onChange={(event) => onToggleBypass(event.target.checked)}
              />
              <span>{translate(locale, 'eqBypass')}</span>
            </label>
            <button
              type="button"
              className="button button--quiet"
              onClick={() => onChange(createDefaultEq())}
            >
              <RotateCcw aria-hidden="true" /> {translate(locale, 'eqReset')}
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={translate(locale, 'close')}
              onClick={onClose}
            >
              <X aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="eq-modal__presets">
          {(
            [
              ['flat', 'eqPresetFlat'],
              ['wind_cut', 'eqPresetWindCut'],
              ['voice', 'eqPresetVoice'],
              ['ambient_clean', 'eqPresetAmbient'],
            ] as const
          ).map(([id, labelKey]) => (
            <button
              key={id}
              type="button"
              className="button button--quiet"
              onClick={() => applyPreset(id)}
            >
              {translate(locale, labelKey)}
            </button>
          ))}
        </div>

        <canvas
          ref={canvasRef}
          className="eq-modal__canvas"
          width={CANVAS_WIDTH}
          height={CANVAS_HEIGHT}
          aria-label={translate(locale, 'parametricEq')}
        />

        <div className="eq-modal__stages">
          <fieldset className="eq-stage">
            <legend>
              <label>
                <input
                  type="checkbox"
                  checked={eq.highpass.enabled}
                  onChange={(event) =>
                    onChange({
                      ...eq,
                      highpass: { ...eq.highpass, enabled: event.target.checked },
                    })
                  }
                />
                <span>{translate(locale, 'eqHighpass')}</span>
              </label>
            </legend>
            <label className="eq-slider">
              <span>{Math.round(eq.highpass.frequencyHz)} Hz</span>
              <input
                type="range"
                min={0}
                max={LOG_SLIDER_STEPS}
                step={1}
                value={frequencyToSlider(eq.highpass.frequencyHz, 20, 1000)}
                aria-valuetext={`${Math.round(eq.highpass.frequencyHz)} Hz`}
                onChange={(event) =>
                  onChange({
                    ...eq,
                    highpass: {
                      ...eq.highpass,
                      frequencyHz: clampEqFrequency(
                        sliderToFrequency(Number(event.target.value), 20, 1000),
                      ),
                    },
                  })
                }
              />
            </label>
          </fieldset>

          {eq.bands.map((band, index) => (
            <fieldset className="eq-stage" key={index}>
              <legend>
                <label>
                  <input
                    type="checkbox"
                    checked={band.enabled}
                    onChange={(event) => updateBand(index, { enabled: event.target.checked })}
                  />
                  <span>{translate(locale, 'bandNumber', { number: index + 1 })}</span>
                </label>
              </legend>
              <label className="eq-slider">
                <span>
                  {band.frequencyHz >= 1000
                    ? `${(band.frequencyHz / 1000).toFixed(1)} kHz`
                    : `${Math.round(band.frequencyHz)} Hz`}
                </span>
                <input
                  type="range"
                  min={0}
                  max={LOG_SLIDER_STEPS}
                  step={1}
                  value={frequencyToSlider(band.frequencyHz, MIN_FREQ, MAX_FREQ)}
                  aria-valuetext={`${Math.round(band.frequencyHz)} Hz`}
                  onChange={(event) =>
                    updateBand(index, {
                      frequencyHz: clampEqFrequency(
                        sliderToFrequency(Number(event.target.value), MIN_FREQ, MAX_FREQ),
                      ),
                    })
                  }
                />
              </label>
              <label className="eq-slider">
                <span>
                  {band.gainDb > 0 ? '+' : ''}
                  {band.gainDb.toFixed(1)} dB
                </span>
                <input
                  type="range"
                  min={-18}
                  max={18}
                  step={0.5}
                  value={band.gainDb}
                  onChange={(event) =>
                    updateBand(index, { gainDb: clampEqGain(Number(event.target.value)) })
                  }
                />
              </label>
              <label className="eq-slider">
                <span>Q {band.q.toFixed(1)}</span>
                <input
                  type="range"
                  min={0.2}
                  max={12}
                  step={0.1}
                  value={band.q}
                  onChange={(event) =>
                    updateBand(index, { q: clampEqQ(Number(event.target.value)) })
                  }
                />
              </label>
            </fieldset>
          ))}

          <fieldset className="eq-stage">
            <legend>
              <label>
                <input
                  type="checkbox"
                  checked={eq.lowpass.enabled}
                  onChange={(event) =>
                    onChange({
                      ...eq,
                      lowpass: { ...eq.lowpass, enabled: event.target.checked },
                    })
                  }
                />
                <span>{translate(locale, 'eqLowpass')}</span>
              </label>
            </legend>
            <label className="eq-slider">
              <span>
                {eq.lowpass.frequencyHz >= 1000
                  ? `${(eq.lowpass.frequencyHz / 1000).toFixed(1)} kHz`
                  : `${Math.round(eq.lowpass.frequencyHz)} Hz`}
              </span>
              <input
                type="range"
                min={0}
                max={LOG_SLIDER_STEPS}
                step={1}
                value={frequencyToSlider(eq.lowpass.frequencyHz, 500, MAX_FREQ)}
                aria-valuetext={`${Math.round(eq.lowpass.frequencyHz)} Hz`}
                onChange={(event) =>
                  onChange({
                    ...eq,
                    lowpass: {
                      ...eq.lowpass,
                      frequencyHz: clampEqFrequency(
                        sliderToFrequency(Number(event.target.value), 500, MAX_FREQ),
                      ),
                    },
                  })
                }
              />
            </label>
          </fieldset>
        </div>
      </div>
    </div>
  )
}
