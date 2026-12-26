import { useId, type ReactNode } from 'react'
import { useListField } from './archiveListState.js'
import { SlidersHorizontal, X } from 'lucide-react'
import { translate } from '@cesta/i18n'
import type { Locale } from '@cesta/domain'
type Chip = [string | false, () => void]
export function ArchiveFilters({
  locale,
  filters,
  clear,
  children,
}: {
  locale: Locale
  filters: Chip[]
  clear: () => void
  children: ReactNode
}) {
  const [open, setOpen] = useListField(
    'filtersOpen',
    () => typeof window === 'undefined' || !window.matchMedia?.('(max-width: 860px)').matches,
  )
  const id = useId()
  const active = filters.filter(([label]) => label)
  return (
    <div className="archive-filter-panel">
      <div className="archive-filter-summary">
        <button
          type="button"
          className="button button--quiet"
          aria-controls={id}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <SlidersHorizontal aria-hidden="true" />
          {translate(locale, 'archiveFilters')} ({active.length})
        </button>
        {filters.map(
          ([label, remove], i) =>
            label && (
              <button
                className="filter-chip"
                type="button"
                key={i}
                aria-label={translate(locale, 'remove') + ' ' + label}
                onClick={remove}
              >
                {label}
                <X size={14} aria-hidden="true" />
              </button>
            ),
        )}
        {active.length > 0 && (
          <button type="button" className="text-button" onClick={clear}>
            {translate(locale, 'clearFilters')}
          </button>
        )}
      </div>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </div>
  )
}
