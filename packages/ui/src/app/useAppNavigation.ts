import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type Locale, type StableId } from '@cesta/domain'
import type { NavigationSection } from '../types.js'
import { appNavigationUrl, readAppNavigation, type AppNavigation } from '../navigation.js'
import type { DraftGuard } from '../components/draftGuard.js'
import { unsavedWorkMessage } from './archiveHelpers.js'
import { createRandomUuid } from '../utils.js'

interface NavigationEntry {
  session: string
  position: number
  parent?: NavigationSection
}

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
  const entry = useRef<NavigationEntry | undefined>(undefined)

  useLayoutEffect(() => {
    const current = new URL(window.location.href)
    const next = appNavigationUrl(current, {
      section,
      ...(openItemId ? { itemId: openItemId } : {}),
    })
    if (entry.current && next.href === current.href) return
    const previous = readAppNavigation(current)
    // A direct link has no known parent. Replace it on return. Switching
    // Items in one editor also keeps a single step back to the list.
    const replace = !entry.current || (previous.section === section && !!previous.itemId)
    const parent =
      openItemId && previous.section === section
        ? previous.itemId
          ? entry.current?.parent
          : section
        : undefined
    entry.current = {
      session: entry.current?.session ?? createRandomUuid(),
      position: (entry.current?.position ?? 0) + (replace ? 0 : 1),
      parent,
    }
    window.history[replace ? 'replaceState' : 'pushState'](
      { ...window.history.state, cestaNavigation: entry.current },
      '',
      next,
    )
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
        if (entries.some((entry) => entry.dirty && entry.confirmLeave?.() === false)) return false
        const changes =
          entries.some((entry) => entry.dirty && !entry.confirmLeave) ||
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
    function restoreNavigation(event: PopStateEvent) {
      const url = new URL(window.location.href)
      const target = readAppNavigation(url)
      const previous = entry.current
      const incoming = event.state?.cestaNavigation as NavigationEntry | undefined
      const known = previous && incoming && previous.session === incoming.session
      if (target.section === section && target.itemId === openItemId) {
        if (known) entry.current = incoming
        return
      }
      if (!confirmLeavingWork(target)) {
        // Undo a canceled Back or Forward without truncating the forward history.
        if (known && previous.position !== incoming.position)
          window.history.go(previous.position - incoming.position)
        else
          window.history.pushState(
            { ...window.history.state, cestaNavigation: previous },
            '',
            appNavigationUrl(url, { section, itemId: openItemId }),
          )
        return
      }
      entry.current = known ? incoming : undefined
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

  function returnFromItem() {
    setEditorDirty(false)
    if (entry.current?.parent === section) window.history.back()
    else setOpenItemId(undefined)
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
    if (nextSection === section && openItemId) return returnFromItem()
    setEditorDirty(false)
    setOpenItemId(undefined)
    setMapIntent(undefined)
    setSection(nextSection)
    // Move reading order into the new section instead of leaving focus on
    // the navigation button.
    window.requestAnimationFrame(() => {
      const main = document.getElementById('cesta-main-content')
      if (!main?.contains(document.activeElement)) main?.focus()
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
    returnFromItem,
    showOnMap,
    mapIntent,
    initialNavigation,
    confirmLeavingWork,
    navigate,
  }
}

export type AppNavigationState = ReturnType<typeof useAppNavigation>
