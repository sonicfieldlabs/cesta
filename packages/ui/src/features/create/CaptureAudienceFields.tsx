import type { Locale, Visibility } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import {
  reviewedVisibility,
  type CaptureAudience,
  type CaptureVisibility,
} from './captureAudience.js'

interface Props {
  locale: Locale
  className: string
  audience: CaptureAudience
  onChange: (choice: CaptureAudience) => void
  limit: CaptureVisibility
  activity?: boolean
  attachedTo?: Visibility
  hasRecord: boolean
  disabled: boolean
}

export function CaptureAudienceFields({
  locale,
  className,
  audience,
  onChange,
  limit,
  activity,
  attachedTo,
  hasRecord,
  disabled,
}: Props) {
  const item = attachedTo ?? reviewedVisibility(limit, audience.visibility)
  const record = reviewedVisibility(item, audience.recordVisibility)
  return (
    <>
      {attachedTo ? (
        <small role="status">
          {translate(locale, 'captureAttachedAudience', {
            audience: translate(locale, attachedTo),
          })}
        </small>
      ) : (
        <label className={className}>
          <span>{translate(locale, 'captureItemVisibility')}</span>
          <select
            value={item}
            disabled={disabled || limit === 'private'}
            onChange={(event) => onChange({ visibility: event.target.value as CaptureVisibility })}
          >
            <option value="private">{translate(locale, 'private')}</option>
            {limit === 'project' && <option value="project">{translate(locale, 'project')}</option>}
          </select>
        </label>
      )}
      {hasRecord && (
        <label className={className}>
          <span>{translate(locale, 'captureRecordVisibility')}</span>
          <select
            value={record}
            disabled={disabled || item !== 'project'}
            onChange={(event) =>
              onChange({ ...audience, recordVisibility: event.target.value as CaptureVisibility })
            }
          >
            <option value="private">{translate(locale, 'private')}</option>
            {item === 'project' && <option value="project">{translate(locale, 'project')}</option>}
          </select>
        </label>
      )}
      {!attachedTo && (
        <small role="status">
          {translate(locale, 'captureAudienceLimit', {
            source: translate(locale, activity ? 'activity' : 'project'),
            audience: translate(locale, limit),
          })}
        </small>
      )}
    </>
  )
}
