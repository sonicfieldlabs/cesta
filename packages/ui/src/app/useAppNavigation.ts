import { useEffect, useMemo, useRef, useState } from 'react'
import { type Locale, type StableId } from '@cesta/domain'
import type { NavigationSection } from '../types.js'
import { appNavigationUrl, readAppNavigation, type AppNavigation } from '../navigation.js'
import type { DraftGuard } from '../components/draftGuard.js'
import { unsavedWorkMessage } from './archiveHelpers.js'

/** The section and open Item, kept in the URL; leaving unsaved editor or recorder work asks first. */
export function useAppNavigation(locale: Locale, onBlocked?: () => void) {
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
  const guards = useMemo(() => new Set<DraftGuard>(), [])
  const [mapIntent, setMapIntent] = useState<{ itemId: StableId; token: number }>()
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

  const confirmLeavingWork = useMemo(
    () =>
      (target: { section: NavigationSection; itemId?: StableId }, force = false) => {
        const leavingRecorder =
          recorderBusy && (force || target.section !== 'recorder' || !!target.itemId)
        const entries = [...guards]
        if (entries.some((entry) => entry.blocked)) {
          onBlocked?.()
          return false
        }
        const changes =
          entries.some((entry) => entry.dirty) ||
          (editorDirty && (force || target.itemId !== openItemId))
        if (
          (changes || leavingRecorder) &&
          !window.confirm(unsavedWorkMessage(leavingRecorder ? 'recorder' : 'editor', locale))
        )
          return false
        for (const entry of entries) entry.dismiss?.()
        return true
      },
    [editorDirty, guards, locale, onBlocked, openItemId, recorderBusy],
  )

  useEffect(() => {
    function restoreNavigation() {
      const url = new URL(window.location.href)
      const target = readAppNavigation(url)
      if (!confirmLeavingWork(target)) {
        window.history.pushState(
          window.history.state,
          '',
          appNavigationUrl(url, { section, itemId: openItemId }),
        )
        return
      }
      if (target.itemId !== openItemId) setEditorDirty(false)
      setMapIntent(undefined)
      setSection(target.section)
      setOpenItemId(target.itemId)
    }
    function confirmLeave(event: BeforeUnloadEvent) {
      if (
        !editorDirty &&
        !recorderBusy &&
        ![...guards].some((entry) => entry.dirty || entry.blocked)
      )
        return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('popstate', restoreNavigation)
    window.addEventListener('beforeunload', confirmLeave)
    return () => {
      window.removeEventListener('popstate', restoreNavigation)
      window.removeEventListener('beforeunload', confirmLeave)
    }
  }, [confirmLeavingWork, editorDirty, guards, openItemId, recorderBusy, section])

  function openFromView(itemId: StableId) {
    if (itemId === openItemId || !confirmLeavingWork({ section, itemId })) return false
    setEditorDirty(false)
    setOpenItemId(itemId)
    return true
  }
  function showOnMap(itemId: StableId) {
    if (!confirmLeavingWork({ section: 'map' })) return false
    setEditorDirty(false)
    setMapIntent({ itemId, token: Date.now() })
    setOpenItemId(undefined)
    setSection('map')
    return true
  }

  function navigate(nextSection: NavigationSection) {
    if (nextSection === section && !openItemId) return
    if (!confirmLeavingWork({ section: nextSection })) return
    setEditorDirty(false)
    setOpenItemId(undefined)
    setMapIntent(undefined)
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
    guards,
    openFromView,
    showOnMap,
    mapIntent,
    initialNavigation,
    navigationInitializedRef,
    confirmLeavingWork,
    navigate,
  }
}

export type AppNavigationState = ReturnType<typeof useAppNavigation>
