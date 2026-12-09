import { useEffect, useMemo, useRef, useState } from 'react'
import { type Locale, type StableId } from '@cesta/domain'
import type { NavigationSection } from '../types.js'
import { appNavigationUrl, readAppNavigation, type AppNavigation } from '../navigation.js'
import { unsavedWorkMessage } from './archiveHelpers.js'

/** The section and open Item, kept in the URL; leaving unsaved editor or recorder work asks first. */
export function useAppNavigation(locale: Locale) {
  const initialNavigation = useMemo<AppNavigation>(
    () =>
      typeof window === 'undefined'
        ? { section: 'library' }
        : readAppNavigation(new URL(window.location.href)),
    [],
  )
  const [section, setSection] = useState<NavigationSection>(initialNavigation.section)
  const [editorDirty, setEditorDirty] = useState(false)
  // True while the recorder holds a recording in progress or an unsaved take.
  const [recorderBusy, setRecorderBusy] = useState(false)
  const [openItemId, setOpenItemId] = useState<StableId | undefined>(initialNavigation.itemId)
  const navigationInitializedRef = useRef(false)

  useEffect(() => {
    const current = new URL(window.location.href)
    const next = appNavigationUrl(current, {
      section,
      ...(openItemId ? { itemId: openItemId } : {}),
    })
    if (next.href !== current.href) {
      window.history[navigationInitializedRef.current ? 'pushState' : 'replaceState'](
        window.history.state,
        '',
        next,
      )
    }
    navigationInitializedRef.current = true
  }, [section, openItemId])

  useEffect(() => {
    const restoreNavigation = () => {
      const next = readAppNavigation(new URL(window.location.href))
      const leavingEditor = Boolean(openItemId && editorDirty && next.itemId !== openItemId)
      const leavingRecorder = recorderBusy && (next.section !== 'recorder' || Boolean(next.itemId))
      if (
        (leavingEditor || leavingRecorder) &&
        !window.confirm(unsavedWorkMessage(leavingRecorder ? 'recorder' : 'editor', locale))
      ) {
        const current = new URL(window.location.href)
        const restored = appNavigationUrl(current, { section, itemId: openItemId })
        window.history.pushState(window.history.state, '', restored)
        return
      }
      if (next.itemId !== openItemId) setEditorDirty(false)
      setSection(next.section)
      setOpenItemId(next.itemId)
    }
    window.addEventListener('popstate', restoreNavigation)
    return () => window.removeEventListener('popstate', restoreNavigation)
  }, [editorDirty, locale, openItemId, recorderBusy, section])

  useEffect(() => {
    if (!(openItemId && editorDirty) && !recorderBusy) return
    const confirmLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', confirmLeave)
    return () => window.removeEventListener('beforeunload', confirmLeave)
  }, [editorDirty, openItemId, recorderBusy])

  function confirmLeavingWork(target: { section: NavigationSection; itemId?: StableId }): boolean {
    if (recorderBusy && (target.section !== 'recorder' || target.itemId)) {
      return window.confirm(unsavedWorkMessage('recorder', locale))
    }
    if (openItemId && editorDirty && target.itemId !== openItemId) {
      return window.confirm(unsavedWorkMessage('editor', locale))
    }
    return true
  }

  function navigate(nextSection: NavigationSection) {
    if (!confirmLeavingWork({ section: nextSection })) return
    setEditorDirty(false)
    setOpenItemId(undefined)
    setSection(nextSection)
    // Move reading order into the new section instead of leaving focus on
    // the navigation button.
    window.requestAnimationFrame(() => {
      document.getElementById('cesta-main-content')?.focus()
    })
  }

  return {
    section,
    setSection,
    editorDirty,
    setEditorDirty,
    recorderBusy,
    setRecorderBusy,
    openItemId,
    setOpenItemId,
    initialNavigation,
    navigationInitializedRef,
    confirmLeavingWork,
    navigate,
  }
}

export type AppNavigationState = ReturnType<typeof useAppNavigation>
