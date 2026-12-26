import { type LocalArchiveState } from '@cesta/client'
import { createStableId, type StableId } from '@cesta/domain'
import {
  createProjectBundle,
  sha256,
  utf8,
  canonicalJson,
  importProjectBundle,
  type ImportedProjectBundle,
  type ProjectBundleAssetInput,
  type ProjectBundleAttachmentInput,
  type ZipProgressStage,
} from '@cesta/export'
import { translate } from '@cesta/i18n'
import {
  readBrowserStoredMedia,
  readBlobBytes,
  collectBrowserPayloads,
  collectStoredPayloads,
  stageBundlePayloads,
  stageNativeBundlePayloads,
} from '../features/projects/bundlePayloads.js'
import { collectExistingIds, downloadBytes } from '../cestaAppHelpers.js'
import { withArchiveLock } from '@cesta/client'
import { attributionForExport } from '../features/attribution/store.js'
import { projectForBundle } from '../features/projects/projectSlug.js'
import { clearPendingArchive } from '../features/workstation/pendingArchive.js'
import { MiB, PROJECT_BUNDLE_LIMITS, importBundleItems } from './archiveHelpers.js'
import type { ArchiveCore } from './useArchiveCore.js'
import type { LocalArchivePersistence } from './useLocalArchivePersistence.js'
import type { SettingsActions } from './useSettingsActions.js'

