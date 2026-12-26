// Exercise the built workstation. Each case owns a new browser profile, including
// its IndexedDB and storage permissions. Only the test server can receive requests.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { messages } from '@cesta/i18n'
import {
  decodeUtf8,
  readProjectBundle,
  serializeItemSidecar,
  readZip,
  sha256,
} from '../../../packages/export/dist/index.js'
import { Buffer } from 'node:buffer'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { env } from 'node:process'
import { chromium } from 'playwright'
import { build, preview } from 'vite'
import { seedIds } from '@cesta/testing'

const webRoot = fileURLToPath(new URL('../', import.meta.url))
const fixture = fileURLToPath(
  new URL('../../../fixtures/public/demo/ANTIOQUIA_001_BWF.wav', import.meta.url),
)
let server, browser, origin

before(async () => {
  server = await preview({ root: webRoot, preview: { host: 'localhost', port: 0, open: false } })
  origin = 'http://localhost:' + server.httpServer.address().port
  browser = await chromium.launch({ channel: env.CESTA_BROWSER_CHANNEL || undefined })
})
after(async () => {
  await browser?.close()
  await server?.close()
})

async function workstation(t, view = 'library', width = 1280) {
  const context = await browser.newContext({
    baseURL: origin,
    viewport: { width, height: width === 390 ? 844 : 800 },
    locale: 'en-US',
    serviceWorkers: 'block',
  })
  t.after(() => context.close())
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  await page.goto('/?view=' + view)
  return page
}

async function readItems(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const open = globalThis.indexedDB.open('cesta.web.archive.v1')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    try {
      return await new Promise((resolve, reject) => {
        const read = db.transaction('items').objectStore('items').getAll()
        read.onsuccess = () => resolve(read.result)
        read.onerror = () => reject(read.error)
      })
    } finally {
      db.close()
    }
  })
}

async function newItem(page, mode, title) {
  await page
    .getByRole('button', { name: /New item/i })
    .first()
    .click()
  const form = page.getByRole('dialog')
  await form.getByRole('button', { name: mode, exact: true }).click()
  await form.getByRole('textbox', { name: 'Title', exact: true }).fill(title)
  if (mode !== 'Listening note') await form.locator('input[type=file]').setInputFiles(fixture)
  if (mode !== 'Recording')
    await form.getByRole('textbox', { name: 'Listening note' }).fill('Synthetic private body')
  await form.getByRole('checkbox').check()
  return form
}

for (const [mode, activity] of [
  ['Listening note', 'default'],
  ['Listening note', 'none'],
  ['Listening note', 'switch project'],
  ['Recording', 'selected'],
  ['Both', 'selected'],
]) {
  test('Private survives save and reload | ' + mode + ' / ' + activity, async (t) => {
    const page = await workstation(t)
    const title = 'Synthetic private entry'
    const form = await newItem(page, mode, title)
    const select = (name) => form.getByRole('combobox', { name, exact: true })
    if (activity === 'switch project') {
      await select('Project').selectOption({ label: 'Personal mountain recordings' })
      await select('Project').selectOption({ label: 'Rivers and communities' })
    }
    if (activity === 'none') await select('Activity').selectOption('')
    if (activity === 'selected') await select('Activity').selectOption({ label: 'Market walk 01' })
    await select('Visibility').selectOption('private')
    await form.getByRole('button', { name: 'Create item', exact: true }).click()
    await form.waitFor({ state: 'hidden' })
    await page.reload()
    await page.getByRole('textbox', { name: 'Title', exact: true }).waitFor()
    const matches = (await readItems(page)).filter((row) => row.title === title)
    assert.equal(matches.length, 1)
    const [saved] = matches
    assert.equal(saved.audioAssets.length, mode === 'Listening note' ? 0 : 1)
    assert.equal(saved.listeningRecords.length, mode === 'Recording' ? 0 : 1)
    if (mode !== 'Recording') {
      assert.equal(saved.listeningRecords[0].body, 'Synthetic private body')
      assert.equal(saved.listeningRecords[0].visibility, 'private')
    }
    assert.deepEqual(
      {
        audience: saved.visibility,
        privateTextInSummary: saved.summary.includes('Synthetic private body'),
      },
      { audience: 'private', privateTextInSummary: false },
    )
  })
}

test('Quota refusal leaves no empty recording after reload', async (t) => {
  const page = await workstation(t)
  const title = 'Synthetic quota case'
  const form = await newItem(page, 'Recording', title)
  await page.evaluate(() => {
    const put = globalThis.IDBObjectStore.prototype.put
    globalThis.IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'blobs')
        throw new globalThis.DOMException('Synthetic quota refusal', 'QuotaExceededError')
      return put.apply(this, args)
    }
  })
  await form.getByRole('button', { name: 'Create item', exact: true }).click()
  await form
    .getByRole('alert')
    .filter({ hasText: /storage|space|quota/i })
    .waitFor()
  await page.reload()
  await page
    .getByRole('button', { name: /New item/i })
    .first()
    .waitFor()
  assert.equal(
    (await readItems(page)).filter((row) => row.title === title).length,
    0,
    'Failed creation committed a phantom Item',
  )
})

const water = 'library&item=' + seedIds.itemWater
test('Canceling Show on map keeps a dirty Item title', async (t) => {
  const page = await workstation(t, water)
  await page.getByRole('button', { name: 'Play in bar' }).click()
  const title = page.getByRole('textbox', { name: 'Title', exact: true })
  await title.fill('Unsaved synthetic title')
  await title.blur()
  const prompts = []
  page.on('dialog', async (dialog) => {
    prompts.push(dialog.type())
    await dialog.dismiss()
  })
  await page.getByRole('button', { name: 'Show on map' }).click()
  // Follow an unguarded navigation back to the Item to check actual data loss.
  if (prompts.length === 0) {
    await page.waitForURL((url) => url.searchParams.get('view') === 'map')
    await page.getByRole('heading', { name: 'Map', exact: true, level: 1 }).waitFor()
    await page.goBack()
    await page.waitForURL((url) => url.searchParams.get('item') === seedIds.itemWater)
  }
  assert.equal(
    await title.inputValue(),
    'Unsaved synthetic title',
    'Player navigation lost the pending title',
  )
  assert.deepEqual(prompts, ['confirm'], 'Navigation bypassed the dirty-work confirmation')
  assert.equal(new URL(page.url()).searchParams.get('item'), seedIds.itemWater)
})

