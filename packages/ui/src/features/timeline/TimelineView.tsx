import { Fragment, memo, useMemo, useState } from 'react'
import type { Item, Locale, StableId } from '@cesta/domain'
import { deriveItemKind } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { StatusLabel } from '../../components/StatusLabel.js'
import { useStableCallback } from '../../components/useStableCallback.js'
import { currentListeningRecords, localeTag, primaryPlace } from '../../utils.js'

/** Events shown at first and added by each "show more", as in the archives. */
const TIMELINE_PAGE_SIZE = 60

export function TimelineView({
  items,
  locale,
  onOpen,
}: {
  items: Item[]
  locale: Locale
  onOpen: (id: StableId) => void
}) {
  const [events, setEvents] = useState(false)
  const sorted = useMemo(
    () =>
      items
        .flatMap((item) => timelineRows(item, events))
        .sort((a, b) => b.time - a.time || a.key.localeCompare(b.key)),
    [items, events],
  )
  const [visibleLimit, setVisibleLimit] = useState(TIMELINE_PAGE_SIZE)
  const visible = sorted.slice(0, visibleLimit)
  const open = useStableCallback(onOpen)
  return (
    <section className="standard-page timeline-page">
      <header className="page-heading">
        <div>
          <h1>{translate(locale, 'timeline')}</h1>
          <p>{translate(locale, 'timelineBasis')}</p>
          <div className="segmented-control">
            {[false, true].map((value) => (
              <button
                type="button"
                key={String(value)}
                aria-pressed={value === events}
                data-selected={value === events}
                onClick={() => {
                  setEvents(value)
                  setVisibleLimit(TIMELINE_PAGE_SIZE)
                }}
              >
                {translate(locale, value ? 'timelineEvents' : 'timelineOverview')}
              </button>
            ))}
          </div>
        </div>
      </header>
      <div className="timeline-list">
        {visible.length === 0 && <p>{translate(locale, 'timelineEmpty')}</p>}
        {visible.map((row, index) => (
          <Fragment key={row.key}>
            {!row.utc && (index === 0 || visible[index - 1]?.utc) && (
              <h2>{translate(locale, 'timelineNoDate')}</h2>
            )}
            <TimelineEntry row={row} index={index} locale={locale} onOpen={open} />
          </Fragment>
        ))}
      </div>
      {sorted.length > visible.length && (
        <div className="empty-state">
          <button
            className="button button--quiet"
            type="button"
            onClick={() => setVisibleLimit((current) => current + TIMELINE_PAGE_SIZE)}
          >
            {translate(locale, 'showMoreVisibleItemCountOfFilteredItemCount', {
              visibleItemCount: visible.length,
              filteredItemCount: sorted.length,
            })}
          </button>
        </div>
      )}
    </section>
  )
}

const TimelineEntry = memo(function TimelineEntry({
  row,
  index,
  locale,
  onOpen,
}: {
  row: TimelineRow
  index: number
  locale: Locale
  onOpen: (id: StableId) => void
}) {
  const { item } = row
  return (
    <article>
      <time dateTime={row.utc}>
        {row.utc
          ? new Intl.DateTimeFormat(localeTag(locale), {
              dateStyle: 'medium',
              timeStyle: 'short',
              timeZone: 'UTC',
            }).format(row.time) + ' UTC'
          : row.local || '—'}
      </time>
      <span className="timeline-node" aria-hidden="true">
        {String(index + 1).padStart(2, '0')}
      </span>
      <button type="button" onClick={() => onOpen(item.id)}>
        <strong>{item.title}</strong>
        <span>
          {translate(locale, row.source)}
          {row.label ? ' · ' + row.label : ''}
          {row.zone ? ' · ' + row.zone : ''}
          {row.uncertain ? ' · ' + translate(locale, 'timelineUnconfirmed') : ''}
        </span>
        <span>
          {row.role
            ? translate(locale, row.role) + ' · ' + (row.place || translate(locale, 'unknown'))
            : primaryPlace(item)}{' '}
          · {translate(locale, deriveItemKind(item) ?? 'draft')}
        </span>
      </button>
      <StatusLabel status={item.status} locale={locale} />
    </article>
  )
})

type TimelineRow = ReturnType<typeof timelineRows>[number]
function timelineRows(item: Item, events: boolean) {
  function row(
    key: string,
    source: 'captureDate' | 'listeningDate' | 'timelineMetadata' | 'timelineFallback',
    date?: { utc?: string; local?: string; timeZone?: string; confirmed: boolean },
    locationId?: StableId,
    label?: string,
  ) {
    const time = Date.parse(date?.utc ?? '')
    return {
      item,
      key: item.id + '/' + key,
      source,
      role: events
        ? source === 'captureDate'
          ? ('capturePlace' as const)
          : ('listeningPlace' as const)
        : undefined,
      place:
        events && locationId
          ? item.locations.find((location) => location.id === locationId)?.label?.trim()
          : undefined,
      label,
      zone: date?.timeZone,
      local: date?.local,
      uncertain: !date?.confirmed,
      utc: Number.isFinite(time) ? date?.utc : undefined,
      time: Number.isFinite(time) ? time : -Infinity,
    }
  }
  const captures = item.captureEvents.map((e) =>
    row(e.id, 'captureDate', e.startedAt, e.locationId),
  )
  const listenings = currentListeningRecords(item).map((e) =>
    row(e.id, 'listeningDate', e.listenedAt, e.locationId, e.title),
  )
  if (events) return [...captures, ...listenings]
  const metadata = item.audioAssets.map((e) => row(e.id, 'timelineMetadata', e.embeddedCreatedAt))
  return [
    [...captures, ...metadata, ...listenings].find((r) => r.utc) ??
      row(item.id, 'timelineFallback', { utc: item.createdAt, confirmed: true }),
  ]
}
