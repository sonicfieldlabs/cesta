import { drainMediaCleanup, removedNoteMedia } from '../features/workstation/mediaCleanup.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { type MediaRelease, type LocalArchiveState } from '@cesta/client'
import { assertValidProjectTemplate, isStableId, type Item } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import {
  createWorkstationRecoveryReport,
  loadWorkstationState,
  serializeWorkstationState,
  parseWorkstationState,
  type WorkstationState,
} from '../features/workstation/index.js'
import { loadLocalAttribution } from '../features/attribution/store.js'
import { recoverReferencedContext } from '../features/workstation/recoverContext.js'
import {
  clearPendingArchive,
  pendingTabId,
  prunePendingArchives,
  recoverPendingArchive,
  recoveryCopies,
  storePendingArchive,
} from '../features/workstation/pendingArchive.js'
import {
  LOCAL_STATE_SAVE_DEBOUNCE_MS,
  getWorkstationStorage,
  persistWorkstationState,
  createEphemeralWorkstationState,
} from './archiveHelpers.js'
import type { ArchiveCore } from './useArchiveCore.js'

/**
 * Loads the archive at startup and keeps the local archive document saved: debounced durable
 * writes, a pending copy per tab, other-tab changes and conflicts.
 */
export function useLocalArchivePersistence(context: ArchiveCore) {
  const {
    repository,
    localStateRepository,
    workspace,
    initialProjects,
    initialActivities,
    users,
    localLibrary,
    localContributor,
    setLocalContributor,
    setItems,
    projects,
    setProjects,
    activities,
    setActivities,
    projectTemplates,
    setProjectTemplates,
    setLocale,
    setSelectedId,
    setLoading,
    setNeedsLibrary,
    loadAttempt,
    setStartupError,
    workstationState,
    setWorkstationState,
    setWorkstationStorageStatus,
    localStateConflict,
    setLocalStateConflict,
    identityStorage,
    defaultProjectTemplates,
    workstationSourcesRef,
    notify,
    reportError,
    setOpenItemId,
  } = context
  const sourceItems = useRef(context.items)
  useEffect(() => {
    sourceItems.current = context.items
  }, [context.items])
  const [saveAttempt, setSaveAttempt] = useState(0)
  const [archiveScope, setArchiveScope] = useState<string | null>(null)
  const workstationStateRef = useRef<WorkstationState | undefined>(undefined)
  const localStateRevisionRef = useRef(0)
  const localStateScopeRef = useRef<string | null>(null)
  const localStateReadyRef = useRef(false)
  const localStateQueuedRef = useRef('')
  const localStatePersistedRef = useRef('')
  const localStateWriteRef = useRef<Promise<void>>(Promise.resolve())
  const localStateValueRef = useRef<LocalArchiveState | undefined>(undefined)
  const latestDraftPartsRef = useRef<
    | {
        projects: typeof projects
        activities: typeof activities
        projectTemplates: typeof projectTemplates
        localContributor: typeof localContributor
        workstationState: WorkstationState
      }
    | undefined
  >(undefined)
  const releasesRef = useRef(new Map<string, MediaRelease>())
  const [pendingWriter] = useState(() => (typeof window === 'undefined' ? '' : pendingTabId()))
  const pendingTabIdRef = useRef(pendingWriter)
  function retryArchiveSave() {
    localStateQueuedRef.current = localStatePersistedRef.current
    setSaveAttempt((value) => value + 1)
  }
  const stageLocalArchive = useCallback(
    (update: Partial<LocalArchiveState>) => {
      if (!localStateRepository || !localStateReadyRef.current || !localStateValueRef.current)
        return
      const next = { ...localStateValueRef.current, ...update }
      if (localStateRepository.cleanupQueue && update.workstation) {
        for (const entry of removedNoteMedia(localStateValueRef.current, next))
          releasesRef.current.set(entry.id, entry)
      }
      localStateValueRef.current = next
      const staged = storePendingArchive(
        localStateScopeRef.current,
        pendingTabIdRef.current!,
        localStateRevisionRef.current,
        next,
        [...releasesRef.current.values()],
      )
      setWorkstationStorageStatus(staged ? 'pending' : 'unavailable')
    },
    [localStateRepository, setWorkstationStorageStatus],
  )
  const stageWorkstation = useCallback(
    (next: WorkstationState) => {
      if (localStateRepository) stageLocalArchive({ workstation: serializeWorkstationState(next) })
    },
    [localStateRepository, stageLocalArchive],
  )

  const loadLocalArchive = useCallback(
    async (nextItems: Item[]): Promise<void> => {
      const sources = workstationSourcesRef.current
      const storage = getWorkstationStorage()
      const report = createWorkstationRecoveryReport()
      if (localStateRepository) {
        const scope = await localStateRepository.scopeId()
        const document = scope ? await localStateRepository.load(scope) : null
        if (
          document &&
          (document.format !== 'cesta-local-archive@1' ||
            !Number.isSafeInteger(document.revision) ||
            document.revision < 1)
        ) {
          throw new Error(
            'The local archive state has an unsupported format or revision; its original data was preserved.',
          )
        }
        let nextValue: LocalArchiveState | undefined = document?.value
        let revision = document?.revision ?? 0
        if (scope && !nextValue) {
          let alreadyMigrated = false
          try {
            alreadyMigrated = storage?.getItem('cesta.ui.local-archive.legacy-imported.v1') === '1'
          } catch {
            /* Legacy storage unavailable. */
          }
          const attribution = alreadyMigrated
            ? loadLocalAttribution(undefined, users, workspace)
            : loadLocalAttribution(identityStorage, users, workspace)
          const workstation =
            alreadyMigrated || !storage
              ? createEphemeralWorkstationState(nextItems, [attribution, ...users], workspace)
              : loadWorkstationState(
                  storage,
                  { items: nextItems, users: [attribution, ...users], workspace },
                  report,
                )
          const nativeLibrary = localLibrary?.mode === 'native'
          const referencedActivityIds = new Set(nextItems.map((item) => item.activityId))
          const startingActivities = nativeLibrary
            ? initialActivities.filter((activity) => referencedActivityIds.has(activity.id))
            : initialActivities
          const referencedProjectIds = new Set([
            ...nextItems.map((item) => item.projectId),
            ...startingActivities.map((activity) => activity.projectId),
            ...workstation.notes.map((note) => note.projectId),
            ...workstation.scores.map((score) => score.projectId),
          ])
          const startingProjects = nativeLibrary
            ? initialProjects.filter((project) => referencedProjectIds.has(project.id))
            : initialProjects
          nextValue = {
            projects: startingProjects,
            activities: startingActivities,
            projectTemplates: nativeLibrary
              ? defaultProjectTemplates.filter((template) =>
                  referencedProjectIds.has(template.projectId),
                )
              : defaultProjectTemplates,
            attribution,
            workstation: serializeWorkstationState(workstation),
          }
          // Detect contradictory legacy references before committing the migration.
          recoverReferencedContext(
            nextItems,
            workstation.notes,
            workstation.scores,
            startingProjects,
            startingActivities,
            workspace,
            sources.locale,
          )
          try {
            const saved = await localStateRepository.save(nextValue, 0, scope)
            revision = saved.revision
            try {
              storage?.setItem('cesta.ui.local-archive.legacy-imported.v1', '1')
            } catch {
              /* Durable archive is already committed. */
            }
          } catch (caught) {
            // A second tab can complete the same first-open migration first.
            // Read its committed document instead of treating that CAS loss as corruption.
            const committed = await localStateRepository.load(scope)
            if (!committed) throw caught
            nextValue = committed.value
            revision = committed.revision
          }
        }
        const durableValue = nextValue
        releasesRef.current.clear()
        if (scope && document) {
          const pending = recoverPendingArchive(scope, pendingTabIdRef.current!, revision)
          if (pending) {
            nextValue = pending
            const copy = recoveryCopies(scope).find(
              (c) =>
                c.pending?.writer === pendingTabIdRef.current && c.pending?.revision === revision,
            )
            for (const entry of copy?.pending?.releases ?? [])
              releasesRef.current.set(entry.id, entry)
          }
        }
        const workstation = nextValue
          ? parseWorkstationState(nextValue.workstation, report)
          : undefined
        const dropped = report.droppedNotes + report.droppedScores + report.droppedRuntime
        if (
          nextValue &&
          (!Array.isArray(nextValue.projects) ||
            !Array.isArray(nextValue.activities) ||
            !Array.isArray(nextValue.projectTemplates) ||
            !nextValue.attribution ||
            !isStableId(nextValue.attribution.id) ||
            !isStableId(nextValue.attribution.actorId) ||
            nextValue.attribution.workspaceId !== workspace.id ||
            !workstation ||
            (document && dropped > 0))
        ) {
          throw new Error('The local archive state is invalid; its original data was preserved.')
        }
        nextValue?.projectTemplates.forEach(assertValidProjectTemplate)
        if (nextValue && workstation) {
          const recovered = recoverReferencedContext(
            nextItems,
            workstation.notes,
            workstation.scores,
            nextValue.projects,
            nextValue.activities,
            workspace,
            sources.locale,
          )
          if (recovered.recoveredCount > 0) {
            nextValue = {
              ...nextValue,
              projects: recovered.projects,
              activities: recovered.activities,
            }
            notify(translate(sources.locale, 'localRecordsRecovered'))
          }
        }
        // A failed open must leave recovery copies and queued media untouched.
        if (scope && document) {
          prunePendingArchives(scope, pendingTabIdRef.current!, revision)
          if (localStateRepository.cleanupQueue)
            void drainMediaCleanup(localStateRepository, repository, scope).catch(reportError)
        }
        localStateReadyRef.current = false
        localStateScopeRef.current = scope
        setArchiveScope(scope)
        localStateRevisionRef.current = revision
        localStateQueuedRef.current = durableValue ? JSON.stringify(durableValue) : ''
        localStatePersistedRef.current = localStateQueuedRef.current
        localStateValueRef.current = nextValue
        setProjects(nextValue?.projects ?? initialProjects)
        setActivities(nextValue?.activities ?? initialActivities)
        setProjectTemplates(nextValue?.projectTemplates ?? defaultProjectTemplates)
        if (nextValue) {
          setLocalContributor(nextValue.attribution)
          setLocale(nextValue.attribution.locale)
        }
        setWorkstationState(
          workstation ?? createEphemeralWorkstationState(nextItems, sources.users, workspace),
        )
        setWorkstationStorageStatus(
          scope ? (nextValue === durableValue ? 'ready' : 'pending') : 'unavailable',
        )
        setNeedsLibrary(localLibrary?.mode === 'native' && !scope)
        setLocalStateConflict(false)
        localStateReadyRef.current = Boolean(scope)
      } else {
        setWorkstationState(
          storage
            ? loadWorkstationState(
                storage,
                { items: nextItems, users: sources.users, workspace: sources.workspace },
                report,
              )
            : createEphemeralWorkstationState(nextItems, sources.users, sources.workspace),
        )
      }
      const dropped = report.droppedNotes + report.droppedScores + report.droppedRuntime
      if (dropped > 0 || report.quarantineKey || repository.recoveryNotice)
        notify(translate(sources.locale, 'localRecordsRecovered'))
    },
    [
      workstationSourcesRef,
      localStateRepository,
      notify,
      workspace,
      setProjects,
      initialProjects,
      setActivities,
      initialActivities,
      setProjectTemplates,
      defaultProjectTemplates,
      setWorkstationState,
      setWorkstationStorageStatus,
      setNeedsLibrary,
      localLibrary?.mode,
      setLocalStateConflict,
      users,
      identityStorage,
      repository,
      reportError,
      setLocalContributor,
      setLocale,
    ],
  )

  useEffect(() => {
    let active = true
    void repository
      .list()
      .then(async (nextItems) => {
        if (!active) return
        await loadLocalArchive(nextItems)
        if (!active) return
        setItems(nextItems)
        setOpenItemId((current) =>
          current && nextItems.some((item) => item.id === current) ? current : undefined,
        )
        setSelectedId(nextItems[0]?.id)
      })
      .catch((caught: unknown) => {
        if (!active) return
        setStartupError(
          caught instanceof Error
            ? caught.message
            : translate(workstationSourcesRef.current.locale, 'unableToOpenArchive'),
        )
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [
    loadAttempt,
    loadLocalArchive,
    repository,
    setItems,
    setLoading,
    setOpenItemId,
    setSelectedId,
    setStartupError,
    workstationSourcesRef,
  ])

  useEffect(() => {
    if (!localStateRepository || !localStateReadyRef.current || !workstationState) return
    latestDraftPartsRef.current = {
      projects,
      activities,
      projectTemplates,
      localContributor,
      workstationState,
    }
    let fired = false
    let queuedSerialized: string | undefined
    let commitTimer: number | undefined

    // Debounce the synchronous JSON serialization + localStorage staging slightly so rapid
    // keystrokes/drags never block the main thread; `pagehide`/unmount still flushes synchronously.
    const PENDING_STAGE_DEBOUNCE_MS = 120
    const stageTimer = window.setTimeout(() => {
      let serialized: string
      let value: LocalArchiveState
      try {
        value = {
          projects,
          activities,
          projectTemplates,
          attribution: localContributor,
          workstation: serializeWorkstationState(workstationState),
        }
        serialized = JSON.stringify(value)
      } catch (caught) {
        reportError(caught)
        return
      }
      localStateValueRef.current = value
      if (localStateConflict) {
        storePendingArchive(
          localStateScopeRef.current,
          pendingTabIdRef.current!,
          localStateRevisionRef.current,
          value,
          [...releasesRef.current.values()],
        )
        return
      }
      if (serialized === localStateQueuedRef.current && !releasesRef.current.size) {
        if (serialized === localStatePersistedRef.current) {
          clearPendingArchive(localStateScopeRef.current, pendingTabIdRef.current!)
          setWorkstationStorageStatus('ready')
        }
        return
      }
      queuedSerialized = serialized
      localStateQueuedRef.current = serialized
      const scope = localStateScopeRef.current
      const staged = storePendingArchive(
        scope,
        pendingTabIdRef.current!,
        localStateRevisionRef.current,
        value,
        [...releasesRef.current.values()],
      )
      setWorkstationStorageStatus(staged ? 'pending' : 'unavailable')
      const remainingDelay = Math.max(0, LOCAL_STATE_SAVE_DEBOUNCE_MS - PENDING_STAGE_DEBOUNCE_MS)
      commitTimer = window.setTimeout(() => {
        fired = true
        // A Project import may have committed a newer document meanwhile.
        if (localStateQueuedRef.current !== serialized) return
        localStateWriteRef.current = localStateWriteRef.current
          .catch(() => undefined)
          .then(async () => {
            if (localStateQueuedRef.current !== serialized) return
            if (scope !== (await localStateRepository.scopeId())) return
            const releases =
              localStateRepository.cleanupQueue && localStatePersistedRef.current
                ? removedNoteMedia(
                    JSON.parse(localStatePersistedRef.current) as LocalArchiveState,
                    value,
                  )
                : []
            const pendingReleases = [...releasesRef.current.values()]
            const saved = await localStateRepository.save(
              value,
              localStateRevisionRef.current,
              scope,
              [
                ...new Map(
                  [...releases, ...pendingReleases].map((entry) => [entry.id, entry]),
                ).values(),
              ],
              sourceItems.current,
            )
            for (const entry of pendingReleases)
              if (releasesRef.current.get(entry.id) === entry) releasesRef.current.delete(entry.id)
            localStateRevisionRef.current = saved.revision
            localStatePersistedRef.current = serialized
            if (localStateQueuedRef.current === serialized)
              clearPendingArchive(scope, pendingTabIdRef.current!)
            else if (localStateValueRef.current)
              storePendingArchive(
                scope,
                pendingTabIdRef.current!,
                saved.revision,
                localStateValueRef.current,
                [...releasesRef.current.values()],
              )
            setWorkstationStorageStatus(
              localStateQueuedRef.current === serialized ? 'ready' : 'pending',
            )
            if (scope && (releases.length || pendingReleases.length))
              void drainMediaCleanup(localStateRepository, repository, scope).catch(reportError)
          })
          .catch((caught: unknown) => {
            setWorkstationStorageStatus('unavailable')
            if (caught instanceof Error && /revision conflict/i.test(caught.message))
              setLocalStateConflict(true)
            reportError(caught)
          })
      }, remainingDelay)
    }, PENDING_STAGE_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(stageTimer)
      if (commitTimer !== undefined) window.clearTimeout(commitTimer)
      // Cancelled before it ran: let the next value schedule its own save,
      // even when it serialises to the same text.
      if (!fired && queuedSerialized && localStateQueuedRef.current === queuedSerialized)
        localStateQueuedRef.current = localStatePersistedRef.current
    }
  }, [
    activities,
    saveAttempt,
    repository,
    localContributor,
    localStateConflict,
    localStateRepository,
    projects,
    projectTemplates,
    reportError,
    workstationState,
    setWorkstationStorageStatus,
    setLocalStateConflict,
  ])

  async function loadSavedArchiveAfterConflict() {
    if (!localStateRepository) return
    try {
      const document = await localStateRepository.load(localStateScopeRef.current)
      if (!document) throw new Error('The saved archive could not be loaded.')
      const workstation = parseWorkstationState(document.value.workstation)
      if (!workstation) throw new Error('The saved workstation data is invalid.')
      localStateReadyRef.current = false
      localStateRevisionRef.current = document.revision
      localStateQueuedRef.current = JSON.stringify(document.value)
      localStatePersistedRef.current = localStateQueuedRef.current
      localStateValueRef.current = document.value
      releasesRef.current.clear()
      prunePendingArchives(localStateScopeRef.current!, pendingTabIdRef.current!, document.revision)
      setProjects(document.value.projects)
      setActivities(document.value.activities)
      setProjectTemplates(document.value.projectTemplates)
      setLocalContributor(document.value.attribution)
      setLocale(document.value.attribution.locale)
      setWorkstationState(workstation)
      setLocalStateConflict(false)
      setWorkstationStorageStatus('ready')
      localStateReadyRef.current = true
    } catch (caught) {
      reportError(caught)
    }
  }

  useEffect(() => {
    if (!localStateRepository?.subscribe) return
    return localStateRepository.subscribe(() => {
      void localStateWriteRef.current
        .then(async () => {
          const document = await localStateRepository.load(localStateScopeRef.current)
          if (!document || document.revision === localStateRevisionRef.current) return
          if (JSON.stringify(localStateValueRef.current) !== localStatePersistedRef.current) {
            setLocalStateConflict(true)
            reportError(
              new Error('Another tab changed this archive while local edits are pending.'),
            )
            return
          }
          const next = document.value
          const workstation = parseWorkstationState(next.workstation)
          if (!workstation)
            throw new Error('A changed local archive contains invalid workstation data.')
          localStateRevisionRef.current = document.revision
          localStateQueuedRef.current = JSON.stringify(next)
          localStatePersistedRef.current = localStateQueuedRef.current
          localStateValueRef.current = next
          setProjects(next.projects)
          setActivities(next.activities)
          setProjectTemplates(next.projectTemplates)
          setLocalContributor(next.attribution)
          setLocale(next.attribution.locale)
          setWorkstationState(workstation)
        })
        .catch(reportError)
    })
  }, [
    localStateRepository,
    reportError,
    setActivities,
    setLocalContributor,
    setLocalStateConflict,
    setLocale,
    setProjectTemplates,
    setProjects,
    setWorkstationState,
  ])

  useEffect(() => {
    if (!repository.subscribe) return
    return repository.subscribe(() => {
      void repository.list().then(setItems).catch(reportError)
    })
  }, [repository, reportError, setItems])

  useEffect(() => {
    workstationStateRef.current = workstationState
  }, [workstationState])

  const persistFailureNoticeRef = useRef(false)
  useEffect(() => {
    if (localStateRepository) return
    if (!workstationState) return
    const timeout = window.setTimeout(() => {
      const persisted = persistWorkstationState(workstationState)
      setWorkstationStorageStatus(persisted ? 'ready' : 'unavailable')
      if (persisted) {
        persistFailureNoticeRef.current = false
      } else if (getWorkstationStorage() && !persistFailureNoticeRef.current) {
        // Losing persistence must be visible at edit time, not only in Settings.
        persistFailureNoticeRef.current = true
        reportError(
          new Error(translate(workstationSourcesRef.current.locale, 'workstationPersistFailed')),
        )
      }
    }, 250)
    return () => window.clearTimeout(timeout)
  }, [
    localStateRepository,
    reportError,
    setWorkstationStorageStatus,
    workstationSourcesRef,
    workstationState,
  ])

  useEffect(() => {
    const flush = () => {
      if (localStateRepository && localStateReadyRef.current) {
        if (latestDraftPartsRef.current) {
          try {
            const parts = latestDraftPartsRef.current
            localStateValueRef.current = {
              projects: parts.projects,
              activities: parts.activities,
              projectTemplates: parts.projectTemplates,
              attribution: parts.localContributor,
              workstation: serializeWorkstationState(parts.workstationState),
            }
          } catch {
            // Fall back to the last valid serialized snapshot if current state is invalid.
          }
        }
        if (localStateValueRef.current) {
          if (
            JSON.stringify(localStateValueRef.current) !== localStatePersistedRef.current ||
            releasesRef.current.size
          )
            storePendingArchive(
              localStateScopeRef.current,
              pendingTabIdRef.current!,
              localStateRevisionRef.current,
              localStateValueRef.current,
              [...releasesRef.current.values()],
            )
          else clearPendingArchive(localStateScopeRef.current, pendingTabIdRef.current!)
        }
      }
      if (!localStateRepository && workstationStateRef.current)
        persistWorkstationState(workstationStateRef.current)
    }
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [localStateRepository])
  return {
    workstationStateRef,
    localStateRevisionRef,
    localStateScopeRef,
    localStateReadyRef,
    localStateQueuedRef,
    localStatePersistedRef,
    localStateWriteRef,
    localStateValueRef,
    pendingTabIdRef,
    pendingWriter,
    stageLocalArchive,
    stageWorkstation,
    loadLocalArchive,
    persistFailureNoticeRef,
    loadSavedArchiveAfterConflict,
    retryArchiveSave,
    archiveScope,
  }
}

export type LocalArchivePersistence = ReturnType<typeof useLocalArchivePersistence>
