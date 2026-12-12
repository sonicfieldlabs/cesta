import { describe, expect, it } from 'vitest'
import { precacheEntries, shellCacheName } from '../pwa.js'

describe('offline shell precache', () => {
  const bundle = [
    { type: 'chunk' as const, fileName: 'assets/index-a1.js', moduleIds: ['/src/main.tsx'] },
    { type: 'chunk' as const, fileName: 'assets/StudyView-b2.js', moduleIds: ['/ui/StudyView.js'] },
    {
      type: 'chunk' as const,
      fileName: 'assets/dist-c3.js',
      moduleIds: ['/node_modules/@tensorflow/tfjs-core/dist/index.js'],
    },
    {
      type: 'chunk' as const,
      fileName: 'assets/MapCanvas-d4.js',
      moduleIds: ['/node_modules/maplibre-gl/dist/maplibre-gl.js'],
    },
    { type: 'asset' as const, fileName: 'assets/MapCanvas-d4.css' },
    { type: 'asset' as const, fileName: 'assets/maplibre-gl-worker-e5.js' },
    { type: 'asset' as const, fileName: 'assets/index-f6.css' },
    { type: 'asset' as const, fileName: 'assets/icon-g7.png' },
    { type: 'asset' as const, fileName: 'demo/water.ogg' },
    { type: 'asset' as const, fileName: 'index.html' },
  ]

  it('stores the shell and the views, and leaves the map and BirdNET runtimes for first use', () => {
    expect(precacheEntries(bundle)).toEqual([
      '/assets/StudyView-b2.js',
      '/assets/icon-g7.png',
      '/assets/index-a1.js',
      '/assets/index-f6.css',
      '/index.html',
    ])
  })

  it('names the cache after the precached files', () => {
    const entries = precacheEntries(bundle)
    expect(shellCacheName(entries, ['old'])).not.toBe(shellCacheName(entries, ['new']))
    expect(shellCacheName(entries)).toMatch(/^cesta-shell-[0-9a-f]{16}$/u)
    expect(shellCacheName(entries)).toBe(shellCacheName([...entries]))
    expect(shellCacheName(entries)).not.toBe(shellCacheName([...entries, '/assets/new-h8.js']))
  })
})
