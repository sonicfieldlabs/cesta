// @vitest-environment node
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  browserMediaUri,
  clearPersistedBrowserAudio,
  createBrowserMediaAttachment,
  IndexedDbItemRepository,
  readBrowserMediaBlob,
  registerBrowserAudio,
} from '@cesta/client'
import type { Item, StableId } from '@cesta/domain'
import { createProjectBundle, readProjectBundle, serializeItemSidecar, sha256 } from '@cesta/export'
import { cloneSeedItems, seedActivities, seedProjects, seedProjectTemplates } from '@cesta/testing'
import { importBundleItems } from '../src/app/archiveHelpers.js'
import {
  collectBrowserPayloads,
  readBlobBytes,
  stageBundlePayloads,
} from '../src/features/projects/bundlePayloads.js'

/**
 * A browser profile's archive exported as a complete bundle and imported into a clean profile:
 * the IndexedDB repository and media store on both sides, records, audio and attachments.
 * Unit-tested in Node with an IndexedDB implementation; the phone run is in the release gate.
 */

afterEach(async () => {
  await clearPersistedBrowserAudio()
})

async function profileWithOneItem(name: string): Promise<{
  repository: IndexedDbItemRepository
  item: Item
  audio: Uint8Array
  note: Uint8Array
}> {
  const repository = new IndexedDbItemRepository(name, `${name}-legacy`, [])
  const base = cloneSeedItems()[0]!
  const audio = new TextEncoder().encode('RIFF synthetic take for the round trip')
  const original = base.audioAssets[0]!
  const asset = {
    ...original,
    storageUri: browserMediaUri(original.id),
    fileSizeBytes: audio.byteLength,
    sha256: await sha256(audio),
  }
  await registerBrowserAudio(base.id, asset.id, new File([audio], asset.originalFilename))
  const note = new TextEncoder().encode('Field note: wind from the north, two doves.')
  const attachment = await createBrowserMediaAttachment(
    new File([note], 'field-note.txt', { type: 'text/plain' }),
    base.id,
    { caption: 'Field note' },
  )
  const item = await repository.importSidecar(
    serializeItemSidecar({ ...base, audioAssets: [asset], attachments: [attachment] }),
  )
  return { repository, item, audio, note }
}

describe('full archive export and import into a clean profile', () => {
  it('carries the records, audio and attachments, and a second import adds nothing', async () => {
    const source = await profileWithOneItem(`cesta-source-${Date.now()}`)
    const items = await source.repository.list()
    const project = seedProjects.find((candidate) => candidate.id === source.item.projectId)!
    const payloads = await collectBrowserPayloads(items, 'en')
    expect(payloads.assets).toHaveLength(1)
    expect(payloads.attachments).toHaveLength(1)
    const created = await createProjectBundle({
      bundleId: 'urn:uuid:019c0000-0000-7000-8000-000000000c01' as StableId,
      contentMode: 'complete',
      project,
      projectTemplate: seedProjectTemplates.find((t) => t.projectId === project.id)!,
      activities: seedActivities.filter((activity) => activity.projectId === project.id),
      items,
      ...payloads,
    })

    // A clean profile: no media and an empty archive under another database.
    await clearPersistedBrowserAudio()
    const assetId = source.item.audioAssets[0]!.id
    const attachmentId = source.item.attachments![0]!.id
    expect(await readBrowserMediaBlob(assetId)).toBeNull()
    expect(await readBrowserMediaBlob(attachmentId)).toBeNull()
    const target = new IndexedDbItemRepository(`cesta-target-${Date.now()}`, 'target-legacy', [])
    expect(await target.list()).toEqual([])

    const bundle = await readProjectBundle(created.bytes)
    const staged = await stageBundlePayloads(bundle)
    await importBundleItems(target, { ...bundle, items: staged.items })

    const imported = await target.list()
    expect(imported.map((item) => [item.id, item.title, item.revision])).toEqual([
      [source.item.id, source.item.title, source.item.revision],
    ])
    expect(imported[0]!.attachments?.[0]).toMatchObject({
      id: attachmentId,
      caption: 'Field note',
      storageUri: browserMediaUri(attachmentId),
    })
    expect(await readBlobBytes((await readBrowserMediaBlob(assetId))!)).toEqual(source.audio)
    expect(await readBlobBytes((await readBrowserMediaBlob(attachmentId))!)).toEqual(source.note)

    // Importing the same bundle again is accepted as identical content: still one Item.
    const again = await stageBundlePayloads(await readProjectBundle(created.bytes))
    await importBundleItems(target, { ...bundle, items: again.items })
    expect((await target.list()).map((item) => item.id)).toEqual([source.item.id])
  })
})
