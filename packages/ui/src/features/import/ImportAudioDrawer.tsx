import { captureDefaults } from '@cesta/domain'
import {
  AlertTriangle,
  Check,
  ChevronRight,
  FileAudio,
  FolderInput,
  FolderOpen,
  RotateCcw,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import {
  importAudioBatch,
  type BatchIngestFailure,
  type BatchIngestProgress,
  type ImportCandidate,
  type IngestRequest,
  type IngestResult,
  type LibraryStatus,
  type LocalLibraryController,
} from '@cesta/client'
import type {
  Activity,
  Locale,
  Project,
  ProjectTemplate,
  StableId,
  UserProfile,
  Workspace,
} from '@cesta/domain'
import { getLocalizedText, translate } from '@cesta/i18n'
import { useModalFocusTrap } from '../../components/useModalFocusTrap.js'
import { useFormDraft } from '../../components/draftGuard.js'
import { audioImportRequest } from './importRights.js'
import { formatBytes } from '../../utils.js'

interface ImportAudioDrawerProps {
  controller: LocalLibraryController
  workspace: Workspace
  templates?: ProjectTemplate[]
  projects: Project[]
  activities: Activity[]
  currentUser: UserProfile
  locale: Locale
  onCheckQuota?: (additionalBytes: number) => void
  onClose: () => void
  onImported: (result: IngestResult, activity?: Activity) => Promise<void>
  /** Preferred for whole batches: one archive refresh instead of one per file. */
  onImportedBatch?: (results: IngestResult[], activity?: Activity) => Promise<void>
  onLibraryChanged: () => Promise<void>
  onOpenItem: (id: StableId) => void
  onReviewInbox: () => void
}

export function ImportAudioDrawer({
  controller,
  workspace,
  projects,
  templates,
  activities,
  currentUser,
  locale,
  onCheckQuota,
  onClose,
  onImported,
  onImportedBatch,
  onLibraryChanged,
  onOpenItem,
  onReviewInbox,
}: ImportAudioDrawerProps) {
  const [library, setLibrary] = useState<LibraryStatus | null>(null)
  const [candidates, setCandidates] = useState<ImportCandidate[]>([])
  const [titles, setTitles] = useState<Record<string, string>>({})
  const [selectedProjectId, setSelectedProjectId] = useState<StableId | ''>(projects[0]?.id ?? '')
  const projectId: StableId | '' =
    selectedProjectId && projects.some((project) => project.id === selectedProjectId)
      ? selectedProjectId
      : (projects[0]?.id ?? '')
  const [activityId, setActivityId] = useState<StableId | ''>('')
  const defaults = captureDefaults(
    projects.find((p) => p.id === projectId),
    activities.find((a) => a.id === activityId),
    templates?.find((template) => template.projectId === projectId),
  )
  const [progress, setProgress] = useState<BatchIngestProgress | null>(null)
  const [results, setResults] = useState<IngestResult[]>([])
  const [failures, setFailures] = useState<BatchIngestFailure[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const completed = results.length > 0 || failures.length > 0
  const prepared =
    failures.length > 0 ||
    (!completed &&
      Boolean(candidates.length || activityId || projectId !== (projects[0]?.id ?? '')))
  const draft = useFormDraft(locale, prepared, onClose, busy)
  const drawerRef = useModalFocusTrap<HTMLElement>(true, draft.close)

  useEffect(() => {
    let active = true
    void controller
      .getStatus()
      .then((status) => {
        if (active) setLibrary(status)
      })
      .catch((caught: unknown) => {
        if (active) setError(messageFor(caught))
      })
    return () => {
      active = false
    }
  }, [controller])

  const availableActivities = activities.filter((activity) => activity.projectId === projectId)
  const selectedActivity = availableActivities.find((activity) => activity.id === activityId)
  const warningList = useMemo(
    () => [...new Set(results.flatMap((result) => result.warnings))],
    [results],
  )
  const percent = completed && !busy ? 100 : (progress?.overallPercent ?? 0)

  async function chooseLibrary() {
    if (!draft.canLeave()) return
    setError('')
    try {
      const status = await controller.chooseLibraryFolder()
      if (!status) return
      acceptCandidates([])
      setActivityId('')
      setSelectedProjectId('')
      setLibrary(status)
      await onLibraryChanged()
    } catch (caught) {
      setError(messageFor(caught))
    }
  }

  function acceptCandidates(selected: ImportCandidate[]) {
    setCandidates(selected)
    setTitles(
      Object.fromEntries(
        selected.map((candidate) => [candidate.path, humanizeFilename(candidate.name)]),
      ),
    )
    setProgress(null)
    setResults([])
    setFailures([])
  }

  async function chooseAudio() {
    setError('')
    try {
      const selected = await controller.chooseAudioFile()
      if (selected && (!candidates.length || draft.canLeave())) acceptCandidates([selected])
    } catch (caught) {
      setError(messageFor(caught))
    }
  }

  async function chooseRecorderFolder() {
    setError('')
    try {
      const selected = await controller.chooseAudioFolder()
      if (selected && (!candidates.length || draft.canLeave())) acceptCandidates(selected)
    } catch (caught) {
      setError(messageFor(caught))
    }
  }

  function requestFor(candidate: ImportCandidate): IngestRequest {
    if (!projectId) throw new Error(translate(locale, 'projectAndProfileRequired'))
    if (activityId && !selectedActivity) throw new Error(translate(locale, 'missingImportActivity'))
    return audioImportRequest(
      {
        sourcePath: candidate.path,
        workspaceId: workspace.id,
        projectId,
        ...(activityId ? { activityId } : {}),
        ownerUserId: currentUser.id,
        createdByUserId: currentUser.id,
        recordistActorId: currentUser.actorId,
        title: titles[candidate.path]?.trim() || humanizeFilename(candidate.name),
        language: locale,
        visibility: defaults.visibility,
      },
      currentUser.displayName,
      defaults.publicLocationPolicy,
      selectedActivity,
    )
  }

  async function runImport(selected: ImportCandidate[]) {
    if (!projectId || selected.length === 0) return
    setBusy(true)
    setError('')
    setResults([])
    setFailures([])
    try {
      onCheckQuota?.(selected.reduce((total, candidate) => total + candidate.sizeBytes, 0))
      const batch = await importAudioBatch(
        controller,
        selected.map((candidate) => ({ candidate, request: requestFor(candidate) })),
        setProgress,
      )
      setResults(batch.imported)
      setFailures(batch.failures)
      if (onImportedBatch) {
        if (batch.imported.length > 0) await onImportedBatch(batch.imported, selectedActivity)
      } else {
        for (const result of batch.imported) await onImported(result, selectedActivity)
      }
    } catch (caught) {
      setError(messageFor(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="import-drawer-backdrop" role="presentation">
      <aside
        ref={drawerRef}
        onFocusCapture={draft.rememberField}
        className="import-drawer import-drawer--batch"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-audio-title"
        tabIndex={-1}
      >
        <header className="import-drawer-header">
          <div>
            <span className="eyebrow">
              {translate(
                locale,
                controller.mode === 'native' ? 'localBatchIngestion' : 'browserDesignPreview',
              )}
            </span>
            <h2 id="import-audio-title">{translate(locale, 'importAudio')}</h2>
            <p>{translate(locale, 'importAudioIntro')}</p>
          </div>
          <button
            className="icon-button"
            type="button"
            onClick={draft.close}
            aria-label={translate(locale, 'closeImport')}
            disabled={busy}
          >
            <X aria-hidden="true" />
          </button>
        </header>

        <div className="import-drawer-scroll">
          <section className="import-block">
            <div className="import-block-heading">
              <div>
                <span>1</span>
                <h3>{translate(locale, 'cestaLibrary')}</h3>
              </div>
              {library && <Check aria-label={translate(locale, 'selected')} />}
            </div>
            <button className="folder-choice" type="button" onClick={chooseLibrary} disabled={busy}>
              <FolderOpen aria-hidden="true" />
              <span>
                <strong>
                  {library ? basename(library.path) : translate(locale, 'chooseLibraryFolder')}
                </strong>
                <small>{library?.path ?? translate(locale, 'libraryFolderHint')}</small>
              </span>
              <ChevronRight aria-hidden="true" />
            </button>
          </section>

          <section className="import-block">
            <div className="import-block-heading">
              <div>
                <span>2</span>
                <h3>{translate(locale, 'audioOriginals')}</h3>
              </div>
              {candidates.length > 0 && (
                <strong>
                  {candidates.length} {translate(locale, 'selectedCount')}
                </strong>
              )}
            </div>
            <div className="import-source-choices">
              <button className="audio-choice" type="button" onClick={chooseAudio} disabled={busy}>
                <FileAudio aria-hidden="true" />
                <span>
                  <strong>{translate(locale, 'chooseAudioFile')}</strong>
                  <small>{translate(locale, 'importOneOriginal')}</small>
                </span>
                <ChevronRight aria-hidden="true" />
              </button>
              <button
                className="audio-choice"
                type="button"
                onClick={chooseRecorderFolder}
                disabled={busy}
              >
                <FolderInput aria-hidden="true" />
                <span>
                  <strong>{translate(locale, 'chooseRecorderFolder')}</strong>
                  <small>{translate(locale, 'recorderFolderHint')}</small>
                </span>
                <ChevronRight aria-hidden="true" />
              </button>
            </div>
            {candidates.length > 0 && (
              <div className="batch-candidate-list">
                {candidates.map((candidate, index) => (
                  <article key={candidate.path}>
                    <span>{String(index + 1).padStart(2, '0')}</span>
                    <div>
                      <strong>{candidate.name}</strong>
                      <small>
                        {formatBytes(candidate.sizeBytes, locale)} ·{' '}
                        {translate(locale, 'sourceUntouched')}
                      </small>
                    </div>
                    <label className="field">
                      <span className="sr-only">
                        {translate(locale, 'titleFor')} {candidate.name}
                      </span>
                      <input
                        aria-label={`${translate(locale, 'titleFor')} ${candidate.name}`}
                        disabled={
                          busy ||
                          (completed &&
                            !failures.some((failure) => failure.candidate.path === candidate.path))
                        }
                        value={titles[candidate.path] ?? ''}
                        onChange={(event) =>
                          setTitles((current) => ({
                            ...current,
                            [candidate.path]: event.target.value,
                          }))
                        }
                      />
                    </label>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="import-block">
            <div className="import-block-heading">
              <div>
                <span>3</span>
                <h3>{translate(locale, 'sharedContext')}</h3>
              </div>
              {activityId && <Check aria-label={translate(locale, 'activitySelected')} />}
            </div>
            <div className="import-field-grid">
              <label className="field">
                <span>{translate(locale, 'project')}</span>
                <select
                  value={projectId}
                  disabled={busy || (completed && !failures.length)}
                  onChange={(event) => {
                    setSelectedProjectId(event.target.value as StableId)
                    setActivityId('')
                  }}
                >
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {getLocalizedText(project.title, locale)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{translate(locale, 'activityWalk')}</span>
                <select
                  value={activityId}
                  disabled={busy || (completed && !failures.length)}
                  onChange={(event) => setActivityId(event.target.value as StableId | '')}
                >
                  <option value="">{translate(locale, 'none')}</option>
                  {availableActivities.map((activity) => (
                    <option key={activity.id} value={activity.id}>
                      {getLocalizedText(activity.title, locale)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <small className="field field--wide">
              {translate(locale, 'audienceSource', {
                source: translate(
                  locale,
                  selectedActivity?.defaultVisibility === 'private' ? 'activity' : 'project',
                ),
                audience: translate(locale, defaults.visibility),
                policy: translate(
                  locale,
                  defaults.visibility === 'private'
                    ? 'hidden'
                    : defaults.publicLocationPolicy === 'area_only'
                      ? 'areaOnly'
                      : defaults.publicLocationPolicy,
                ),
              })}
            </small>
            <small className="field field--wide">{translate(locale, 'importRightsReview')}</small>
            {selectedActivity && (
              <div className="inheritance-summary">
                <strong>{getLocalizedText(selectedActivity.title, locale)}</strong>
                <span>
                  {translate(locale, 'inherits')} {selectedActivity.defaultTags.length}{' '}
                  {translate(locale, 'inheritedTags')} ·{' '}
                  {translate(locale, 'visibility').toLocaleLowerCase(locale)}:{' '}
                  {translate(locale, defaults.visibility)}
                  {selectedActivity.municipality ? ` · ${selectedActivity.municipality}` : ''}.{' '}
                  {translate(locale, 'activityProvenanceNote')}
                </span>
              </div>
            )}
          </section>

          {(progress || busy || completed) && (
            <section className="import-progress" aria-live="polite">
              <div className="progress-title-row">
                <div>
                  <span className="eyebrow">{translate(locale, 'batchJob')}</span>
                  <h3>
                    {busy
                      ? `${progress ? progress.fileIndex + 1 : 1} ${translate(locale, 'of')} ${progress?.fileCount ?? candidates.length} · ${progress?.candidate.name ?? translate(locale, 'preparing')}`
                      : `${results.length} ${translate(locale, 'importedCount')}${failures.length ? ` · ${failures.length} ${translate(locale, 'failedCount')}` : ''}`}
                  </h3>
                </div>
                <strong>{Math.round(percent)}%</strong>
              </div>
              <div
                className="progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(percent)}
              >
                <span style={{ width: `${percent}%` }} />
              </div>
              {progress && <p>{progress.progress.message}</p>}
            </section>
          )}

          {warningList.map((warning) => (
            <div className="import-warning" key={warning}>
              <AlertTriangle aria-hidden="true" />
              <div>
                <strong>{translate(locale, 'extractorLimitationRetained')}</strong>
                <p>{warning}</p>
              </div>
            </div>
          ))}
          {failures.map((failure) => (
            <div className="import-error" key={failure.candidate.path} role="alert">
              <AlertTriangle aria-hidden="true" />
              <div>
                <strong>{failure.candidate.name}</strong>
                <p>{failure.message}</p>
              </div>
            </div>
          ))}
          {error && (
            <div className="import-error" role="alert">
              <AlertTriangle aria-hidden="true" />
              <div>
                <strong>{translate(locale, 'importStopped')}</strong>
                <p>{error}</p>
              </div>
            </div>
          )}

          {controller.mode === 'preview' && (
            <p className="preview-boundary">
              {translate(locale, 'importPreviewBoundary')} {translate(locale, 'previewLimits')}
            </p>
          )}
        </div>

        <footer className="import-drawer-actions">
          {completed ? (
            <>
              {failures.length > 0 && (
                <button
                  className="button button--quiet"
                  type="button"
                  onClick={() => runImport(failures.map((failure) => failure.candidate))}
                  disabled={busy}
                >
                  <RotateCcw aria-hidden="true" /> {translate(locale, 'retryFailed')}
                </button>
              )}
              {results.length === 1 && (
                <button
                  className="button button--quiet"
                  type="button"
                  onClick={() => {
                    if (draft.canLeave()) onOpenItem(results[0]!.itemId)
                  }}
                  disabled={busy}
                >
                  {translate(locale, 'openItem')}
                </button>
              )}
              {failures.length > 0 ? (
                <button
                  className="button button--primary"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (draft.canLeave()) onReviewInbox()
                  }}
                >
                  {translate(locale, 'reviewExceptions')}
                </button>
              ) : (
                <button
                  className="button button--primary"
                  type="button"
                  disabled={busy}
                  onClick={draft.close}
                >
                  {translate(locale, 'close')}
                </button>
              )}
            </>
          ) : (
            <>
              <button
                className="button button--quiet"
                type="button"
                onClick={draft.close}
                disabled={busy}
              >
                {translate(locale, prepared ? 'discardDraft' : 'cancel')}
              </button>
              <button
                className="button button--primary"
                type="button"
                onClick={() => runImport(candidates)}
                disabled={busy || !library || candidates.length === 0 || !projectId}
              >
                {busy
                  ? `${translate(locale, 'importing')} ${progress ? progress.fileIndex + 1 : 1} ${translate(locale, 'of')} ${candidates.length}…`
                  : candidates.length > 1
                    ? `${translate(locale, 'preserveAndImport')} ${candidates.length} ${translate(locale, 'filesCount')}`
                    : translate(locale, 'preserveAndImport')}
              </button>
            </>
          )}
        </footer>
      </aside>
    </div>
  )
}

function humanizeFilename(name: string): string {
  return name
    .replace(/\.[^.]+$/, '')
    .replaceAll(/[_-]+/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function messageFor(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}
