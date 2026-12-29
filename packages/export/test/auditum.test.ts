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
  type AuditumCollection,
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

  it('rejects invalid policy_ref, orientation_sha256, null status, unknown properties, child_collections, signatures, and duplicate keys', () => {
    const validBase = (): AuditumCollection => ({
      schema: 'auditum.collection/1',
      collection_id: 'urn:cesta:collection:audit-regression',
      collection_kind: 'constellation',
      missing_member_policy: 'surface_absence',
      title: 'Strict validation fixture',
      created_at: '2026-08-15T14:30:00Z',
      members: [
        {
          genesis_id: `sha256:${'1'.repeat(64)}`,
          status: 'present',
          head_ids: [`sha256:${'2'.repeat(64)}`],
        },
      ],
      ties: [
        {
          from_genesis_id: `sha256:${'1'.repeat(64)}`,
          to_genesis_id: `sha256:${'1'.repeat(64)}`,
          relation_type: 'references',
        },
      ],
      moves: [
        {
          move_id: 'm1',
          role: 'listening',
          timestamp: '2026-08-15T14:31:00Z',
          genesis_id: `sha256:${'1'.repeat(64)}`,
        },
      ],
      score_tracks: [
        {
          track_id: 't1',
          kind: 'sound',
          cues: [
            {
              cue_id: 'c1',
              start_ms: 0,
              end_ms: 1000,
              member_genesis_id: `sha256:${'1'.repeat(64)}`,
              automation: [{ parameter: 'gain_db', points: [{ at_ms: 0, value: 0 }] }],
            },
          ],
        },
      ],
      policy_ref: {
        policy_id: 'urn:cesta:policy:default',
        policy_sha256: 'a'.repeat(64),
        policy_profile_sha256: 'b'.repeat(64),
        content_included: false,
      },
      orientation_sha256: 'c'.repeat(64),
      child_collections: [
        {
          collection_id: 'urn:cesta:collection:child-1',
          sha256: 'd'.repeat(64),
          member_count: 1,
          resolver_uri: `cas:sha256:${'d'.repeat(64)}`,
        },
      ],
    })

    const expectBothReject = (mutate: (doc: Record<string, unknown>) => void, pattern: RegExp) => {
      const candidate = validBase() as unknown as Record<string, unknown>
      mutate(candidate)
      expect(() => stringifyAuditumCollection(candidate as unknown as AuditumCollection)).toThrow(
        pattern,
      )
      expect(() => parseAuditumCollection(JSON.stringify(candidate))).toThrow(pattern)
    }

    // Valid fixture round-trips cleanly
    expect(parseAuditumCollection(stringifyAuditumCollection(validBase()))).toEqual(validBase())

    // 1. Invalid policy_ref cases
    expectBothReject((d) => {
      d.policy_ref = null
    }, /policy_ref must be an object/)
    expectBothReject((d) => {
      d.policy_ref = {
        policy_id: '',
        policy_sha256: 'a'.repeat(64),
        content_included: false,
      }
    }, /policy_ref\.policy_id/)
    expectBothReject((d) => {
      d.policy_ref = {
        policy_id: 'urn:p',
        policy_sha256: 'A'.repeat(64),
        content_included: false,
      }
    }, /policy_ref\.policy_sha256/)
    expectBothReject((d) => {
      d.policy_ref = {
        policy_id: 'urn:p',
        policy_sha256: 'a'.repeat(64),
        policy_profile_sha256: 'not-hex',
        content_included: false,
      }
    }, /policy_ref\.policy_profile_sha256/)
    expectBothReject((d) => {
      d.policy_ref = {
        policy_id: 'urn:p',
        policy_sha256: 'a'.repeat(64),
        content_included: true,
      }
    }, /content_included must be false/)
    expectBothReject((d) => {
      d.policy_ref = {
        policy_id: 'urn:p',
        policy_sha256: 'a'.repeat(64),
        content_included: false,
        extra_field: 'nope',
      }
    }, /Unknown property 'extra_field' on collection policy_ref/)

    // 2. Malformed orientation_sha256
    for (const badOrient of ['A'.repeat(64), `sha256:${'a'.repeat(64)}`, 'abc123', null, 12345]) {
      expectBothReject((d) => {
        d.orientation_sha256 = badOrient
      }, /orientation_sha256/)
    }

    // 3. Null or invalid member status (and null missing_member_policy / ties / moves / tracks)
    expectBothReject((d) => {
      ;(d.members as Array<Record<string, unknown>>)[0]!.status = null
    }, /Unsupported member status: null/)
    expectBothReject((d) => {
      ;(d.members as Array<Record<string, unknown>>)[0]!.status = 'archived'
    }, /Unsupported member status: archived/)
    expectBothReject((d) => {
      d.missing_member_policy = null
    }, /Unsupported missing_member_policy/)
    expectBothReject((d) => {
      d.ties = null
    }, /ties must be an array/)

    // 4. Unknown properties on top-level and every nested object shape
    expectBothReject((d) => {
      d.unexpected_top = true
    }, /Unknown property 'unexpected_top' on collection\./)
    expectBothReject((d) => {
      ;(d.members as Array<Record<string, unknown>>)[0]!.extra = 1
    }, /Unknown property 'extra' on collection member/)
    expectBothReject((d) => {
      ;(d.ties as Array<Record<string, unknown>>)[0]!.extra = 1
    }, /Unknown property 'extra' on collection tie/)
    expectBothReject((d) => {
      ;(d.moves as Array<Record<string, unknown>>)[0]!.extra = 1
    }, /Unknown property 'extra' on collection move/)
    expectBothReject((d) => {
      ;(d.score_tracks as Array<Record<string, unknown>>)[0]!.extra = 1
    }, /Unknown property 'extra' on score track/)
    expectBothReject((d) => {
      ;(
        (d.score_tracks as Array<Record<string, unknown>>)[0]!.cues as Array<
          Record<string, unknown>
        >
      )[0]!.extra = 1
    }, /Unknown property 'extra' on cue in track t1/)
    expectBothReject((d) => {
      ;(d.child_collections as Array<Record<string, unknown>>)[0]!.extra = 1
    }, /Unknown property 'extra' on child_collections entry/)

    // Invalid child_collections[] entries
    expectBothReject((d) => {
      d.child_collections = []
    }, /child_collections must be a non-empty array/)
    expectBothReject((d) => {
      d.child_collections = [{ collection_id: 'c', sha256: 'bad' }]
    }, /Invalid sha256 on child collection/)
    expectBothReject((d) => {
      d.child_collections = [
        {
          collection_id: 'c',
          sha256: 'd'.repeat(64),
          resolver_uri: `cas:sha256:${'e'.repeat(64)}`,
        },
      ]
    }, /Unsafe resolver_uri on child collection/)

    // Invalid signature structure and target_layer_id binding
    expectBothReject((d) => {
      d.signature = {
        schema: 'auditum.signature/1',
        alg: 'Ed25519',
        target_layer_id: `sha256:${'f'.repeat(64)}`,
        public_key: 'A'.repeat(43),
        key_fingerprint: '0'.repeat(16),
        signature: 'A'.repeat(86),
        signed_at: '2026-08-15T14:32:00Z',
      }
    }, /fingerprint mismatch/)
    expectBothReject((d) => {
      d.signature = {
        schema: 'auditum.signature/1',
        alg: 'Ed25519',
        target_layer_id: `sha256:${'f'.repeat(64)}`,
        public_key: 'A'.repeat(43),
        key_fingerprint: 'f40826c2f5df96f7',
        signature: 'A'.repeat(86),
        signed_at: '2026-08-15T14:32:00Z',
        extra_sig: true,
      }
    }, /Unknown property 'extra_sig' on collection signature/)
    // Compute genuine fingerprint for 32 zero bytes to exercise target_layer_id mismatch
    const zeroPubB64Url = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    const zeroSigB64Url = 'A'.repeat(86)
    expectBothReject((d) => {
      d.signature = {
        schema: 'auditum.signature/1',
        alg: 'Ed25519',
        target_layer_id: `sha256:${'f'.repeat(64)}`,
        public_key: zeroPubB64Url,
        key_fingerprint: '66687aadf862bd77',
        signature: zeroSigB64Url,
        signed_at: '2026-08-15T14:32:00Z',
      }
    }, /does not match canonical collection digest/)

    // 5. Duplicate JSON keys at top-level, nested member, ext, and Unicode-escaped form
    const dupTop = `{"schema":"auditum.collection/1","collection_id":"c1","title":"A","title":"B","created_at":"2026-08-15T14:30:00Z","members":[{"genesis_id":"sha256:${'1'.repeat(64)}","head_ids":["sha256:${'2'.repeat(64)}"]}]}`
    expect(() => parseAuditumCollection(dupTop)).toThrow(/Duplicate JSON object key "title"/)

    const dupEscaped = `{"schema":"auditum.collection/1","collection_id":"c1","title":"A","\\u0074itle":"B","created_at":"2026-08-15T14:30:00Z","members":[{"genesis_id":"sha256:${'1'.repeat(64)}","head_ids":["sha256:${'2'.repeat(64)}"]}]}`
    expect(() => parseAuditumCollection(dupEscaped)).toThrow(/Duplicate JSON object key "title"/)

    const dupNested = `{"schema":"auditum.collection/1","collection_id":"c1","title":"A","created_at":"2026-08-15T14:30:00Z","members":[{"genesis_id":"sha256:${'1'.repeat(64)}","status":"present","status":"forgotten","head_ids":["sha256:${'2'.repeat(64)}"]}]}`
    expect(() => parseAuditumCollection(dupNested)).toThrow(/Duplicate JSON object key "status"/)

    const dupDeep = `{"schema":"auditum.collection/1","collection_id":"c1","title":"A","created_at":"2026-08-15T14:30:00Z","members":[{"genesis_id":"sha256:${'1'.repeat(64)}","head_ids":["sha256:${'2'.repeat(64)}"]}],"ext":{"org.sonicfieldlabs.cesta/1":{"nested":{"k":1,"k":2}}}}`
    expect(() => parseAuditumCollection(dupDeep)).toThrow(/Duplicate JSON object key "k"/)
  })
})
