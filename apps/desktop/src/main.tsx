import '@cesta/ui/styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  BrowserLocalArchiveStateRepository,
  IndexedDbItemRepository,
  NativeItemRepository,
} from '@cesta/client'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedProjectTemplates,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { applyStoredTheme, CestaApp } from '@cesta/ui'
import { tauriDesktopUpdater } from './updater.js'
import { version } from '../package.json'
import {
  BrowserPreviewLocalLibraryController,
  hasNativeRuntime,
  TauriLocalLibraryController,
  TauriStorageBridge,
  TauriLocalArchiveStateRepository,
} from './local-library.js'

const nativeRuntime = hasNativeRuntime()
const nativeBridge = nativeRuntime ? new TauriStorageBridge() : undefined
const repository = nativeBridge
  ? new NativeItemRepository(nativeBridge, cloneSeedItems())
  : new IndexedDbItemRepository(
      'cesta.desktop.preview.archive.v1',
      'cesta.desktop.prototype.items.v0.1',
      cloneSeedItems(),
    )
const localStateRepository = nativeBridge
  ? new TauriLocalArchiveStateRepository(nativeBridge)
  : new BrowserLocalArchiveStateRepository('cesta.desktop.preview.archive.v1')
const localLibrary = nativeBridge
  ? new TauriLocalLibraryController(nativeBridge)
  : new BrowserPreviewLocalLibraryController()
const root = document.getElementById('root')

if (!root) throw new Error('Cesta Desktop could not find its application root.')

applyStoredTheme()

createRoot(root).render(
  <StrictMode>
    <CestaApp
      repository={repository}
      localStateRepository={localStateRepository}
      workspace={seedWorkspace}
      projects={seedProjects}
      activities={seedActivities}
      projectTemplates={seedProjectTemplates}
      users={seedUsers}
      demoMediaBaseUrl="/demo"
      localLibrary={localLibrary}
      appVersion={version}
      desktopUpdater={nativeRuntime ? tauriDesktopUpdater : undefined}
    />
  </StrictMode>,
)
