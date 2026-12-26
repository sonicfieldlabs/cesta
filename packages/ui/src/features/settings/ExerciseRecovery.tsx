import type { Locale } from '@cesta/domain'
import { withArchiveLock } from '@cesta/client'
import { translate, type MessageKey } from '@cesta/i18n'
import { utf8 } from '@cesta/export'
import { downloadBytes } from '../../cestaAppHelpers.js'
import {
  type exerciseRecovery,
  quarantineExercises,
  undoExerciseQuarantine,
} from '../study/exerciseRecovery.js'

export function ExerciseRecovery({
  locale,
  scope,
  recovery,
  disabled,
  run,
}: {
  locale: Locale
  scope: string
  recovery: ReturnType<typeof exerciseRecovery>
  disabled: boolean
  run: (action: () => Promise<void>) => Promise<void>
}) {
  const t = (key: MessageKey) => translate(locale, key)
  if (!recovery) return <p role="alert">{t('exerciseStorage')}</p>
  const { damaged, copies } = recovery
  if (!damaged && !copies.length) return null
  const change = (prompt: MessageKey, action: () => void) => {
    if (!window.confirm(t(prompt))) return
    void run(() =>
      withArchiveLock(scope, async () => {
        try {
          action()
        } catch {
          throw new Error(t('exerciseRecoveryFailed'))
        }
      }),
    )
  }
  const download = (raw: string) => (
    <button
      type="button"
      className="button button--quiet"
      onClick={() =>
        downloadBytes(utf8(raw), 'private-cesta-exercises-raw.txt', 'text/plain;charset=utf-8')
      }
    >
      {t('exerciseRecoveryDownload')}
    </button>
  )
  return (
    <section className="record-recovery">
      <h3>{t('exerciseRecoveryHeading')}</h3>
      <p>{t('exerciseRecoveryScope')}</p>
      {damaged && (
        <>
          <p role="alert">{t('exerciseRecoveryBlocked')}</p>
          {damaged.rejected ? (
            <ul>
              {damaged.rejected.map(({ position, id }) => (
                <li key={position}>
                  #{position}
                  {id && ` · ${id}`}
                </li>
              ))}
            </ul>
          ) : (
            <p>{t('exerciseListUnreadable')}</p>
          )}
          <div className="inline-actions">
            {download(damaged.raw)}
            <button
              type="button"
              className="button button--quiet"
              disabled={disabled}
              onClick={() =>
                change('exerciseQuarantinePrompt', () => quarantineExercises(damaged.raw))
              }
            >
              {t('exerciseQuarantine')}
            </button>
          </div>
        </>
      )}
      {copies.map((copy, index) => (
        <div key={copy.key}>
          <p>{translate(locale, 'exerciseQuarantined', { number: index + 1 })}</p>
          <div className="inline-actions">
            {download(copy.raw)}
            {copy.canUndo ? (
              <button
                type="button"
                className="button button--quiet"
                disabled={disabled}
                onClick={() => change('exerciseUndoPrompt', () => undoExerciseQuarantine(copy))}
              >
                {t('exerciseUndo')}
              </button>
            ) : (
              <span>{t('exerciseUndoBlocked')}</span>
            )}
          </div>
        </div>
      ))}
    </section>
  )
}
