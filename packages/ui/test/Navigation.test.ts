import { describe, expect, it } from 'vitest'
import { createStableId } from '@cesta/domain'
import { appNavigationUrl, readAppNavigation } from '../src/navigation.js'

describe('local workstation navigation', () => {
  it('round-trips a section and Item while preserving unrelated URL state', () => {
    const itemId = createStableId(1_723_300_000_200)
    const starting = new URL('https://example.test/workstation?source=local#cesta-main-content')
    const next = appNavigationUrl(starting, { section: 'notes', itemId })
    expect(next.searchParams.get('source')).toBe('local')
    expect(next.hash).toBe('#cesta-main-content')
    expect(readAppNavigation(next)).toEqual({ section: 'notes', itemId })
    expect(readAppNavigation(appNavigationUrl(next, { section: 'map' }))).toEqual({
      section: 'map',
    })
  })

  it('falls back safely for removed sections or malformed Item IDs', () => {
    expect(
      readAppNavigation(new URL('https://example.test/?view=removed&item=not-an-item')),
    ).toEqual({ section: 'library' })
  })

  it('opens Settings for a workshop join link unless a view is named', () => {
    const join = new URL(
      'https://pool.example.test:8443/?cestaPool=https%3A%2F%2Fpool.example.test%3A8443&cestaCode=CESTA-7K4M9P',
    )
    expect(readAppNavigation(join)).toEqual({ section: 'settings' })
    const next = appNavigationUrl(join, { section: 'settings' })
    expect(next.searchParams.get('cestaCode')).toBe('CESTA-7K4M9P')
    const navigatedAway = appNavigationUrl(join, { section: 'map' })
    expect(navigatedAway.searchParams.get('cestaCode')).toBeNull()
    expect(navigatedAway.searchParams.get('cestaPool')).toBeNull()
    expect(readAppNavigation(navigatedAway)).toEqual({
      section: 'map',
    })
  })
})
