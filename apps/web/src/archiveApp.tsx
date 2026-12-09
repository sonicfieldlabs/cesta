import { StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  BrowserLocalArchiveStateRepository,
  hydrateBrowserAudioRegistry,
  IndexedDbItemRepository,
  resolveBrowserMediaSources,
} from '@cesta/client'
import {
  cloneSeedItems,
  seedActivities,
  seedIds,
  seedProjects,
  seedProjectTemplates,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { CestaApp } from '@cesta/ui'
import { version } from '../package.json'

export function renderArchiveApp(root: Root) {
  void hydrateBrowserAudioRegistry().catch(() => undefined)
  registerOfflineShell()

  const databaseName = 'cesta.web.archive.v1'
  const seedItems = cloneSeedItems()
  const waterAsset = seedItems
    .find((item) => item.id === seedIds.itemWater)
    ?.audioAssets.find((asset) => asset.role === 'original')
  const resolveMediaSources: typeof resolveBrowserMediaSources = (item, asset) => {
    const session = resolveBrowserMediaSources(item, asset)
    if (session.audioUrl) return session
    if (
      item.id === seedIds.itemWater &&
      asset.id === waterAsset?.id &&
      asset.storageUri === waterAsset.storageUri
    ) {
      return {
        audioUrl: '/demo/water-channel-demo.ogg',
        waveformUrl: '/demo/water-channel-waveform.png',
        spectrogramUrl: '/demo/water-channel-spectrogram.png',
      }
    }
    return {}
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
    .catch((caught: unknown) => console.info('Cesta offline shell unavailable', caught))
}
