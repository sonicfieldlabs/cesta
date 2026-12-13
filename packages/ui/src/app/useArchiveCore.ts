import appPackage from '../../package.json' with { type: 'json' }
import { playbackStore } from '../playback/playbackStore.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  hydrateBrowserAudioRegistry,
  readBrowserStorageReport,
  resolveBrowserAttachmentUrl,
  subscribeBrowserAudio,
  subscribeBrowserStorageErrors,
  type BrowserStorageReport,
  type LocalProcessingJob,
} from '@cesta/client'
import {
  createDefaultProjectTemplate,
  type Activity,
  type Item,
  type MediaAttachment,
  type Project,
  type ProjectTemplate,
  type StableId,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { type WorkstationState } from '../features/workstation/index.js'
import type { AvailableDesktopUpdate, CestaAppProps } from '../types.js'
import { archiveStats } from '../cestaAppHelpers.js'
import type { SettingsStorageStatus } from '../features/settings/SettingsView.js'
import { loadLocalAttribution } from '../features/attribution/store.js'
import { getWorkstationStorage, getLocalIdentityStorage } from './archiveHelpers.js'

import { useAppNavigation } from './useAppNavigation.js'

/** Archive state, notices, the desktop update check and the derived values the views read. */
export function useArchiveCore({
  repository,
  localStateRepository,
  workspace,
  projects: initialProjects,
  activities: initialActivities,
  projectTemplates: initialProjectTemplates,
  users,
  initialLocale = 'en',
  demoMediaBaseUrl = '/demo',
  localLibrary,
  resolveMediaSources,
  mapProvider,
  runtimeProfile = localLibrary?.mode === 'native'
    ? 'desktop-local'
    : localLibrary?.mode === 'preview'
      ? 'desktop-preview'
      : 'browser-local',
  appVersion = appPackage.version,
  desktopUpdater,
}: CestaAppProps) {
  const identityStorage = getLocalIdentityStorage()
  const [localContributor, setLocalContributor] = useState(() =>
    loadLocalAttribution(identityStorage, users, workspace),
  )
  const effectiveUsers = useMemo(
    () => [localContributor, ...users.filter((user) => user.id !== localContributor.id)],
    [localContributor, users],
  )
  const [items, setItems] = useState<Item[]>([])
  const [projects, setProjects] = useState<Project[]>(initialProjects)
  const [activities, setActivities] = useState<Activity[]>(initialActivities)
  // Created once, like the initial Projects they belong to: each default template is stamped
  // with the time the archive opened.
  const [defaultProjectTemplates] = useState<ProjectTemplate[]>(() => {
    if (initialProjectTemplates?.length) return initialProjectTemplates
    return initialProjects.map((project, index) =>
      createDefaultProjectTemplate(
        project.id,
        project.createdByUserId,
        new Date(Date.now() + index),
      ),
    )
  })
  const [projectTemplates, setProjectTemplates] =
    useState<ProjectTemplate[]>(defaultProjectTemplates)
  const [processingJobs, setProcessingJobs] = useState<LocalProcessingJob[]>([])
  // Local preferences do not require a signed-in session.
  const [locale, setLocale] = useState(() => localContributor.locale ?? initialLocale)
  const [toast, setToast] = useState('')
  const [error, setError] = useState('')
  const notifyNavigationBlocked = useCallback(() => {
    setToast(translate(locale, 'saving'))
  }, [locale])
  const navigation = useAppNavigation(locale, notifyNavigationBlocked)
  const { section, openItemId } = navigation
  const [selectedId, setSelectedId] = useState<StableId>()
  const [createOpen, setCreateOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [needsLibrary, setNeedsLibrary] = useState(false)
  const [openingLibrary, setOpeningLibrary] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [startupError, setStartupError] = useState('')
  const [workstationState, setWorkstationState] = useState<WorkstationState>()
  const [workstationStorageStatus, setWorkstationStorageStatus] = useState<SettingsStorageStatus>(
    () => (getWorkstationStorage() ? 'checking' : 'unavailable'),
  )
  const [localStateConflict, setLocalStateConflict] = useState(false)
  const [activeLibraryPath, setActiveLibraryPath] = useState<string | undefined>()
  const [browserMediaTick, setBrowserMediaTick] = useState(0)

  const browserArchive = localLibrary?.mode !== 'native'
  useEffect(() => {
    if (!browserArchive) return
    const unsubscribe = subscribeBrowserAudio(() => setBrowserMediaTick((tick) => tick + 1))
    void hydrateBrowserAudioRegistry().catch(() => undefined)
    return unsubscribe
  }, [browserArchive])

  const pendingJobCount = useMemo(
    () => processingJobs.filter((job) => job.state === 'queued' || job.state === 'running').length,
    [processingJobs],
  )
  const noteCount = workstationState?.notes.length
  const scoreCount = workstationState?.scores.length
  const settingsStats = useMemo(() => {
    if (section !== 'settings' || noteCount === undefined || scoreCount === undefined)
      return undefined
    return archiveStats(items, projects.length, pendingJobCount, noteCount, scoreCount)
  }, [items, noteCount, pendingJobCount, projects.length, scoreCount, section])

  useEffect(() => () => playbackStore.stop(), [repository, activeLibraryPath])
  useEffect(() => {
    playbackStore.reconcile(items)
  }, [items])
  const [browserStorageReport, setBrowserStorageReport] = useState<BrowserStorageReport>()
  useEffect(() => {
    if (section !== 'settings' || !browserArchive) return
    let active = true
    void readBrowserStorageReport().then((report) => {
      if (active) setBrowserStorageReport(report)
    })
    return () => {
      active = false
    }
  }, [browserArchive, items, section])

  // Attribution edits must not reload the archive or clobber local drafts.
  const workstationSourcesRef = useRef({ users: effectiveUsers, workspace, locale })
  useEffect(() => {
    workstationSourcesRef.current = { users: effectiveUsers, workspace, locale }
  }, [effectiveUsers, locale, workspace])

  const toastTimer = useRef<number | undefined>(undefined)
  const errorTimer = useRef<number | undefined>(undefined)

  useEffect(
    () => () => {
      if (toastTimer.current !== undefined) window.clearTimeout(toastTimer.current)
      if (errorTimer.current !== undefined) window.clearTimeout(errorTimer.current)
    },
    [],
  )

  const notify = useCallback((message: string) => {
    setToast(message)
    if (toastTimer.current !== undefined) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 2600)
  }, [])

  // Quiet update check at startup: a found update is announced once and offered in Settings;
  // an unreachable server (offline use) is only logged.
  const [availableUpdate, setAvailableUpdate] = useState<AvailableDesktopUpdate | undefined>()
  const updateCheckStarted = useRef(false)
  useEffect(() => {
    if (!desktopUpdater || updateCheckStarted.current) return
    updateCheckStarted.current = true
    desktopUpdater
      .check()
      .then((update) => {
        if (!update) return
        setAvailableUpdate(update)
        notify(translate(locale, 'desktopUpdateNotice'))
      })
      .catch((caught: unknown) => console.info('Cesta update check failed', caught))
  }, [desktopUpdater, locale, notify])

  const reportError = useCallback((caught: unknown) => {
    const message =
      caught instanceof Error
        ? caught.message
        : translate(workstationSourcesRef.current.locale, 'unexpectedError')
    setError(message)
    if (errorTimer.current !== undefined) window.clearTimeout(errorTimer.current)
    errorTimer.current = window.setTimeout(() => setError(''), 5000)
  }, [])

  useEffect(() => subscribeBrowserStorageErrors((failure) => reportError(failure)), [reportError])

  useEffect(() => {
    if (!localLibrary) return
    let active = true
    void localLibrary
      .getStatus()
      .then((status) => {
        if (active) setActiveLibraryPath(status?.path)
      })
      .catch(() => undefined)
    void localLibrary
      .listProcessingJobs()
      .then((jobs) => {
        if (active) setProcessingJobs(jobs)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [localLibrary])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  const openItem = useMemo(() => items.find((item) => item.id === openItemId), [items, openItemId])
  // One resolver per runtime and per change of the browser audio registry: memoised rows and
  // clips keep the same function between renders and still re-resolve when stored audio changes.
  const mediaResolver = useMemo(() => {
    const resolve = resolveMediaSources ?? localLibrary?.resolveMediaSources.bind(localLibrary)
    if (!resolve) return undefined
    void browserMediaTick
    return (...args: Parameters<typeof resolve>) => resolve(...args)
  }, [browserMediaTick, localLibrary, resolveMediaSources])

  // The editor memoises its attachment strip on this; it changes identity with the browser
  // registry so stored images still appear once they are read back.
  const attachmentResolver = useMemo(() => {
    void browserMediaTick
    const resolveNative = localLibrary?.resolveAttachmentUrl?.bind(localLibrary)
    return (item: Item, attachment: MediaAttachment) =>
      resolveNative?.(item, attachment) ?? resolveBrowserAttachmentUrl(attachment)
  }, [browserMediaTick, localLibrary])

  return {
    ...navigation,
    localContributor,
    setLocalContributor,
    items,
    setItems,
    projects,
    setProjects,
    activities,
    setActivities,
    projectTemplates,
    setProjectTemplates,
    processingJobs,
    setProcessingJobs,
    locale,
    setLocale,
    selectedId,
    setSelectedId,
    createOpen,
    setCreateOpen,
    importOpen,
    setImportOpen,
    loading,
    setLoading,
    needsLibrary,
    setNeedsLibrary,
    openingLibrary,
    setOpeningLibrary,
    loadAttempt,
    setLoadAttempt,
    startupError,
    setStartupError,
    toast,
    setToast,
    error,
    setError,
    workstationState,
    setWorkstationState,
    workstationStorageStatus,
    setWorkstationStorageStatus,
    localStateConflict,
    setLocalStateConflict,
    activeLibraryPath,
    setActiveLibraryPath,
    setBrowserMediaTick,
    mediaResolver,
    attachmentResolver,
    browserStorageReport,
    setBrowserStorageReport,
    availableUpdate,
    setAvailableUpdate,
    identityStorage,
    effectiveUsers,
    defaultProjectTemplates,
    pendingJobCount,
    noteCount,
    scoreCount,
    settingsStats,
    browserArchive,
    workstationSourcesRef,
    toastTimer,
    errorTimer,
    notify,
    updateCheckStarted,
    reportError,
    openItem,
    repository,
    localStateRepository,
    workspace,
    initialProjects,
    initialActivities,
    initialProjectTemplates,
    users,
    initialLocale,
    demoMediaBaseUrl,
    localLibrary,
    resolveMediaSources,
    mapProvider,
    runtimeProfile,
    appVersion,
    desktopUpdater,
  }
}

export type ArchiveCore = ReturnType<typeof useArchiveCore>
