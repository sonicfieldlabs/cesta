import { ClipboardCheck, LockKeyhole } from 'lucide-react'
import type { ReactNode } from 'react'
import type {
  Activity,
  CaptureEvent,
  Item,
  Locale,
  Location,
  Project,
  ProjectTemplate,
  ItemReadinessIssue,
  StableId,
  UserProfile,
} from '@cesta/domain'
import { getLocalizedText, translate } from '@cesta/i18n'
import { activityName, formatDate, primaryPlace, projectName } from '../../utils.js'

export interface ItemContextRailProps {
  item: Item
  locale: Locale
  projects: Project[]
  activities: Activity[]
  users: UserProfile[]
  template?: ProjectTemplate
  readinessIssues: ItemReadinessIssue[]
  projectId: StableId
  onProjectChange: (nextProjectId: StableId) => void
  activityId: string
  onActivityChange: (nextActivityId: string) => void
  ownerUserId: StableId
  onOwnerChange: (nextOwnerId: StableId) => void
  visibility: Item['visibility']
  audienceSource?: 'entered' | 'inherited'
  onVisibilityChange: (nextVisibility: Item['visibility']) => void
  consentStatus: Item['rights']['consentStatus']
  onConsentStatusChange: (nextStatus: Item['rights']['consentStatus']) => void
  captureEvent?: CaptureEvent
  recordedAt?: string
  capture?: Location
  listening?: Location
}

export function ItemContextRail({
  item,
  locale,
  projects,
  activities,
  users,
  template,
  readinessIssues,
  projectId,
  onProjectChange,
  activityId,
  onActivityChange,
  ownerUserId,
  onOwnerChange,
  visibility,
  audienceSource,
  onVisibilityChange,
  consentStatus,
  onConsentStatusChange,
  captureEvent,
  recordedAt,
  capture,
  listening,
}: ItemContextRailProps) {
  return (
    <aside className="context-rail">
      <h2>{translate(locale, 'context')}</h2>
      <ContextField label={translate(locale, 'project')} source={translate(locale, 'entered')}>
        <select
          value={projectId}
          onChange={(event) => onProjectChange(event.target.value as StableId)}
        >
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {projectName(projects, project.id, locale)}
            </option>
          ))}
        </select>
      </ContextField>
      <ContextField
        label={translate(locale, 'activity')}
        source={translate(
          locale,
          activityId !== (item.activityId ?? '') ||
            item.provenance['/activityId']?.source === 'user'
            ? 'entered'
            : 'inherited',
        )}
      >
        <select value={activityId} onChange={(event) => onActivityChange(event.target.value)}>
          <option value="">—</option>
          {activities
            .filter((activity) => activity.projectId === projectId)
            .map((activity) => (
              <option key={activity.id} value={activity.id}>
                {activityName(activities, activity.id, locale)}
              </option>
            ))}
        </select>
      </ContextField>
      <ContextField label={translate(locale, 'owner')} source={translate(locale, 'entered')}>
        <select
          value={ownerUserId}
          onChange={(event) => onOwnerChange(event.target.value as StableId)}
        >
          {users.map((user) => (
            <option key={user.id} value={user.id}>
              {user.displayName}
            </option>
          ))}
        </select>
      </ContextField>
      <ContextField
        label={translate(locale, 'captureDate')}
        source={
          captureEvent?.startedAt ? translate(locale, 'entered') : translate(locale, 'detected')
        }
      >
        <input readOnly value={recordedAt ? formatDate(recordedAt, locale) : '—'} />
      </ContextField>
      <ContextField
        label={translate(locale, 'capturePlace')}
        source={
          capture?.source === 'embedded'
            ? translate(locale, 'detected')
            : translate(locale, 'entered')
        }
      >
        <input readOnly value={primaryPlace(item, 'capture')} />
      </ContextField>
      <ContextField
        label={translate(locale, 'listeningPlace')}
        source={
          listening?.source === 'inherited'
            ? translate(locale, 'inherited')
            : translate(locale, 'entered')
        }
      >
        <input readOnly value={primaryPlace(item, 'listening')} />
      </ContextField>
      <ContextField
        label={translate(locale, 'visibility')}
        source={translate(
          locale,
          audienceSource ??
            (item.provenance['/visibility']?.source === 'user'
              ? 'entered'
              : item.provenance['/visibility']?.source === 'detected'
                ? 'detected'
                : 'inherited'),
        )}
      >
        <select
          value={visibility}
          onChange={(event) => onVisibilityChange(event.target.value as Item['visibility'])}
        >
          <option value="private">{translate(locale, 'private')}</option>
          <option value="project">{translate(locale, 'project')}</option>
          <option value="restricted">{translate(locale, 'restricted')}</option>
          <option value="link">{translate(locale, 'link')}</option>
          <option value="public">{translate(locale, 'public')}</option>
        </select>
      </ContextField>
      <ContextField
        label={translate(locale, 'rights')}
        source={translate(
          locale,
          (item.provenance['/rights/consentStatus'] ?? item.provenance['/rights'])?.source ===
            'user'
            ? 'entered'
            : 'inherited',
        )}
        warning={consentStatus !== 'granted' && consentStatus !== 'not_required'}
      >
        <select
          value={consentStatus}
          onChange={(event) =>
            onConsentStatusChange(event.target.value as Item['rights']['consentStatus'])
          }
        >
          <option value="pending">{translate(locale, 'reviewRequired')}</option>
          <option value="granted">{translate(locale, 'granted')}</option>
          <option value="restricted">{translate(locale, 'restricted')}</option>
          <option value="withdrawn">{translate(locale, 'withdrawn')}</option>
          <option value="unknown">{translate(locale, 'unknown')}</option>
          <option value="not_required">{translate(locale, 'notRequired')}</option>
        </select>
      </ContextField>
      {item.status === 'draft' && template && (
        <section className="readiness-card" aria-label={translate(locale, 'submissionReadiness')}>
          <div>
            <ClipboardCheck aria-hidden="true" />
            <strong>
              {readinessIssues.length === 0
                ? translate(locale, 'readyToSubmit')
                : translate(locale, 'readinessIssueCountRemaining', {
                    readinessIssueCount: readinessIssues.length,
                  })}
            </strong>
          </div>
          {readinessIssues.length > 0 && (
            <ul>
              {readinessIssues.slice(0, 4).map((issue) => (
                <li key={`${issue.code}:${issue.field}`}>
                  {getLocalizedText(issue.label, locale)}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <div className="context-security">
        <LockKeyhole aria-hidden="true" />
        <span>{translate(locale, 'exactLocationProtected')}</span>
      </div>
    </aside>
  )
}

function ContextField({
  label,
  source,
  warning = false,
  children,
}: {
  label: string
  source: string
  warning?: boolean
  children: ReactNode
}) {
  return (
    <label className="context-field" data-warning={warning}>
      <span>{label}</span>
      <div>
        {children}
        <small>{source}</small>
      </div>
    </label>
  )
}
