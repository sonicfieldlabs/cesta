import { Columns3, Pencil, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { canReviseListeningRecord, listeningRecordAuthorship } from '@cesta/domain'
import type { Item, ListeningRecord, Locale, UserProfile } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton.js'
import { actorKindLabel, currentListeningRecords, formatDate } from '../../utils.js'
import { formatTimecode } from './timecode.js'

interface ListeningRecordsProps {
  item: Item
  users: UserProfile[]
  locale: Locale
  onAdd: () => void
  onEdit: (record: ListeningRecord) => void
  onRemove: (id: ListeningRecord['id']) => Promise<void>
  onSeekAnnotation?: (startMs: number) => void
  currentUser: UserProfile
  compact?: boolean
  referencedRecords?: ReadonlyMap<string, ReadonlySet<string>>
  readOnly?: boolean
}

export function ListeningRecords({
  item,
  users,
  locale,
  onAdd,
  onEdit,
  onRemove,
  onSeekAnnotation,
  currentUser,
  compact = false,
  referencedRecords,
  readOnly,
}: ListeningRecordsProps) {
  const [comparing, setComparing] = useState(false)
  const [removeError, setRemoveError] = useState('')
  const userNames = useMemo(
    () =>
      new Map(
        users.flatMap((user) => [
          [user.id, user.displayName] as const,
          [user.actorId, user.displayName] as const,
        ]),
      ),
    [users],
  )
  const locations = useMemo(
    () => new Map(item.locations.map((location) => [location.id, location])),
    [item.locations],
  )
  const currentRecords = useMemo(() => currentListeningRecords(item), [item])
  const annotationNumbers = useMemo(() => {
    const numbers = new Map<string, number>()
    const countsByAsset = new Map<string, number>()
    for (const record of currentRecords) {
      for (const annotation of record.annotations) {
        const next = (countsByAsset.get(annotation.targetAssetId) ?? 0) + 1
        countsByAsset.set(annotation.targetAssetId, next)
        numbers.set(annotation.id, next)
      }
    }
    return numbers
  }, [currentRecords])
  const currentItem = useMemo(
    () => ({ ...item, listeningRecords: currentRecords }),
    [item, currentRecords],
  )

  return (
    <section
      className={compact ? 'listening-records listening-records--compact' : 'listening-records'}
    >
      <div className="section-heading listening-records-heading">
        <div>
          <h2>{translate(locale, 'listeningRecords')}</h2>
          <span>
            {currentRecords.length} {translate(locale, 'separateAccounts')}
          </span>
        </div>
        <div className="listening-heading-actions">
          {currentRecords.length >= 2 && (
            <button
              className="text-button"
              type="button"
              data-active={comparing}
              aria-pressed={comparing}
              onClick={() => setComparing((current) => !current)}
            >
              <Columns3 aria-hidden="true" />
              {translate(locale, comparing ? 'hideComparison' : 'compareRecords')}
            </button>
          )}
          <button className="text-button" type="button" onClick={onAdd}>
            {translate(locale, 'addListening')} <Plus aria-hidden="true" />
          </button>
        </div>
      </div>

      {removeError && (
        <p className="inline-error" role="alert">
          {removeError}
        </p>
      )}
      {comparing && (
        <ListeningComparison
          item={currentItem}
          userNames={userNames}
          locations={locations}
          locale={locale}
        />
      )}

      <div className="listening-record-list">
        {currentRecords.map((record, index) => {
          const location = record.locationId ? locations.get(record.locationId) : undefined
          const authorship = listeningRecordAuthorship(record)
          const editable = canReviseListeningRecord(
            item,
            record,
            record.authorIdentityId === currentUser.id ? currentUser.id : currentUser.actorId,
          )
          const scores = referencedRecords?.get(record.id)
          const priorVersions = revisionDepth(item, record)
          return (
            <article className="listening-record" key={record.id}>
              <span className="record-number">{index + 1}</span>
              <div>
                <header>
                  <strong>{userNames.get(record.authorIdentityId) ?? '—'}</strong>
                  <i>·</i>
                  <span>{actorKindLabel(record.actorKind, locale)}</span>
                  <i>·</i>
                  <span className="record-authorship" data-authorship={authorship}>
                    {translate(locale, authorship === 'human' ? 'humanRecord' : 'machineRecord')}
                  </span>
                  {priorVersions > 0 && (
                    <>
                      <i>·</i>
                      <span>
                        {priorVersions + 1} {translate(locale, 'versions')}
                      </span>
                    </>
                  )}
                  <i>·</i>
                  <span>{formatDate(record.listenedAt?.utc ?? record.createdAt, locale)}</span>
                  {location && (
                    <>
                      <i>·</i>
                      <span>{location.label}</span>
                    </>
                  )}
                </header>
                {record.epistemicSummary && record.epistemicSummary.length > 0 && (
                  <div
                    className="record-epistemic"
                    aria-label={translate(locale, 'epistemicStatus')}
                  >
                    {record.epistemicSummary.map((status) => (
                      <span key={status}>{translate(locale, status)}</span>
                    ))}
                  </div>
                )}
                <p>{record.body}</p>
                {scores?.size ? (
                  <small className="boundary-note">
                    {translate(locale, 'scoreDetachRecord')} {[...scores].join(' · ')}
                  </small>
                ) : null}
                {record.context && <p className="record-context">{record.context}</p>}
                {record.statements.map((statement) => (
                  <div className="statement" key={statement.id}>
                    <strong>{translate(locale, statement.category)}</strong>
                    <span>—</span>
                    <p>{statement.body}</p>
                  </div>
                ))}
                {record.annotations.length > 0 && (
                  <ol
                    className="record-annotations"
                    aria-label={translate(locale, 'timeAnnotations')}
                  >
                    {record.annotations.map((annotation) => (
                      <li key={annotation.id}>
                        <span>{annotationNumbers.get(annotation.id)}</span>
                        <div>
                          <header>
                            {onSeekAnnotation ? (
                              <button
                                className="text-button annotation-seek-button"
                                type="button"
                                onClick={() => onSeekAnnotation(annotation.startMs)}
                                aria-label={translate(locale, 'seekToFormatAnnotationRange', {
                                  formatAnnotationRange: formatAnnotationRange(
                                    annotation.startMs,
                                    annotation.endMs,
                                  ),
                                })}
                              >
                                <time>
                                  {formatAnnotationRange(annotation.startMs, annotation.endMs)}
                                </time>
                              </button>
                            ) : (
                              <time>
                                {formatAnnotationRange(annotation.startMs, annotation.endMs)}
                              </time>
                            )}
                            <strong>{translate(locale, annotation.epistemicStatus)}</strong>
                          </header>
                          <p>{annotation.body}</p>
                          {annotation.tags.length > 0 && (
                            <small>{annotation.tags.join(' · ')}</small>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
              <div className="record-actions">
                {editable && (
                  <>
                    <button
                      className="icon-button"
                      type="button"
                      onClick={() => onEdit(record)}
                      aria-label={`${translate(locale, 'edit')} ${userNames.get(record.authorIdentityId) ?? '—'}`}
                    >
                      <Pencil aria-hidden="true" />
                    </button>
                    <ConfirmDeleteButton
                      className="icon-button record-remove"
                      disabled={readOnly || !!scores?.size}
                      locale={locale}
                      label={`${translate(locale, 'remove')} ${translate(locale, 'listening')}`}
                      onConfirm={() => {
                        setRemoveError('')
                        void Promise.resolve(onRemove(record.id)).catch((caught: unknown) => {
                          setRemoveError(
                            caught instanceof Error
                              ? caught.message
                              : translate(locale, 'unexpectedError'),
                          )
                        })
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                    </ConfirmDeleteButton>
                  </>
                )}
              </div>
            </article>
          )
        })}
      </div>

      {currentRecords.length === 0 && (
        <p className="boundary-note">
          {translate(
            locale,
            item.audioAssets.length > 0 ? 'recordingWithoutListening' : 'emptyListeningDraft',
          )}
        </p>
      )}
    </section>
  )
}

function ListeningComparison({
  item,
  userNames,
  locations,
  locale,
}: {
  item: Item
  userNames: Map<string, string>
  locations: Map<string, Item['locations'][number]>
  locale: Locale
}) {
  return (
    <section className="listening-comparison" aria-label={translate(locale, 'compareRecords')}>
      <header>
        <h3>{translate(locale, 'comparisonTitle')}</h3>
        <p>{translate(locale, 'comparisonDescription')}</p>
      </header>
      <div className="listening-comparison-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">{translate(locale, 'field')}</th>
              {item.listeningRecords.map((record) => (
                <th scope="col" key={record.id}>
                  {userNames.get(record.authorIdentityId) ?? '—'}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <ComparisonRow
              label={translate(locale, 'origin')}
              values={item.listeningRecords.map((record) =>
                actorKindLabel(record.actorKind, locale),
              )}
            />
            <ComparisonRow
              label={translate(locale, 'listeningDate')}
              values={item.listeningRecords.map((record) =>
                formatDate(record.listenedAt?.utc ?? record.createdAt, locale),
              )}
            />
            <ComparisonRow
              label={translate(locale, 'listeningPlace')}
              values={item.listeningRecords.map(
                (record) =>
                  (record.locationId ? locations.get(record.locationId)?.label : undefined) ?? '—',
              )}
            />
            <ComparisonRow
              label={translate(locale, 'conditions')}
              values={item.listeningRecords.map(
                (record) => [record.method, record.context].filter(Boolean).join(' · ') || '—',
              )}
            />
            <ComparisonRow
              label={translate(locale, 'epistemicStatus')}
              values={item.listeningRecords.map(
                (record) =>
                  record.epistemicSummary?.map((status) => translate(locale, status)).join(', ') ??
                  '—',
              )}
            />
            <ComparisonRow
              label={translate(locale, 'timeRanges')}
              values={item.listeningRecords.map((record) =>
                record.annotations.length > 0
                  ? record.annotations
                      .map((annotation) =>
                        formatAnnotationRange(annotation.startMs, annotation.endMs),
                      )
                      .join(', ')
                  : '—',
              )}
            />
            <ComparisonRow
              label={translate(locale, 'listeningNote')}
              values={item.listeningRecords.map((record) => record.body)}
              long
            />
          </tbody>
        </table>
      </div>
    </section>
  )
}

function ComparisonRow({
  label,
  values,
  long = false,
}: {
  label: string
  values: string[]
  long?: boolean
}) {
  return (
    <tr data-long={long}>
      <th scope="row">{label}</th>
      {values.map((value, index) => (
        <td key={`${label}-${index}`}>{value}</td>
      ))}
    </tr>
  )
}

function revisionDepth(item: Item, record: ListeningRecord): number {
  const records = new Map(item.listeningRecords.map((candidate) => [candidate.id, candidate]))
  const seen = new Set<string>()
  let depth = 0
  let previousId = record.revisesRecordId
  while (previousId && !seen.has(previousId)) {
    seen.add(previousId)
    const previous = records.get(previousId)
    if (!previous) break
    depth += 1
    previousId = previous.revisesRecordId
  }
  return depth
}

function formatAnnotationRange(startMs: number, endMs?: number): string {
  const start = formatTimecode(startMs)
  return endMs === undefined ? start : `${start}–${formatTimecode(endMs)}`
}
