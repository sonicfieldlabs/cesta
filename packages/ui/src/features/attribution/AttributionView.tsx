import { useState } from 'react'
import type { Locale, UserProfile } from '@cesta/domain'
import { translate } from '@cesta/i18n'

export function AttributionView({
  profile,
  locale,
  onSave,
}: {
  profile: UserProfile
  locale: Locale
  onSave: (displayName: string) => void
}) {
  const [draft, setDraft] = useState<{ base: string; value: string }>()
  const [error, setError] = useState('')
  const name = draft && draft.base === profile.displayName ? draft.value : profile.displayName
  return (
    <section className="standard-page attribution-page">
      <header className="page-heading">
        <div>
          <h1>{translate(locale, 'profile')}</h1>
          <p>{translate(locale, 'cestaWorksOnThisDeviceWithout')}</p>
        </div>
      </header>
      <form
        className="attribution-form"
        onSubmit={(event) => {
          event.preventDefault()
          try {
            onSave(name.trim() || translate(locale, 'localContributor'))
            setError('')
          } catch (caught) {
            setError(caught instanceof Error ? caught.message : 'Unable to save attribution.')
          }
        }}
      >
        <label className="field">
          <span>{translate(locale, 'attributionNameOptional')}</span>
          <input
            value={name}
            onChange={(event) => setDraft({ base: profile.displayName, value: event.target.value })}
            autoComplete="off"
          />
        </label>
        <button className="button button--primary" type="submit">
          {translate(locale, 'saveAttribution')}
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  )
}
