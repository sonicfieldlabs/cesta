import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cloneSeedItems } from '@cesta/testing'
import {
  clearBrowserAudioRegistry,
  clearPersistedBrowserAudio,
  hydrateBrowserAudioRegistry,
  persistBrowserAudio,
  readBrowserMediaBlob,
  registerBrowserAudio,
  releaseBrowserAudio,
  resolveBrowserMediaSources,
  subscribeBrowserAudio,
} from '../src/browser-media.js'
import { subscribeBrowserStorageErrors } from '../src/browser-storage.js'
import { createBrowserAudioReference } from '../src/repository.js'

afterEach(() => {
  clearBrowserAudioRegistry()
  vi.unstubAllGlobals()
})

describe('browser media identity', () => {
  it('resolves the selected asset only and leaves missing files unavailable', () => {
    const create = vi.fn().mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second')
    const revoke = vi.fn()
    vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke })
    const item = cloneSeedItems()[0]!
    const first = {
      ...item.audioAssets[0]!,
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000901' as const,
    }
    const second = {
      ...first,
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000902' as const,
    }
    const missing = {
      ...first,
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000903' as const,
    }
    const file = new Blob(['sound']) as File
    registerBrowserAudio(item.id, first.id, file)
    registerBrowserAudio(item.id, second.id, file)

    const session = (asset: typeof first | typeof second) => ({
      ...asset,
      storageUri: `browser-session://${asset.id}`,
    })
    expect(resolveBrowserMediaSources(item, session(first))).toEqual({ audioUrl: 'blob:first' })
    expect(resolveBrowserMediaSources(item, session(second))).toEqual({ audioUrl: 'blob:second' })
    expect(resolveBrowserMediaSources(item, missing)).toEqual({})
    expect(resolveBrowserMediaSources(item, first)).toEqual({})
    expect(
      resolveBrowserMediaSources(
        { ...item, id: 'urn:uuid:019c0000-0000-7000-8000-000000000904' },
        session(first),
      ),
    ).toEqual({})
    releaseBrowserAudio(item.id, first.id)
    expect(revoke).toHaveBeenCalledWith('blob:first')
    expect(resolveBrowserMediaSources(item, session(first))).toEqual({})
    clearBrowserAudioRegistry()
    expect(revoke).toHaveBeenCalledWith('blob:second')
    expect(resolveBrowserMediaSources(item, first)).toEqual({})
  })

  it('persists browser audio to IndexedDB and rehydrates playable URLs after reload', async () => {
    const create = vi.fn().mockReturnValueOnce('blob:rehydrated')
    const revoke = vi.fn()
    vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke })
    const item = cloneSeedItems()[0]!
    const asset = {
      ...item.audioAssets[0]!,
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000911' as const,
      storageUri: 'browser-session://urn:uuid:019c0000-0000-7000-8000-000000000911',
    }
    const dbName = `cesta.media.test.${Date.now()}`
    const blob = new Blob(['field-audio'], { type: 'audio/webm' })
    await persistBrowserAudio(item.id, asset.id, blob, dbName)

    // Simulate reload: registry is empty until hydrate runs.
    clearBrowserAudioRegistry()
    expect(resolveBrowserMediaSources(item, asset)).toEqual({})

    const onNotify = vi.fn()
    const unsubscribe = subscribeBrowserAudio(onNotify)
    const pending = hydrateBrowserAudioRegistry(dbName)
    expect(hydrateBrowserAudioRegistry(dbName)).toBe(pending)
    const hydrated = await pending

    expect(hydrated).toBe(1)
    expect(onNotify).toHaveBeenCalledOnce()
    // Hydration learns which assets exist; the Object URL is created only when asked for.
    expect(create).not.toHaveBeenCalled()
    expect(resolveBrowserMediaSources(item, asset)).toEqual({})
    await vi.waitFor(() => expect(onNotify).toHaveBeenCalledTimes(2))
    unsubscribe()
    expect(create).toHaveBeenCalledOnce()
    expect(resolveBrowserMediaSources(item, asset)).toEqual({ audioUrl: 'blob:rehydrated' })
    expect(await readBrowserMediaBlob(asset.id, dbName)).toBeInstanceOf(Blob)

    await clearPersistedBrowserAudio(dbName)
    expect(await hydrateBrowserAudioRegistry(dbName)).toBe(0)
    expect(await readBrowserMediaBlob(asset.id, dbName)).toBeNull()
  })

  it('cancels an obsolete hydration when changing stores', async () => {
    const first = 'cesta.first.' + crypto.randomUUID()
    const second = 'cesta.second.' + crypto.randomUUID()
    await persistBrowserAudio('first', 'asset', new Blob(['test']), first)
    const stale = hydrateBrowserAudioRegistry(first)
    const active = hydrateBrowserAudioRegistry(second)
    expect(await stale).toBe(0)
    expect(await active).toBe(0)
    expect(await hydrateBrowserAudioRegistry(first)).toBe(1)
    await clearPersistedBrowserAudio(first)
  })
  it('rejects a registration the browser could not store and reports background failures', async () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:volatile', revokeObjectURL: vi.fn() })
    const item = cloneSeedItems()[0]!
    const assetId = 'urn:uuid:019c0000-0000-7000-8000-000000000912'
    const quota = new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    const open = indexedDB.open.bind(indexedDB)
    vi.spyOn(indexedDB, 'open').mockImplementation((...args) => {
      const request = open(...args)
      queueMicrotask(() => {
        Object.defineProperty(request, 'error', { configurable: true, value: quota })
        request.onerror?.(new Event('error'))
      })
      return request
    })
    const registration = registerBrowserAudio(item.id, assetId, new Blob(['x']))
    await expect(registration).rejects.toMatchObject({
      name: 'BrowserStorageError',
      quotaExceeded: true,
    })
    const reported = vi.fn()
    const unsubscribe = subscribeBrowserStorageErrors(reported)
    releaseBrowserAudio(item.id, assetId)
    await vi.waitFor(() => expect(reported).toHaveBeenCalledOnce())
    unsubscribe()
    vi.restoreAllMocks()
  })

  it('extracts WAV duration, sample rate, channels, and bit depth in createBrowserAudioReference', async () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:wav', revokeObjectURL: vi.fn() })
    const sampleRate = 48_000
    const channels = 2
    const bitDepth = 16
    const frames = 24_000 // 500 ms
    const dataBytes = frames * channels * (bitDepth / 8)
    const buffer = new ArrayBuffer(44 + dataBytes)
    const view = new DataView(buffer)
    const writeAscii = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
    }
    writeAscii(0, 'RIFF')
    view.setUint32(4, 36 + dataBytes, true)
    writeAscii(8, 'WAVE')
    writeAscii(12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true) // PCM
    view.setUint16(22, channels, true)
    view.setUint32(24, sampleRate, true)
    view.setUint32(28, sampleRate * channels * (bitDepth / 8), true)
    view.setUint16(32, channels * (bitDepth / 8), true)
    view.setUint16(34, bitDepth, true)
    writeAscii(36, 'data')
    view.setUint32(40, dataBytes, true)

    const file = new File([buffer], 'river-take.wav', { type: 'audio/wav' })
    const item = cloneSeedItems()[0]!
    const asset = await createBrowserAudioReference(file, item.id)

    expect(asset.container).toBe('wav')
    expect(asset.durationMs).toBe(500)
    expect(asset.sampleRateHz).toBe(48_000)
    expect(asset.channels).toBe(2)
    expect(asset.bitDepth).toBe(16)
    expect(asset.ingestStatus).toBe('metadata_only')
    releaseBrowserAudio(item.id, asset.id)
  })
})
