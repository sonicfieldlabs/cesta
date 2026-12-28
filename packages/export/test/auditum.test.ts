import { describe, expect, it } from 'vitest'
import {
  addListeningRecord,
  assertValidItem,
  assertValidListeningScore,
  createStableId,
  type AudioAsset,
  type Item,
  type ListeningRecord,
  type ListeningScore,
  type Location,
  type WorkstationNote,
} from '@cesta/domain'
import { cloneSeedItems, seedIds, seedWorkspace } from '@cesta/testing'
import {
  AUDITUM_PRIVATE_LISTENING_AUDIENCE,
  AUDITUM_PRIVATE_PLACE_AUDIENCE,
  CESTA_AUDITUM_PROFILE,
  auditumCollectionToCestaScore,
  auditumToCestaItem,
  canonicalizeJcs,
  cestaItemToAuditumBundleInput,
  cestaScoreToAuditumCollection,
  computeAuditumDisclosureId,
  computeAuditumLayerId,
  parseAuditumCollection,
  sha256Hex,
  stringifyAuditumCollection,
  type AuditumBundleInput,
  type AuditumDisclosure,
  type AuditumLayer,
  type AuditumManifest,
  type Sha256Ref,
  type UnpackedAuditumLike,
} from '../src/index.js'

const BASE_TIME = new Date('2026-08-15T14:30:00.000Z')

function makeSyntheticWav(byteLength = 192): Uint8Array {
  const wav = new Uint8Array(byteLength)
  wav.set(new TextEncoder().encode('RIFF'), 0)
  const view = new DataView(wav.buffer)
  view.setUint32(4, byteLength - 8, true)
  wav.set(new TextEncoder().encode('WAVEfmt '), 8)
  for (let index = 16; index < byteLength; index += 1) {
    wav[index] = (index * 17) & 0xff
  }
  return wav
}

async function toUnpackedAuditum(input: AuditumBundleInput): Promise<UnpackedAuditumLike> {
  const layers = new Map<Sha256Ref, AuditumLayer>()
  const layerIds: Sha256Ref[] = []
  for (const layer of input.layers) {
    const { id } = await computeAuditumLayerId(layer)
    layers.set(id, layer)
    layerIds.push(id)
  }
  const disclosures = new Map<Sha256Ref, AuditumDisclosure>()
  for (const disclosure of input.disclosures ?? []) {
    const { id } = await computeAuditumDisclosureId(disclosure)
    disclosures.set(id, disclosure)
  }
  const entries = new Map<string, Uint8Array>()
  if (input.mediaFiles instanceof Map) {
    for (const [path, bytes] of input.mediaFiles.entries()) {
      entries.set(path, bytes)
    }
  } else if (input.mediaFiles) {
    for (const [path, bytes] of Object.entries(input.mediaFiles)) {
      entries.set(path, bytes)
    }
  }
  const genesisId = input.genesisId ?? layerIds[0]!
  const headIds = input.headIds ?? [layerIds.at(-1)!]
  const manifest: AuditumManifest = {
    format: 'auditum/1',
    spec_revision: input.specRevision,
    profiles: input.profiles ?? [],
    required_profiles: input.requiredProfiles ?? [],
    genesis_id: genesisId,
    head_ids: headIds,
    logical_ids: input.logicalIds ?? [],
    projection: input.projection,
    media: input.media,
    entries: {},
  }
  return { manifest, layers, disclosures, entries }
}

async function buildItemFixture(): Promise<{ item: Item; wavBytes: Uint8Array }> {
  const wavBytes = makeSyntheticWav(192)
  const wavSha = await sha256Hex(wavBytes)
  const base = cloneSeedItems()[0]!
  const primaryAsset: AudioAsset = {
    ...base.audioAssets[0]!,
    fileSizeBytes: wavBytes.byteLength,
    sha256: wavSha,
    durationMs: 24_000,
    sampleRateHz: 48_000,
    channels: 2,
  }
  const blurredCaptureLoc: Location = {
    ...base.locations[0]!,
    role: 'capture',
    geometry: { type: 'Point', coordinates: [-75.786123, 5.793456] },
    label: 'EXACT PRIVATE CANAL GATE',
    privacy: 'blurred',
    municipality: 'Jericó',
    administrativeArea: 'Antioquia',
    countryCode: 'CO',
  }
  let item: Item = assertValidItem({
    ...base,
    audioAssets: [primaryAsset],
    locations: [blurredCaptureLoc, ...base.locations.slice(1)],
    listeningRecords: base.listeningRecords.map((record) => ({
      ...record,
      visibility: 'public' as const,
    })),
  })
  const privateListening: ListeningRecord = {
    id: createStableId(BASE_TIME.getTime() + 50),
    itemId: item.id,
    target: { type: 'asset', assetId: primaryAsset.id },
    authorIdentityId: base.listeningRecords[0]!.authorIdentityId,
    actorKind: 'human',
    authorship: 'human',
    title: 'Private field note',
    body: 'PRIVATE-FIELD-DIARY-SENTINEL heard behind exact gate.',
    language: 'en',
    visibility: 'private',
    epistemicSummary: ['heard'],
    statements: [],
    annotations: [],
    customFields: {},
    createdAt: BASE_TIME.toISOString(),
    updatedAt: BASE_TIME.toISOString(),
    revision: 1,
  }
  item = addListeningRecord(item, privateListening, BASE_TIME)
  return { item, wavBytes }
}