test('A second tab cannot recover or discard a live take', async (t) => {
  const page = await workstation(t, 'recorder')
  await page.evaluate(() => {
    globalThis.navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new globalThis.AudioContext()
      const oscillator = ctx.createOscillator()
      const stream = ctx.createMediaStreamDestination()
      oscillator.frequency.value = 440
      oscillator.connect(stream)
      oscillator.start()
      await ctx.resume()
      return stream.stream
    }
  })
  await page.getByRole('button', { name: /Record from microphone/ }).click()
  await page.getByRole('button', { name: 'Pause', exact: true }).waitFor()
  // Wait for real PCM chunks. A separate stopped take is the positive control
  // that proves the second tab actually finished its recovery scan.
  let prepared = false
  for (let attempt = 0; attempt < 60 && !prepared; attempt++) {
    await delay(100)
    prepared = await page.evaluate(async () => {
      const name = 'cesta.recorder.takes.v1'
      if (!(await globalThis.indexedDB.databases()).some((db) => db.name === name)) return false
      const db = await new Promise((resolve, reject) => {
        const open = globalThis.indexedDB.open(name)
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      try {
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(['takes', 'chunks'], 'readwrite')
          const takes = tx.objectStore('takes')
          const read = takes.getAll()
          let ready = false
          read.onsuccess = () => {
            const live = read.result.find(
              (take) => take.status === 'recording' && take.totalFrames > 0,
            )
            if (!live) return
            const id = globalThis.crypto.randomUUID()
            takes.add({
              ...live,
              // A legacy, closed control never had an owner.
              writer: undefined,
              expires: undefined,
              webLock: undefined,
              id,
              status: 'stopped',
              micLabel: 'Stopped control',
              chunkCount: 1,
              totalFrames: 1,
            })
            tx.objectStore('chunks').add({
              takeId: id,
              index: 0,
              frames: 1,
              data: new Int16Array(live.channels).buffer,
            })
            ready = true
          }
          tx.oncomplete = () => resolve(ready)
          tx.onabort = () => reject(tx.error)
        })
      } finally {
        db.close()
      }
    })
  }
  assert.ok(prepared, 'Live PCM take never reached IndexedDB')
  const other = await page.context().newPage()
  await other.goto('/?view=recorder')
  const recovery = other.locator('.recorder-recovery')
  await recovery.getByText(/Stopped control/).waitFor({ timeout: 6000 })
  const actions = await recovery.getByRole('button', { disabled: false }).allTextContents()
  assert.deepEqual(
    actions.map((s) => s.trim()).sort(),
    ['Discard', 'Recover'],
    'Only the stopped take may have recovery actions',
  )
  // A paused session still owns the take. Closing its page releases the Web Lock.
  const marker = page.locator('.recorder-marker-bar input')
  await marker.fill('Private field marker')
  await marker.press('Enter')
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await other.reload()
  await other.getByText(/Another session is using a take/).waitFor()
  await page.close()
  await other.reload()
  await recovery.getByRole('button', { name: 'Recover', exact: true }).nth(1).waitFor()
  await recovery
    .locator('li')
    .filter({ hasNotText: 'Stopped control' })
    .getByRole('button', { name: 'Recover' })
    .click()
  const reviewAudio = other.locator('.recorder-review__audio')
  await reviewAudio.waitFor()
  assert.equal(
    await other.locator('.recorder-review__markers input').first().inputValue(),
    'Private field marker',
  )
  const integrity = await reviewAudio.evaluate(async (audio) => {
    const db = await new Promise((resolve, reject) => {
      const open = globalThis.indexedDB.open('cesta.recorder.takes.v1')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    const chunks = await new Promise((resolve, reject) => {
      const read = db.transaction('chunks').objectStore('chunks').getAll()
      read.onsuccess = () => resolve(read.result.filter((c) => c.frames > 1))
      read.onerror = () => reject(read.error)
    })
    db.close()
    const pcm = await new globalThis.Blob(chunks.map((c) => c.data)).arrayBuffer()
    const wav = await (await globalThis.fetch(audio.src)).arrayBuffer()
    const hash = async (bytes) =>
      Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)))
    return {
      journal: await hash(pcm),
      recovered: await hash(wav.slice(44)),
      size: pcm.byteLength,
      declared: new DataView(wav).getUint32(40, true),
    }
  })
  assert.ok(integrity.size > 0)
  assert.equal(integrity.declared, integrity.size)
  assert.deepEqual(integrity.recovered, integrity.journal)

  const third = await other.context().newPage()
  await third.goto('/?view=recorder')
  await third.getByText(/Another session is using a take/).waitFor()
  assert.equal(await third.locator('.recorder-recovery li').count(), 1)
})

test('Item header actions have independent hit targets at 390 px', async (t) => {
  const page = await workstation(t, water, 390)
  const unreachable = []
  for (const name of ['Play in bar', 'Copy credit', 'Export · Private']) {
    const button = page.getByRole('button', { name, exact: true }).first()
    await button.waitFor({ state: 'attached' })
    const hit = await button.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      const top = globalThis.document.elementFromPoint(x + width / 2, y + height / 2)
      return width > 0 && height > 0 && !element.disabled && element.contains(top)
    })
    if (!hit) unreachable.push(name)
  }
  assert.deepEqual(unreachable, [], 'Clipped, overlapping or zero-height buttons')
})

async function readMedia(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open('cesta.media.blobs.v1')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const rows = await new Promise((resolve, reject) => {
        const request = db.transaction('blobs').objectStore('blobs').getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      return await Promise.all(
        rows.map(async (row) => [
          row.itemId,
          row.assetId,
          row.blob.size,
          Array.from(
            new Uint8Array(
              await globalThis.crypto.subtle.digest('SHA-256', await row.blob.arrayBuffer()),
            ),
          ),
        ]),
      )
    } finally {
      db.close()
    }
  })
}

async function attachNote(page, expectedFiles = 1) {
  await page.getByRole('button', { name: 'New note', exact: true }).click()
  await page.getByRole('textbox', { name: 'Note content' }).fill('Synthetic recovery record')
  await page.locator('.notes-page input[type=file][multiple]').setInputFiles({
    name: 'archive.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('test file'),
  })
  await page.getByText('archive.txt', { exact: true }).first().waitFor()
  await page.waitForFunction(
    () =>
      !Object.keys(globalThis.localStorage).some((key) =>
        key.startsWith('cesta.ui.local-archive.pending.'),
      ),
  )
  assert.equal((await readMedia(page)).length, expectedFiles)
}

