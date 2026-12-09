import '@cesta/ui/styles.css'
import { createRoot } from 'react-dom/client'
import { applyStoredTheme } from '@cesta/ui/theme'

const container = document.getElementById('root')

if (!container) throw new Error('Cesta could not find its application root.')

applyStoredTheme()

const root = createRoot(container)
const pathname = window.location.pathname

// The public project page and the archive application are separate chunks, so a visitor to a
// public page does not download the archive, and the archive does not carry the public page.
if (/^\/public\/projects(?:\/|$)/u.test(pathname)) {
  void import('./publicApp.js').then(({ renderPublicApp }) => renderPublicApp(root, pathname))
} else {
  void import('./archiveApp.js').then(({ renderArchiveApp }) => renderArchiveApp(root))
}