describe('@cesta/export Auditum Record integration', () => {
  it('exports and re-imports Item sidecar and embedded Auditum bundles while isolating disclosures', async () => {
    const { item, wavBytes } = await buildItemFixture()

    // 1. Lightweight sidecar export (external cas:sha256 resolver, projection: thin)
    const sidecarBundle = await cestaItemToAuditumBundleInput(item, undefined, {
      mode: 'sidecar',
    })
    expect(sidecarBundle.projection).toBe('thin')
    expect(sidecarBundle.profiles).toContain(CESTA_AUDITUM_PROFILE)
    expect(sidecarBundle.media[0]?.status).toBe('external')

    // Public layers must never leak exact GPS or private listening diary text
    const publicLayersJson = JSON.stringify(sidecarBundle.layers)
    expect(publicLayersJson).not.toContain('-75.786123')
    expect(publicLayersJson).not.toContain('EXACT PRIVATE CANAL GATE')
    expect(publicLayersJson).not.toContain('PRIVATE-FIELD-DIARY-SENTINEL')

    // Isolated disclosures carry private_place and private_listening audiences
    const audiences = new Set((sidecarBundle.disclosures ?? []).map((d) => d.audience))
    expect(audiences.has(AUDITUM_PRIVATE_PLACE_AUDIENCE)).toBe(true)
    expect(audiences.has(AUDITUM_PRIVATE_LISTENING_AUDIENCE)).toBe(true)

    // 2. Embedded export (projection: full) round-trips Item and verified audio bytes
    const embeddedBundle = await cestaItemToAuditumBundleInput(item, wavBytes, {
      mode: 'embedded',
    })
    expect(embeddedBundle.projection).toBe('full')
    expect(embeddedBundle.media[0]?.status).toBe('embedded')

    const imported = await auditumToCestaItem(await toUnpackedAuditum(embeddedBundle))
    expect(imported.isCestaOrigin).toBe(true)
    expect(imported.item.id).toBe(item.id)
    expect(imported.mediaBytesByAssetId.get(item.audioAssets[0]!.id)).toEqual(wavBytes)
    expect(
      imported.item.listeningRecords.some((r) => r.body.includes('PRIVATE-FIELD-DIARY-SENTINEL')),
    ).toBe(true)
  })

  it('exports, serializes, parses, and re-imports Listening Scores as auditum.collection/1', async () => {
    const { item } = await buildItemFixture()
    const asset = item.audioAssets[0]!
    const publicListening = item.listeningRecords.find((r) => r.visibility === 'public')!
    const scoreId = createStableId(BASE_TIME.getTime() + 100)
    const textTrackId = createStableId(BASE_TIME.getTime() + 101)
    const listeningTrackId = createStableId(BASE_TIME.getTime() + 102)
    const soundTrackId = createStableId(BASE_TIME.getTime() + 103)
    const volumeLaneId = createStableId(BASE_TIME.getTime() + 104)
    const noteId = createStableId(BASE_TIME.getTime() + 105)
    const textCueId = createStableId(BASE_TIME.getTime() + 106)

    const note: WorkstationNote = {
      id: noteId,
      workspaceId: seedWorkspace.id,
      projectId: item.projectId,
      title: 'Canal attention cue',
      body: 'Listen for water resonance under the stone arch.',
      language: 'en',
      tags: ['fieldwork'],
      createdByUserId: seedIds.userAna,
      createdAt: BASE_TIME.toISOString(),
      updatedAt: BASE_TIME.toISOString(),
      revision: 1,
    }

    const score: ListeningScore = assertValidListeningScore({
      id: scoreId,
      workspaceId: seedWorkspace.id,
      projectId: item.projectId,
      title: 'Canal Study Score',
      description: 'Sound, listening account, note, and coded silence.',
      durationMs: 20_000,
      tracks: [
        {
          id: textTrackId,
          scoreId,
          kind: 'text',
          name: 'Field Notes',
          order: 0,
          cues: [
            {
              id: textCueId,
              trackId: textTrackId,
              kind: 'text',
              order: 0,
              startMs: 1_000,
              durationMs: 5_000,
              noteId: note.id,
            },
          ],
        },
        {
          id: listeningTrackId,
          scoreId,
          kind: 'listening',
          name: 'Listening Account',
          order: 1,
          cues: [
            {
              id: createStableId(BASE_TIME.getTime() + 107),
              trackId: listeningTrackId,
              kind: 'listening',
              order: 0,
              startMs: 2_000,
              durationMs: 6_000,
              listeningRecordId: publicListening.id,
            },
          ],
        },
        {
          id: soundTrackId,
          scoreId,
          kind: 'sound',
          name: 'Main Field Recording',
          order: 2,
          mixer: { gainDb: -2, pan: -0.1, muted: false, solo: false },
          automationLanes: [
            {
              id: volumeLaneId,
              trackId: soundTrackId,
              parameter: 'volume',
              interpolation: 'linear',
              order: 0,
              points: [
                {
                  id: createStableId(BASE_TIME.getTime() + 108),
                  laneId: volumeLaneId,
                  order: 0,
                  timeMs: 0,
                  value: -6,
                },
                {
                  id: createStableId(BASE_TIME.getTime() + 109),
                  laneId: volumeLaneId,
                  order: 1,
                  timeMs: 10_000,
                  value: 0,
                },
              ],
            },
          ],
          cues: [
            {
              id: createStableId(BASE_TIME.getTime() + 110),
              trackId: soundTrackId,
              kind: 'sound',
              order: 0,
              startMs: 0,
              durationMs: 12_000,
              audioAssetId: asset.id,
              sourceStartMs: 0,
              sourceEndMs: 12_000,
              fadeIn: { durationMs: 250, curve: 'linear' },
              fadeOut: { durationMs: 500, curve: 'linear' },
            },
          ],
        },
      ],
      codedSilences: [
        {
          id: createStableId(BASE_TIME.getTime() + 111),
          scoreId,
          kind: 'coded_silence',
          label: 'Intentional pause',
          order: 0,
          startMs: 12_000,
          durationMs: 4_000,
        },
      ],
      createdByUserId: seedIds.userAna,
      createdAt: BASE_TIME.toISOString(),
      updatedAt: BASE_TIME.toISOString(),
      revision: 1,
    })

    const itemBundle = await cestaItemToAuditumBundleInput(item, undefined, { mode: 'sidecar' })
    const encId = (await computeAuditumLayerId(itemBundle.layers[0]!)).id
    const headId = (await computeAuditumLayerId(itemBundle.layers.at(-1)!)).id
    const absentGenesisId: Sha256Ref = `sha256:${'a'.repeat(64)}`

    const collection = await cestaScoreToAuditumCollection(score, {
      assets: {
        [asset.id]: { genesisId: encId, headIds: [headId], mediaId: 'm0', durationMs: 24_000 },
      },
      listeningRecords: {
        [publicListening.id]: {
          genesisId: encId,
          headIds: [headId],
          layerId: headId,
          text: publicListening.body,
        },
      },
      notes: { [note.id]: note },
      additionalMembers: [
        {
          genesisId: absentGenesisId,
          status: 'forgotten',
          absenceReason: 'Withdrawn from local archive under retention policy.',
          role: 'sound',
        },
      ],
    })

    expect(collection.collection_kind).toBe('listening_score')
    expect(collection.missing_member_policy).toBe('surface_absence')

    const prettyText = stringifyAuditumCollection(collection)
    expect(prettyText.endsWith('\n')).toBe(true)
    const jcsText = stringifyAuditumCollection(collection, { canonical: true })
    expect(jcsText).toBe(canonicalizeJcs(collection))

    const parsed = parseAuditumCollection(prettyText)
    expect(parsed).toEqual(collection)

    const imported = await auditumCollectionToCestaScore(parsed, {
      workspaceId: seedWorkspace.id,
      projectId: item.projectId,
      assetIdByMember: { [`${encId}:m0`]: asset.id },
      listeningRecordIdByMember: { [headId]: publicListening.id },
      noteIdByCue: { [textCueId]: note.id },
    })

    expect(imported.collectionKind).toBe('listening_score')
    expect(imported.score.title).toBe(score.title)
    expect(imported.score.codedSilences).toHaveLength(1)
    expect(imported.absentMembers).toEqual([
      {
        genesisId: absentGenesisId,
        status: 'forgotten',
        absenceReason: 'Withdrawn from local archive under retention policy.',
      },
    ])

    // Fail closed on malformed JSON or unsupported collection schema
    expect(() => parseAuditumCollection('{not-json')).toThrow(/Invalid Auditum collection JSON/)
    expect(() => parseAuditumCollection(JSON.stringify({ schema: 'other/1' }))).toThrow(
      /Unsupported collection schema/,
    )
  })
})
