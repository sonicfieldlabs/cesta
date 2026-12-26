// Opt-in, local-only Chromium measurements against a production build.
// Run from the workspace root after building web. Every profile is disposable.
/* global window, document, indexedDB, requestAnimationFrame, HTMLInputElement, Event, IDBObjectStore, performance */
import console from 'node:console'
import { Buffer } from 'node:buffer'
import { chromium } from 'playwright'
import { preview } from 'vite'
import { env } from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import assert from 'node:assert/strict'
import { seedIds } from '@cesta/testing'

const root = fileURLToPath(new URL('../', import.meta.url))
const server = await preview({
  root,
  build: { outDir: env.CESTA_BENCH_DIST || 'dist' },
  preview: { host: 'localhost', port: 0, open: false },
})
const origin = 'http://localhost:' + server.httpServer.address().port
const browser = await chromium.launch({ channel: env.CESTA_BROWSER_CHANNEL || undefined })
const repeats = Number(env.CESTA_REPEATS ?? 30)
function report(scenario, count, values) {
  const sorted = values.slice().sort((a, b) => a - b)
  console.log(
    JSON.stringify({
      scenario,
      count,
      n: values.length,
      p50: sorted[Math.ceil(0.5 * values.length) - 1],
      p95: sorted[Math.ceil(0.95 * values.length) - 1],
      values,
    }),
  )
}
async function seed(page, count) {
  await page.goto(origin + '/?view=library')
  await page.locator('.library-panel').waitFor()
  await page.evaluate(async (count) => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open('cesta.web.archive.v1')
      req.onsuccess = () => resolve(req.result)
    })
    const tx = db.transaction('items', 'readwrite')
    const items = tx.objectStore('items')
    const read = items.getAll()
    read.onsuccess = () => {
      const examples = read.result
      for (let i = examples.length; i < count; i++) {
        const source = examples[i % examples.length]
        const id = 'urn:uuid:019c0000-0000-7000-8001-' + String(i).padStart(12, '0')
        const row = JSON.parse(JSON.stringify(source).replaceAll(source.id, id))
        row.title = 'Archive ' + i + ' group' + (i % 10)
        row.createdAt = new Date(1700000000000 + i * 60000).toISOString()
        items.put(row)
      }
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
    })
    db.close()
  }, count)
}
async function profile(count) {
  const context = await browser.newContext({ serviceWorkers: 'block', locale: 'en-US' })
  const page = await context.newPage()
  page.setDefaultTimeout(90000)
  await page.addInitScript(() => {
    const original = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args) {
      const start = performance.now()
      const req = original.apply(this, args)
      if (this.name === 'items')
        req.addEventListener('success', () => {
          window.listReads = (window.listReads ?? 0) + 1
          window.listMs = performance.now() - start
          window.rowsRead = req.result.length
        })
      return req
    }
  })
  await seed(page, count)
  const times = [],
    reads = []
  for (let i = 0; i < Number(env.CESTA_STARTS ?? repeats); i++) {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('.item-table tbody tr').first().waitFor()
    const result = await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              resolve([performance.now(), window.listMs, window.rowsRead]),
            ),
          ),
        ),
    )
    assert.equal(result[2], count)
    reads.push(result[1])
    times.push(result[0])
  }
  report('indexedDB-getAll-ms', count, reads)
  report('library-reload-ms', count, times)
  const cdp = await context.newCDPSession(page)
  await cdp.send('HeapProfiler.collectGarbage')
  console.log(
    JSON.stringify({ count, heapMiB: (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576 }),
  )
  const search = await page.evaluate(async (n) => {
    const frames = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const input = document.querySelector('.library-panel .search-field input')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    const times = []
    for (let i = 0; i < n; i++) {
      const value = i % 3 === 0 ? 'group' + (i % 10) : i % 3 === 1 ? 'Archive' : ''
      const start = performance.now()
      setter.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await frames()
      if (!document.querySelector('.item-table tbody tr').innerText.includes(value))
        throw new Error('search did not paint ' + value)
      times.push(performance.now() - start)
    }
    return times
  }, repeats)
  report('first-search-paint-ms', count, search.slice(0, 1))
  report('search-paint-ms', count, search)
  await page.goto(origin + '/?view=library&item=' + seedIds.itemWater, {
    waitUntil: 'domcontentloaded',
  })
  const title = page.locator('.editor-title-input')
  await title.waitFor()
  const listReads = await page.evaluate(() => window.listReads)
  const saves = []
  for (let i = 0; i < repeats; i++) {
    await title.fill('Benchmark edit ' + i)
    saves.push(
      await page.evaluate(async () => {
        const button = document.querySelector('.item-save')
        const revision = () =>
          Number(document.querySelector('.editor-status-line').dataset.revision)
        const previous = revision()
        if (button.disabled) throw new Error('changed title did not enable saving')
        const start = performance.now()
        button.click()
        await new Promise((resolve) =>
          requestAnimationFrame(function check() {
            if (performance.now() - start > 5000 || revision() > previous)
              requestAnimationFrame(resolve)
            else requestAnimationFrame(check)
          }),
        )
        if (
          revision() !== previous + 1 ||
          !button.disabled ||
          !document.querySelector('.editor-status-line strong[role=status]')
        )
          throw new Error('save failed')
        return performance.now() - start
      }),
    )
  }
  report('save-paint-ms', count, saves)
  assert.equal(await page.evaluate(() => window.rowsRead), count)
  assert.equal(
    await page.evaluate(() => window.listReads),
    listReads,
    'saving caused a full archive read',
  )
  const stored = await page.evaluate(async (id) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('cesta.web.archive.v1')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('items').objectStore('items').get(id)
        request.onsuccess = () => resolve(request.result?.title)
        request.onerror = () => reject(request.error)
      })
    } finally {
      db.close()
    }
  }, seedIds.itemWater)
  assert.equal(stored, 'Benchmark edit ' + (repeats - 1))
  await context.close()
}
async function starts() {
  const scenarios = { cold: [], warm: [], offline: [] }
  for (let sample = 0; sample < repeats; sample++) {
    const context = await browser.newContext({ locale: 'en-US' })
    try {
      const page = await context.newPage()
      for (const [name, values] of Object.entries(scenarios)) {
        if (name === 'offline') await context.setOffline(true)
        await page.goto(origin + '/?view=library', { waitUntil: 'commit' })
        await page.waitForFunction(() => document.querySelector('.item-table tbody tr'))
        values.push(
          await page.evaluate(
            () =>
              new Promise((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve(performance.now())),
                ),
              ),
          ),
        )
        if (name === 'cold') {
          await page.waitForFunction(
            async () =>
              (await window.navigator.serviceWorker.getRegistration())?.active?.state ===
              'activated',
          )
          if (sample === 0)
            console.log(
              JSON.stringify(
                await page.evaluate(async () => {
                  const cache = await window.caches.open(
                    (await window.caches.keys()).find((key) => key.startsWith('cesta-shell')),
                  )
                  const keys = await cache.keys()
                  let bytes = 0
                  for (const key of keys)
                    bytes += (await (await cache.match(key)).arrayBuffer()).byteLength
                  if (bytes > 2100000) throw new Error('Offline shell exceeds the 2.1 MB budget')
                  return { precacheFiles: keys.length, precacheBytes: bytes }
                }),
              ),
            )
        }
      }
    } finally {
      await context.close()
    }
  }
  for (const [name, values] of Object.entries(scenarios))
    report(name + '-seed-library-ms', 0, values)
}
async function routes() {
  for (const view of [
    'library',
    'study',
    'composer',
    'library&item=' + seedIds.itemWater,
    'map',
    'public',
  ]) {
    const context = await browser.newContext({ serviceWorkers: 'block' })
    try {
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
      )
      const page = await context.newPage()
      await page.coverage.startJSCoverage()
      await page.goto(origin + (view === 'public' ? '/public/projects/invalid' : '/?view=' + view))
      await page.locator('main > :not(.section-loading)').first().waitFor()
      await page.waitForLoadState('networkidle')
      const modules = await page.coverage.stopJSCoverage()
      const payload = await page.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .filter((r) => r.name.endsWith('.js'))
          .map((r) => ({
            path: r.name.split('/').pop(),
            wire: r.transferSize,
            decoded: r.decodedBodySize,
          })),
      )
      const measured = {
        view: view.split('&')[0] + (view.includes('&') ? '-editor' : ''),
        transfer: payload.reduce((n, r) => n + r.wire, 0),
        decoded: payload.reduce((n, r) => n + r.decoded, 0),
        parsed: modules.reduce((n, m) => n + Buffer.byteLength(m.source ?? ''), 0),
        modules: payload.map((r) => r.path),
      }
      console.log(JSON.stringify(measured))
      // Allow modest growth over the measured production build. Count decoded bytes
      // so the limit is independent of compression and HTTP header variance.
      const budget = {
        library: 850000,
        study: 950000,
        composer: 900000,
        'library-editor': 950000,
        map: 2600000,
        public: 630000,
      }
      assert.ok(measured.decoded <= budget[measured.view], measured.view + ' exceeds its JS budget')
      if (view === 'library' || view === 'public')
        assert.ok(
          !payload.some((asset) => asset.decoded > 500000 || asset.path.startsWith('validators-')),
        )
      if (view === 'public')
        assert.ok(!measured.modules.some((path) => path.startsWith('archiveApp-')))
    } finally {
      await context.close()
    }
  }
}
try {
  if (env.CESTA_ROUTES) await routes()
  if (env.CESTA_STARTUP) await starts()
  for (const count of (env.CESTA_COUNTS ?? '1000,10000,50000').split(',').map(Number))
    if (count) await profile(count)
} finally {
  await browser.close()
  await server.close()
}