test('Deleting a Note releases its attachment only after commit', async (t) => {
  const page = await workstation(t, 'notes')
  await attachNote(page)
  await page.getByRole('button', { name: 'Delete note', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm deletion', exact: true }).click()
  await page.waitForFunction(
    () =>
      !Object.keys(globalThis.localStorage).some((key) =>
        key.startsWith('cesta.ui.local-archive.pending.'),
      ),
  )
  await page.reload()
  await page.getByRole('button', { name: 'New note', exact: true }).waitFor()
  assert.deepEqual(await readMedia(page), [])
})

test('A fresh browser profile restores the Item, Note and identical files', async (t) => {
  const source = await workstation(t, 'notes')
  await attachNote(source)
  await source.goto('/?view=library')
  const form = await newItem(source, 'Both', 'Synthetic backup recording')
  await form.getByRole('button', { name: 'Create item', exact: true }).click()
  await form.waitFor({ state: 'hidden' })
  const expected = await readMedia(source)
  assert.equal(expected.length, 2)
  await source.goto('/?view=settings')
  const download = source.waitForEvent('download')
  await source.getByRole('button', { name: 'Download verified backup' }).click()
  const file = await Promise.race([
    download,
    source
      .locator('.archive-recovery [role=alert]')
      .textContent()
      .then((msg) => {
        throw new Error(msg)
      }),
  ])
  const target = await workstation(t, 'settings')
  target.on('dialog', (dialog) => dialog.accept())
  await target.getByLabel('Restore browser backup').setInputFiles(await file.path())
  const status = target
    .locator('.archive-recovery')
    .getByText(/Verified the saved records/)
    .or(target.locator('.archive-recovery [role=alert]'))
  await status.waitFor()
  assert.match(await status.textContent(), /Verified the saved records/)
  await target.goto('/?view=notes')
  await target.getByRole('button', { name: 'New note', exact: true }).waitFor()
  assert.ok((await readItems(target)).some((item) => item.title === 'Synthetic backup recording'))
  assert.equal(
    await target.getByRole('textbox', { name: 'Note content' }).inputValue(),
    'Synthetic recovery record',
  )
  assert.deepEqual(await readMedia(target), expected)
})

test('A refused media erase is visible and resumes after restart', async (t) => {
  const page = await workstation(t, 'notes')
  await attachNote(page)
  const before = await readMedia(page)
  await page.goto('/?view=settings')
  await page.getByRole('button', { name: 'Reset local workspace' }).click()
  await page.evaluate(() => {
    const original = globalThis.IDBObjectStore.prototype.delete
    globalThis.IDBObjectStore.prototype.delete = function (...args) {
      if (this.name === 'blobs')
        throw new globalThis.DOMException('Synthetic delete refusal', 'UnknownError')
      return original.apply(this, args)
    }
  })
  await page.getByRole('button', { name: 'Confirm', exact: true }).click()
  await page
    .getByText(/Reset incomplete/)
    .first()
    .waitFor()
  assert.equal(await page.getByText('Local workspace reset.').count(), 0)
  assert.deepEqual(await readMedia(page), before)
  await page.reload()
  await page.getByRole('button', { name: 'Resume reset' }).click()
  await page.getByText('Local workspace reset.').waitFor()
  assert.deepEqual(await readMedia(page), [])
  await page.reload()
  await page.getByRole('button', { name: 'Reset local workspace' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Resume reset' }).count(), 0)
})

test('A new tab after a failed save finds, exports and replays the pending revision', async (t) => {
  const source = await workstation(t, 'notes')
  const editor = source.getByRole('textbox', { name: 'Note content' })
  await editor.waitFor()
  await source.evaluate(() => {
    const original = globalThis.IDBObjectStore.prototype.put
    globalThis.IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'state' && args[0]?.key === 'archive')
        throw new globalThis.DOMException('Synthetic save refusal', 'QuotaExceededError')
      return original.apply(this, args)
    }
  })
  await editor.fill('Recovered synthetic text')
  await source.getByRole('button', { name: 'Retry save' }).waitFor()
  const context = source.context()
  await source.close()
  const target = await context.newPage()
  target.setDefaultTimeout(6000)
  await target.goto('/?view=settings')
  await target
    .getByText(/Recovery copies/)
    .first()
    .waitFor()
  const download = target.waitForEvent('download')
  await target.getByRole('button', { name: 'Download my copy' }).click()
  assert.equal((await download).suggestedFilename(), 'private-recovery.json')
  target.on('dialog', (dialog) => dialog.accept())
  await target.getByRole('button', { name: 'Restore this revision' }).click()
  await target.getByRole('button', { name: 'Restore this revision' }).waitFor({ state: 'hidden' })
  await target.goto('/?view=notes')
  assert.equal(
    await target.getByRole('textbox', { name: 'Note content' }).inputValue(),
    'Recovered synthetic text',
  )
})

test('Escape preserves a draft and a manual place survives cold reload', async (t) => {
  const page = await workstation(t)
  const title = 'Synthetic field journal'
  const form = await newItem(page, 'Listening note', title)
  let questions = 0
  page.on('dialog', async (dialog) => {
    questions++
    await dialog.dismiss()
  })
  await page.keyboard.press('Escape')
  assert.equal(questions, 1)
  assert.equal(await form.getByRole('textbox', { name: 'Title', exact: true }).inputValue(), title)
  await form.getByRole('button', { name: 'Search or pick on map' }).click()
  const latitude = form.getByLabel('Latitude', { exact: true })
  await latitude.fill('0')
  const save = form.getByRole('button', { name: 'Create item', exact: true })
  await save.click()
  await form.getByText(/Enter both valid coordinates/).waitFor()
  assert.equal(await latitude.inputValue(), '0')
  await form.getByLabel('Longitude', { exact: true }).fill('-71.534')
  await form.getByLabel('Municipality / city').fill('Synthetic coast')
  await form.getByLabel('Altitude (m)').fill('-12')
  await save.click()
  await form.waitFor({ state: 'hidden' })
  await page.reload()
  await page.getByRole('textbox', { name: 'Title', exact: true }).waitFor()
  const saved = (await readItems(page)).find((i) => i.title === title)
  assert.equal(saved.locations.length, 1)
  const [place] = saved.locations
  assert.deepEqual(place.geometry, { type: 'Point', coordinates: [-71.534, 0] })
  assert.equal(place.source, 'manual')
  assert.equal(place.accuracyM, undefined)
  assert.equal(place.municipality, 'Synthetic coast')
  assert.equal(place.altitudeM, -12)
  assert.equal(place.role, 'listening')
})

test('Chromium sample clock enforces source offset, solo, curved fades and coded silence', async (t) => {
  // Bundle the production scheduler without exposing a test API in the app.
  const result = await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: fileURLToPath(
          new URL('../../../packages/ui/src/features/composer/scoreClock.ts', import.meta.url),
        ),
        name: 'CestaClock',
        formats: ['iife'],
      },
    },
  })
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.addScriptTag({ content: (Array.isArray(result) ? result[0] : result).output[0].code })
  const timing = await page.evaluate(async () => {
    const rate = 48000
    const buffer = new ArrayBuffer(44 + rate * 2)
    const view = new DataView(buffer)
    for (const [at, text] of [
      [0, 'RIFF'],
      [8, 'WAVEfmt '],
      [36, 'data'],
    ]) {
      for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i))
    }
    for (const [at, value] of [
      [4, buffer.byteLength - 8],
      [16, 16],
      [24, rate],
      [28, rate * 2],
      [40, rate * 2],
    ])
      view.setUint32(at, value, true)
    for (const [at, value] of [
      [20, 1],
      [22, 1],
      [32, 2],
      [34, 16],
    ])
      view.setUint16(at, value, true)
    new Int16Array(buffer, 44).fill(16384, 4800)
    const cue = {
      kind: 'sound',
      id: 'cue',
      audioAssetId: 'a',
      sourceStartMs: 100,
      startMs: 50,
      durationMs: 600,
      fadeOut: { durationMs: 200, curve: 'qsin' },
    }
    const track = {
      kind: 'sound',
      cues: [cue],
      automationLanes: [],
      mixer: { gainDb: 0, pan: -1, solo: true, muted: false },
    }
    const score = {
      durationMs: 800,
      tracks: [track, { ...track, mixer: { ...track.mixer, solo: false } }],
      codedSilences: [{ startMs: 200, durationMs: 100 }],
    }
    const mix = await globalThis.CestaClock.mixScore(
      score,
      () => ({
        asset: { durationMs: 1000, channels: 1, fileSizeBytes: buffer.byteLength },
        read: async () => buffer,
      }),
      () => ({ gainDb: 0, muted: false }),
      new globalThis.AbortController().signal,
    )
    const channel = mix.getChannelData(0)
    const edges = []
    for (let i = 1; i < channel.length; i++)
      if ((channel[i - 1] === 0) !== (channel[i] === 0)) edges.push(i)
    return {
      edges,
      length: mix.length,
      level: channel[5000],
      fade: channel[26400],
      right: mix.getChannelData(1)[5000],
    }
  })
  assert.deepEqual(timing.edges, [2400, 9600, 14400, 31200])
  assert.equal(timing.length, 38400)
  assert.ok(Math.abs(timing.level - 0.5) < 0.001)
  assert.ok(Math.abs(timing.fade - 0.5 * Math.SQRT1_2) < 0.001)
  assert.ok(Math.abs(timing.right) < 0.001)
})