/** Project bundle export and import. */
export function useBundleActions(context: ArchiveCore & LocalArchivePersistence & SettingsActions) {
  const {
    repository,
    localStateRepository,
    localLibrary,
    localContributor,
    items,
    setItems,
    projects,
    setProjects,
    activities,
    setActivities,
    projectTemplates,
    setProjectTemplates,
    locale,
    setSelectedId,
    localStateConflict,
    browserArchive,
    notify,
    reportError,
    localStateRevisionRef,
    localStateScopeRef,
    localStateQueuedRef,
    localStatePersistedRef,
    localStateWriteRef,
    localStateValueRef,
    pendingTabIdRef,
  } = context
  async function exportManifest(projectId: StableId) {
    try {
      const read = browserArchive
        ? readBrowserStoredMedia
        : localLibrary?.readStoredMedia?.bind(localLibrary)
      const files = []
      for (const item of items.filter((item) => item.projectId === projectId)) {
        for (const target of [
          ...item.audioAssets.map((asset) => ({ kind: 'asset' as const, asset })),
          ...(item.attachments ?? []).map((attachment) => ({
            kind: 'attachment' as const,
            attachment,
          })),
        ]) {
          const file = target.kind === 'asset' ? target.asset : target.attachment
          const blob = await read?.(item, target).catch(() => null)
          const status =
            'role' in file && file.role === 'external_reference'
              ? 'external'
              : !blob
                ? 'missing'
                : blob.size === file.fileSizeBytes &&
                    (await sha256(await readBlobBytes(blob))) === file.sha256.toLowerCase()
                  ? 'verified'
                  : 'mismatch'
          files.push({
            itemId: item.id,
            id: file.id,
            kind: target.kind,
            bytes: file.fileSizeBytes,
            status,
          })
        }
      }
      downloadBytes(
        utf8(canonicalJson({ projectId, files })),
        'private-project-files.json',
        'application/json',
      )
    } catch (error) {
      reportError(error)
    }
  }
  async function exportProject(
    projectId: StableId,
    contentMode: 'metadata_only' | 'complete' = 'metadata_only',
  ) {
    try {
      const saved = projects.find((candidate) => candidate.id === projectId)
      const projectTemplate = projectTemplates.find(
        (candidate) => candidate.projectId === projectId,
      )
      if (!saved || !projectTemplate) throw new Error('Project export metadata is incomplete.')
      const project = projectForBundle(saved, projects)
      const projectItems = items.filter((item) => item.projectId === projectId)
      const payloads: {
        assets?: ProjectBundleAssetInput[]
        attachments?: ProjectBundleAttachmentInput[]
      } =
        contentMode !== 'complete'
          ? {}
          : browserArchive
            ? await collectBrowserPayloads(projectItems, locale)
            : localLibrary?.readStoredMedia
              ? await collectStoredPayloads(
                  projectItems,
                  locale,
                  localLibrary.readStoredMedia.bind(localLibrary),
                  'library',
                )
              : {}
      const bundle = await createProjectBundle({
        bundleId: createStableId(),
        contentMode,
        project,
        projectTemplate,
        activities: activities.filter((activity) => activity.projectId === projectId),
        items: projectItems,
        ...payloads,
        limits: PROJECT_BUNDLE_LIMITS,
        ...(localContributor
          ? { attributionProfiles: [attributionForExport(localContributor)] }
          : {}),
      })
      downloadBytes(
        bundle.bytes,
        `private-${project.slug || 'cesta-project'}.cesta.zip`,
        'application/zip',
      )
      if (contentMode === 'complete') {
        const audioCount = payloads.assets?.length ?? 0
        const attachmentCount = payloads.attachments?.length ?? 0
        notify(
          translate(locale, 'completeBundleExportedWithAudioCountAudio', {
            audioCount,
            attachmentCount,
          }),
        )
        return
      }
      notify(
        translate(locale, 'metadataBundleExportedOmittedAssetIdcountBinaryAssets', {
          omittedAssetIdcount: bundle.descriptor.omitted_asset_ids.length,
        }),
      )
    } catch (caught) {
      reportError(caught)
    }
  }

  async function importProject(
    file: File,
    signal: AbortSignal,
    onProgress: (stage: 'reading' | ZipProgressStage) => void,
  ) {
    try {
      if (file.size > PROJECT_BUNDLE_LIMITS.maxArchiveBytes)
        throw new Error(
          `The selected Project archive exceeds the local compressed size limit (${PROJECT_BUNDLE_LIMITS.maxArchiveBytes / MiB} MiB).`,
        )
      onProgress('reading')
      const nativeBundleObjects = localLibrary?.saveBundleObject?.bind(localLibrary)
      const archive = new Uint8Array(await file.arrayBuffer())
      if (signal.aborted) throw new DOMException('Import canceled.', 'AbortError')
      const imported = await withArchiveLock(localStateScopeRef.current ?? 'browser', async () => {
        const existing = collectExistingIds(
          projects,
          projectTemplates,
          activities,
          await repository.list(),
        )
        return importProjectBundle(
          archive,
          {
            // The browser profile and the desktop Library both store the bytes a complete
            // bundle carries; other adapters accept metadata only.
            acceptsAssetPayloads: browserArchive || Boolean(nativeBundleObjects),
            async findConflictingIds(ids) {
              return ids.filter((id) => existing.has(id)).sort()
            },
            async commit(bundle) {
              // Payload bytes are stored first so a quota failure stops the
              // import before any record exists; a failed commit releases them.
              const staged = browserArchive
                ? await stageBundlePayloads(bundle)
                : nativeBundleObjects
                  ? {
                      items: await stageNativeBundlePayloads(bundle, nativeBundleObjects),
                      release: () => undefined,
                    }
                  : { items: bundle.items, release: () => undefined }
              try {
                await commitBundleRecords({ ...bundle, items: staged.items })
              } catch (caught) {
                await staged.release()
                throw caught
              }
            },
          },
          { ...PROJECT_BUNDLE_LIMITS, signal, onProgress },
        )
      })
      setItems(repository.reload ? await repository.reload() : await repository.list())
      setSelectedId(imported.items[0]?.id)
      const payloadCount = imported.descriptor.manifest.filter(
        (entry) => entry.kind === 'asset' || entry.kind === 'attachment',
      ).length
      notify(
        translate(
          locale,
          browserArchive ? 'projectImportedFilesInBrowser' : 'projectImportedFilesInLibrary',
          { count: payloadCount },
        ),
      )
    } catch (caught) {
      if (caught instanceof Error && caught.name === 'AbortError') {
        notify(translate(locale, 'importCanceled'))
      } else reportError(caught)
    }
  }

  async function commitBundleRecords(bundle: ImportedProjectBundle) {
    if (!localStateRepository) {
      await importBundleItems(repository, bundle)
      setProjects((current) => [...current, bundle.project])
      setProjectTemplates((current) => [...current, bundle.projectTemplate])
      setActivities((current) => [...current, ...bundle.activities])
      return
    }
    await localStateWriteRef.current
    if (localStateConflict)
      throw new Error('Resolve the local archive conflict before importing a Project.')
    const previous = localStateValueRef.current
    if (!previous) throw new Error('The local archive is not ready for Project import.')
    if (previous.projects.some((project) => project.id === bundle.project.id))
      throw new Error('Duplicate Project: ' + bundle.project.id)
    if (localStatePersistedRef.current !== JSON.stringify(previous))
      throw new Error(translate(locale, 'backupBlocked'))
    const next: LocalArchiveState = {
      ...previous,
      projects: [...previous.projects, bundle.project],
      projectTemplates: [...previous.projectTemplates, bundle.projectTemplate],
      activities: [...previous.activities, ...bundle.activities],
    }
    if (!localStateRepository.commitBundle)
      throw new Error('This archive adapter does not support atomic Project import.')
    const saved = await localStateRepository.commitBundle(
      bundle.items,
      next,
      localStateRevisionRef.current,
      localStateScopeRef.current,
    )
    localStateRevisionRef.current = saved.revision
    localStateQueuedRef.current = JSON.stringify(next)
    localStatePersistedRef.current = localStateQueuedRef.current
    localStateValueRef.current = next
    clearPendingArchive(localStateScopeRef.current, pendingTabIdRef.current!)
    setProjects(next.projects)
    setProjectTemplates(next.projectTemplates)
    setActivities(next.activities)
  }

  return {
    exportProject,
    exportManifest,
    importProject,
    commitBundleRecords,
  }
}

export type BundleActions = ReturnType<typeof useBundleActions>
