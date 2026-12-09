import { memo, useMemo, useState } from 'react'
import type { Item, Locale, StableId } from '@cesta/domain'
import { deriveItemKind } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { StatusLabel } from '../../components/StatusLabel.js'
import { useStableCallback } from '../../components/useStableCallback.js'
import { compareByEventDateDesc, formatDate, itemEventDate, primaryPlace } from '../../utils.js'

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
  const sorted = useMemo(() => [...items].sort(compareByEventDateDesc), [items])
  const [visibleLimit, setVisibleLimit] = useState(TIMELINE_PAGE_SIZE)
  const visible = sorted.slice(0, visibleLimit)
  const open = useStableCallback(onOpen)
  return (
    <section className="standard-page timeline-page">
      <header className="page-heading">
        <div>
          <h1>{translate(locale, 'timeline')}</h1>
          <p>{translate(locale, 'recordingAndListeningEventsOrderedBy')}</p>
        </div>
      </header>
      <div className="timeline-list">
        {visible.map((item, index) => (
          <TimelineEntry key={item.id} item={item} index={index} locale={locale} onOpen={open} />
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
  item,
  index,
  locale,
  onOpen,
}: {
  item: Item
  index: number
  locale: Locale
  onOpen: (id: StableId) => void
}) {
  return (
    <article>
      <time dateTime={itemEventDate(item)}>{formatDate(itemEventDate(item), locale)}</time>
      <span className="timeline-node" aria-hidden="true">
        {String(index + 1).padStart(2, '0')}
      </span>
      <button type="button" onClick={() => onOpen(item.id)}>
        <strong>{item.title}</strong>
        <span>
          {primaryPlace(item)} · {translate(locale, deriveItemKind(item) ?? 'draft')}
        </span>
      </button>
      <StatusLabel status={item.status} locale={locale} />
    </article>
  )
})
