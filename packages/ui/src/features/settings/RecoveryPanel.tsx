import { useEffect, useState } from 'react'
import {
  browserMediaInventory,
  isBrowserMediaUri,
  isLibraryObjectFor,
  readBrowserMediaBlob,
  withArchiveLock,
} from '@cesta/client'
import { canonicalJson, sha256, utf8 } from '@cesta/export'
import { createStableId, assertValidProjectTemplate, type MediaAttachment } from '@cesta/domain'
import { translate, type MessageKey } from '@cesta/i18n'
import { useArchive } from '../../app/ArchiveContext.js'
import { createEphemeralWorkstationState, PROJECT_BUNDLE_LIMITS } from '../../app/archiveHelpers.js'
import { downloadBytes } from '../../cestaAppHelpers.js'
import { readBlobBytes } from '../projects/bundlePayloads.js'
import { listStoredTakes } from '../recorder/takeStore.js'
import { CUSTOM_EXERCISES_STORAGE_KEY } from '../study/customExercisesStore.js'
import { exerciseRecovery } from '../study/exerciseRecovery.js'
import { RecordRecovery } from '../workstation/RecordRecovery.js'
import { describeContextIssue } from '../workstation/sidecarImport.js'
import { ExerciseRecovery } from './ExerciseRecovery.js'
import {
  createBrowserBackup,
  mediaReferences,
  readBrowserBackup,
  resetInProgress,
  restoreInProgress,
  recoverInterruptedRestore,
  restoreBrowserBackup,
} from '../workstation/browserBackup.js'
import { drainMediaCleanup } from '../workstation/mediaCleanup.js'
import { recoveryCopies, type RecoveryCopy } from '../workstation/pendingArchive.js'
import { parseWorkstationState, serializeWorkstationState } from '../workstation/store.js'

