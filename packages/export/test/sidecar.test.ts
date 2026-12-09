import { describe, expect, it } from 'vitest'
import {
  addEditRecipe,
  addMediaAttachment,
  createEditRecipe,
  createStableId,
  reviseListeningRecord,
  updateItem,
} from '@cesta/domain'
import { seedItems, seedUsers } from '@cesta/testing'
import {
  CESTA_ATTRIBUTION_PROFILE_FORMAT,
  CESTA_ATTRIBUTION_PROFILE_KEY,
  createPublicItemProjection,
  deserializeItemSidecar,
  serializeItemSidecar,
  SidecarValidationError,
  stringifyItemSidecar,
} from '../src/index.js'

describe('Cesta Item sidecars', () => {
  const mixed = seedItems.find((item) => item.derivedKind === 'mixed')!

  it('embeds a portable public attribution snapshot without private account fields', async () => {
    const profile = {
      userId: mixed.ownerUserId,
      actorId: seedUsers[0]!.actorId,
      username: 'admin',
      displayName: 'Cesta Admin',
      organization: 'Cesta',
      website: 'https://example.org/cesta',
    }
    const encoded = serializeItemSidecar(mixed, { attributionProfiles: [profile] })
    expect(encoded.custom_fields[CESTA_ATTRIBUTION_PROFILE_KEY]).toEqual({
      format: CESTA_ATTRIBUTION_PROFILE_FORMAT,
      profiles: [
        {
          user_id: profile.userId,
          actor_id: profile.actorId,
          username: 'admin',
          display_name: 'Cesta Admin',
          organization: 'Cesta',
          website: 'https://example.org/cesta',
        },
      ],
    })
    expect(JSON.stringify(encoded)).not.toContain('email')
    expect(
      (await deserializeItemSidecar(encoded)).customFields[CESTA_ATTRIBUTION_PROFILE_KEY],
    ).toEqual(encoded.custom_fields[CESTA_ATTRIBUTION_PROFILE_KEY])
  })

  it('preserves a complete aggregate through export and re-import', async () => {
    const encoded = serializeItemSidecar(mixed)
    const decoded = await deserializeItemSidecar(encoded)

    expect(decoded).toEqual(mixed)
    expect(encoded.audio_assets[0]?.sha256).toBe(mixed.audioAssets[0]?.sha256)
    expect(encoded.capture_events[0]?.location_id).toBe(
      mixed.locations.find((location) => location.role === 'capture')?.id,
    )
    expect(encoded.listening_records[0]?.location_id).toBe(
      mixed.locations.find((location) => location.role === 'listening')?.id,
    )
    expect(encoded.listening_records[0]?.annotations[0]).toMatchObject({
      listening_record_id: mixed.listeningRecords[0]?.id,
      start_ms: 15_100,
      end_ms: 23_200,
      epistemic_status: 'heard',
    })
    expect(decoded.listeningRecords[0]?.annotations[0]).toEqual(
      mixed.listeningRecords[0]?.annotations[0],
    )
  })

  it('opens the legacy native import rights shape and rewrites it canonically', async () => {
    const legacy = { ...serializeItemSidecar(mixed), rights: structuredClone(mixed.rights) }
    expect(await deserializeItemSidecar(legacy)).toEqual(mixed)
    expect(serializeItemSidecar(await deserializeItemSidecar(legacy)).rights).toEqual(
      serializeItemSidecar(mixed).rights,
    )
    await expect(
      deserializeItemSidecar({ ...legacy, rights: { ...legacy.rights, unexpected: true } }),
    ).rejects.toThrowError(SidecarValidationError)
  })

  it('emits deterministic human-readable JSON', () => {
    const text = stringifyItemSidecar(mixed)
    expect(text.endsWith('\n')).toBe(true)
    expect(JSON.parse(text)).toEqual(serializeItemSidecar(mixed))
    expect(text).toContain('"capture_events"')
  })

  it('round-trips linked human revisions without reusing annotation identifiers', async () => {
    const current = mixed.listeningRecords[0]!
    const revised = reviseListeningRecord(
      mixed,
      current.id,
      { body: 'A later human account with the earlier version preserved.' },
      mixed.revision,
      current.authorIdentityId,
      new Date('2026-08-11T13:00:00.000Z'),
    )
    const encoded = serializeItemSidecar(revised)
    const decoded = await deserializeItemSidecar(encoded)
    const encodedRevision = encoded.listening_records.at(-1)!
    const decodedRevision = decoded.listeningRecords.at(-1)!

    expect(encodedRevision).toMatchObject({
      authorship: 'human',
      revises_record_id: current.id,
      revision: current.revision + 1,
    })
    expect(decodedRevision).toEqual(revised.listeningRecords.at(-1))
    expect(decoded).toEqual(revised)
    expect(decodedRevision.annotations[0]?.id).not.toBe(current.annotations[0]?.id)
  })

  it('rejects an invalid imported sidecar before domain reconstruction', async () => {
    const invalid = structuredClone(serializeItemSidecar(mixed)) as unknown as Record<
      string,
      unknown
    >
    delete invalid.schema_version
    await expect(deserializeItemSidecar(invalid)).rejects.toThrowError(SidecarValidationError)
  })

  it('round-trips attachments, companion metadata, downloadPolicy, and EQ recipes while protecting private data in public projections', async () => {
    const withMeta = updateItem(
      mixed,
      {
        recordingCategory: 'soundscape',
        acousticEnvironment: 'rural',
        participants: ['Ana', 'Colectivo Río'],
        institutionalCode: 'SFL-2026-042',
        rights: {
          ...mixed.rights,
          rightsHolder: 'Private holder name',
          downloadPolicy: 'preview_only',
        },
      },
      mixed.revision,
      new Date(),
      createStableId(),
    )
    const withPublicAttachment = addMediaAttachment(withMeta, {
      id: createStableId(1_723_000_000_091),
      itemId: withMeta.id,
      kind: 'image',
      originalFilename: 'field-photo.jpg',
      storageUri: 'objects/sha256/aa/bb/photo.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 120_000,
      sha256: 'c'.repeat(64),
      width: 1280,
      height: 720,
      caption: 'Morning overlook',
      altText: 'Mist over the valley',
      isCover: true,
      order: 0,
      visibility: 'public',
      createdAt: '2026-08-09T14:00:00.000Z',
    })
    const withBothAttachments = addMediaAttachment(withPublicAttachment, {
      id: createStableId(1_723_000_000_092),
      itemId: withMeta.id,
      kind: 'document',
      originalFilename: 'consent-form.pdf',
      storageUri: 'objects/sha256/cc/dd/consent.pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 42_000,
      sha256: 'd'.repeat(64),
      order: 1,
      visibility: 'private',
      createdAt: '2026-08-09T14:01:00.000Z',
    })
    const eqRecipe = createEditRecipe(withBothAttachments, {
      sourceAssetId: withBothAttachments.audioAssets[0]!.id,
      name: 'Voice clarity',
      operations: [
        {
          type: 'eq',
          highpass: { enabled: true, frequencyHz: 85 },
          bands: [{ enabled: true, frequencyHz: 2800, gainDb: 3, q: 1.2 }],
          lowpass: { enabled: true, frequencyHz: 12_000 },
        },
      ],
      output: { container: 'wav', sampleRatePolicy: 'preserve', channelPolicy: 'preserve' },
      createdByUserId: withBothAttachments.ownerUserId,
    })
    const enriched = addEditRecipe(withBothAttachments, eqRecipe)

    const sidecar = serializeItemSidecar(enriched)
    expect(sidecar.recording_category).toBe('soundscape')
    expect(sidecar.acoustic_environment).toBe('rural')
    expect(sidecar.participants).toEqual(['Ana', 'Colectivo Río'])
    expect(sidecar.institutional_code).toBe('SFL-2026-042')
    expect(sidecar.rights.download_policy).toBe('preview_only')
    expect(sidecar.attachments).toHaveLength(2)

    const decoded = await deserializeItemSidecar(JSON.parse(stringifyItemSidecar(enriched)))
    expect(decoded).toEqual(enriched)

    const projection = createPublicItemProjection(enriched)
    expect(projection.recordingCategory).toBe('soundscape')
    expect(projection.acousticEnvironment).toBe('rural')
    expect(projection.rights.downloadPolicy).toBe('preview_only')
    expect(projection.attachments).toHaveLength(1)
    expect(projection.attachments?.[0]?.caption).toBe('Morning overlook')
    expect(JSON.stringify(projection)).not.toContain('Private holder name')
    expect(JSON.stringify(projection)).not.toContain('consent-form.pdf')
  })
})
