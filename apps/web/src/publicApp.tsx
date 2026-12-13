import '@cesta/ui/public.css'
import { StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { translate } from '@cesta/i18n'
import { parsePublicId } from './publicId.js'
import { PublicProjectApp } from '@cesta/ui/public'

export function renderPublicApp(root: Root, pathname: string) {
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
        <main className="public-project public-project--message">
          <p role="alert">
            {translate(navigator.language.startsWith('es') ? 'es' : 'en', 'publicMissing')}
          </p>
        </main>
      )}
    </StrictMode>,
  )
}
