import type { Item, Locale } from '@cesta/domain'
import { translate } from '@cesta/i18n'

export function StatusLabel({ status, locale }: { status: Item['status']; locale: Locale }) {
  return (
    <span className="status-label" data-status={status}>
      {translate(locale, status)}
    </span>
  )
}