test('A cold queue resolves three uploads and hands playback to the Item and back', async (t) => {
  const page = await workstation(t)
  // A long synthetic clip keeps the test independent of the length of the BWF fixture.
  const buffer = Buffer.alloc(44 + 16000 * 12)
  buffer.write('RIFF')
  buffer.write('WAVEfmt ', 8)
  buffer.write('data', 36)
  for (const [at, value] of [
    [4, buffer.length - 8],
    [16, 16],
    [24, 8000],
    [28, 16000],
    [40, buffer.length - 44],
  ])
    buffer.writeUInt32LE(value, at)
  for (const [at, value] of [
    [20, 1],
    [22, 1],
    [32, 2],
    [34, 16],
  ])
    buffer.writeUInt16LE(value, at)
  for (let i = 44; i < buffer.length; i += 2)
    buffer.writeInt16LE(Math.round(2000 * Math.sin(i / 8)), i)
  for (let i = 1; i <= 3; i++) {
    if (i > 1) await page.goto('/?view=library')
    const form = await newItem(page, 'Recording', 'Cold take ' + i)
    await form
      .locator('input[type=file]')
      .setInputFiles({ name: 'take' + i + '.wav', mimeType: 'audio/wav', buffer })
    await form.getByRole('button', { name: 'Create item', exact: true }).click()
    await form.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'Play in bar' }).waitFor()
  }
  await page.reload()
  await page.getByRole('button', { name: 'Play in bar' }).click()
  const bar = page.locator('.mini-player')
  const playing = page.locator('.mini-player[data-playing=true]')
  await playing.waitFor()
  const queue = bar.getByRole('combobox')
  const options = await queue.locator('option').allTextContents()
  assert.equal(options.filter((title) => title.includes('Cold take')).length, 3)
  for (const i of [1, 2, 3]) {
    await queue.selectOption({
      index: options.findIndex((label) => label.endsWith('Cold take ' + i)),
    })
    await playing.getByText('Cold take ' + i, { exact: true }).waitFor()
  }
  const inline = page.locator('.media-surface audio').first()
  await page.locator('.media-surface .play-button').first().click()
  await page.locator('.mini-player[data-playing=false]').waitFor()
  assert.equal(await inline.evaluate((audio) => audio.paused), false)
  await bar.getByRole('button', { name: 'Play', exact: true }).click()
  await playing.waitFor()
  assert.ok(await inline.evaluate((audio) => audio.paused))
})

test('Denial, low storage, retry and disconnection preserve flushed PCM', async (t) => {
  const page = await workstation(t, 'recorder')
  await page.evaluate(() => {
    let calls = 0
    globalThis.navigator.mediaDevices.getUserMedia = async () => {
      if (!calls++) throw new globalThis.DOMException('Denied', 'NotAllowedError')
      const ctx = new globalThis.AudioContext()
      const wave = ctx.createOscillator()
      const stream = ctx.createMediaStreamDestination()
      wave.connect(stream)
      wave.start()
      await ctx.resume()
      globalThis.testTrack = stream.stream.getAudioTracks()[0]
      return stream.stream
    }
    globalThis.navigator.storage.estimate = async () => ({ quota: 1024, usage: 512 })
  })
  const record = page.getByRole('button', { name: /Record from microphone/ })
  await record.click()
  await page.getByText(/Microphone permission was not granted/).waitFor()
  await record.click()
  await page.getByText(/Insufficient space to record/).waitFor()
  assert.equal(await page.evaluate(() => globalThis.testTrack.readyState), 'ended')
  await page.evaluate(() => {
    globalThis.navigator.storage.estimate = async () => ({ quota: 128 * 1024 * 1024, usage: 0 })
  })
  await record.click()
  await page.getByRole('button', { name: 'Pause', exact: true }).waitFor()
  await page.waitForFunction(
    () => globalThis.document.querySelector('.recorder-transport .recorder-marker-bar') !== null,
  )
  await delay(2300)
  await page.evaluate(() => globalThis.testTrack.dispatchEvent(new globalThis.Event('ended')))
  await page.getByText(/Microphone disconnected/).waitFor()
  const audio = page.locator('.recorder-review__audio')
  await audio.waitFor({ timeout: 10000 })
  assert.ok(
    await audio.evaluate(
      async (element) => (await (await globalThis.fetch(element.src)).blob()).size > 44,
    ),
  )
  assert.equal(await page.evaluate(() => globalThis.testTrack.readyState), 'ended')
})

