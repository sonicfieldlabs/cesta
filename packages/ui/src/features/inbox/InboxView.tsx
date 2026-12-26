import { AlertCircle, FileWarning, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { LocalProcessingJob } from '@cesta/client'
import {
  collectItemReadinessIssues,
  LICENSE_IDS,
  licenseLabel,
  type Activity,
  type BulkMetadataChanges,
  type ConsentStatus,
  type Item,
  type Locale,
  type Project,
  type ProjectTemplate,
  type StableId,
  type Visibility,
} from '@cesta/domain'
import { getLocalizedText, translate } from '@cesta/i18n'
import { StatusLabel } from '../../components/StatusLabel.js'
import { activityName, primaryPlace } from '../../utils.js'
import { prepareBatch, type BatchRow } from './batch.js'
import { downloadBytes } from '../../cestaAppHelpers.js'
import { useDraftGuard } from '../../components/draftGuard.js'
import { ActivitiesView } from '../activities/ActivitiesView.js'
import { needsImportRightsReview } from '../import/importRights.js'

export function InboxView({
  actor,
  items,
  projects,
  activities,
  templates,
  jobs,
  locale,
  onOpen,
  onBulkUpdate,
  onRetryJob,
  onCreateActivity,
}: {
  items: Item[]
  projects: Project[]
  activities: Activity[]
  templates: ProjectTemplate[]
  jobs: LocalProcessingJob[]
  locale: Locale
  onOpen: (id: StableId) => void
  actor?: StableId
  onBulkUpdate: (rows: BatchRow[]) => Promise<BatchRow[]>
  onRetryJob: (jobId: string) => Promise<void>
  onCreateActivity: (title: string, projectId: StableId) => void
}) {
  const [selected, setSelected] = useState<Set<StableId>>(() => new Set())
  const [activityId, setActivityId] = useState<StableId | ''>('')
  const [tags, setTags] = useState('')
  const [visibility, setVisibility] = useState<Visibility | ''>('')
  const [consentStatus, setConsentStatus] = useState<ConsentStatus | ''>('')
  const [license, setLicense] = useState('')
  const [customLicenseOpen, setCustomLicenseOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [retryingJobId, setRetryingJobId] = useState('')
  const [jobError, setJobError] = useState('')

  const templateByProject = useMemo(
    () => new Map(templates.map((template) => [template.projectId, template])),
    [templates],
  )
  const pending = useMemo(
    () =>
      items
        .map((item) => {
          const template = templateByProject.get(item.projectId)
          const issues = template ? collectItemReadinessIssues(item, template, 'submission') : []
          return { item, issues }
        })
        .filter(({ item, issues }) => issues.length > 0 || item.status === 'submitted'),
    [items, templateByProject],
  )
  const failedJobs = jobs.filter((job) => job.state === 'failed')
  const reviewImports = useMemo(() => items.filter(needsImportRightsReview), [items])

  const pendingIds = useMemo(() => new Set(pending.map(({ item }) => item.id)), [pending])
  const activeSelected = useMemo(() => {
    const pruned = new Set<StableId>()
    for (const id of selected) {
      if (pendingIds.has(id)) pruned.add(id)
    }
    return pruned
  }, [selected, pendingIds])

  function toggleItem(id: StableId) {
    setSelected((current) => {
      const next = new Set<StableId>()
      for (const existing of current) {
        if (pendingIds.has(existing)) next.add(existing)
      }
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectedProjectIds = useMemo(() => {
    const ids = new Set<StableId>()
    for (const { item } of pending) {
      if (activeSelected.has(item.id)) ids.add(item.projectId)
    }
    return ids
  }, [pending, activeSelected])
  const commonProjectId = selectedProjectIds.size === 1 ? [...selectedProjectIds][0] : undefined
  const multipleProjectsSelected = selectedProjectIds.size > 1
  const eligibleActivities = useMemo(
    () =>
      commonProjectId
        ? activities.filter((activity) => activity.projectId === commonProjectId)
        : selectedProjectIds.size === 0
          ? activities
          : [],
    [activities, commonProjectId, selectedProjectIds.size],
  )
  const effectiveActivityId = eligibleActivities.some((candidate) => candidate.id === activityId)
    ? activityId
    : ''

  const [receipt, setReceipt] = useState<BatchRow[]>([])
  useDraftGuard(false, undefined, busy)
  const preview = useMemo(() => {
    const activity = eligibleActivities.find((candidate) => candidate.id === effectiveActivityId)
    const addTags = tags
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean)
    const rights: BulkMetadataChanges['rights'] = {
      ...(consentStatus ? { consentStatus } : {}),
      ...(license.trim() ? { license: license.trim() } : {}),
    }
    const changes: BulkMetadataChanges = {
      ...(activity ? { activity } : {}),
      ...(addTags.length ? { addTags } : {}),
      ...(visibility ? { visibility } : {}),
      ...(Object.keys(rights).length ? { rights } : {}),
    }
    if (!activeSelected.size || !Object.keys(changes).length) return []
    return prepareBatch(
      pending.map((row) => row.item).filter((item) => activeSelected.has(item.id)),
      changes,
      actor,
    )
  }, [
    activeSelected,
    actor,
    pending,
    eligibleActivities,
    effectiveActivityId,
    tags,
    visibility,
    consentStatus,
    license,
  ])
  async function applyBulkEdit(rows: BatchRow[]) {
    if (busy || !rows.length) return
    setBusy(true)
    try {
      setReceipt(await onBulkUpdate(rows))
      if (rows === receipt) return
      setSelected(new Set())
      setActivityId('')
      setTags('')
      setVisibility('')
      setConsentStatus('')
      setLicense('')
      setCustomLicenseOpen(false)
    } finally {
      setBusy(false)
    }
  }

  function details(rows: BatchRow[]) {
    return (
      <details>
        <summary>
          {translate(locale, 'batchPreview')} · {rows.length}
        </summary>
        {rows.map((row) => (
          <div key={row.id}>
            <strong>
              {row.title} ·{' '}
              {translate(
                locale,
                (
                  {
                    ready: 'batchReady',
                    skipped: 'batchSkipped',
                    failed: 'batchFailed',
                    saved: 'batchSaved',
                  } as const
                )[row.status],
              )}
            </strong>
            {row.reason && <p>{row.reason}</p>}
            <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {JSON.stringify(row.diff, null, 2)}
            </pre>
          </div>
        ))}
      </details>
    )
  }
  return (
    <section className="standard-page inbox-page">
      <header className="page-heading">
        <div>
          <h1>{translate(locale, 'inbox')}</h1>
          <p>{translate(locale, 'inboxDescription')}</p>
        </div>
      </header>

      {reviewImports.length > 0 && (
        <details>
          <summary>
            {translate(locale, 'reviewImportedPermissions')} ({reviewImports.length})
          </summary>
          {reviewImports.map((item) => (
            <button
              className="text-button"
              type="button"
              key={item.id}
              onClick={() => onOpen(item.id)}
            >
              {item.title}
            </button>
          ))}
        </details>
      )}
      {receipt.length > 0 && (
        <section className="bulk-editor" aria-live="polite">
          {details(receipt)}
          {receipt.some((r) => r.status === 'failed') && (
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() => void applyBulkEdit(receipt)}
            >
              {translate(locale, 'batchRetry')}
            </button>
          )}
          <button
            className="text-button"
            type="button"
            onClick={() =>
              downloadBytes(
                new TextEncoder().encode(
                  JSON.stringify(
                    receipt.map(({ id, revision, diff, status, next }) => ({
                      id,
                      revision,
                      diff,
                      status,
                      savedRevision: status === 'saved' ? next?.revision : undefined,
                    })),
                    null,
                    2,
                  ),
                ),
                'private-batch.json',
                'application/json',
              )
            }
          >
            {translate(locale, 'batchReceipt')}
          </button>
        </section>
      )}
      {pending.length > 0 && (
        <section className="bulk-editor" aria-label={translate(locale, 'inboxBulkEditor')}>
          <header>
            <div>
              <SlidersHorizontal aria-hidden="true" />
              <div>
                <strong role="status">
                  {activeSelected.size} {translate(locale, 'inboxSelected')}
                </strong>
                {activeSelected.size > 0 && (
                  <span>{translate(locale, 'inboxBulkDescription')}</span>
                )}
              </div>
            </div>
            <button
              disabled={busy}
              className="text-button"
              type="button"
              onClick={() =>
                setSelected(
                  activeSelected.size === pending.length
                    ? new Set()
                    : new Set(pending.map(({ item }) => item.id)),
                )
              }
            >
              {activeSelected.size === pending.length
                ? translate(locale, 'inboxClearSelection')
                : translate(locale, 'inboxSelectIncomplete')}
            </button>
          </header>
          {preview.length > 0 && details(preview)}
          <fieldset hidden={!activeSelected.size} disabled={busy} className="bulk-fields">
            <label className="field">
              <span>{translate(locale, 'inboxAssignActivity')}</span>
              <select
                value={effectiveActivityId}
                disabled={multipleProjectsSelected}
                onChange={(event) => setActivityId(event.target.value as StableId | '')}
              >
                <option value="">
                  {multipleProjectsSelected
                    ? translate(locale, 'selectItemsFromOneProject')
                    : translate(locale, 'inboxKeepCurrent')}
                </option>
                {projects
                  .filter((project) => !commonProjectId || project.id === commonProjectId)
                  .map((project) => {
                    const projectActivities = eligibleActivities.filter(
                      (activity) => activity.projectId === project.id,
                    )
                    if (projectActivities.length === 0) return null
                    return (
                      <optgroup key={project.id} label={getLocalizedText(project.title, locale)}>
                        {projectActivities.map((activity) => (
                          <option key={activity.id} value={activity.id}>
                            {getLocalizedText(activity.title, locale)}
                          </option>
                        ))}
                      </optgroup>
                    )
                  })}
              </select>
            </label>
            <label className="field">
              <span>{translate(locale, 'inboxAddTags')}</span>
              <input
                value={tags}
                onChange={(event) => setTags(event.target.value)}
                placeholder={translate(locale, 'inboxTagsPlaceholder')}
              />
            </label>
            <label className="field">
              <span>{translate(locale, 'visibility')}</span>
              <select
                value={visibility}
                onChange={(event) => setVisibility(event.target.value as Visibility | '')}
              >
                <option value="">{translate(locale, 'inboxKeepCurrent')}</option>
                <option value="private">{translate(locale, 'private')}</option>
                <option value="project">{translate(locale, 'project')}</option>
                <option value="restricted">{translate(locale, 'restricted')}</option>
              </select>
            </label>
            <label className="field">
              <span>{translate(locale, 'inboxConsent')}</span>
              <select
                value={consentStatus}
                onChange={(event) => setConsentStatus(event.target.value as ConsentStatus | '')}
              >
                <option value="">{translate(locale, 'inboxKeepCurrent')}</option>
                <option value="pending">{translate(locale, 'inboxPending')}</option>
                <option value="granted">{translate(locale, 'granted')}</option>
                <option value="restricted">{translate(locale, 'restricted')}</option>
                <option value="not_required">{translate(locale, 'notRequired')}</option>
                <option value="withdrawn">{translate(locale, 'withdrawn')}</option>
                <option value="unknown">{translate(locale, 'unknown')}</option>
              </select>
            </label>
            <label className="field">
              <span>{translate(locale, 'license')}</span>
              <select
                value={customLicenseOpen ? '__custom__' : license}
                onChange={(event) => {
                  if (event.target.value === '__custom__') {
                    setCustomLicenseOpen(true)
                    setLicense('')
                  } else {
                    setCustomLicenseOpen(false)
                    setLicense(event.target.value)
                  }
                }}
              >
                <option value="">{translate(locale, 'inboxKeepCurrent')}</option>
                {LICENSE_IDS.map((id) => (
                  <option key={id} value={id}>
                    {licenseLabel(id, locale)}
                  </option>
                ))}
                <option value="__custom__">{translate(locale, 'customLicense')}</option>
              </select>
            </label>
            {customLicenseOpen && (
              <label className="field">
                <span>{translate(locale, 'itemCustomLicense')}</span>
                <input
                  value={license}
                  onChange={(event) => setLicense(event.target.value)}
                  placeholder={translate(locale, 'inboxKeepCurrent')}
                />
              </label>
            )}
            <button
              className="button button--primary"
              type="button"
              disabled={busy || !preview.some((row) => row.status === 'ready')}
              onClick={() => void applyBulkEdit(preview)}
            >
              {busy ? translate(locale, 'inboxApplying') : translate(locale, 'inboxApplyMetadata')}
            </button>
          </fieldset>
        </section>
      )}

      <div className="inbox-columns">
        <section>
          <div className="section-heading compact-heading">
            <h2>{translate(locale, 'inboxIncompleteRecords')}</h2>
            <span>{pending.length}</span>
          </div>
          <div className="inbox-list">
            {pending.map(({ item, issues }) => (
              <article
                key={item.id}
                className="inbox-record"
                data-selected={activeSelected.has(item.id)}
              >
                <label className="inbox-check">
                  <input
                    type="checkbox"
                    checked={activeSelected.has(item.id)}
                    disabled={busy}
                    onChange={() => toggleItem(item.id)}
                    aria-label={translate(locale, 'selectTitleForBulkEditing', {
                      title: item.title,
                    })}
                  />
                </label>
                <FileWarning aria-hidden="true" />
                <button type="button" onClick={() => onOpen(item.id)}>
                  <strong>{item.title}</strong>
                  <span>
                    {primaryPlace(item)} · {activityName(activities, item.activityId, locale)}
                  </span>
                  <span className="issue-labels">
                    {issues.slice(0, 3).map((issue) => (
                      <small key={`${issue.code}:${issue.field}`}>
                        {getLocalizedText(issue.label, locale)}
                      </small>
                    ))}
                    {item.status === 'submitted' && issues.length === 0 && (
                      <small>{translate(locale, 'inboxAwaitingReview')}</small>
                    )}
                  </span>
                </button>
                <StatusLabel status={item.status} locale={locale} />
              </article>
            ))}
            {pending.length === 0 && (
              <div className="empty-state">
                <AlertCircle aria-hidden="true" />
                <p>{translate(locale, 'inboxNoAttention')}</p>
              </div>
            )}
          </div>
        </section>

        <section>
          <div className="section-heading compact-heading">
            <h2>{translate(locale, 'inboxProcessingErrors')}</h2>
            <span>{failedJobs.length}</span>
          </div>
          {jobError && (
            <p className="inline-error" role="alert">
              {jobError}
            </p>
          )}
          <div className="processing-error-list">
            {failedJobs.map((job) => (
              <article key={job.id}>
                <AlertCircle aria-hidden="true" />
                <div>
                  <strong>{job.sourceName ?? translate(locale, 'inboxProcessingJob')}</strong>
                  <span>
                    {job.errorMessage ??
                      job.errorCode ??
                      translate(locale, 'inboxProcessingStopped')}
                  </span>
                  <small>
                    {job.stage} · {translate(locale, 'inboxAttempt')} {job.attemptCount}
                  </small>
                </div>
                <button
                  className="button button--quiet"
                  type="button"
                  disabled={retryingJobId === job.id}
                  onClick={async () => {
                    setJobError('')
                    setRetryingJobId(job.id)
                    try {
                      await onRetryJob(job.id)
                    } catch (caught) {
                      setJobError(
                        caught instanceof Error
                          ? caught.message
                          : translate(locale, 'unexpectedError'),
                      )
                    } finally {
                      setRetryingJobId('')
                    }
                  }}
                >
                  <RotateCcw aria-hidden="true" />
                  {retryingJobId === job.id
                    ? translate(locale, 'inboxRetrying')
                    : translate(locale, 'retry')}
                </button>
              </article>
            ))}
            {failedJobs.length === 0 && (
              <div className="empty-state compact-empty">
                <p>{translate(locale, 'inboxNoFailedJobs')}</p>
              </div>
            )}
          </div>
        </section>
      </div>

      <ActivitiesView
        embedded
        activities={activities}
        projects={projects}
        items={items}
        locale={locale}
        onCreate={onCreateActivity}
      />
    </section>
  )
}
