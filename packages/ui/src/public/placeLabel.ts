import type { Locale, LocationPrivacy } from '@cesta/domain'
import { translate } from '@cesta/i18n'

/** Preserve authored exact labels. The projection supplies a generic label for protected places. */
export function publicPlaceLabel(
  place: { label: string; privacy: LocationPrivacy },
  locale: Locale,
) {
  return place.privacy === 'exact' ? place.label : translate(locale, 'generalizedPublicArea')
}