for (const view of ['library', 'sounds', 'listening']) {
  test('Keyboard filters persist across resize in ' + view, async (t) => {
    const page = await workstation(t, view, 320)
    const panel = page.locator('.archive-filter-panel')
    const toggle = panel.locator('[aria-expanded]').first()
    await toggle.focus()
    await page.keyboard.press('Enter')
    const select = panel.getByRole('combobox', { name: 'Project', exact: true })
    const [project] = await select.selectOption({ index: 1 })
    await panel.locator('.filter-chip').first().waitFor()
    for (const width of [390, 480, 768, 1024, 1280, 1440, 320]) {
      await page.setViewportSize({ width, height: 810 })
      assert.equal(await select.inputValue(), project)
      assert.ok(
        await select.evaluate((e) => {
          const r = e.getBoundingClientRect()
          return r.width > 0 && r.x >= 0 && r.right <= globalThis.innerWidth + 1
        }),
      )
    }
    await toggle.press('Space')
    await panel.locator('.filter-chip').first().press('Enter')
    await toggle.press('Enter')
    assert.equal(await select.inputValue(), 'all')
  })
}

test('Spanish public links decode once, retry and never open the local archive', async (t) => {
  const context = await browser.newContext({
    baseURL: origin,
    locale: 'es-CO',
    serviceWorkers: 'block',
  })
  t.after(() => context.close())
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  const project = encodeURIComponent(seedIds.projectRivers)
  let unavailable = false
  const resources = []
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    resources.push(url.pathname)
    if (url.pathname === '/api/v1/public/projects/' + project)
      return route.fulfill({ status: unavailable ? 404 : 503 })
    return route.continue()
  })
  await page.goto('/public/projects/' + seedIds.projectRivers + '/')
  const retry = page.getByRole('button', { name: /Reintentar/i })
  await retry.waitFor()
  assert.equal(new URL(page.url()).pathname, '/public/projects/' + project)
  unavailable = true
  await retry.click()
  await page.getByText(/no está disponible/).waitFor()
  await page.goto('/public/projects/' + encodeURIComponent(project))
  await page.getByText(/no está disponible/).waitFor()
  assert.equal(
    resources.some((path) => path.includes('/archiveApp-')),
    false,
  )
  assert.deepEqual(
    await page.evaluate(async () => (await globalThis.indexedDB.databases()).map((db) => db.name)),
    [],
  )
})

test('A cold install reopens offline and can retry missing demo audio', async (t) => {
  const context = await browser.newContext({ baseURL: origin, locale: 'en-US' })
  t.after(() => context.close())
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  await page.goto('/?view=study')
  await page.locator('.study-page').waitFor()
  await page.waitForFunction(
    async () =>
      (await globalThis.navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
  )
  await context.setOffline(true)
  await page.goto('/?view=' + water)
  await page.locator('.editor-title-input').waitFor()
  const retry = page.locator('.media-playback-error button').first()
  await retry.waitFor()
  await context.setOffline(false)
  await retry.click()
  await page.waitForFunction(
    () => globalThis.document.querySelector('.media-surface audio')?.readyState > 0,
  )
  await retry.waitFor({ state: 'hidden' })
  await page.locator('.media-controls [role=status] button').click()
  await page.waitForFunction(
    () => globalThis.document.querySelector('.waveform-button img')?.naturalWidth > 0,
  )
  assert.ok(
    await page
      .locator('.media-surface audio')
      .first()
      .evaluate((e) => e.readyState > 0),
  )
})

test('A missing entry chunk offers an explicit reload', async (t) => {
  const page = await workstation(t)
  await page.locator('.library-panel').waitFor()
  await page.route('**/archiveApp-*.js', (route) => route.abort())
  await page.reload()
  const reload = page.getByRole('button', { name: 'Reload Cesta' })
  await reload.waitFor()
  await page.unroute('**/archiveApp-*.js')
  await reload.click()
  await page.locator('.library-panel').waitFor()
})

test('A stored recording reuses its object URL across twenty Library round trips', async (t) => {
  const page = await workstation(t)
  await page.addInitScript(() => {
    const create = globalThis.URL.createObjectURL.bind(globalThis.URL)
    const revoke = globalThis.URL.revokeObjectURL.bind(globalThis.URL)
    const active = new Set()
    globalThis.activeMediaUrls = active
    globalThis.URL.createObjectURL = (blob) => {
      const url = create(blob)
      active.add(url)
      return url
    }
    globalThis.URL.revokeObjectURL = (url) => {
      active.delete(url)
      revoke(url)
    }
  })
  const form = await newItem(page, 'Recording', 'Round trip')
  await form.getByRole('button', { name: 'Create item', exact: true }).click()
  await page.locator('.editor-title-input').waitFor()
  await page.reload()
  await page.locator('.media-surface audio[src^="blob:"]').waitFor({ state: 'attached' })
  const active = () => page.evaluate(() => globalThis.activeMediaUrls.size)
  const baseline = await active()
  assert.ok(baseline >= 1)
  const open = (label) =>
    page.locator('.side-navigation').getByRole('button', { name: label, exact: true }).click()
  for (let round = 0; round < 20; round++) {
    await open('Home')
    await page.locator('.home-page').waitFor()
    await open('Library')
    await page.locator('.library-panel').waitFor()
    await page.locator('.media-surface audio[src^="blob:"]').waitFor({ state: 'attached' })
    assert.equal(await active(), baseline)
  }
})

test('Invalid public links announce the browser language without exposing the identifier', async (t) => {
  for (const locale of ['es', 'en']) {
    const context = await browser.newContext({ baseURL: origin, locale, serviceWorkers: 'block' })
    t.after(() => context.close())
    const page = await context.newPage()
    await page.goto('/public/projects/private-invalid-id')
    await page.getByRole('alert').waitFor()
    assert.equal(await page.locator('html').getAttribute('lang'), locale)
    assert.equal(await page.getByRole('main').getAttribute('lang'), locale)
    assert.equal(await page.title(), messages[locale].publicListeningArchive + ' · Cesta')
    assert.equal(await page.locator('h1').innerText(), messages[locale].publicListeningArchive)
    assert.equal(await page.getByRole('alert').innerText(), messages[locale].publicMissing)
  }
})

test('Phone Item status, tabs, player and Inbox rows remain reachable', async (t) => {
  const page = await workstation(t, water, 390)
  const text = messages.en
  const tabs = page.getByRole('tablist', { name: text.itemSections })
  await tabs.waitFor()
  const title = page.locator('.editor-title-input')
  const saved = await title.inputValue()
  const long = saved.repeat(4)
  await title.fill(long)
  const heading = page.getByRole('heading', { level: 1, name: long })
  assert.ok((await heading.boundingBox()).height > 32)
  const notes = tabs.getByRole('tab', { name: text.notes })
  await notes.click()
  assert.equal(await notes.getAttribute('aria-selected'), 'true')
  await title.fill(saved)
  await title.blur()
  await page.getByRole('button', { name: text.queueAndPlay }).click()
  const player = page.locator('.mini-player')
  await player.waitFor()
  const first = tabs.getByRole('tab').first()
  await first.press('End')
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 640 })
    await page.waitForFunction(() => {
      const current = globalThis.document.activeElement
      if (current?.getAttribute('aria-selected') !== 'true') return false
      const row = current.parentElement.getBoundingClientRect()
      const rect = current.getBoundingClientRect()
      return rect.left >= row.left - 1 && rect.right <= row.right + 1
    })
    const badge = page.locator('.editor-title-row .status-label')
    assert.ok(await badge.evaluate((element) => element.scrollWidth <= element.clientWidth))
    const nav = await page.locator('.mobile-navigation').boundingBox()
    const bar = await player.boundingBox()
    assert.ok(bar.y + bar.height <= nav.y + 1)
  }
  await page.goto('/?view=inbox')
  await page.locator('.inbox-record').first().waitFor()
  assert.equal(await page.locator('.bulk-fields').isVisible(), false)
  const row = await page.locator('.inbox-record').first().boundingBox()
  const nav = await page.locator('.mobile-navigation').boundingBox()
  assert.ok(row.y + row.height <= nav.y)
  await page.getByRole('button', { name: text.inboxSelectIncomplete }).click()
  await page.locator('.bulk-fields').waitFor()
})

