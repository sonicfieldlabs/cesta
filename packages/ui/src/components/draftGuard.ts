import { createContext, useContext, useEffect, useState } from 'react'
import { translate } from '@cesta/i18n'
import type { Locale } from '@cesta/domain'

export interface DraftGuard {
  dirty: boolean
  blocked: boolean
  dismiss?: () => void
}
export const DraftContext = createContext<Set<DraftGuard> | null>(null)

/** Scoped to one mounted workstation. Modal dismissal runs only after all guards agree. */
export function useDraftGuard(dirty: boolean, dismiss?: () => void, blocked = false) {
  const guards = useContext(DraftContext)
  useEffect(() => {
    const entry = { dirty, dismiss, blocked }
    guards?.add(entry)
    return () => {
      guards?.delete(entry)
    }
  }, [guards, dirty, dismiss, blocked])
}

export function useDraftDialog(
  locale: Locale,
  values: unknown,
  saving: boolean,
  onClose: () => void,
) {
  const snapshot = JSON.stringify(values)
  const [original] = useState(snapshot)
  const dirty = snapshot !== original
  useDraftGuard(dirty, onClose, saving)
  return () => {
    if (
      !saving &&
      (!dirty || window.confirm(translate(locale, 'youHaveUnsavedChangesDiscardThem')))
    )
      onClose()
  }
}
