import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  LocalFilesystemObjectStore,
  MemoryObjectStore,
  sanitizeFilename,
  sniffAudioMime,
} from '../src/storage.js'

describe('hosted object storage', () => {
  it('confines local keys and promotes verified upload bytes without overwriting originals', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cesta-object-store-'))
    const store = new LocalFilesystemObjectStore(root)
    const payload = Buffer.from('immutable field recording')
    const temporaryKey = 'uploads/abc/parts/1-test'
    const receipt = await store.put(temporaryKey, Readable.from(payload))
    const immutableKey = `objects/sha256/${receipt.sha256.slice(0, 2)}/${receipt.sha256}`
    const promoted = await store.promote(temporaryKey, immutableKey)

    expect(promoted.sha256).toBe(receipt.sha256)
    expect(await readFile(join(root, immutableKey))).toEqual(payload)
    await expect(store.deleteTemporary(immutableKey)).rejects.toMatchObject({
      code: 'immutable_object',
    })
    await expect(store.put('../escape', Readable.from('no'))).rejects.toMatchObject({
      code: 'invalid_object_key',
    })
  })

  it('aborts a local stream that exceeds its byte cap and leaves no partial object', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cesta-object-store-'))
    const store = new LocalFilesystemObjectStore(root)
    function* oversized() {
      for (let index = 0; index < 8; index += 1) yield Buffer.alloc(1_024, index)
    }
    await expect(
      store.put('uploads/abc/parts/1-capped', Readable.from(oversized()), {
        maxSizeBytes: 2_048,
      }),
    ).rejects.toMatchObject({ code: 'upload_too_large', statusCode: 413 })
    expect(await store.head('uploads/abc/parts/1-capped')).toBeNull()
    expect(await readdir(join(root, 'uploads/abc/parts'))).toEqual([])

    const receipt = await store.put('uploads/abc/parts/1-fits', Readable.from('field'), {
      maxSizeBytes: 5,
    })
    expect(receipt.sizeBytes).toBe(5)
  })

  it('aborts a memory stream that exceeds its byte cap and stores nothing', async () => {
    const store = new MemoryObjectStore()
    await expect(
      store.put('uploads/abc/parts/1-capped', Readable.from(Buffer.alloc(16)), {
        maxSizeBytes: 15,
      }),
    ).rejects.toMatchObject({ code: 'upload_too_large', statusCode: 413 })
    expect(await store.head('uploads/abc/parts/1-capped')).toBeNull()
  })

  it('keeps memory objects immutable and normalizes filenames and common audio signatures', async () => {
    const store = new MemoryObjectStore()
    await store.put('objects/sha256/aa/value', Readable.from('first'))
    await expect(
      store.put('objects/sha256/aa/value', Readable.from('second')),
    ).rejects.toMatchObject({ code: 'object_key_collision' })
    expect(sanitizeFilename('../../field\u0000.wav')).toBe('field_.wav')
    expect(sniffAudioMime(Buffer.from('RIFF0000WAVE', 'ascii'))).toBe('audio/wav')
    expect(sniffAudioMime(Buffer.from('RF640000WAVE', 'ascii'))).toBe('audio/wav')
    expect(sniffAudioMime(Buffer.from('FORM0000AIFF', 'ascii'))).toBe('audio/aiff')
    expect(sniffAudioMime(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01]))).toBe('audio/webm')
    // Valid MPEG-1 Layer III frame header (sync + MPEG1 + Layer III + 128 kbps + 44.1 kHz)
    expect(sniffAudioMime(Buffer.from([0xff, 0xfb, 0x90, 0x00]))).toBe('audio/mpeg')
    // Raw ADTS AAC (layer = 00) and all-0xFF garbage must NOT be misclassified as audio/mpeg
    expect(sniffAudioMime(Buffer.from([0xff, 0xf1, 0x50, 0x80]))).toBeUndefined()
    expect(sniffAudioMime(Buffer.from([0xff, 0xff, 0xff, 0xff]))).toBeUndefined()
  })

  it('caches LocalFilesystemObjectStore head() digests while detecting removed files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cesta-object-head-'))
    const store = new LocalFilesystemObjectStore(root)
    const key = 'uploads/abc/parts/1-head'
    const receipt = await store.put(key, Readable.from(Buffer.from('field-recording-bytes')))
    const first = await store.head(key)
    const second = await store.head(key)
    expect(first).toEqual(receipt)
    expect(second).toEqual(receipt)
    await store.deleteTemporary(key)
    expect(await store.head(key)).toBeNull()
  })
})
