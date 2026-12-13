import type { Locale } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { CALIBRATION_WINDOW_SECONDS, type MicCalibration } from './levels.js'
import type { RecorderMeterPhase } from './liveMeterBus.js'

export interface RecorderCalibrationPanelProps {
  locale: Locale
  phase: RecorderMeterPhase
  referenceSpl: string
  onReferenceSplChange: (value: string) => void
  calibrating: boolean
  calibration: MicCalibration | null
  onApply: () => void
  onClear: () => void
}

export function RecorderCalibrationPanel({
  locale,
  phase,
  referenceSpl,
  onReferenceSplChange,
  calibrating,
  calibration,
  onApply,
  onClear,
}: RecorderCalibrationPanelProps) {
  return (
    <section className="recorder-panel recorder-calibration">
      <header>
        <h3>{translate(locale, 'perMicrophoneSplCalibration')}</h3>
        <p>{translate(locale, 'useAnAcousticCalibratorOrReference')}</p>
      </header>
      <div className="recorder-config-grid">
        <label className="field">
          <span>{translate(locale, 'referenceDbSpl')}</span>
          <input
            type="number"
            step="0.5"
            value={referenceSpl}
            onChange={(event) => onReferenceSplChange(event.target.value)}
          />
        </label>
        <div className="recorder-calibration__actions">
          <button
            type="button"
            className="button button--primary"
            disabled={phase === 'idle' || phase === 'review' || calibrating}
            onClick={onApply}
          >
            {translate(locale, 'setOffset')}
          </button>
          {calibrating && (
            <small role="status">
              {translate(locale, 'recorderCalibrating').replace(
                '{seconds}',
                String(CALIBRATION_WINDOW_SECONDS),
              )}
            </small>
          )}
          {calibration && (
            <button type="button" className="button button--quiet" onClick={onClear}>
              {translate(locale, 'clearCalibration')}
            </button>
          )}
        </div>
      </div>
      {calibration && (
        <small>
          {translate(locale, 'activeForMicLabelOffsetDbDbRef', {
            micLabel: calibration.micLabel,
            offsetDb: calibration.offsetDb,
            referenceSplDb: calibration.referenceSplDb,
          })}
        </small>
      )}
    </section>
  )
}
