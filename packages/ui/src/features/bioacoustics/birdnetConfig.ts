import { BIRDNET_MANIFEST } from './birdnetManifest.js'

export type BirdnetSourceMode = 'official' | 'custom_url' | 'local_folder'

export interface BirdnetConfig {
  sourceMode: BirdnetSourceMode
  customMirrorUrl: string
  minConfidence: number
  useGeoFilter: boolean
}

const CONFIG_STORAGE_KEY = 'cesta.birdnet.config.v1'

export const DEFAULT_BIRDNET_CONFIG: BirdnetConfig = {
  sourceMode: 'official',
  customMirrorUrl: '',
  minConfidence: 0.5,
  useGeoFilter: true,
}

export function loadBirdnetConfig(): BirdnetConfig {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return { ...DEFAULT_BIRDNET_CONFIG }
    const raw = window.localStorage.getItem(CONFIG_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_BIRDNET_CONFIG }
    const parsed = JSON.parse(raw) as Partial<BirdnetConfig>
    const sourceMode: BirdnetSourceMode =
      parsed.sourceMode === 'custom_url' || parsed.sourceMode === 'local_folder'
        ? parsed.sourceMode
        : 'official'
    const minConfidence =
      typeof parsed.minConfidence === 'number' &&
      Number.isFinite(parsed.minConfidence) &&
      parsed.minConfidence >= 0.1 &&
      parsed.minConfidence <= 0.99
        ? parsed.minConfidence
        : 0.5
    return {
      sourceMode,
      customMirrorUrl: typeof parsed.customMirrorUrl === 'string' ? parsed.customMirrorUrl : '',
      minConfidence,
      useGeoFilter: typeof parsed.useGeoFilter === 'boolean' ? parsed.useGeoFilter : true,
    }
  } catch {
    return { ...DEFAULT_BIRDNET_CONFIG }
  }
}

export function saveBirdnetConfig(config: BirdnetConfig): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config))
    }
  } catch {
    // Ignore storage quota / private-mode restrictions.
  }
}

export function resolveBirdnetBaseUrl(config: BirdnetConfig): string {
  if (config.sourceMode === 'custom_url') {
    const url = new URL(config.customMirrorUrl.trim())
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw new Error('Use an HTTPS model mirror without credentials, query or fragment.')
    return config.customMirrorUrl.trim().replace(/\/+$/u, '')
  }
  return BIRDNET_MANIFEST.officialSource
}
