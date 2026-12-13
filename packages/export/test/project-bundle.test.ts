import { describe, expect, it } from 'vitest'
import {
  cloneSeedItems,
  seedActivities,
  seedIds,
  seedProjects,
  seedProjectTemplates,
  seedUsers,
} from '@cesta/testing'
import type { AudioAsset, Item, MediaAttachment, StableId } from '@cesta/domain'
import {
  ProjectBundleValidationError,
  createProjectBundle,
  createPublicItemProjection,
  createPublicProjectDataset,
  createStaticPublicDatasetArchive,
  createZip,
  importProjectBundle,
  projectBundlePayload,
  readProjectBundle,
  readZip,
  sha256,
  verifyStaticPublicDatasetArchive,
} from '../src/index.js'

const bundleId = 'urn:uuid:019c0000-0000-7000-8000-000000000900' as StableId

async function itemWithSmallAsset(): Promise<{ item: Item; asset: AudioAsset; bytes: Uint8Array }> {
  const item = cloneSeedItems().find((candidate) => candidate.id === seedIds.itemWater)!
  const original = item.audioAssets[0]!
  const bytes = new TextEncoder().encode('cesta-portable-audio-fixture')
  const asset = {
    ...original,
    fileSizeBytes: bytes.byteLength,
    sha256: await sha256(bytes),
  }
  return { item: { ...item, audioAssets: [asset] }, asset, bytes }
}

async function attachmentFor(
  item: Item,
): Promise<{ attachment: MediaAttachment; bytes: Uint8Array }> {
  const bytes = new TextEncoder().encode('cesta-portable-sketch-fixture')
  const attachment: MediaAttachment = {
    id: 'urn:uuid:019c0000-0000-7000-8000-000000000910' as StableId,
    itemId: item.id,
    kind: 'sketch',
    originalFilename: 'sketch.png',
    storageUri: 'browser-idb://urn:uuid:019c0000-0000-7000-8000-000000000910',
    mimeType: 'image/png',
    fileSizeBytes: bytes.byteLength,
    sha256: await sha256(bytes),
    order: 0,
    visibility: 'project',
    createdAt: '2026-08-10T19:00:00.000Z',
  }
  return { attachment, bytes }
}

