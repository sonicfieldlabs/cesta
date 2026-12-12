import { blockedConnection } from '../../connectionPolicy.js'
import { MapPin } from 'lucide-react'
import { useState } from 'react'
import type { Locale } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import {
  DEFAULT_NOMINATIM_ENDPOINT,
  getPlaceSearchEndpoint,
  setPlaceSearchEndpoint,
} from '../map/placeSearch.js'

const NOMINATIM_POLICY_URL = 'https://operations.osmfoundation.org/policies/nominatim/'

/**
 * Settings row for online place search. The public Nominatim service is used by default and only
 * when someone presses Search online; a self-hosted Nominatim-compatible endpoint can replace it.
 */
export function PlaceSearchSection({ locale }: { locale: Locale }) {
  const [current, setCurrent] = useState(() => getPlaceSearchEndpoint())
  const [draft, setDraft] = useState(() => (current === DEFAULT_NOMINATIM_ENDPOINT ? '' : current))
  const [status, setStatus] = useState<'idle' | 'saved' | 'invalid'>('idle')

  function save(value: string) {
    if (blockedConnection(value, locale)) return
    if (!setPlaceSearchEndpoint(value)) {
      setStatus('invalid')
      return
    }
    const next = getPlaceSearchEndpoint()
    setCurrent(next)
    setDraft(next === DEFAULT_NOMINATIM_ENDPOINT ? '' : next)
    setStatus('saved')
  }

  return (
    <article data-testid="place-search-settings">
      <MapPin aria-hidden="true" />
      <div>
        <h2>{translate(locale, 'placeSearchSettings')}</h2>
        <p>{translate(locale, 'placeSearchSettingsDescription')}</p>
        <p>
          <a href={NOMINATIM_POLICY_URL} target="_blank" rel="noreferrer">
            {translate(locale, 'placeSearchPolicyLink')}
          </a>
        </p>
        {blockedConnection(draft, locale) && <p role="alert">{blockedConnection(draft, locale)}</p>}
        <form
          className="settings-inline-form"
          onSubmit={(event) => {
            event.preventDefault()
            save(draft)
          }}
        >
          <label>
            <span>{translate(locale, 'placeSearchEndpoint')}</span>
            <input
              type="url"
              inputMode="url"
              value={draft}
              placeholder={DEFAULT_NOMINATIM_ENDPOINT}
              onChange={(event) => {
                setDraft(event.target.value)
                setStatus('idle')
              }}
            />
          </label>
          <button className="button button--quiet" type="submit">
            {translate(locale, 'placeSearchSave')}
          </button>
          {current !== DEFAULT_NOMINATIM_ENDPOINT && (
            <button className="text-button" type="button" onClick={() => save('')}>
              {translate(locale, 'placeSearchUseDefault')}
            </button>
          )}
        </form>
        <p className="boundary-note" role="status">
          {status === 'invalid'
            ? translate(locale, 'placeSearchEndpointInvalid')
            : `${translate(locale, 'placeSearchInUse')}: ${current}`}
        </p>
      </div>
    </article>
  )
}