export function RecoveryPanel() {
  const {
    repository,
    localStateRepository: state,
    localStateRevisionRef,
    archiveScope,
    localStateValueRef,
    localStatePersistedRef,
    localStateConflict,
    workstationStorageStatus,
    localLibrary,
    items,
    workstationState,
    locale,
    workspace,
    projects,
    activities,
    effectiveUsers,
    attachNativeFileToItem,
    updateWorkstationNote,
    resetWorkspace,
    loadLocalArchive,
    setItems,
    initialProjects,
    initialActivities,
    defaultProjectTemplates,
    retryArchiveSave,
  } = useArchive()
  const scope = archiveScope
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [failure, setFailure] = useState('')
  const [tick, setTick] = useState(0)
  const [count, setCount] = useState<number>()
  const native = localLibrary?.mode === 'native'
  const t = (key: MessageKey) => translate(locale, key)
  useEffect(() => {
    let active = true
    if (!native && state?.replaceArchive)
      void browserMediaInventory()
        .then((rows) => {
          if (active) setCount(rows.length)
        })
        .catch(() => {
          if (active) setCount(undefined)
        })
    const changed = () => setTick((n) => n + 1)
    window.addEventListener('storage', changed)
    return () => {
      active = false
      window.removeEventListener('storage', changed)
    }
  }, [state, native, tick, items])
  if (!scope || !state) return null
  const copies = recoveryCopies(scope)
  const exercises = exerciseRecovery()
  const contextIssues = items.flatMap((item) => {
    const issue = describeContextIssue(item, workspace.id, projects, activities, locale)
    return issue ? [`${item.title} (${item.id}) · ${issue}`] : []
  })
  const restoring = !native && restoreInProgress(scope)
  const partial = restoring || (!native && resetInProgress(scope))
  const currentTarget = () => ({
    scope,
    state,
    repository,
    revision: localStateRevisionRef.current,
    previous: items,
  })
  const legacy = workstationState.notes.flatMap((note) =>
    (note.attachments ?? []).filter((file) => isBrowserMediaUri(file.storageUri, file.id)),
  )
  const ready = workstationStorageStatus === 'ready' && !localStateConflict
  const canReplace = !!state.replaceArchive && !!repository.starterItems
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setFailure('')
    setMessage('')
    try {
      await action()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : t('verifyFailed'))
    } finally {
      setBusy(false)
      setTick((n) => n + 1)
    }
  }
  const guard = async () => {
    if (
      !ready ||
      partial ||
      repository.quarantined?.length ||
      recoveryCopies(scope).length ||
      localStatePersistedRef.current !== JSON.stringify(localStateValueRef.current) ||
      (await state.load(scope))?.revision !== localStateRevisionRef.current ||
      (await listStoredTakes()).some((t) => t.writer || t.totalFrames > 0)
    )
      throw new Error(t('backupBlocked'))
  }
  const reload = async () => {
    const reopened = await repository.list()
    await loadLocalArchive(reopened)
    setItems(reopened)
  }
  const backup = async () => {
    const value = localStateValueRef.current
    await withArchiveLock(scope, async () => {
      await guard()
      const archive = await createBrowserBackup(items, value!, await browserMediaInventory())
      await guard()
      if (canonicalJson(await repository.list()) !== canonicalJson(items))
        throw new Error(t('backupBlocked'))
      downloadBytes(archive, 'private-cesta-workstation.zip', 'application/zip')
      setMessage(t('verifyComplete'))
    })
  }
  const restore = async (file: File) => {
    await guard()
    const value = localStateValueRef.current
    const starter = repository.starterItems!()
    const source = createEphemeralWorkstationState(items, effectiveUsers, workspace)
    const sorted = (rows: { id: string }[]) =>
      canonicalJson([...rows].sort((a, b) => a.id.localeCompare(b.id)))
    if (
      sorted(items) !== sorted(starter) ||
      canonicalJson(value!.projects) !== canonicalJson(initialProjects) ||
      canonicalJson(value!.activities) !== canonicalJson(initialActivities) ||
      canonicalJson(value!.projectTemplates) !== canonicalJson(defaultProjectTemplates) ||
      serializeWorkstationState(source) !== value!.workstation ||
      window.localStorage.getItem(CUSTOM_EXERCISES_STORAGE_KEY) !== null
    )
      throw new Error(t('cleanProfile'))
    if (file.size > PROJECT_BUNDLE_LIMITS.maxArchiveBytes) throw new Error(t('verifyFailed'))
    const verified = await readBrowserBackup(await readBlobBytes(file))
    if (
      !window.confirm(
        translate(locale, 'restoreConfirm', {
          items: verified.snapshot.items.length,
          files: verified.manifest.media.length,
        }),
      )
    )
      return
    await guard()
    await restoreBrowserBackup(verified, currentTarget())
    await reload()
    setMessage(t('verifyComplete'))
  }
  const recover = async (copy: RecoveryCopy) => {
    const revision = localStateRevisionRef.current
    const pending = copy.pending
    if (
      !pending ||
      !ready ||
      pending.revision !== revision ||
      pending.value.attribution.workspaceId !== workspace.id ||
      !parseWorkstationState(pending.value.workstation) ||
      window.localStorage.getItem(copy.key) !== copy.raw
    )
      throw new Error(t('verifyFailed'))
    pending.value.projectTemplates.forEach(assertValidProjectTemplate)
    if (!window.confirm(t('recoverPrompt'))) return
    await state.save(pending.value, revision, scope, pending.releases)
    if (window.localStorage.getItem(copy.key) === copy.raw) window.localStorage.removeItem(copy.key)
    await reload()
  }
  const copyNotes = async () => {
    for (const note of workstationState.notes) {
      const files = note.attachments ?? []
      const next: MediaAttachment[] = []
      for (const file of files) {
        if (!isBrowserMediaUri(file.storageUri, file.id)) {
          next.push(file)
          continue
        }
        const blob = await readBrowserMediaBlob(file.id)
        if (!blob || (await sha256(await readBlobBytes(blob))) !== file.sha256)
          throw new Error(t('verifyFailed') + ' ' + file.id)
        const saved = await attachNativeFileToItem(
          { id: note.id, visibility: 'private' },
          new File([blob], file.originalFilename, { type: file.mimeType }),
        )
        if (saved.sha256 !== file.sha256 || scope !== (await state.scopeId()))
          throw new Error(t('verifyFailed'))
        next.push({ ...file, storageUri: saved.storageUri })
      }
      if (next.some((entry, i) => entry !== files[i]))
        updateWorkstationNote(note.id, { attachments: next }, note.revision)
    }
  }
  const inventory = async () => {
    const value = localStateValueRef.current
    if (!value) return
    const refs = mediaReferences(items, value)
    const rows = native ? [] : await browserMediaInventory()
    const ids = new Set<string>(refs.map((ref) => ref.id))
    const objects = native ? await localLibrary?.inventoryObjects?.(scope) : undefined
    if (native && !objects) throw new Error(t('verifyFailed'))
    const byUri = new Map(objects?.map((row) => [row.storageUri, row]))
    const live = new Set(refs.map((ref) => ref.storageUri))
    const damagedObjects =
      objects
        ?.filter((row) => !isLibraryObjectFor(row.storageUri, row.sha256))
        .map((row) => row.storageUri) ?? []
    const missing: string[] = []
    const external: string[] = []
    const unlinked = rows.filter((row) => !ids.has(row.assetId)).map((row) => row.assetId)
    for (const row of objects ?? []) if (!live.has(row.storageUri)) unlinked.push(row.storageUri)
    let checked = 0
    for (const ref of refs) {
      if (objects && ref.storageUri.startsWith('objects/sha256/')) {
        const row = byUri.get(ref.storageUri)
        if (
          !row ||
          !isLibraryObjectFor(row.storageUri, ref.sha256) ||
          row.sha256 !== ref.sha256.toLowerCase() ||
          row.sizeBytes !== ref.fileSizeBytes
        )
          missing.push(ref.id)
        else checked++
        continue
      }
      if ('role' in ref && ref.role === 'external_reference') {
        external.push(ref.id)
        continue
      }
      let blob: Blob | null = null
      if (isBrowserMediaUri(ref.storageUri, ref.id)) blob = await readBrowserMediaBlob(ref.id)
      else if (native && localLibrary) {
        const owner = items.find((item) => item.id === ref.itemId)
        if (owner && localLibrary.readStoredMedia)
          blob = await localLibrary.readStoredMedia(
            owner,
            'role' in ref ? { kind: 'asset', asset: ref } : { kind: 'attachment', attachment: ref },
          )
        else if (!('role' in ref)) {
          const url = localLibrary.resolveAttachmentUrl?.({ id: ref.itemId }, ref)
          if (url) {
            const response = await fetch(url)
            if (response.ok) blob = await response.blob()
          }
        }
      } else {
        external.push(ref.id)
        continue
      }
      if (
        !blob ||
        blob.size !== ref.fileSizeBytes ||
        (await sha256(await readBlobBytes(blob))) !== ref.sha256.toLowerCase()
      )
        missing.push(ref.id)
      else checked++
    }
    if (scope !== (await state.scopeId())) throw new Error(t('verifyFailed'))
    const results = {
      checked,
      damagedObjects,
      unlinked,
      missing,
      external,
      legacyNotes: legacy.map((file) => file.id),
      pendingCleanup: (await state.cleanupQueue?.()) ?? [],
    }
    downloadBytes(utf8(canonicalJson(results)), 'private-cesta-inventory.json', 'application/json')
    setMessage(
      translate(locale, 'storageReport', {
        files: objects?.length ?? rows.length,
        unlinked: unlinked.length,
        missing: missing.length + external.length,
        damaged: damagedObjects.length,
      }),
    )
  }
  const removableDemoCount = (() => {
    const starter = repository.starterItems?.() ?? []
    const workstationText = localStateValueRef.current?.workstation ?? ''
    if (!starter.length) return 0
    return items.filter(
      (item) =>
        starter.some((row) => row.id === item.id && canonicalJson(row) === canonicalJson(item)) &&
        ![
          item.id,
          ...item.audioAssets.map((a) => a.id),
          ...item.listeningRecords.map((r) => r.id),
        ].some((id) => workstationText.includes(id)),
    ).length
  })()

  const clearDemo = async () => {
    await guard()
    const starter = repository.starterItems!()
    const { revision } = currentTarget()
    const value = localStateValueRef.current
    const removable = items.filter(
      (item) =>
        starter.some((row) => row.id === item.id && canonicalJson(row) === canonicalJson(item)) &&
        ![
          item.id,
          ...item.audioAssets.map((a) => a.id),
          ...item.listeningRecords.map((r) => r.id),
        ].some((id) => value!.workstation.includes(id)),
    )
    if (removable.length === 0) return
    if (!window.confirm(translate(locale, 'demoClearConfirm', { count: removable.length }))) return
    await withArchiveLock(scope, async () => {
      await guard()
      await state.replaceArchive!(
        items.filter((item) => !removable.includes(item)),
        value!,
        revision,
        items,
        createStableId(),
      )
      await reload()
    })
  }
  const button = (key: MessageKey, action: () => Promise<void>, disabled = false) => (
    <button
      className="button button--quiet"
      type="button"
      disabled={busy || disabled}
      onClick={() => void run(action)}
    >
      {t(key)}
    </button>
  )
  return (
    <section aria-labelledby="recovery-heading" className="archive-recovery">
      <h2 id="recovery-heading">{t('backupHeading')}</h2>
      <p role="status">
        {t(
          localStateConflict || workstationStorageStatus === 'unavailable'
            ? 'saveFailed'
            : ready
              ? 'archiveSaved'
              : 'savePending',
        )}
      </p>
      {workstationStorageStatus === 'unavailable' && (
        <button type="button" onClick={retryArchiveSave}>
          {t('retrySave')}
        </button>
      )}
      {copies.length > 0 && (
        <div>
          <h3>{translate(locale, 'recoverCopies', { count: copies.length })}</h3>
          {copies.map((copy) => (
            <div className="inline-actions" key={copy.key}>
              <span>
                {copy.pending
                  ? translate(locale, 'savedSnapshot', {
                      revision: copy.pending.revision,
                      time: new Date(copy.pending.updatedAt).toLocaleString(),
                    })
                  : t('verifyFailed')}
              </span>
              <button
                className="button button--quiet"
                type="button"
                onClick={() =>
                  downloadBytes(utf8(copy.raw), 'private-recovery.json', 'application/json')
                }
              >
                {t('downloadMyCopy')}
              </button>
              {button('recoverSnapshot', () => recover(copy), !ready || !copy.pending)}
              {button('delete', async () => {
                if (
                  window.confirm(t('recoveryDiscard')) &&
                  window.localStorage.getItem(copy.key) === copy.raw
                )
                  window.localStorage.removeItem(copy.key)
              })}
            </div>
          ))}
        </div>
      )}
      {contextIssues.length > 0 && (
        <div className="record-recovery">
          {contextIssues.map((issue) => (
            <p key={issue} role="alert">
              {issue}
            </p>
          ))}
          <RecordRecovery locale={locale} repository={repository} state={state} />
        </div>
      )}
      <ExerciseRecovery
        locale={locale}
        scope={scope}
        recovery={exercises}
        disabled={busy || partial}
        run={run}
      />
      <p>{t(native ? 'nativeBackupGuide' : 'backupContents')}</p>
      {canReplace && (
        <details className="backup-steps">
          <summary>{t('backupSteps')}</summary>
          <ol>
            <li>{t('backupInspect')}</li>
            <li>{t('backupKeep')}</li>
            <li>{t('backupOpen')}</li>
            <li>{t('backupCompare')}</li>
          </ol>
        </details>
      )}
      {!native && count !== undefined && (
        <p>
          {translate(locale, 'resetImpact', {
            items: items.length,
            notes: workstationState.notes.length,
            scores: workstationState.scores.length,
            files: count,
          })}
        </p>
      )}
      {partial && <p role="alert">{t(restoring ? 'restorePending' : 'resetPending')}</p>}
      <div className="inline-actions">
        {button('storageInventory', inventory)}
        {native && legacy.length > 0 && button('repairLegacyNote', copyNotes, !ready)}
        {state.cleanupQueue &&
          button('retryCleanup', () => drainMediaCleanup(state, repository, scope))}
        {canReplace && (
          <>
            {button('verifyBackup', backup, !ready || partial || !exercises || !!exercises.damaged)}
            <label className="field">
              {t('restoreBackup')}
              <input
                type="file"
                accept=".zip,application/zip"
                disabled={busy || !ready || partial}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) void run(() => restore(file))
                }}
              />
            </label>
            {button('clearDemoOnly', clearDemo, !ready || partial || removableDemoCount === 0)}
            {restoring
              ? button(
                  'resumeRestore',
                  async () => {
                    const committed = await recoverInterruptedRestore(currentTarget())
                    await reload()
                    setMessage(t(committed ? 'verifyComplete' : 'restoreRolledBack'))
                  },
                  !ready,
                )
              : partial && button('resumeReset', resetWorkspace)}
          </>
        )}
      </div>
      {message && <p role="status">{message}</p>}
      {failure && <p role="alert">{failure}</p>}
    </section>
  )
}