describe('Cesta portable project bundles', () => {
  it('includes project-level public attribution even when the project has no Items', async () => {
    const project = seedProjects[0]!
    const profile = {
      userId: seedUsers[0]!.id,
      actorId: seedUsers[0]!.actorId,
      username: 'admin',
      displayName: 'Cesta Admin',
    }
    const created = await createProjectBundle({
      bundleId,
      contentMode: 'metadata_only',
      project,
      projectTemplate: seedProjectTemplates.find(
        (candidate) => candidate.projectId === project.id,
      )!,
      activities: [],
      items: [],
      attributionProfiles: [profile],
    })
    const attribution = JSON.parse(
      new TextDecoder().decode(created.files['metadata/attribution.json']),
    ) as Record<string, unknown>
    expect(attribution).toMatchObject({
      format: 'cesta-attribution-profiles@0.1',
      profiles: [
        {
          user_id: profile.userId,
          actor_id: profile.actorId,
          username: 'admin',
          display_name: 'Cesta Admin',
        },
      ],
    })
  })

  it('round-trips a complete project into a clean target with stable IDs and checksums', async () => {
    const { item: bare, asset, bytes } = await itemWithSmallAsset()
    const { attachment, bytes: attachmentBytes } = await attachmentFor(bare)
    const item: Item = { ...bare, attachments: [attachment] }
    const project = seedProjects.find((candidate) => candidate.id === item.projectId)!
    const template = seedProjectTemplates.find(
      (candidate) => candidate.projectId === item.projectId,
    )!
    const activities = seedActivities.filter((activity) => activity.projectId === item.projectId)
    const created = await createProjectBundle({
      bundleId,
      exportedAt: '2026-08-10T20:00:00.000Z',
      contentMode: 'complete',
      project,
      projectTemplate: template,
      activities,
      items: [item],
      assets: [{ assetId: asset.id, bytes }],
      attachments: [{ attachmentId: attachment.id, bytes: attachmentBytes }],
    })

    let committed = false
    const imported = await importProjectBundle(created.bytes, {
      async findConflictingIds() {
        return []
      },
      async commit(bundle) {
        committed = true
        expect(bundle.project.id).toBe(project.id)
      },
    })

    expect(committed).toBe(true)
    expect(imported.identity.ids).toContain(item.id)
    expect(imported.identity.assetChecksums).toEqual([{ id: asset.id, sha256: asset.sha256 }])
    expect(imported.items[0]).toEqual(item)
    expect(imported.descriptor.omitted_asset_ids).toEqual([])
    expect(imported.descriptor.omitted_attachment_ids).toEqual([])
    expect(imported.identity.attachmentChecksums).toEqual([
      { id: attachment.id, sha256: attachment.sha256 },
    ])
    expect(projectBundlePayload(imported, 'asset', asset.id)).toEqual(bytes)
    expect(projectBundlePayload(imported, 'attachment', attachment.id)).toEqual(attachmentBytes)
    expect(imported.descriptor.manifest.find((entry) => entry.kind === 'attachment')).toMatchObject(
      {
        item_id: item.id,
        attachment_id: attachment.id,
        path: `data/${item.id.slice('urn:uuid:'.length)}/attachments/${attachment.id.slice('urn:uuid:'.length)}/sketch.png`,
      },
    )
    await expect(
      createProjectBundle({
        bundleId,
        contentMode: 'complete',
        project,
        projectTemplate: template,
        activities,
        items: [item],
        assets: [{ assetId: asset.id, bytes }],
      }),
    ).rejects.toThrow('missing 1 attachments')
    await expect(
      importProjectBundle(created.bytes, {
        acceptsAssetPayloads: false,
        async findConflictingIds() {
          throw new Error('An unsupported bundle must stop before checking the destination.')
        },
        async commit() {
          throw new Error('An unsupported bundle must never reach the commit boundary.')
        },
      }),
    ).rejects.toThrow('This destination can only import Project metadata.')
  })

  it('preflights conflicts and checksum failures before committing', async () => {
    const { item, asset, bytes } = await itemWithSmallAsset()
    const project = seedProjects.find((candidate) => candidate.id === item.projectId)!
    const created = await createProjectBundle({
      bundleId,
      exportedAt: '2026-08-10T20:00:00.000Z',
      contentMode: 'complete',
      project,
      projectTemplate: seedProjectTemplates.find(
        (candidate) => candidate.projectId === project.id,
      )!,
      activities: seedActivities.filter((activity) => activity.projectId === project.id),
      items: [item],
      assets: [{ assetId: asset.id, bytes }],
    })
    let commits = 0
    await expect(
      importProjectBundle(created.bytes, {
        async findConflictingIds() {
          return [item.id]
        },
        async commit() {
          commits += 1
        },
      }),
    ).rejects.toBeInstanceOf(ProjectBundleValidationError)
    expect(commits).toBe(0)

    const files = await readZip(created.bytes)
    const assetPath = created.descriptor.manifest.find((entry) => entry.asset_id === asset.id)!.path
    files[assetPath] = new TextEncoder().encode('tampered')
    await expect(readProjectBundle(await createZip(files))).rejects.toThrow('wrong size')
  })

  it('leaves the target unchanged when canceled after conflict preflight', async () => {
    const project = seedProjects[0]!
    const created = await createProjectBundle({
      bundleId,
      contentMode: 'metadata_only',
      project,
      projectTemplate: seedProjectTemplates.find(
        (candidate) => candidate.projectId === project.id,
      )!,
      activities: [],
      items: [],
    })
    const controller = new AbortController()
    let committed = false
    await expect(
      importProjectBundle(
        created.bytes,
        {
          async findConflictingIds() {
            controller.abort()
            return []
          },
          async commit() {
            committed = true
          },
        },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(committed).toBe(false)
  })

  it('marks intentionally metadata-only packages without pretending binaries were verified', async () => {
    const { item, asset } = await itemWithSmallAsset()
    const project = seedProjects.find((candidate) => candidate.id === item.projectId)!
    const created = await createProjectBundle({
      bundleId,
      contentMode: 'metadata_only',
      project,
      projectTemplate: seedProjectTemplates.find(
        (candidate) => candidate.projectId === project.id,
      )!,
      activities: seedActivities.filter((activity) => activity.projectId === project.id),
      items: [item],
    })
    const imported = await readProjectBundle(created.bytes)
    expect(imported.descriptor.omitted_asset_ids).toEqual([asset.id])
    expect(imported.descriptor.omitted_attachment_ids).toEqual([])
  })

  it('lists attachments left out of a metadata-only bundle and imports them as references', async () => {
    const { item: bare } = await itemWithSmallAsset()
    const { attachment } = await attachmentFor(bare)
    const item: Item = { ...bare, attachments: [attachment] }
    const project = seedProjects.find((candidate) => candidate.id === item.projectId)!
    const created = await createProjectBundle({
      bundleId,
      contentMode: 'metadata_only',
      project,
      projectTemplate: seedProjectTemplates.find(
        (candidate) => candidate.projectId === project.id,
      )!,
      activities: seedActivities.filter((activity) => activity.projectId === project.id),
      items: [item],
    })
    const imported = await readProjectBundle(created.bytes, { acceptsAssetPayloads: false })
    expect(imported.descriptor.omitted_attachment_ids).toEqual([attachment.id])
    expect(imported.items[0]?.attachments).toEqual([attachment])
    expect(projectBundlePayload(imported, 'attachment', attachment.id)).toBeUndefined()
  })

  it('preserves Activity defaultRights.downloadPolicy across Project Bundle round-trips', async () => {
    const { item } = await itemWithSmallAsset()
    const project = seedProjects.find((candidate) => candidate.id === item.projectId)!
    const baseActivity = seedActivities.find((activity) => activity.projectId === project.id)!
    const activityWithPolicy = {
      ...baseActivity,
      defaultRights: {
        ...baseActivity.defaultRights,
        downloadPolicy: 'preview_only' as const,
      },
    }
    const created = await createProjectBundle({
      bundleId,
      contentMode: 'metadata_only',
      project,
      projectTemplate: seedProjectTemplates.find(
        (candidate) => candidate.projectId === project.id,
      )!,
      activities: [activityWithPolicy],
      items: [item],
    })
    const imported = await readProjectBundle(created.bytes, { acceptsAssetPayloads: false })
    expect(imported.activities[0]?.defaultRights?.downloadPolicy).toBe('preview_only')
  })
})

describe('Cesta public datasets', () => {
  it('contains only publication geometry and explicitly allowed derivatives', async () => {
    const source = cloneSeedItems().find((candidate) => candidate.id === seedIds.itemWater)!
    const previewBytes = new TextEncoder().encode('public-preview')
    const preview: AudioAsset = {
      ...source.audioAssets[0]!,
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000701',
      role: 'web_preview',
      sourceAssetId: source.audioAssets[0]!.id,
      originalFilename: 'preview.ogg',
      storageUri: 'objects/sha256/public-preview',
      mimeType: 'audio/ogg',
      fileSizeBytes: previewBytes.byteLength,
      sha256: await sha256(previewBytes),
    }
    const privateDerivative: AudioAsset = {
      ...preview,
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000702',
      role: 'edited_derivative',
    }
    const published: Item = {
      ...source,
      status: 'published',
      visibility: 'public',
      publishedAt: '2026-08-10T20:00:00.000Z',
      audioAssets: [...source.audioAssets, preview, privateDerivative],
      rights: {
        ...source.rights,
        publicationAllowed: true,
        consentStatus: 'granted',
        rightsHolder: 'Private holder name',
      },
    }
    const projection = createPublicItemProjection(published)
    const sourceLocation = published.locations[0]!
    expect(projection.audioAssets.map((asset) => asset.role)).toEqual(['web_preview'])
    expect(projection.locations[0]?.publicGeometry).not.toEqual(sourceLocation.publicGeometry)
    expect(projection.locations[0]?.publicGeometry).not.toEqual(sourceLocation.geometry)
    expect(projection.locations[0]?.label).toBe('Generalized location')
    expect(JSON.stringify(projection)).not.toContain('Private holder name')
    expect(JSON.stringify(projection)).not.toContain(sourceLocation.geometry!.coordinates.join(','))

    const project = seedProjects.find((candidate) => candidate.id === published.projectId)!
    const dataset = createPublicProjectDataset(project, [projection], '2026-08-10T20:00:00.000Z')
    const archive = await createStaticPublicDatasetArchive(dataset)
    expect(await verifyStaticPublicDatasetArchive(archive.bytes)).toEqual(dataset)

    // The Item-level rights policy tightens every location before publication.
    const withheld = createPublicItemProjection({
      ...published,
      rights: { ...published.rights, publicLocationPolicy: 'hidden' },
    })
    expect(withheld.locations).toEqual([])
    const generalized = createPublicItemProjection({
      ...published,
      locations: published.locations.map((location) => ({ ...location, privacy: 'exact' })),
      rights: { ...published.rights, publicLocationPolicy: 'blurred' },
    })
    expect(generalized.locations[0]?.privacy).toBe('blurred')
    expect(generalized.locations[0]?.publicGeometry).not.toEqual(
      projection.locations[0]?.publicGeometry,
    )
    expect(generalized.locations[0]?.publicGeometry).not.toEqual(published.locations[0]?.geometry)
  })
})
