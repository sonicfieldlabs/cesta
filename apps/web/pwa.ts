import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { transformWithOxc, type Plugin } from 'vite'

/** What the precache selection reads from a Rollup/Rolldown output bundle. */
export interface PrecacheBundleEntry {
  type: 'chunk' | 'asset'
  fileName: string
  moduleIds?: readonly string[]
}

/**
 * Runtimes that are large and only used by one tool: they are cached the first time the tool
 * loads them, not on install. The map is of little use offline without its tiles.
 */
const ON_DEMAND_MODULES = [
  /node_modules[\\/]@tensorflow[\\/]/u,
  /node_modules[\\/]maplibre-gl[\\/]/u,
]
const ON_DEMAND_FILES = [/^assets\/maplibre-gl-worker-/u, /^assets\/MapCanvas-/u]
const SHELL_FILES = /\.(?:js|css|png|svg|webmanifest)$/u

/** The files a fresh install stores for offline use, as absolute URL paths. */
export function precacheEntries(bundle: Iterable<PrecacheBundleEntry>): string[] {
  const entries = ['/index.html']
  for (const entry of bundle) {
    if (!SHELL_FILES.test(entry.fileName)) continue
    if (ON_DEMAND_FILES.some((pattern) => pattern.test(entry.fileName))) continue
    if (
      entry.type === 'chunk' &&
      entry.moduleIds?.some((id) => ON_DEMAND_MODULES.some((pattern) => pattern.test(id)))
    )
      continue
    entries.push(`/${entry.fileName}`)
  }
  return entries.sort()
}

/** A cache name that changes whenever the precached paths or their contents change. */
export function shellCacheName(
  entries: readonly string[],
  contents: readonly (string | Uint8Array)[] = [],
): string {
  const hash = createHash('sha256')
  for (const content of contents) hash.update(createHash('sha256').update(content).digest())
  return `cesta-shell-${hash.update(entries.join('\n')).digest('hex').slice(0, 16)}`
}

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

/**
 * Builds the web manifest and the service worker for an installable, offline-capable archive.
 * Build only; the development server runs without a service worker.
 */
export function cestaPwa(): Plugin {
  const icons: { ref: string; sizes: string; type: string }[] = []
  return {
    name: 'cesta-pwa',
    apply: 'build',
    enforce: 'post',
    buildStart() {
      icons.length = 0
      const add = (path: string, name: string, sizes: string, type: string) =>
        icons.push({
          ref: this.emitFile({ type: 'asset', name, source: readFileSync(here(path)) }),
          sizes,
          type,
        })
      add('./pwa/icon-192.png', 'icon-192.png', '192x192', 'image/png')
      add('../desktop/src-tauri/icons/icon.png', 'icon-512.png', '512x512', 'image/png')
      add('../desktop/src-tauri/icons/icon.svg', 'icon.svg', 'any', 'image/svg+xml')
      add('./pwa/apple-touch-icon.png', 'apple-touch-icon.png', '180x180', 'image/png')
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, context) {
        const touchIcon = Object.values(context.bundle ?? {}).find(
          (entry) => entry.type === 'asset' && entry.names.includes('apple-touch-icon.png'),
        )
        return [
          { tag: 'link', attrs: { rel: 'manifest', href: '/manifest.webmanifest' } },
          ...(touchIcon
            ? [{ tag: 'link', attrs: { rel: 'apple-touch-icon', href: `/${touchIcon.fileName}` } }]
            : []),
        ].map((tag) => ({ ...tag, injectTo: 'head' as const }))
      },
    },
    async generateBundle(_options, bundle) {
      const manifest = {
        name: 'Cesta',
        short_name: 'Cesta',
        description:
          'Cesta is a digital listening workstation for composing sound, text, listening records, and coded silence.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#f5f2eb',
        theme_color: '#f5f2eb',
        icons: icons
          .filter((icon) => icon.sizes !== '180x180')
          .map((icon) => ({
            src: `/${this.getFileName(icon.ref)}`,
            sizes: icon.sizes,
            type: icon.type,
          })),
      }
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.webmanifest',
        source: `${JSON.stringify(manifest, null, 2)}\n`,
      })

      const entries = precacheEntries(
        Object.values(bundle).map((entry) => ({
          type: entry.type,
          fileName: entry.fileName,
          ...(entry.type === 'chunk' ? { moduleIds: entry.moduleIds } : {}),
        })),
      )
      if (!entries.includes('/manifest.webmanifest')) entries.push('/manifest.webmanifest')
      const contents = entries.map((path) => {
        if (path === '/manifest.webmanifest') return JSON.stringify(manifest)
        const entry = bundle[path.slice(1)]
        if (!entry) throw new Error('Missing shell resource ' + path)
        return entry.type === 'chunk' ? entry.code : entry.source
      })
      const source = readFileSync(here('./sw/service-worker.ts'), 'utf8')
      const { code } = await transformWithOxc(source, 'service-worker.ts', { lang: 'ts' })
      const script = [
        `const CESTA_SHELL_CACHE = ${JSON.stringify(shellCacheName(entries, contents))};`,
        `const CESTA_PRECACHE = ${JSON.stringify(entries)};`,
        code,
      ].join('\n')
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: script })
    },
  }
}
