import { translate } from '@cesta/i18n'
import { parseLocale } from '@cesta/domain'
import { createRoot } from 'react-dom/client'
import { applyStoredTheme } from '@cesta/ui/theme'

const container = document.getElementById('root')

if (!container) throw new Error('Cesta could not find its application root.')

applyStoredTheme()

const root = createRoot(container)
const pathname = window.location.pathname
const isPublic = /^\/public\/projects(?:\/|$)/u.test(pathname)
const locale = parseLocale(navigator.language.split('-')[0])
const publicHeading = translate(locale, 'publicListeningArchive')
function loadFailed() {
  root.render(
    <main lang={locale}>
      {isPublic && <h1>{publicHeading}</h1>}
      <p role="alert">{translate(locale, 'toolReload')}</p>
      <button type="button" onClick={() => location.reload()}>
        {translate(locale, 'reloadCesta')}
      </button>
    </main>,
  )
}

// The public project page and the archive application are separate chunks, so a visitor to a
// public page does not download the archive, and the archive does not carry the public page.
if (isPublic) {
  document.documentElement.lang = locale
  document.title = `${publicHeading} · Cesta`
  root.render(
    <main lang={locale}>
      <h1>{publicHeading}</h1>
      <p role="status">{translate(locale, 'openingPublicProject')}</p>
    </main>,
  )
  void import('./publicApp.js')
    .then(({ renderPublicApp }) => renderPublicApp(root, pathname, locale))
    .catch(loadFailed)
} else {
  void import('./archiveApp.js')
    .then(({ renderArchiveApp }) => renderArchiveApp(root))
    .catch(loadFailed)
}
