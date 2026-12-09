import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BIRDNET_MANIFEST } from '../src/features/bioacoustics/birdnetManifest.js'
import { DEFAULT_NOMINATIM_ENDPOINT } from '../src/features/map/placeSearch.js'

// The app's main CSP (the last `handle {` block) must allow every host the browser calls.
function appConnectSources(caddyfile: string): string[] {
  const text = readFileSync(resolve(__dirname, '../../../deploy', caddyfile), 'utf8')
  const block = text.slice(text.lastIndexOf('\n  handle {'))
  const csp = /Content-Security-Policy "([^"]+)"/u.exec(block)?.[1] ?? ''
  const connect = csp.split(';').find((directive) => directive.trim().startsWith('connect-src'))
  return connect?.trim().split(/\s+/u).slice(1) ?? []
}

describe('deployed Content-Security-Policy', () => {
  it.each(['Caddyfile', 'Caddyfile.lan'])('%s allows the geocoder and model hosts', (file) => {
    const sources = appConnectSources(file)
    expect(sources).toContain(new URL(DEFAULT_NOMINATIM_ENDPOINT).origin)
    expect(sources).toContain(new URL(BIRDNET_MANIFEST.officialSource).origin)
    expect(sources).toContain('https://tiles.openfreemap.org')
  })
})

describe('desktop Content-Security-Policy', () => {
  const config = JSON.parse(
    readFileSync(resolve(__dirname, '../../../apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
  ) as { app: { security: { csp: string } } }
  const directives = new Map(
    config.app.security.csp.split(';').map((directive) => {
      const [name = '', ...sources] = directive.trim().split(/\s+/u)
      return [name, sources] as const
    }),
  )

  it('allows the geocoder, the model host and HTTPS pool servers', () => {
    const connect = directives.get('connect-src') ?? []
    expect(connect).toContain(new URL(DEFAULT_NOMINATIM_ENDPOINT).origin)
    expect(connect).toContain(new URL(BIRDNET_MANIFEST.officialSource).origin)
    // Pool servers are typed in at runtime, so any HTTPS origin is allowed; plain HTTP is not.
    expect(connect).toContain('https:')
    expect(connect).not.toContain('http:')
  })

  it('keeps scripts and objects to the app itself', () => {
    expect(directives.get('default-src')).not.toContain('https:')
    expect(directives.has('script-src')).toBe(false)
    expect(directives.get('object-src')).toEqual(["'none'"])
  })
})
