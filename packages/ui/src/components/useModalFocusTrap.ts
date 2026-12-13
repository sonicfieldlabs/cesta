import { useEffect, useRef } from 'react'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/** Open traps, innermost last: only the innermost dialog answers Tab and Escape. */
const openTraps: symbol[] = []

/**
 * Keeps keyboard focus inside a modal dialog while `active`: focus moves into the dialog when it
 * opens (an element marked `data-modal-initial-focus`, else the first focusable one), Tab and
 * Shift+Tab wrap inside it, Escape calls `onClose`, and focus returns to where it was on close.
 */
export function useModalFocusTrap<ElementType extends HTMLElement>(
  active: boolean,
  onClose: () => void,
) {
  const containerRef = useRef<ElementType>(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!active) return
    const container = containerRef.current
    if (!container) return
    const token = Symbol('modal')
    openTraps.push(token)
    const returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusFrame = window.requestAnimationFrame(() => {
      const initial =
        container.querySelector<HTMLElement>('[data-modal-initial-focus]') ??
        focusableElements(container)[0] ??
        container
      // Do not steal focus from someone who already entered the dialog while
      // the animation frame was pending (including typing into another field).
      if (!container.contains(document.activeElement)) initial.focus()
    })

    const handleKeyDown = (event: KeyboardEvent) => {
      if (openTraps[openTraps.length - 1] !== token) return
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = focusableElements(container)
      if (focusable.length === 0) {
        event.preventDefault()
        container.focus()
        return
      }
      const first = focusable[0]!
      const last = focusable[focusable.length - 1]!
      // Focus that left the dialog (a click on the page behind it) comes back on the next Tab.
      if (!container.contains(document.activeElement)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      window.cancelAnimationFrame(focusFrame)
      document.removeEventListener('keydown', handleKeyDown)
      const index = openTraps.indexOf(token)
      if (index >= 0) openTraps.splice(index, 1)
      if (returnFocus?.isConnected) returnFocus.focus()
    }
  }, [active])

  return containerRef
}

function focusableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((element) => {
    if (element.closest('[hidden], [aria-hidden="true"]')) return false
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(element)
      if (style.display === 'none' || style.visibility === 'hidden') return false
    }
    return true
  })
}
