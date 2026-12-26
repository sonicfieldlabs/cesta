import { CalendarRange, MapPinned, Plus } from 'lucide-react'
import { useState } from 'react'
import { captureDefaults } from '@cesta/domain'
import type { Activity, Item, Locale, Project, StableId } from '@cesta/domain'
import { getLocalizedText, translate } from '@cesta/i18n'
import { formatDate, projectName } from '../../utils.js'
import { useFormDraft } from '../../components/draftGuard.js'

export function ActivitiesView({
  activities,
  projects,
  items,
  locale,
  onCreate,
  embedded = false,
}: {
  activities: Activity[]
  projects: Project[]
  items: Item[]
  locale: Locale
  onCreate: (
    title: string,
    projectId: StableId,
    visibility?: 'project' | 'private',
    editId?: StableId,
  ) => void
  embedded?: boolean
}) {
  const [adding, setAdding] = useState(false)
  const [audience, setAudience] = useState<'project' | 'private'>()
  const [title, setTitle] = useState('')
  const [selectedProjectId, setSelectedProjectId] = useState(projects[0]?.id)
  const projectId =
    selectedProjectId && projects.some((project) => project.id === selectedProjectId)
      ? selectedProjectId
      : projects[0]?.id
  function resetDraft() {
    setAudience(undefined)
    setSelectedProjectId(projects[0]?.id)
    setTitle('')
    setAdding(false)
  }
  const defaultAudience = captureDefaults(projects.find((p) => p.id === projectId)).visibility
  const draft = useFormDraft(
    locale,
    adding &&
      Boolean(title || (audience && audience !== defaultAudience) || projectId !== projects[0]?.id),
    resetDraft,
  )
  return (
    <section
      className={embedded ? 'inbox-activities activities-page' : 'standard-page activities-page'}
    >
      <header className="page-heading">
        <div>
          {embedded ? (
            <h2>{translate(locale, 'activities')}</h2>
          ) : (
            <h1>{translate(locale, 'activities')}</h1>
          )}
          <p>{translate(locale, 'walksWorkshopsFieldSessionsAndStudio')}</p>
        </div>
        <button
          className="button button--primary"
          type="button"
          disabled={projects.length === 0}
          onClick={() => setAdding(true)}
        >
          {translate(locale, 'addActivity')}
          <Plus aria-hidden="true" />
        </button>
      </header>
      {projects.length === 0 && (
        <p className="field-hint">{translate(locale, 'createAProjectBeforeAddingActivities')}</p>
      )}
      {adding && projectId && (
        <form
          className="inline-create"
          onKeyDown={draft.escape}
          onFocusCapture={draft.rememberField}
          onSubmit={(event) => {
            event.preventDefault()
            if (title.trim()) {
              onCreate(title.trim(), projectId, audience)
              resetDraft()
            }
          }}
        >
          <label className="field">
            <span>{translate(locale, 'title')}</span>
            <input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <label className="field">
            <span>{translate(locale, 'project')}</span>
            <select
              value={projectId}
              onChange={(event) => setSelectedProjectId(event.target.value as StableId)}
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {projectName(projects, project.id, locale)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            {translate(locale, 'visibility')}
            <select
              value={audience ?? defaultAudience}
              onChange={(e) => setAudience(e.target.value as 'private' | 'project')}
            >
              <option value="private">{translate(locale, 'private')}</option>
              <option value="project">{translate(locale, 'project')}</option>
            </select>
          </label>
          <button className="button button--primary" type="submit" disabled={!title.trim()}>
            {translate(locale, 'createActivity')}
          </button>
          <button className="text-button" type="button" onClick={draft.close}>
            {translate(locale, draft.dirty ? 'discardDraft' : 'close')}
          </button>
        </form>
      )}
      <div className="activity-list">
        {activities.map((activity) => (
          <article key={activity.id}>
            <CalendarRange aria-hidden="true" />
            <div>
              <h2>{getLocalizedText(activity.title, locale)}</h2>
              <p>{projectName(projects, activity.projectId, locale)}</p>
              <label>
                {translate(locale, 'activityAudience')}
                <select
                  value={activity.defaultVisibility}
                  onChange={(e) =>
                    onCreate(
                      getLocalizedText(activity.title, locale),
                      activity.projectId,
                      e.target.value as 'project' | 'private',
                      activity.id,
                    )
                  }
                >
                  {(['private', 'project'] as const).map((v) => (
                    <option key={v} value={v}>
                      {translate(locale, v)}
                    </option>
                  ))}
                  {!['private', 'project'].includes(activity.defaultVisibility) && (
                    <option value={activity.defaultVisibility} disabled>
                      {translate(locale, activity.defaultVisibility)}
                    </option>
                  )}
                </select>
              </label>
            </div>
            <div className="activity-place">
              <MapPinned aria-hidden="true" />
              <span>{activity.placeLabel ?? translate(locale, 'noPlaceRequired')}</span>
            </div>
            <time>{formatDate(activity.startsAt, locale)}</time>
            <strong>
              {items.filter((item) => item.activityId === activity.id).length}{' '}
              {translate(locale, 'items')}
            </strong>
          </article>
        ))}
      </div>
    </section>
  )
}