test('Phone map actions and compact cue controls are reachable', async (t) => {
  const page = await workstation(t, 'map', 320)
  await page.setViewportSize({ width: 320, height: 640 })
  const tools = page.getByRole('button', { name: messages.en.mapTools })
  await tools.waitFor()
  assert.equal(await tools.getAttribute('aria-expanded'), 'false')
  assert.equal(await page.locator('.map-header-actions').isVisible(), false)
  const zoom = page.locator('.map-stage .maplibregl-ctrl-zoom-in')
  await zoom.waitFor()
  assert.ok(
    await zoom.evaluate((element) => {
      const r = element.getBoundingClientRect()
      return element.contains(
        globalThis.document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
      )
    }),
  )
  await tools.click()
  assert.equal(await tools.getAttribute('aria-expanded'), 'true')
  await page.locator('.map-results-toggle').click()
  await page.locator('.map-result-rail').waitFor()
  for (const width of [320, 390, 480, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    for (const selector of [
      '.map-header-actions button[aria-describedby]',
      '.map-scope-control button:last-child',
    ]) {
      const button = page.locator(selector).first()
      await button.scrollIntoViewIfNeeded()
      assert.equal(
        await button.evaluate((element) => {
          const r = element.getBoundingClientRect()
          return (
            r.width > 0 &&
            r.x >= 0 &&
            r.right <= globalThis.innerWidth + 1 &&
            element.contains(
              globalThis.document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
            )
          )
        }),
        true,
        selector + ' at ' + width,
      )
    }
  }
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/?view=composer')
  await page.locator('.cue-quick select').first().selectOption({ index: 1 })
  const quick = page.locator('.cue-quick')
  await quick.getByRole('button', { name: 'Move +0.5 s' }).click()
  await quick.getByRole('button', { name: 'Duration −0.5 s' }).click()
  await quick.getByRole('button', { name: 'Zoom to selection' }).click()
  await page.locator('.compact-archive').click()
  await page.locator('.composer-archive-rail').waitFor()
  await page.locator('.compact-archive').click()
  await page.locator('.composer-archive-rail').waitFor({ state: 'hidden' })
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= 320))
})

// Follow the user-facing recovery instructions with synthetic data only.
async function downloadBytesFrom(page, button, saveAs) {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()])
  const bytes = await readFile(await file.path())
  if (env.CESTA_SAMPLE_DIR && saveAs) {
    await writeFile(join(env.CESTA_SAMPLE_DIR, saveAs), bytes, { flag: 'wx', mode: 0o600 })
  }
  return bytes
}

async function openRecovery(page, text) {
  const panel = page.getByRole('region', { name: text.backupHeading })
  if (text === messages.es)
    await page.getByRole('button', { name: 'Cambiar a español', exact: true }).click()
  await panel.getByText(text.archiveSaved, { exact: true }).waitFor()
  await panel.getByText(text.backupSteps, { exact: true }).click()
  assert.equal(await panel.locator('details[open] li').count(), 4)
  await panel.getByText(text.backupOpen, { exact: true }).waitFor()
  await panel.getByText(text.backupSteps, { exact: true }).click()
  return panel
}

