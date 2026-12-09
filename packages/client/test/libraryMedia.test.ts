import { describe, expect, it } from 'vitest'
import type { AudioAsset, Item, MediaAttachment, StableId } from '@cesta/domain'
import {
  isLibraryDerivativeOf,
  isLibraryObjectFor,
  libraryAttachmentUri,
  libraryAudioUri,
} from '../src/library-media.js'

const sha = 'ab12' + 'c'.repeat(60)
const otherSha = 'ef34' + 'd'.repeat(60)
const objectUri = `objects/sha256/ab/12/${sha}.wav`
const itemId = 'urn:uuid:019c0000-0000-7000-8000-0000000000a1' as StableId
const assetId = 'urn:uuid:019c0000-0000-7000-8000-0000000000b1' as StableId

function asset(overrides: Partial<AudioAsset> = {}): AudioAsset {
  return {
    id: assetId,
    itemId,
    role: 'original',
    originalFilename: 'take.wav',
    storageUri: objectUri,
    mimeType: 'audio/wav',
    fileSizeBytes: 10,
    sha256: sha,
    ingestStatus: 'ready',
    ...overrides,
  } as AudioAsset
}

describe('Library media identity', () => {
  it('accepts only the object whose path and name carry the record checksum', () => {
    expect(isLibraryObjectFor(objectUri, sha)).toBe(true)
    expect(isLibraryObjectFor(objectUri, sha.toUpperCase())).toBe(true)
    expect(isLibraryObjectFor(objectUri, otherSha)).toBe(false)
    expect(isLibraryObjectFor(`objects/sha256/ff/12/${sha}.wav`, sha)).toBe(false)
    expect(isLibraryObjectFor(`sidecars/items/${sha}.json`, sha)).toBe(false)
    expect(isLibraryObjectFor(`objects/sha256/ab/12/../../../library.json`, sha)).toBe(false)
  })

  it('keeps derivatives inside their own Asset folder', () => {
    const component = '019c0000-0000-7000-8000-0000000000b1'
    expect(isLibraryDerivativeOf(`derivatives/${component}/preview.m4a`, assetId)).toBe(true)
    expect(isLibraryDerivativeOf(`derivatives/${component}/edits/a.wav`, assetId)).toBe(true)
    expect(isLibraryDerivativeOf(`derivatives/${component}/../other/preview.m4a`, assetId)).toBe(
      false,
    )
    expect(isLibraryDerivativeOf(`derivatives/other/preview.m4a`, assetId)).toBe(false)
    expect(isLibraryDerivativeOf(`derivatives/${component}\\preview.m4a`, assetId)).toBe(false)
  })

  it('resolves an Asset only for its own Item and its own bytes', () => {
    const own = asset()
    const item = { id: itemId, audioAssets: [own] } as Pick<Item, 'id' | 'audioAssets'>
    expect(libraryAudioUri(item, own)).toBe(objectUri)
    expect(libraryAudioUri({ ...item, id: 'urn:uuid:other' as StableId }, own)).toBeUndefined()
    expect(libraryAudioUri(item, asset({ sha256: otherSha }))).toBeUndefined()
  })

  it('resolves an edit render inside its source Asset folder only', () => {
    const source = asset()
    const render = asset({
      id: 'urn:uuid:019c0000-0000-7000-8000-0000000000b2' as StableId,
      role: 'edited_derivative',
      sourceAssetId: assetId,
      storageUri: 'derivatives/019c0000-0000-7000-8000-0000000000b1/edits/render.wav',
      sha256: otherSha,
    })
    expect(libraryAudioUri({ id: itemId, audioAssets: [source, render] }, render)).toBe(
      render.storageUri,
    )
    expect(libraryAudioUri({ id: itemId, audioAssets: [render] }, render)).toBeUndefined()
  })

  it('resolves an attachment only from its own checksum', () => {
    const attachment = {
      id: 'urn:uuid:019c0000-0000-7000-8000-0000000000c1',
      itemId,
      storageUri: `objects/sha256/ab/12/${sha}.png`,
      sha256: sha,
    } as unknown as MediaAttachment
    expect(libraryAttachmentUri({ id: itemId }, attachment)).toBe(attachment.storageUri)
    expect(
      libraryAttachmentUri({ id: itemId }, { ...attachment, sha256: otherSha }),
    ).toBeUndefined()
    expect(libraryAttachmentUri({ id: 'urn:uuid:other' as StableId }, attachment)).toBeUndefined()
  })
})
