// @vitest-environment node
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  browserMediaUri,
  clearPersistedBrowserAudio,
  readBrowserMediaBlob,
  registerBrowserAudio,
} from '@cesta/client'
import type { Item, StableId } from '@cesta/domain'
import { createProjectBundle, readProjectBundle, sha256 } from '@cesta/export'
import { cloneSeedItems, seedActivities, seedProjects, seedProjectTemplates } from '@cesta/testing'
import {
  collectBrowserPayloads,
  collectStoredPayloads,
  objectExtension,
  readBlobBytes,
  stageBundlePayloads,
  stageNativeBundlePayloads,
} from '../src/features/projects/bundlePayloads.js'

describe('complete Project bundles from the browser archive', () => {
  afterEach(async () => {
    await clearPersistedBrowserAudio()
  })

  it('round-trips stored audio through a complete bundle back into browser storage', async () => {
    const base = cloneSeedItems()[0]!
    const bytes = new TextEncoder().encode('cesta-browser-archive-audio')
    const original = base.audioAssets[0]!
    const asset = {
      ...original,
      storageUri: browserMediaUri(original.id),
      fileSizeBytes: bytes.byteLength,
      sha256: await sha256(bytes),
    }
    const item: Item = { ...base, audioAssets: [asset] }
    await registerBrowserAudio(item.id, asset.id, new File([bytes], asset.originalFilename))

    const payloads = await collectBrowserPayloads([item], 'en')
    expect(payloads.assets.map((entry) => entry.assetId)).toEqual([asset.id])

    const project = seedProjects.find((candidate) => candidate.id === item.projectId)!
    const created = await createProjectBundle({
      bundleId: 'urn:uuid:019c0000-0000-7000-8000-000000000b01' as StableId,
      contentMode: 'complete',
      project,
      projectTemplate: seedProjectTemplates.find((t) => t.projectId === project.id)!,
      activities: seedActivities.filter((activity) => activity.projectId === project.id),
      items: [item],
      ...payloads,
    })

    await clearPersistedBrowserAudio()
    expect(await readBrowserMediaBlob(asset.id)).toBeNull()

    const bundle = await readProjectBundle(created.bytes)
    const staged = await stageBundlePayloads(bundle)
    expect(staged.items[0]?.audioAssets[0]?.storageUri).toBe(browserMediaUri(asset.id))
    // A second import adopts this exact payload before the first one fails.
    await stageBundlePayloads(bundle)
    await staged.release()
    const stored = await readBrowserMediaBlob(asset.id)
    expect(stored).not.toBeNull()
    expect(await readBlobBytes(stored!)).toEqual(bytes)
  })

  it('refuses to call a bundle complete when a file is not in this browser', async () => {
    const item = cloneSeedItems()[0]!
    await expect(collectBrowserPayloads([item], 'en')).rejects.toThrow(
      /A complete bundle cannot be made: these files are not stored in this browser\..* \(1\): /,
    )
  })
})

describe('complete Project bundles into the desktop Library', () => {
  it('stores each payload with its recorded checksum and points records at the stored object', async () => {
    const base = cloneSeedItems()[0]!
    const bytes = new TextEncoder().encode('cesta-desktop-bundle-audio')
    const original = base.audioAssets[0]!
    const asset = {
      ...original,
      originalFilename: 'toma río.WAV',
      storageUri: browserMediaUri(original.id),
      fileSizeBytes: bytes.byteLength,
      sha256: await sha256(bytes),
    }
    const item: Item = { ...base, audioAssets: [asset] }
    const project = seedProjects.find((candidate) => candidate.id === item.projectId)!
    const created = await createProjectBundle({
      bundleId: 'urn:uuid:019c0000-0000-7000-8000-000000000b02' as StableId,
      contentMode: 'complete',
      project,
      projectTemplate: seedProjectTemplates.find((t) => t.projectId === project.id)!,
      activities: seedActivities.filter((activity) => activity.projectId === project.id),
      items: [item],
      assets: [{ assetId: asset.id, bytes }],
      attachments: [],
    })
    const bundle = await readProjectBundle(created.bytes)

    const saved: Array<{ size: number; extension: string; sha256: string }> = []
    const items = await stageNativeBundlePayloads(bundle, async (data, extension, checksum) => {
      saved.push({ size: data.size, extension, sha256: checksum })
      return {
        storageUri: `objects/sha256/${checksum.slice(0, 2)}/${checksum.slice(2, 4)}/${checksum}.${extension}`,
        sha256: checksum,
        fileSizeBytes: data.size,
      }
    })

    expect(saved).toEqual([{ size: bytes.byteLength, extension: 'wav', sha256: asset.sha256 }])
    expect(items[0]?.audioAssets[0]?.storageUri).toBe(
      `objects/sha256/${asset.sha256.slice(0, 2)}/${asset.sha256.slice(2, 4)}/${asset.sha256}.wav`,
    )
  })

  it('stops the import when the Library refuses a payload', async () => {
    const base = cloneSeedItems()[0]!
    const bytes = new TextEncoder().encode('cesta-desktop-bundle-refused')
    const asset = {
      ...base.audioAssets[0]!,
      storageUri: browserMediaUri(base.audioAssets[0]!.id),
      fileSizeBytes: bytes.byteLength,
      sha256: await sha256(bytes),
    }
    const item: Item = { ...base, audioAssets: [asset] }
    const project = seedProjects.find((candidate) => candidate.id === item.projectId)!
    const created = await createProjectBundle({
      bundleId: 'urn:uuid:019c0000-0000-7000-8000-000000000b03' as StableId,
      contentMode: 'complete',
      project,
      projectTemplate: seedProjectTemplates.find((t) => t.projectId === project.id)!,
      activities: seedActivities.filter((activity) => activity.projectId === project.id),
      items: [item],
      assets: [{ assetId: asset.id, bytes }],
      attachments: [],
    })
    const bundle = await readProjectBundle(created.bytes)
    await expect(
      stageNativeBundlePayloads(bundle, async () => {
        throw new Error('checksum_mismatch')
      }),
    ).rejects.toThrow('checksum_mismatch')
  })

  it('takes the object extension from the original filename', () => {
    expect(objectExtension('cuaderno.PDF')).toBe('pdf')
    expect(objectExtension('sin extensión')).toBe('bin')
  })
})

describe('complete Project bundles from the desktop Library', () => {
  it('reads each Asset through the Library reader and names what is missing', async () => {
    const item = cloneSeedItems()[0]!
    const asset = item.audioAssets[0]!
    const bytes = new TextEncoder().encode('library-audio')
    const read = async (_item: Item, target: { kind: 'asset' | 'attachment' }) =>
      target.kind === 'asset' ? new Blob([bytes]) : null
    const payloads = await collectStoredPayloads([item], 'en', read, 'library')
    expect(payloads.assets).toEqual([{ assetId: asset.id, bytes }])

    await expect(collectStoredPayloads([item], 'es', async () => null, 'library')).rejects.toThrow(
      /no están en la biblioteca.*\(1\): /,
    )
  })
})
