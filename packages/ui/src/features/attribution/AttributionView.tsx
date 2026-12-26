import { useState } from 'react'
import type { Locale, UserProfile } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { useFormDraft } from '../../components/draftGuard.js'

export function AttributionView({
  profile,
  locale,
  onSave,
}: {
  profile: UserProfile
  locale: Locale
  onSave: (displayName: string) => void
}) {
  const [draft, setDraft] = useState<string>()
  const [error, setError] = useState('')
  const name = draft ?? profile.displayName
  const guard = useFormDraft(locale, name !== profile.displayName, () => {
    setDraft(undefined)
    setError('')
  })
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
        onKeyDown={guard.escape}
        onFocusCapture={guard.rememberField}
        onSubmit={(event) => {
          event.preventDefault()
          try {
            onSave(name.trim() || translate(locale, 'localContributor'))
            setDraft(undefined)
            setError('')
          } catch (caught) {
            setError(
              caught instanceof Error ? caught.message : translate(locale, 'unexpectedError'),
            )
          }
        }}
      >
        <label className="field">
          <span>{translate(locale, 'attributionNameOptional')}</span>
          <input
            value={name}
            onChange={(event) => setDraft(event.target.value)}
            autoComplete="off"
          />
        </label>
        <button className="button button--primary" type="submit">
          {translate(locale, 'saveAttribution')}
        </button>
        {guard.dirty && (
          <button className="text-button" type="button" onClick={guard.close}>
            {translate(locale, 'discardDraft')}
          </button>
        )}
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  )
}
