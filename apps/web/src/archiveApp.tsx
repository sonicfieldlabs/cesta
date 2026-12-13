import '@cesta/ui/styles.css'
import { translate } from '@cesta/i18n'
import { StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  BrowserLocalArchiveStateRepository,
  IndexedDbItemRepository,
  resolveBrowserMediaSources,
} from '@cesta/client'
import {
  cloneSeedItems,
  seedActivities,
  demoMediaSources,
  seedProjects,
  seedProjectTemplates,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { CestaApp } from '@cesta/ui'
import { version } from '../package.json'

export function renderArchiveApp(root: Root) {
  registerOfflineShell()

  const databaseName = 'cesta.web.archive.v1'
  const seedItems = cloneSeedItems()
  const resolveMediaSources: typeof resolveBrowserMediaSources = (item, asset) => {
    const session = resolveBrowserMediaSources(item, asset)
    if (session.audioUrl) return session
    return demoMediaSources(item, asset)
  }

  root.render(
    <StrictMode>
      <CestaApp
        repository={new IndexedDbItemRepository(databaseName, 'cesta.web.items.v0.1', seedItems)}
        localStateRepository={new BrowserLocalArchiveStateRepository(databaseName)}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        projectTemplates={seedProjectTemplates}
        users={seedUsers}
        demoMediaBaseUrl="/demo"
        resolveMediaSources={resolveMediaSources}
        appVersion={version}
      />
    </StrictMode>,
  )
}

/**
 * The service worker keeps the application files for offline use (built only for production).
 * Public project pages do not register it, so a visitor does not download the archive.
 */
function registerOfflineShell() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  void navigator.serviceWorker
    .register('/sw.js')
    .then((registration) => {
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing
        if (!installing) return
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            showOfflineUpdateBanner()
          }
        })
      })
    })
    .catch((caught: unknown) => console.info('Cesta offline shell unavailable', caught))
}

function showOfflineUpdateBanner() {
  if (typeof document === 'undefined' || document.getElementById('cesta-sw-update')) return
  const locale = navigator.language.startsWith('es') ? 'es' : 'en'
  const banner = document.createElement('div')
  banner.id = 'cesta-sw-update'
  banner.setAttribute('role', 'status')
  banner.className = 'local-archive-conflict'
  const label = document.createElement('span')
  label.textContent = translate(locale, 'offlineUpdateReady')
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'button button--quiet'
  button.textContent = translate(locale, 'reloadCesta')
  button.addEventListener('click', () => window.location.reload())
  banner.append(label, button)
  document.body.prepend(banner)
}
