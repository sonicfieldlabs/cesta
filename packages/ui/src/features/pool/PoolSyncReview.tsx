import {
  poolConflictGroups,
  poolConflictValues,
  type PoolChoice,
  type PoolConflict,
  type PoolField,
  type PoolResolution,
  type PoolUpload,
} from '@cesta/client'
import type { Item, Locale } from '@cesta/domain'
import { translate, type MessageKey } from '@cesta/i18n'
import { useEffect, useRef, useState } from 'react'

const FIELD_LABELS: Record<PoolField, MessageKey> = {
  title: 'title',
  summary: 'poolFieldSummary',
  visibility: 'visibility',
  language: 'language',
  tags: 'tags',
  rights: 'rights',
  locations: 'poolFieldLocations',
}

function UploadDetails({ upload: { id, request } }: { upload: PoolUpload }) {
  const [open, setOpen] = useState(false)
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {request.title} · {id}
      </summary>
      {open && <pre>{JSON.stringify(request, null, 2)}</pre>}
    </details>
  )
}

export function PoolUploadReview({
  locale,
  uploads,
  decide,
}: {
  locale: Locale
  uploads: readonly PoolUpload[]
  decide: (send: boolean) => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [])
  return (
    <div className="pool-review">
      <h3 ref={heading} tabIndex={-1}>
        {translate(locale, 'poolPreview', { count: uploads.length })}
      </h3>
      <p className="pool-note">{translate(locale, 'poolPreviewScope')}</p>
      {uploads.map((upload) => (
        <UploadDetails key={upload.id} upload={upload} />
      ))}
      <div className="pool-actions">
        <button className="button button--primary" type="button" onClick={() => decide(true)}>
          {translate(locale, 'poolApproveUploads', { count: uploads.length })}
        </button>
        <button className="button button--quiet" type="button" onClick={() => decide(false)}>
          {translate(locale, 'poolSkipUploads')}
        </button>
      </div>
    </div>
  )
}

export function PoolConflictReview({
  locale,
  local,
  conflict,
  disabled,
  resolve,
}: {
  locale: Locale
  local: Item | undefined
  conflict: PoolConflict
  disabled: boolean
  resolve: (choice: PoolResolution) => void
}) {
  const [selection, setSelection] = useState<Partial<Record<PoolField, PoolChoice>>>({})
  const t = (key: MessageKey) => translate(locale, key)
  if (
    !local ||
    local.revision !== conflict.localRevision ||
    local.visibility === 'private' ||
    local.status === 'archived'
  )
    return <li>{t('poolStaleReview')}</li>
  const values = { local: poolConflictValues(local), pool: poolConflictValues(conflict.remote) }
  const groups = poolConflictGroups(conflict.fields)
  return (
    <li className="pool-review">
      <strong>{conflict.title}</strong>
      <small>
        {translate(locale, 'poolConflictRevisions', {
          local: local.revision,
          remote: conflict.remote.revision,
        })}
      </small>
      {conflict.fields.includes('locations') && (
        <p className="pool-note">{t('poolPlaceConflict')}</p>
      )}
      {groups.map((group) => (
        <fieldset key={group[0]} disabled={disabled}>
          <legend>{group.map((field) => t(FIELD_LABELS[field])).join(' · ')}</legend>
          <div className="pool-comparison">
            {(['local', 'pool'] as const).map((side) => (
              <label key={side}>
                <input
                  type="radio"
                  name={conflict.itemId + '-' + group[0]}
                  checked={selection[group[0]!] === side}
                  onChange={() =>
                    setSelection((previous) => ({
                      ...previous,
                      ...Object.fromEntries(group.map((field) => [field, side])),
                    }))
                  }
                />
                {t(side === 'local' ? 'poolThisDevice' : 'poolRemote')}
                {group.map((field) => (
                  <span className="pool-value" key={field}>
                    {group.length > 1 && <strong>{t(FIELD_LABELS[field])}</strong>}
                    <code>{JSON.stringify(values[side][field], null, 2)}</code>
                  </span>
                ))}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <div className="pool-actions">
        <button
          className="button button--primary"
          type="button"
          disabled={disabled || conflict.fields.some((field) => !selection[field])}
          onClick={() => resolve(selection)}
        >
          {t('poolApplyChoices')}
        </button>
        <button
          className="button button--quiet"
          type="button"
          disabled={disabled}
          onClick={() => resolve('local')}
        >
          {t('poolKeepMine')}
        </button>
        <button
          className="button button--quiet"
          type="button"
          disabled={disabled}
          onClick={() => resolve('pool')}
        >
          {t('poolUsePool')}
        </button>
      </div>
    </li>
  )
}
