import '@cesta/ui/public.css'
import { StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import type { Locale } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { parsePublicId } from './publicId.js'
import { PublicProjectApp } from '@cesta/ui/public'

export function renderPublicApp(root: Root, pathname: string, locale: Locale) {
  const id = parsePublicId(pathname)
  if (id) {
    const url = new URL(window.location.href)
    url.pathname = '/public/projects/' + encodeURIComponent(id)
    if (url.pathname !== pathname) history.replaceState(history.state, '', url)
  }
  root.render(
    <StrictMode>
      {id ? (
        <PublicProjectApp projectId={id} />
      ) : (
        <main className="public-project public-project--message" lang={locale}>
          <h1>{translate(locale, 'publicListeningArchive')}</h1>
          <p role="alert">{translate(locale, 'publicMissing')}</p>
        </main>
      )}
    </StrictMode>,
  )
}
