import { isStableId, type StableId } from '@cesta/domain'
import type { NavigationSection } from './types.js'

const SECTIONS = new Set<NavigationSection>([
  'home',
  'recorder',
  'library',
  'composer',
  'sounds',
  'listening',
  'notes',
  'study',
  'map',
  'timeline',
  'activities',
  'projects',
  'inbox',
  'profile',
  'settings',
])

export interface AppNavigation {
  section: NavigationSection
  itemId?: StableId
}

export function readAppNavigation(url: URL): AppNavigation {
  const requestedSection = url.searchParams.get('view') as NavigationSection | null
  // A workshop join link (QR code) carries the pool and code; its form lives in Settings.
  const fallback: NavigationSection = url.searchParams.has('cestaCode') ? 'settings' : 'library'
  const section = requestedSection && SECTIONS.has(requestedSection) ? requestedSection : fallback
  const requestedItem = url.searchParams.get('item')
  return {
    section,
    ...(requestedItem && isStableId(requestedItem) ? { itemId: requestedItem } : {}),
  }
}

export function appNavigationUrl(current: URL, navigation: AppNavigation): URL {
  const url = new URL(current)
  url.searchParams.set('view', navigation.section)
  if (navigation.itemId) url.searchParams.set('item', navigation.itemId)
  else url.searchParams.delete('item')
  if (navigation.section !== 'settings') {
    url.searchParams.delete('cestaCode')
    url.searchParams.delete('cestaPool')
  }
  return url
}