for (const locale of ['en', 'es']) {
  test('Project ZIPs, browser restore and offline playback | ' + locale, async (t) => {
    const text = messages[locale]
    const source = await workstation(t, 'projects')
    const projectName = 'Recovery ' + locale
    await source.getByRole('button', { name: 'New project' }).click()
    await source.getByLabel('Project title · English').fill(projectName)
    await source.getByLabel('Título del proyecto · Español').fill(projectName)
    await source.getByRole('button', { name: 'Create project' }).click()
    await source.getByRole('heading', { name: projectName }).waitFor()
    await source.waitForFunction(
      () =>
        !Object.keys(globalThis.localStorage).some((k) =>
          k.startsWith('cesta.ui.local-archive.pending.'),
        ),
    )
    await source.goto('/?view=library')
    const title = 'Backup recording ' + locale
    const form = await newItem(source, 'Both', title)
    await form
      .getByRole('combobox', { name: 'Project', exact: true })
      .selectOption({ label: projectName })
    assert.equal(
      await form.getByRole('combobox', { name: 'Visibility', exact: true }).inputValue(),
      'private',
    )
    await form.getByRole('button', { name: 'Create item', exact: true }).click()
    await form.waitFor({ state: 'hidden' })
    const item = (await readItems(source)).find((row) => row.title === title)
    assert.equal(item.visibility, 'private')
    const audio = item.audioAssets[0]
    assert.match(audio.storageUri, /^browser-idb:\/\//)
    assert.equal(audio.sha256, await sha256(await readFile(fixture)))
    await source.goto('/?view=notes')
    await attachNote(source, 2)
    await source.goto('/?view=settings')
    const panel = await openRecovery(source, text)
    await source.getByRole('heading', { name: text.browserLocal, exact: true }).waitFor()
    await source.getByText(text.indexeddbMetadataAndAudio, { exact: true }).waitFor()
    await source.evaluate(() =>
      globalThis.localStorage.setItem('cesta.pool.device.v1.test', 'excluded-device-marker'),
    )
    const inventory = async (page, region) =>
      JSON.parse(
        (
          await downloadBytesFrom(page, region.getByRole('button', { name: text.storageInventory }))
        ).toString(),
      )
    const before = await inventory(source, panel)
    assert.equal(before.checked, 2)
    assert.deepEqual(before.missing, [])
    const bytes = await downloadBytesFrom(
      source,
      panel.getByRole('button', { name: text.verifyBackup }),
      locale + '-workstation.zip',
    )
    const files = await readZip(bytes)
    const manifest = JSON.parse(decodeUtf8(files['manifest.json']))
    assert.equal(manifest.format, 'cesta-browser-backup@1')
    assert.equal(manifest.snapshotHash, await sha256(files['archive.json']))
    assert.equal(manifest.media.length, 2)
    for (const row of manifest.media) assert.equal(await sha256(files[row.path]), row.hash)
    const snapshot = decodeUtf8(files['archive.json'])
    assert.ok(snapshot.includes('Synthetic recovery record'))
    assert.ok(!snapshot.includes('excluded-device-marker'))
    const expected = await readMedia(source)
    await source.goto('/?view=projects')
    source.on('dialog', (d) => d.accept())
    const project = source.locator('.project-list article').filter({ hasText: projectName })
    const projectFile = async (key, name) =>
      downloadBytesFrom(
        source,
        project.getByRole('button', { name: text[key], exact: true }),
        locale + '-' + name,
      )
    const checklist = JSON.parse((await projectFile('fileManifest', 'checklist.json')).toString())
    assert.equal(checklist.files.length, 1)
    assert.equal(checklist.files[0].status, 'verified')
    for (const complete of [false, true]) {
      const mode = complete ? 'complete' : 'metadata_only'
      const bundle = await readProjectBundle(
        await projectFile(
          complete ? 'exportCompleteBundle' : 'exportMetadataBundle',
          mode + '.cesta.zip',
        ),
      )
      assert.equal(bundle.descriptor.content_mode, mode)
      assert.equal(bundle.project.defaultVisibility, 'private')
      assert.deepEqual(
        bundle.items.map((i) => i.id),
        [item.id],
      )
      assert.deepEqual(bundle.descriptor.omitted_asset_ids, complete ? [] : [audio.id])
      assert.equal(
        Object.keys(bundle.files).filter((path) => path.startsWith('data/')).length,
        complete ? 1 : 0,
      )
      assert.ok(!JSON.stringify(bundle.descriptor).includes('Synthetic recovery record'))
      assert.ok(!bundle.files['archive.json'])
    }

    const clean = await browser.newContext({ baseURL: origin })
    t.after(() => clean.close())
    const target = await clean.newPage()
    target.setDefaultTimeout(12000)
    await target.goto('/?view=settings')
    const recovery = await openRecovery(target, text)
    await target.waitForFunction(
      async () =>
        (await globalThis.navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
    )
    await clean.setOffline(true)
    target.on('dialog', (d) => d.accept())
    await recovery
      .getByLabel(text.restoreBackup)
      .setInputFiles({ name: 'archive.zip', mimeType: 'application/zip', buffer: bytes })
    await recovery.getByText(text.verifyComplete).or(recovery.getByRole('alert')).waitFor()
    assert.equal(await recovery.getByRole('alert').count(), 0, await recovery.innerText())
    await target.reload()
    await recovery.getByText(text.archiveSaved).waitFor()
    assert.deepEqual(await inventory(target, recovery), before)
    assert.deepEqual(await readMedia(target), expected)
    await target.goto('/?view=notes')
    assert.equal(
      await target.getByRole('textbox', { name: text.noteContent }).inputValue(),
      'Synthetic recovery record',
    )
    await target.goto('/?view=library&item=' + item.id)
    await target.getByRole('button', { name: text.queueAndPlay }).click()
    await target.locator('.mini-player[data-playing=true]').waitFor()
    assert.equal(await target.locator('html').getAttribute('lang'), locale)
    assert.equal(await target.evaluate(() => globalThis.navigator.onLine), false)
    t.diagnostic(
      'Restored ' + manifest.media.length + ' files offline. Original SHA-256 ' + audio.sha256,
    )
  })
}

test('Desktop design preview labels its simulated native operations in both languages', async (t) => {
  const root = fileURLToPath(new URL('../../desktop/', import.meta.url))
  const desktop = await preview({ root, preview: { host: 'localhost', port: 0, open: false } })
  t.after(() => desktop.close())
  const context = await browser.newContext({
    baseURL: 'http://localhost:' + desktop.httpServer.address().port,
  })
  t.after(() => context.close())
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  await page.goto('/?view=settings')
  for (const text of [messages.en, messages.es]) {
    await openRecovery(page, text)
    await page.getByRole('heading', { name: text.browserDesignPreview }).waitFor()
    await page.getByText(text.previewLimits, { exact: true }).first().waitFor()
    await page.getByText(text.indexeddbMetadataAndAudio, { exact: true }).waitFor()
    assert.equal(await page.getByText(text.desktopUpdates, { exact: true }).count(), 0)
  }
  const databases = await page.evaluate(async () =>
    (await globalThis.indexedDB.databases()).map((db) => db.name),
  )
  assert.ok(databases.includes('cesta.desktop.preview.archive.v1'))
  assert.ok(!databases.includes('cesta.web.archive.v1'))
})

test('A stale tab cannot delete a newer Item or release its audio', async (t) => {
  const page = await workstation(t)
  const form = await newItem(page, 'Recording', 'Concurrent take')
  await form.getByRole('button', { name: 'Create item', exact: true }).click()
  await page.locator('.editor-tabs').waitFor()
  const id = new URL(page.url()).searchParams.get('item')
  const files = await readMedia(page)
  assert.equal(files.length, 1)
  const other = await page.context().newPage()
  other.setDefaultTimeout(6000)
  await other.goto(page.url())
  const remove = other.locator('.item-tools .danger-button')
  await remove.click()
  await page.locator('.editor-title-input').fill('Updated take  ')
  await page.locator('.item-save').click()
  await other.locator('.editor-revision-conflict').waitFor()
  assert.equal(await remove.isDisabled(), true)
  await remove.evaluate((element) => element.click())
  await other.reload()
  await other.locator('.editor-tabs').waitFor()
  assert.equal(await other.locator('.editor-title-input').inputValue(), 'Updated take')
  assert.equal((await readItems(other)).find((item) => item.id === id).title, 'Updated take')
  assert.deepEqual(await readMedia(other), files)
  assert.equal(await page.locator('.editor-title-input').inputValue(), 'Updated take')
  assert.equal(await page.locator('.item-save').isDisabled(), true)
})

test('A score-linked Listening Record stays available for verified backup', async (t) => {
  const page = await workstation(t)
  const form = await newItem(page, 'Both', 'Linked listening source')
  await form.getByRole('button', { name: 'Create item', exact: true }).click()
  await page.locator('.editor-tabs').waitFor()
  const target = page.url()
  const id = new URL(target).searchParams.get('item')
  const record = (await readItems(page)).find((item) => item.id === id).listeningRecords[0]
  await page.goto('/?view=composer')
  await page.getByRole('button', { name: 'New score', exact: true }).click()
  await page.locator('main').getByText('Listening', { exact: true }).first().click()
  await page
    .locator('.composer-archive-entry')
    .filter({ hasText: 'Linked listening source' })
    .first()
    .click()
  await page.waitForFunction(async (recordId) => {
    const db = await new Promise((resolve) => {
      const open = globalThis.indexedDB.open('cesta.web.archive.v1')
      open.onsuccess = () => resolve(open.result)
    })
    try {
      return await new Promise((resolve) => {
        const query = db.transaction('state').objectStore('state').get('archive')
        query.onsuccess = () => resolve(query.result.value.workstation.includes(recordId))
      })
    } finally {
      db.close()
    }
  }, record.id)
  await page.goto(target)
  const remove = page.locator('.record-remove')
  await remove.waitFor()
  assert.equal(await remove.isDisabled(), true)
  await page.getByText(messages.en.scoreDetachRecord, { exact: false }).waitFor()
  await page.goto('/?view=settings')
  const bytes = await downloadBytesFrom(
    page,
    page.getByRole('button', { name: 'Download verified backup' }),
  )
  assert.ok(bytes.length > 0)
  assert.equal(
    (await readItems(page)).find((item) => item.id === id).listeningRecords[0].id,
    record.id,
  )
})

test('Deleting in another tab leaves a guarded private draft without restoring the Item', async (t) => {
  const page = await workstation(t)
  const form = await newItem(page, 'Recording', 'Discarded recording')
  await form.getByRole('button', { name: 'Create item', exact: true }).click()
  await page.locator('.editor-tabs').waitFor()
  const id = new URL(page.url()).searchParams.get('item')
  const editor = await page.context().newPage()
  editor.setDefaultTimeout(6000)
  await editor.goto(page.url())
  const title = editor.locator('.editor-title-input')
  await title.fill('Local field draft  ')
  const remove = page.locator('.item-tools .danger-button')
  await remove.click()
  await remove.click()
  await editor.getByText(/removed in another tab/).waitFor()
  assert.equal(await title.inputValue(), 'Local field draft  ')
  assert.equal(await editor.locator('.item-save').isDisabled(), true)
  assert.equal(await editor.locator('.item-tools .danger-button').isDisabled(), true)
  const draft = JSON.parse(
    (
      await downloadBytesFrom(
        editor,
        editor.getByRole('button', { name: 'Download private draft' }),
      )
    ).toString('utf8'),
  )
  assert.equal(draft.itemId, id)
  assert.equal(draft.title, 'Local field draft  ')
  const close = editor.getByRole('button', { name: 'Close draft' })
  editor.once('dialog', (dialog) => dialog.dismiss())
  await close.click()
  assert.equal(await title.inputValue(), 'Local field draft  ')
  editor.once('dialog', (dialog) => dialog.accept())
  await close.click()
  await title.waitFor({ state: 'detached' })
  assert.ok(!(await readItems(editor)).some((item) => item.id === id))
})

for (const [kind, reason] of [
  ['workspace', 'must both belong to this workspace'],
  ['project', 'is missing. Open the archive'],
  ['activity', 'The Item refers to Project'],
]) {
  test('Unrelated sidecar preserves the archive and verified backups | ' + kind, async (t) => {
    const page = await workstation(t)
    await page.locator('.item-table tbody tr').first().waitFor()
    const original = await readItems(page)
    const media = await readMedia(page)
    const incoming = globalThis.structuredClone(
      original.find((item) => item.id === seedIds.itemRoom),
    )
    incoming.id = 'urn:uuid:019c0000-0000-7000-8899-000000000999'
    incoming.projectId = 'urn:uuid:019c0000-0000-7000-8899-000000000998'
    if (kind === 'workspace') incoming.workspaceId = 'urn:uuid:019c0000-0000-7000-8899-000000000997'
    if (kind !== 'activity') delete incoming.activityId
    for (const record of incoming.listeningRecords) {
      record.itemId = incoming.id
      record.id = 'urn:uuid:019c0000-0000-7000-8899-000000000996'
    }
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'import.cesta.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(serializeItemSidecar(incoming))),
      })
    await page.getByText(reason, { exact: false }).first().waitFor()
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
    for (const reopen of [false, true]) {
      if (reopen) await page.reload()
      const files = await readZip(
        await downloadBytesFrom(
          page,
          page.getByRole('button', { name: 'Download verified backup' }),
        ),
      )
      assert.equal(
        JSON.parse(decodeUtf8(files['manifest.json'])).snapshotHash,
        await sha256(files['archive.json']),
      )
      assert.deepEqual(await readItems(page), original)
      assert.deepEqual(await readMedia(page), media)
    }
  })
}

test('Quarantining exercises keeps the original bytes through backup, reload and undo', async (t) => {
  const page = await workstation(t, 'settings')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Download verified backup').waitFor()
  const key = 'cesta.study.customExercises.v1'
  const raw = '[ { "id": "unknown", "n": 9007199254740993, "v": 1e400 } ]\n'
  await page.evaluate(({ key, raw }) => globalThis.localStorage.setItem(key, raw), { key, raw })
  await page.reload()
  page.on('dialog', (dialog) => dialog.accept())
  assert.equal((await downloadBytesFrom(page, button('Download raw exercises'))).toString(), raw)
  await button('Quarantine unreadable exercises').click()
  await button('Undo exercise quarantine').waitFor()
  await page.reload()
  assert.equal((await downloadBytesFrom(page, button('Download raw exercises'))).toString(), raw)
  const files = await readZip(await downloadBytesFrom(page, button('Download verified backup')))
  assert.equal(
    JSON.parse(decodeUtf8(files['manifest.json'])).snapshotHash,
    await sha256(files['archive.json']),
  )
  await button('Undo exercise quarantine').click()
  await button('Quarantine unreadable exercises').waitFor()
  assert.equal(await page.evaluate((key) => globalThis.localStorage.getItem(key), key), raw)
})
