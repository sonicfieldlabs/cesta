import { describe, expect, it } from 'vitest'
import { zipSync } from 'fflate'
import { createZip, estimateZip, readZip, sha256 } from '../src/index.js'

const bytes = (value: string) => new TextEncoder().encode(value)

describe('bounded Cesta ZIP handling', () => {
  it('hashes byte views and shared buffers without changing their contents', async () => {
    const source = bytes('abc')
    const view = bytes('xabcx').subarray(1, 4)
    const shared = new SharedArrayBuffer(source.byteLength)
    new Uint8Array(shared).set(source)
    expect(await sha256(view)).toBe(await sha256(source))
    expect(await sha256(new Uint8Array(shared))).toBe(await sha256(source))
    expect(new TextDecoder().decode(source)).toBe('abc')
  })

  it('estimates and preflights file and total sizes before extraction', async () => {
    const archive = await createZip({ 'one.txt': bytes('1234567890'), 'two.txt': bytes('abc') })
    expect(estimateZip(archive)).toMatchObject({ fileCount: 2, uncompressedBytes: 13 })
    await expect(readZip(archive, { maxArchiveBytes: archive.byteLength - 1 })).rejects.toThrow(
      'compressed size limit',
    )
    await expect(readZip(archive, { maxFiles: 1 })).rejects.toThrow('too many files')
    await expect(readZip(archive, { maxFileBytes: 9 })).rejects.toThrow('file exceeds')
    await expect(readZip(archive, { maxUncompressedBytes: 12 })).rejects.toThrow(
      'uncompressed size limit',
    )
  })

  it('rejects duplicate and normalized-colliding paths', async () => {
    const archive = await createZip({ 'bar.txt': bytes('a'), 'foo.txt': bytes('b') })
    const replacement = bytes('foo.txt')
    const target = bytes('bar.txt')
    for (let index = 0; index <= archive.length - target.length; index++) {
      if (target.every((byte, offset) => archive[index + offset] === byte)) {
        archive.set(replacement, index)
      }
    }
    await expect(readZip(archive)).rejects.toThrow('Duplicate Cesta archive path')

    await expect(createZip({ 'café.txt': bytes('a'), 'café.txt': bytes('b') })).rejects.toThrow(
      'Duplicate Cesta archive path',
    )
    const normalized = zipSync({ 'café.txt': bytes('a'), 'café.txt': bytes('b') })
    await expect(readZip(normalized)).rejects.toThrow('Duplicate Cesta archive path')
  })

  it('rejects unsafe names and cancellation without extracting', async () => {
    const archive = await createZip({ 'foo.txt': bytes('content') })
    const replacement = bytes('../a.tx')
    const target = bytes('foo.txt')
    for (let index = 0; index <= archive.length - target.length; index++) {
      if (target.every((byte, offset) => archive[index + offset] === byte)) {
        archive.set(replacement, index)
      }
    }
    await expect(readZip(archive)).rejects.toThrow('Unsafe path')

    const controller = new AbortController()
    controller.abort()
    await expect(
      readZip(await createZip({ 'safe.txt': bytes('a') }), { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rejects a ZIP whose forged central-directory size understates actual inflated output', async () => {
    const payload = new Uint8Array(8_192).fill(65) // highly compressible 'A' * 8192
    const archive = new Uint8Array(await createZip({ 'bomb.txt': payload }))
    // Locate EOCD and forge the central directory entry's declared uncompressed size to 10 bytes.
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
    let eocd = archive.byteLength - 22
    while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd -= 1
    const centralOffset = view.getUint32(eocd + 16, true)
    view.setUint32(centralOffset + 24, 10, true)
    // Preflight sees only 10 declared bytes, but streaming inflation catches the real 8192 bytes.
    expect(estimateZip(archive, { maxFileBytes: 1024, maxUncompressedBytes: 1024 }).uncompressedBytes).toBe(10)
    await expect(
      readZip(archive, { maxFileBytes: 1024, maxUncompressedBytes: 1024 }),
    ).rejects.toThrow(/size limit/i)
  })
})
