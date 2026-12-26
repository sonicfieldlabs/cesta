import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from 'react'
import { translate } from '@cesta/i18n'
import type { Locale } from '@cesta/domain'

export interface DraftGuard {
  dirty: boolean
  blocked: boolean
  dismiss?: () => void
  confirmLeave?: () => boolean
}
export const DraftContext = createContext<Set<DraftGuard> | null>(null)

/** Scoped to one mounted workstation. Modal dismissal runs only after all guards agree. */
export function useDraftGuard(
  dirty: boolean,
  dismiss?: () => void,
  blocked = false,
  confirmLeave?: () => boolean,
) {
  const guards = useContext(DraftContext)
  useEffect(() => {
    const entry = { dirty, dismiss, blocked, confirmLeave }
    guards?.add(entry)
    return () => {
      guards?.delete(entry)
    }
  }, [guards, dirty, dismiss, blocked, confirmLeave])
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

/** One decision for inline Close, Escape, sidebar navigation and browser history. */
export function useFormDraft(locale: Locale, dirty: boolean, discard: () => void, busy = false) {
  const field = useRef<HTMLElement | null>(null)
  function canLeave() {
    if (busy) return false
    if (!dirty || window.confirm(translate(locale, 'discardPreparedDraft'))) return true
    field.current?.focus()
    return false
  }
  useDraftGuard(dirty, discard, busy, canLeave)
  function close() {
    if (canLeave()) discard()
  }
  function rememberField(event: FocusEvent<HTMLElement>) {
    if (event.target.matches('input, select, textarea')) field.current = event.target
  }
  function escape(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
    event.preventDefault()
    close()
  }
  return { dirty, canLeave, close, rememberField, escape }
}
