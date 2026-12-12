/// <reference lib="webworker" />
// The offline shell for the web archive. The build replaces the two constants below: the cache
// name carries a hash of the precached files, so each deploy installs a fresh cache.
declare const CESTA_SHELL_CACHE: string
declare const CESTA_PRECACHE: readonly string[]

const worker = self as unknown as ServiceWorkerGlobalScope
const SHELL_PREFIX = 'cesta-shell-'
const SHELL_DOCUMENT = '/index.html'

worker.addEventListener('install', (event) => {
  // No skipWaiting: an open tab keeps the files it started with until every tab has closed.
  event.waitUntil(caches.open(CESTA_SHELL_CACHE).then((cache) => cache.addAll(CESTA_PRECACHE)))
})

worker.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(SHELL_PREFIX) && key !== CESTA_SHELL_CACHE)
            .map((key) => caches.delete(key)),
        ),
      ),
  )
})

worker.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  // Only the application itself: never the API, media, map tiles or other origins.
  if (url.origin !== worker.location.origin) return

  if (request.mode === 'navigate') {
    // The network first, so a deploy is seen at once; the cached shell when offline.
    event.respondWith(
      fetch(request).catch(async () => {
        const shell = await caches.match(SHELL_DOCUMENT, { cacheName: CESTA_SHELL_CACHE })
        return shell ?? Response.error()
      }),
    )
    return
  }

  if (url.pathname.startsWith('/assets/')) {
    // File names carry a content hash, so a cached copy is always current. Files not precached
    // (the map and BirdNET runtimes) are kept the first time they load.
    event.respondWith(
      caches.open(CESTA_SHELL_CACHE).then(async (cache) => {
        // Module preloads can send Origin where install requests did not.
        // These fingerprinted same-origin static files have one representation.
        const cached = await cache.match(request, {
          ignoreVary: CESTA_PRECACHE.includes(url.pathname),
        })
        if (cached) return cached
        const response = await fetch(request)
        if (response.ok) await cache.put(request, response.clone())
        return response
      }),
    )
  }
})
