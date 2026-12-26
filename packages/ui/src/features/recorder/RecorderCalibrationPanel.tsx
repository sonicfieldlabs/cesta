import type { Locale } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import {
  CALIBRATION_WINDOW_SECONDS,
  MAX_REFERENCE_SPL,
  MIN_REFERENCE_SPL,
  type MicCalibration,
} from './levels.js'
import type { RecorderMeterPhase } from './liveMeterBus.js'

export interface RecorderCalibrationPanelProps {
  locale: Locale
  phase: RecorderMeterPhase
  micLabel: string
  referenceSpl: string
  onReferenceSplChange: (value: string) => void
  calibrating: boolean
  calibration: MicCalibration | null
  onCancel: () => void
  onApply: () => void
  onClear: () => void
}

export function RecorderCalibrationPanel({
  locale,
  phase,
  micLabel,
  referenceSpl,
  onReferenceSplChange,
  calibrating,
  calibration,
  onCancel,
  onApply,
  onClear,
}: RecorderCalibrationPanelProps) {
  return (
    <section className="recorder-panel recorder-calibration">
      <header>
        <h3>{translate(locale, 'perMicrophoneSplCalibration')}</h3>
        <p>{translate(locale, 'useAnAcousticCalibratorOrReference')}</p>
        <p>
          {phase === 'monitoring'
            ? translate(locale, 'recorderCalibrationSource', { micLabel })
            : translate(locale, 'recorderCalibrationMonitor')}
        </p>
      </header>
      <div className="recorder-config-grid">
        <label className="field">
          <span>{translate(locale, 'referenceDbSpl')}</span>
          <input
            type="number"
            min={MIN_REFERENCE_SPL}
            max={MAX_REFERENCE_SPL}
            step="any"
            required
            value={referenceSpl}
            onChange={(event) => onReferenceSplChange(event.target.value)}
          />
        </label>
        <div className="recorder-calibration__actions">
          <button
            type="button"
            className="button button--primary"
            disabled={phase !== 'monitoring' || !micLabel || calibrating}
            onClick={onApply}
          >
            {translate(locale, 'setOffset')}
          </button>
          {calibrating && (
            <>
              <small role="status">
                {translate(locale, 'recorderCalibrating', { seconds: CALIBRATION_WINDOW_SECONDS })}
              </small>
              <button type="button" className="button button--quiet" onClick={onCancel}>
                {translate(locale, 'cancel')}
              </button>
            </>
          )}
          {calibration && phase === 'monitoring' && (
            <button type="button" className="button button--quiet" onClick={onClear}>
              {translate(locale, 'clearCalibration')}
            </button>
          )}
        </div>
      </div>
      {calibration && phase === 'monitoring' && (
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
