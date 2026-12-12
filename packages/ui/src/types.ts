import type {
  Activity,
  Item,
  Locale,
  Project,
  ProjectTemplate,
  UserProfile,
  Workspace,
} from '@cesta/domain'
import type { ItemRepository, LocalArchiveStateRepository } from '@cesta/client'
import type { LocalLibraryController, MediaSources } from '@cesta/client'
import type { AudioAsset } from '@cesta/domain'

export type NavigationSection =
  | 'home'
  | 'recorder'
  | 'library'
  | 'composer'
  | 'sounds'
  | 'listening'
  | 'notes'
  | 'study'
  | 'map'
  | 'timeline'
  | 'activities'
  | 'projects'
  | 'inbox'
  | 'profile'
  | 'settings'

export type RuntimeProfile =
  'browser-local' | 'desktop-preview' | 'desktop-local' | 'local-server' | 'hosted-server'

export interface MapProviderConfig {
  style: string | Record<string, unknown>
  attribution?: string
  initialCenter?: [number, number]
  initialZoom?: number
  minZoom?: number
  maxZoom?: number
  maxBounds?: [[number, number], [number, number]]
  offline?: boolean
  geocoder?: (query: string) => Promise<Array<{ label: string; coordinates: [number, number] }>>
}

/** A signed desktop update the user can choose to install. */
export interface AvailableDesktopUpdate {
  version: string
  notes?: string
  /** Downloads, verifies and installs the update, then restarts the app. */
  install: () => Promise<void>
}

export interface DesktopUpdater {
  /** Resolves to the available update, or null when this is the latest version. Rejects offline. */
  check: () => Promise<AvailableDesktopUpdate | null>
}

export interface CestaAppProps {
  repository: ItemRepository
  localStateRepository?: LocalArchiveStateRepository
  workspace: Workspace
  projects: Project[]
  activities: Activity[]
  projectTemplates?: ProjectTemplate[]
  users: UserProfile[]
  initialLocale?: Locale
  demoMediaBaseUrl?: string
  localLibrary?: LocalLibraryController
  resolveMediaSources?: (item: Item, asset: AudioAsset) => MediaSources
  mapProvider?: MapProviderConfig
  runtimeProfile?: RuntimeProfile
  appVersion?: string
  /** Desktop only: checks for and installs signed updates. */
  desktopUpdater?: DesktopUpdater
}

export interface ArchiveContext {
  projects: Project[]
  activities: Activity[]
  projectTemplates?: ProjectTemplate[]
  users: UserProfile[]
  locale: Locale
}
