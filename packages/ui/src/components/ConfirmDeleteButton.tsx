import { useEffect, useState, type ReactNode } from 'react'
import type { Locale } from '@cesta/domain'
import { translate } from '@cesta/i18n'

interface ConfirmDeleteButtonProps {
  locale: Locale
  label: string
  className?: string
  disabled?: boolean
  children: ReactNode
  onConfirm: () => void
}

/**
 * Irreversible deletes require a second, explicit press. The armed state
 * shows visible text (not only an aria change) and disarms on blur or after
 * a few seconds.
 */
export function ConfirmDeleteButton({
  locale,
  label,
  className,
  disabled,
  children,
  onConfirm,
}: ConfirmDeleteButtonProps) {
  const [arming, setArming] = useState(false)

  useEffect(() => {
    if (!arming) return
    const timeout = window.setTimeout(() => setArming(false), 4000)
    return () => window.clearTimeout(timeout)
  }, [arming])

  const confirmLabel = translate(locale, 'confirmDeletion')
  return (
    <button
      type="button"
      disabled={disabled}
      className={className}
      data-confirming={arming || undefined}
      aria-label={arming ? confirmLabel : label}
      title={arming ? confirmLabel : label}
      onBlur={() => setArming(false)}
      onClick={() => {
        if (!arming) {
          setArming(true)
          return
        }
        setArming(false)
        onConfirm()
      }}
    >
      {arming ? <span>{translate(locale, 'delete')}</span> : children}
    </button>
  )
}
