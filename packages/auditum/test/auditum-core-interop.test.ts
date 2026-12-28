/**
 * End-to-end conformance tests against @auditum/core v0.2.0.
 *
 * When AUDITUM_CORE_PATH is set (or a sibling auditum-record checkout is present),
 * packs real .auditum archives, runs verifyAuditumBytes(), exercises redacted export
 * via projectAuditum() + authorizeExport(), tests sidecar verification and
 * materialization, and validates Tier 2 collections with validateCollection() and
 * evaluateScoreAtTime().
 */

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  addEditRecipe,
  addListeningRecord,
  assertValidItem,
  assertValidListeningScore,
  createAgentIdentity,
  createEditRecipe,
  createStableId,
  provenanceForAgent,
  reviseListeningRecord,
  type AudioAsset,
  type Item,
  type ListeningRecord,
  type ListeningScore,
  type Location,
  type WorkstationNote,
} from '@cesta/domain'
import { cloneSeedItems, seedIds, seedWorkspace } from '@cesta/testing'
import {
  AUDITUM_PRIVATE_PLACE_AUDIENCE,
  CESTA_AUDITUM_PROFILE,
  auditumCollectionToCestaScore,
  auditumToCestaItem,
  canonicalizeJcs,
  cestaItemToAuditumBundleInput,
  cestaScoreToAuditumCollection,
  computeAuditumLayerId,
  sha256Hex,
  type AuditumBundleInput,
  type AuditumCollection,
  type AuditumLayer,
  type ObservationLayer,
  type Sha256Ref,
} from '../src/index.js'

interface AuditumCoreModule {
  canonicalizeJcs(value: unknown): string
  computeLayerId(layer: AuditumLayer): Promise<{ id: Sha256Ref; sha256: string }>
  computeDisclosureId(disclosure: unknown): Promise<{ id: Sha256Ref; sha256: string }>
  packAuditum(input: AuditumBundleInput): Promise<Uint8Array>
  unpackAuditum(bytes: Uint8Array): Promise<{
    manifest: {
      format: 'auditum/1'
      genesis_id: Sha256Ref
      head_ids: Sha256Ref[]
      projection: 'full' | 'thin' | 'redacted' | 'absent'
      profiles: string[]
      required_profiles: string[]
      logical_ids: string[]
      media: Array<{ id: string; status: string; sha256?: string }>
      entries: Record<string, { sha256: string; role: string }>
    }
    layers: Map<Sha256Ref, AuditumLayer>
    disclosures: Map<Sha256Ref, unknown>
    entries: Map<string, Uint8Array>
    markdown?: string
  }>
  verifyAuditumBytes(bytes: Uint8Array): Promise<{
    valid: boolean
    errors: Array<{ code: string; message: string; path?: string }>
    warnings: Array<{ code: string; message: string }>
    assurance: string
    manifest?: {
      genesis_id: Sha256Ref
      projection: string
      media: Array<{ id: string; status: string }>
    }
  }>
  authorizeExport(
    bytes: Uint8Array,
    ctx: {
      destination_audience: string
      evaluation_time: string
      public_fields_reviewed: boolean
      reviewed_profiles?: string[]
      trusted_authorities?: string[]
      approved_receipts?: string[]
      approved_absence_metadata?: string[]
    },
  ): Promise<boolean>
  projectAuditum(
    input: Uint8Array,
    options: {
      context: {
        destination_audience: string
        evaluation_time: string
        public_fields_reviewed: boolean
        reviewed_profiles?: string[]
        trusted_authorities?: string[]
        approved_receipts?: string[]
      }
      targetProjection: 'full' | 'thin' | 'redacted' | 'absent'
      authority: string
      createdAt?: string
      stripAudiences?: string[]
      stripUnreleasedMedia?: boolean
      appendMediaReleases?: Array<{
        media_sha256: string
        genesis_id: Sha256Ref
        audience: string
        authorized_by: string
        basis: string
      }>
    },
  ): Promise<{
    bytes: Uint8Array
    entries: Map<string, Uint8Array>
    strippedDisclosureIds: Sha256Ref[]
    strippedMediaSha256: string[]
    markdown?: string
  }>
  verifySidecarMedia(
    archive: Uint8Array,
    audioBytes: Uint8Array,
    options?: { mediaId?: string },
  ): Promise<{ ok: true; genesisId: Sha256Ref; sha256: string; bytes: number }>
  materializeSidecar(
    archive: Uint8Array,
    audioBytes: Uint8Array,
    options?: { mediaId?: string },
  ): Promise<Uint8Array>
  validateCollection(doc: unknown): AuditumCollection
  scoreDurationMs(col: AuditumCollection): number
  evaluateScoreAtTime(
    col: AuditumCollection,
    timeMs: number,
  ): {
    time_ms: number
    coded_silence_active: boolean
    sound_overridden_by_coded_silence: boolean
    audible_sound_cues: Array<{ cue_id: string }>
    suppressed_sound_cues: Array<{ cue_id: string }>
    listening_cues: Array<{ cue_id: string; text?: string; absence_reason?: string }>
    text_cues: Array<{ cue_id: string; text?: string }>
    coded_silence_cues: Array<{ cue_id: string }>
  }
}

async function loadAuditumCore(): Promise<AuditumCoreModule | null> {
  const explicitPath = process.env.AUDITUM_CORE_PATH
  if (explicitPath) {
    const resolved = resolve(explicitPath)
    return (await import(pathToFileURL(resolved).href)) as AuditumCoreModule
  }

  const siblingCandidate = resolve(
    import.meta.dirname,
    '../../../../auditum-record/packages/auditum-ts/src/index.ts',
  )
  if (existsSync(siblingCandidate)) {
    return (await import(pathToFileURL(siblingCandidate).href)) as AuditumCoreModule
  }

  return null
}

const auditumCore = await loadAuditumCore()

function makeWav(byteLength = 512): Uint8Array {
  const wav = new Uint8Array(byteLength)
  wav.set(new TextEncoder().encode('RIFF'), 0)
  new DataView(wav.buffer).setUint32(4, byteLength - 8, true)
  wav.set(new TextEncoder().encode('WAVEfmt '), 8)
  for (let i = 16; i < byteLength; i += 1) wav[i] = (i * 17 + 9) & 0xff
  return wav
}

async function createSampleCestaItem(): Promise<{
  item: Item
  wavBytes: Uint8Array
  note: WorkstationNote
}> {
  const wavBytes = makeWav(512)
  const wavSha = await sha256Hex(wavBytes)
  const base = cloneSeedItems()[0]!
  const now = new Date('2026-08-20T10:00:00.000Z')

  const asset: AudioAsset = {
    ...base.audioAssets[0]!,
    fileSizeBytes: wavBytes.byteLength,
    sha256: wavSha,
    durationMs: 24_000,
    sampleRateHz: 48_000,
    channels: 2,
  }

  const captureLoc: Location = {
    ...base.locations[0]!,
    role: 'capture',
    geometry: { type: 'Point', coordinates: [-75.786444, 5.793888] },
    label: 'SECRET NEST TREE 42B',
    accuracyM: 3.2,
    altitudeM: 1945,
    privacy: 'blurred',
  }

  const listeningLoc: Location = {
    ...base.locations[1]!,
    role: 'listening',
    geometry: { type: 'Point', coordinates: [-75.785111, 5.793222] },
    label: 'PRIVATE HOUSE PORCH',
    privacy: 'hidden',
  }

  let item: Item = assertValidItem({
    ...base,
    acousticEnvironment: 'rural',
    audioAssets: [asset],
    captureEvents: [
      {
        ...base.captureEvents[0]!,
        assetId: asset.id,
        locationId: captureLoc.id,
        equipment: {
          recorder: 'Sound Devices MixPre-3 II',
          microphones: 'Sennheiser MKH 8020 ORTF',
          splOffsetDb: 14.2,
          levelStats: { peakDbfs: -8.1, rmsDbfs: -26.4, clippedSamples: 0 },
        },
        fieldContext: 'Early mist over the creek.',
      },
    ],
    locations: [captureLoc, listeningLoc],
    listeningRecords: base.listeningRecords.map((rec) => ({ ...rec, visibility: 'public' })),
    rights: {
      ...base.rights,
      rightsHolder: 'Ana Torres',
      license: 'CC-BY-4.0',
      consentStatus: 'granted',
      publicationAllowed: true,
      machineProcessingAllowed: true,
      publicLocationPolicy: 'blurred',
    },
  })

  item = reviseListeningRecord(
    item,
    item.listeningRecords[0]!.id,
    { body: 'Confirmed repeated metallic clang behind the water channel.' },
    item.revision,
    item.listeningRecords[0]!.authorIdentityId,
    new Date('2026-08-20T10:30:00.000Z'),
  )

  const agent = createAgentIdentity(
    {
      workspaceId: seedWorkspace.id,
      projectId: item.projectId,
      actorId: createStableId(now.getTime() + 1),
      displayName: 'Classifier pass',
      providerOrRuntime: 'local-cpu',
      model: 'bio-acoustic-v1',
      modelVersion: '1.2.0',
      harness: 'cesta-runner',
      responsibleUserId: seedIds.userAna,
      responsiblePolicy: 'Reviewed locally before export.',
      capabilities: ['get_item', 'create_listening_record'],
      enabled: true,
    },
    now,
  )

  const machineId = createStableId(now.getTime() + 2)
  const machineRecord: ListeningRecord = {
    id: machineId,
    itemId: item.id,
    target: { type: 'asset', assetId: asset.id },
    authorIdentityId: agent.actorId,
    actorKind: 'agent',
    authorship: 'machine',
    body: 'Measured harmonic call band between 1.8 and 3.2 kHz.',
    language: 'en',
    visibility: 'public',
    epistemicSummary: ['measured'],
    agentProvenance: provenanceForAgent(agent, now, wavSha),
    statements: [
      {
        id: createStableId(now.getTime() + 3),
        category: 'measured',
        body: 'Band energy peak 2.4 kHz.',
        confidence: 0.94,
        startMs: 5_000,
        endMs: 9_000,
      },
    ],
    annotations: [],
    customFields: {},
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    revision: 1,
  }
  item = addListeningRecord(item, machineRecord, now)

  const recipe = createEditRecipe(
    item,
    {
      sourceAssetId: asset.id,
      name: 'Gentle highpass and trim',
      operations: [
        { type: 'trim', startMs: 500, endMs: 20_500 },
        { type: 'fade_in', durationMs: 200, curve: 'qsin' },
        { type: 'fade_out', durationMs: 400, curve: 'linear' },
        {
          type: 'eq',
          highpass: { enabled: true, frequencyHz: 75 },
          bands: [{ enabled: true, frequencyHz: 1_500, gainDb: -1.5, q: 1.2 }],
          lowpass: { enabled: false, frequencyHz: 20_000 },
        },
        { type: 'gain', db: 2 },
      ],
      output: {
        container: 'wav',
        codec: 'pcm_s24le',
        sampleRatePolicy: 'preserve',
        channelPolicy: 'preserve',
      },
      createdByUserId: seedIds.userAna,
    },
    new Date('2026-08-20T11:00:00.000Z'),
  )
  item = addEditRecipe(item, recipe, new Date('2026-08-20T11:00:00.000Z'))

  const note: WorkstationNote = {
    id: createStableId(now.getTime() + 50),
    workspaceId: seedWorkspace.id,
    projectId: item.projectId,
    title: 'Workshop note',
    body: 'Keep original unclipped take alongside highpass derivation.',
    language: 'en',
    tags: ['workshop', 'preservation'],
    createdByUserId: seedIds.userAna,
    createdAt: '2026-08-20T11:05:00.000Z',
    updatedAt: '2026-08-20T11:05:00.000Z',
    revision: 1,
  }

  return { item, wavBytes, note }
}

describe.skipIf(!auditumCore)('@auditum/core live conformance interop', () => {
  it('matches @auditum/core JCS canonicalization including sparse arrays', () => {
    const core = auditumCore!
    const sparse = new Array<unknown>(3)
    sparse[0] = 1
    sparse[2] = { b: -0, a: 'ok' }
    expect(canonicalizeJcs(sparse)).toBe(core.canonicalizeJcs(sparse))
  })

  it('packs, verifies, redacts, and authorizes export with zero leakage of hidden GPS, API keys, or private listening accounts', async () => {
    const core = auditumCore!
    const { item: base, wavBytes, note } = await createSampleCestaItem()
    const syntheticKey = ['sk', 'live', 'synthetic', 'test', '000111222'].join('-')
    const privateProse = 'Strictly private diary observation for local owner only.'

    const privateListening: ListeningRecord = {
      id: createStableId(Date.parse('2026-08-20T11:15:00.000Z')),
      itemId: base.id,
      target: { type: 'asset', assetId: base.audioAssets[0]!.id },
      authorIdentityId: seedIds.userAna,
      actorKind: 'human',
      authorship: 'human',
      body: privateProse,
      language: 'en',
      visibility: 'private',
      epistemicSummary: ['heard'],
      statements: [],
      annotations: [],
      customFields: {},
      createdAt: '2026-08-20T11:15:00.000Z',
      updatedAt: '2026-08-20T11:15:00.000Z',
      revision: 1,
    }

    const item = assertValidItem({
      ...base,
      captureEvents: [
        {
          ...base.captureEvents[0]!,
          equipment: {
            ...base.captureEvents[0]!.equipment,
            api_key: syntheticKey,
            secret_token: 'Bearer secret_live_xyz999',
          },
          fieldContext: 'Hidden yard behind door 7.',
        },
      ],
      listeningRecords: [...base.listeningRecords, privateListening],
      rights: { ...base.rights, publicLocationPolicy: 'hidden' },
    })

    const bundleInput = await cestaItemToAuditumBundleInput(item, wavBytes, { notes: [note] })
    const packed = await core.packAuditum(bundleInput)

    const vr = await core.verifyAuditumBytes(packed)
    expect(vr.valid, JSON.stringify(vr.errors)).toBe(true)
    expect(vr.errors).toEqual([])
    expect(vr.assurance).toBe('complete')

    // Full unredacted archive restores private listening, equipment secrets, and exact GPS.
    const unpacked = await core.unpackAuditum(packed)
    const roundTripped = await auditumToCestaItem({
      manifest: unpacked.manifest as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['manifest'],
      layers: unpacked.layers,
      disclosures: unpacked.disclosures as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['disclosures'],
      entries: unpacked.entries,
    })
    expect(roundTripped.item.id).toBe(item.id)
    expect(roundTripped.mediaBytesByAssetId.get(item.audioAssets[0]!.id)).toEqual(wavBytes)
    expect(roundTripped.item.captureEvents[0]?.equipment).toMatchObject({
      splOffsetDb: 14.2,
      api_key: syntheticKey,
    })
    expect(roundTripped.item.listeningRecords.some((r) => r.id === privateListening.id)).toBe(true)
    expect(roundTripped.item.editRecipes).toHaveLength(1)
    expect(roundTripped.notes).toHaveLength(1)

    // Redacted public projection strips ALL private disclosures (GPS, secrets, private listening).
    const exportCtx = {
      destination_audience: 'public_archive',
      evaluation_time: '2026-12-28T16:00:00Z',
      public_fields_reviewed: true,
      reviewed_profiles: [CESTA_AUDITUM_PROFILE],
    }
    const projected = await core.projectAuditum(packed, {
      context: exportCtx,
      targetProjection: 'redacted',
      authority: 'cesta-publisher',
      createdAt: '2026-12-28T15:59:00Z',
      stripAudiences: [AUDITUM_PRIVATE_PLACE_AUDIENCE],
      stripUnreleasedMedia: true,
    })

    expect(projected.strippedDisclosureIds.length).toBeGreaterThanOrEqual(4)
    expect(projected.strippedMediaSha256).toEqual([item.audioAssets[0]!.sha256])

    const redactedVr = await core.verifyAuditumBytes(projected.bytes)
    expect(redactedVr.valid, JSON.stringify(redactedVr.errors)).toBe(true)
    expect(await core.authorizeExport(projected.bytes, exportCtx)).toBe(true)
    expect(redactedVr.manifest?.projection).toBe('redacted')
    expect(redactedVr.manifest?.genesis_id).toBe(unpacked.manifest.genesis_id)

    // Scan EVERY entry in the redacted archive for ZERO leakage of GPS, API keys, or private listening.
    const decoder = new TextDecoder('utf-8', { fatal: false })
    for (const [entryPath, entryBytes] of projected.entries.entries()) {
      expect(entryPath.startsWith('disclosures/')).toBe(false)
      const text = decoder.decode(entryBytes)
      expect(text).not.toContain('SECRET NEST TREE 42B')
      expect(text).not.toContain('PRIVATE HOUSE PORCH')
      expect(text).not.toContain('Hidden yard behind door 7')
      expect(text).not.toContain('-75.786444')
      expect(text).not.toContain('5.793888')
      expect(text).not.toContain('-75.785111')
      expect(text).not.toContain('5.793222')
      expect(text).not.toContain(syntheticKey)
      expect(text).not.toContain('secret_live_xyz999')
      expect(text).not.toContain(privateProse)
    }

    const redactedUnpacked = await core.unpackAuditum(projected.bytes)
    const redactedItem = await auditumToCestaItem({
      manifest: redactedUnpacked.manifest as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['manifest'],
      layers: redactedUnpacked.layers,
      disclosures: redactedUnpacked.disclosures as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['disclosures'],
    })
    expect(redactedItem.item.locations).toHaveLength(0)
    expect(redactedItem.item.listeningRecords.some((r) => r.id === privateListening.id)).toBe(false)
  })

  it('round-trips sidecar creation, sibling verification, and full materialization', async () => {
    const core = auditumCore!
    const { item, wavBytes } = await createSampleCestaItem()

    const sidecarInput = await cestaItemToAuditumBundleInput(item, undefined, { mode: 'sidecar' })
    const sidecarBytes = await core.packAuditum(sidecarInput)

    const vr = await core.verifyAuditumBytes(sidecarBytes)
    expect(vr.valid, JSON.stringify(vr.errors)).toBe(true)
    expect(vr.manifest?.projection).toBe('thin')
    expect(vr.manifest?.media[0]?.status).toBe('external')

    const verifiedMedia = await core.verifySidecarMedia(sidecarBytes, wavBytes, { mediaId: 'm0' })
    expect(verifiedMedia.ok).toBe(true)
    expect(verifiedMedia.sha256).toBe(item.audioAssets[0]!.sha256)

    const badWav = new Uint8Array(wavBytes)
    badWav[badWav.length - 1] = (badWav[badWav.length - 1]! + 1) & 0xff
    await expect(core.verifySidecarMedia(sidecarBytes, badWav, { mediaId: 'm0' })).rejects.toThrow()

    const materialized = await core.materializeSidecar(sidecarBytes, wavBytes, { mediaId: 'm0' })
    const matVr = await core.verifyAuditumBytes(materialized)
    expect(matVr.valid, JSON.stringify(matVr.errors)).toBe(true)
    expect(matVr.manifest?.genesis_id).toBe(verifiedMedia.genesisId)
    expect(matVr.manifest?.projection).toBe('full')
    expect(matVr.manifest?.media[0]?.status).toBe('embedded')

    const matUnpacked = await core.unpackAuditum(materialized)
    const reimported = await auditumToCestaItem({
      manifest: matUnpacked.manifest as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['manifest'],
      layers: matUnpacked.layers,
      disclosures: matUnpacked.disclosures as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['disclosures'],
      entries: matUnpacked.entries,
    })
    expect(reimported.mediaBytesByAssetId.get(item.audioAssets[0]!.id)).toEqual(wavBytes)
  })

  it('packs and verifies a listening-only Cesta Item without audio', async () => {
    const core = auditumCore!
    const listeningOnly = cloneSeedItems().find((candidate) => candidate.audioAssets.length === 0)!
    const input = await cestaItemToAuditumBundleInput(listeningOnly)
    const packed = await core.packAuditum(input)
    const vr = await core.verifyAuditumBytes(packed)
    expect(vr.valid, JSON.stringify(vr.errors)).toBe(true)
  })

  it('validates Listening Scores, suppresses forgotten member transcripts, scrubs note paths, and evaluates coded silence', async () => {
    const core = auditumCore!
    const { item, wavBytes } = await createSampleCestaItem()

    const packed = await core.packAuditum(await cestaItemToAuditumBundleInput(item, wavBytes))
    const unpacked = await core.unpackAuditum(packed)
    const obsLayerId = (
      await computeAuditumLayerId(
        [...unpacked.layers.values()].find((layer) => layer.kind === 'observation')!,
      )
    ).id

    const scoreId = createStableId(1_724_500_000_000)
    const soundTrackId = createStableId(1_724_500_000_001)
    const listeningTrackId = createStableId(1_724_500_000_002)
    const textTrackId = createStableId(1_724_500_000_003)
    const noteId = createStableId(1_724_500_000_004)
    const volumeLaneId = createStableId(1_724_500_000_005)
    const forgottenAssetId = createStableId(1_724_500_000_006)
    const forgottenListeningId = createStableId(1_724_500_000_007)
    const gForgotten = `sha256:${'9'.repeat(64)}` as Sha256Ref

    const note: WorkstationNote = {
      id: noteId,
      workspaceId: seedWorkspace.id,
      projectId: item.projectId,
      title: 'Pause for the street',
      body: 'Sound is silenced while text stays visible (local ref file:///Users/dev/raw.wav removed).',
      language: 'en',
      tags: ['coded-silence'],
      createdByUserId: seedIds.userAna,
      createdAt: '2026-08-20T12:00:00.000Z',
      updatedAt: '2026-08-20T12:00:00.000Z',
      revision: 1,
    }

    const score: ListeningScore = assertValidListeningScore({
      id: scoreId,
      workspaceId: seedWorkspace.id,
      projectId: item.projectId,
      title: 'Continuous playhead with coded silence',
      durationMs: 10_000,
      tracks: [
        {
          id: textTrackId,
          scoreId,
          kind: 'text',
          name: 'Text',
          order: 0,
          cues: [
            {
              id: createStableId(1_724_500_000_010),
              trackId: textTrackId,
              kind: 'text',
              order: 0,
              startMs: 0,
              durationMs: 8_000,
              noteId,
            },
          ],
        },
        {
          id: listeningTrackId,
          scoreId,
          kind: 'listening',
          name: 'Listening',
          order: 1,
          cues: [
            {
              id: createStableId(1_724_500_000_011),
              trackId: listeningTrackId,
              kind: 'listening',
              order: 0,
              startMs: 1_000,
              durationMs: 6_000,
              listeningRecordId: item.listeningRecords[0]!.id,
            },
            {
              id: createStableId(1_724_500_000_014),
              trackId: listeningTrackId,
              kind: 'listening',
              order: 1,
              startMs: 8_000,
              durationMs: 1_500,
              listeningRecordId: forgottenListeningId,
            },
          ],
        },
        {
          id: soundTrackId,
          scoreId,
          kind: 'sound',
          name: 'Field Sound',
          order: 2,
          mixer: { gainDb: -1.5, pan: -0.2, muted: false, solo: false },
          automationLanes: [
            {
              id: volumeLaneId,
              trackId: soundTrackId,
              parameter: 'volume',
              interpolation: 'linear',
              order: 0,
              points: [
                {
                  id: createStableId(1_724_500_000_020),
                  laneId: volumeLaneId,
                  order: 0,
                  timeMs: 0,
                  value: -6,
                },
                {
                  id: createStableId(1_724_500_000_021),
                  laneId: volumeLaneId,
                  order: 1,
                  timeMs: 8_000,
                  value: 0,
                },
              ],
            },
          ],
          cues: [
            {
              id: createStableId(1_724_500_000_012),
              trackId: soundTrackId,
              kind: 'sound',
              order: 0,
              startMs: 500,
              durationMs: 7_500,
              audioAssetId: item.audioAssets[0]!.id,
              sourceStartMs: 0,
              sourceEndMs: 7_500,
              fadeIn: { durationMs: 200, curve: 'linear' },
              fadeOut: { durationMs: 300, curve: 'qsin' },
            },
            {
              id: createStableId(1_724_500_000_013),
              trackId: soundTrackId,
              kind: 'sound',
              order: 1,
              startMs: 8_000,
              durationMs: 1_500,
              audioAssetId: forgottenAssetId,
              sourceStartMs: 0,
              sourceEndMs: 1_500,
            },
          ],
        },
      ],
      codedSilences: [
        {
          id: createStableId(1_724_500_000_030),
          scoreId,
          kind: 'coded_silence',
          label: 'Coded silence over creek',
          description: 'Mutes creek audio between 3 s and 5 s without skipping playhead time.',
          order: 0,
          startMs: 3_000,
          durationMs: 2_000,
        },
      ],
      createdByUserId: seedIds.userAna,
      createdAt: '2026-08-20T12:00:00.000Z',
      updatedAt: '2026-08-20T12:00:00.000Z',
      revision: 1,
    })

    const collection = await cestaScoreToAuditumCollection(score, {
      assets: {
        [item.audioAssets[0]!.id]: {
          genesisId: unpacked.manifest.genesis_id,
          headIds: unpacked.manifest.head_ids,
          mediaId: 'm0',
        },
        [forgottenAssetId]: {
          genesisId: gForgotten,
          status: 'forgotten',
          absenceReason: 'Withdrawn by participant.',
        },
      },
      listeningRecords: {
        [item.listeningRecords[0]!.id]: {
          genesisId: unpacked.manifest.genesis_id,
          headIds: unpacked.manifest.head_ids,
          layerId: obsLayerId,
          text: item.listeningRecords[0]!.body,
        },
        [forgottenListeningId]: {
          genesisId: gForgotten,
          status: 'forgotten',
          absenceReason: 'Withdrawn by participant.',
          text: 'SECRET WITHDRAWN TRANSCRIPT MUST NOT APPEAR',
        },
      },
      notes: { [noteId]: note },
    })

    core.validateCollection(collection)
    expect(core.scoreDurationMs(collection)).toBe(9_500)
    expect(JSON.stringify(collection)).not.toContain('file://')
    expect(JSON.stringify(collection)).not.toContain('/Users/dev/raw.wav')
    expect(JSON.stringify(collection)).not.toContain('SECRET WITHDRAWN TRANSCRIPT')

    const before = core.evaluateScoreAtTime(collection, 1_500)
    expect(before.coded_silence_active).toBe(false)
    expect(before.audible_sound_cues).toHaveLength(1)
    expect(before.text_cues[0]?.text).not.toContain('file://')

    const during = core.evaluateScoreAtTime(collection, 4_000)
    expect(during.coded_silence_active).toBe(true)
    expect(during.sound_overridden_by_coded_silence).toBe(true)
    expect(during.audible_sound_cues).toHaveLength(0)
    expect(during.suppressed_sound_cues).toHaveLength(1)
    expect(during.listening_cues).toHaveLength(1)
    expect(during.text_cues).toHaveLength(1)

    const after = core.evaluateScoreAtTime(collection, 6_000)
    expect(after.coded_silence_active).toBe(false)
    expect(after.audible_sound_cues).toHaveLength(1)

    // At t = 8500 ms (forgotten listening cue): transcript is absent, only honest absence_reason remains.
    const duringForgotten = core.evaluateScoreAtTime(collection, 8_500)
    expect(duringForgotten.listening_cues).toHaveLength(1)
    expect(duringForgotten.listening_cues[0]?.text).toBeUndefined()
    expect(duringForgotten.listening_cues[0]?.absence_reason).toBe('Withdrawn by participant.')

    expect(() =>
      core.validateCollection({ ...collection, missing_member_policy: 'fail_closed' }),
    ).toThrow()

    const reimported = await auditumCollectionToCestaScore(collection)
    expect(reimported.score).toEqual(score)
    expect(reimported.absentMembers).toEqual([
      {
        genesisId: gForgotten,
        status: 'forgotten',
        absenceReason: 'Withdrawn by participant.',
      },
    ])
  })

  it('supports released audio redaction, multi-asset edit derivatives, and third-party structured tierEvent round-trip', async () => {
    const core = auditumCore!
    const { item: baseItem, wavBytes } = await createSampleCestaItem()

    const derivBytes = makeWav(384)
    const derivSha = await sha256Hex(derivBytes)
    const recipe = baseItem.editRecipes![0]!
    const derivAsset: AudioAsset = {
      id: createStableId(Date.parse('2026-08-20T11:02:00.000Z')),
      itemId: baseItem.id,
      role: 'edited_derivative',
      sourceAssetId: baseItem.audioAssets[0]!.id,
      editRecipeId: recipe.id,
      originalFilename: 'CANAL_HIGHPASS.WAV',
      storageUri: 'fixture://derivatives/CANAL_HIGHPASS.WAV',
      mimeType: 'audio/wav',
      container: 'wav',
      codec: 'pcm_s24le',
      fileSizeBytes: derivBytes.byteLength,
      sha256: derivSha,
      durationMs: 20_000,
      sampleRateHz: 48_000,
      channels: 2,
      embeddedMetadata: {},
      rawExtraction: {},
      ingestStatus: 'ready',
      createdAt: '2026-08-20T11:02:00.000Z',
    }
    const multiAssetItem = assertValidItem({
      ...baseItem,
      audioAssets: [...baseItem.audioAssets, derivAsset],
    })

    const bundleInput = await cestaItemToAuditumBundleInput(multiAssetItem, {
      [baseItem.audioAssets[0]!.id]: wavBytes,
      [derivAsset.id]: derivBytes,
    })

    const localGenesis = await computeAuditumLayerId(bundleInput.layers[0]!)
    const coreGenesis = await core.computeLayerId(bundleInput.layers[0]!)
    expect(localGenesis.id).toBe(coreGenesis.id)

    const packed = await core.packAuditum(bundleInput)
    const vr = await core.verifyAuditumBytes(packed)
    expect(vr.valid, JSON.stringify(vr.errors)).toBe(true)

    const unpacked = await core.unpackAuditum(packed)
    const imported = await auditumToCestaItem({
      manifest: unpacked.manifest as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['manifest'],
      layers: unpacked.layers,
      disclosures: unpacked.disclosures as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['disclosures'],
      entries: unpacked.entries,
    })
    expect(imported.item.audioAssets).toHaveLength(2)
    expect(imported.mediaBytesByAssetId.get(baseItem.audioAssets[0]!.id)).toEqual(wavBytes)
    expect(imported.mediaBytesByAssetId.get(derivAsset.id)).toEqual(derivBytes)
    expect(imported.item.audioAssets.find((a) => a.id === derivAsset.id)?.editRecipeId).toBe(
      recipe.id,
    )

    // Redacted export that RELEASES embedded audio while stripping private_place GPS.
    const releaseCreatedAt = '2026-12-28T15:58:00Z'
    const releases = [
      {
        media_sha256: baseItem.audioAssets[0]!.sha256,
        genesis_id: unpacked.manifest.genesis_id,
        audience: 'public_bioacoustics',
        authorized_by: 'cesta-steward',
        basis: 'CC-BY-4.0 granted consent',
      },
      {
        media_sha256: derivSha,
        genesis_id: unpacked.manifest.genesis_id,
        audience: 'public_bioacoustics',
        authorized_by: 'cesta-steward',
        basis: 'CC-BY-4.0 granted consent',
      },
    ]
    const expectedReleaseLayer: AuditumLayer = {
      schema: 'auditum.layer/1',
      kind: 'governance',
      parent_ids: [...unpacked.manifest.head_ids],
      created_at: releaseCreatedAt,
      subtype: 'media_release',
      authority: 'cesta-steward',
      media_releases: releases,
    }
    const releaseLayerId = (await core.computeLayerId(expectedReleaseLayer)).id

    const releasedRedacted = await core.projectAuditum(packed, {
      context: {
        destination_audience: 'public_bioacoustics',
        evaluation_time: '2026-12-28T16:00:00Z',
        public_fields_reviewed: true,
        reviewed_profiles: [CESTA_AUDITUM_PROFILE],
        trusted_authorities: ['cesta-steward'],
        approved_receipts: [releaseLayerId],
      },
      targetProjection: 'redacted',
      authority: 'cesta-steward',
      createdAt: releaseCreatedAt,
      stripAudiences: [AUDITUM_PRIVATE_PLACE_AUDIENCE],
      appendMediaReleases: releases,
    })

    const releasedVr = await core.verifyAuditumBytes(releasedRedacted.bytes)
    expect(releasedVr.valid, JSON.stringify(releasedVr.errors)).toBe(true)
    expect(releasedRedacted.strippedDisclosureIds).toHaveLength(2)
    expect(releasedRedacted.strippedMediaSha256).toEqual([])
    expect(releasedVr.manifest?.media.every((m) => m.status === 'embedded')).toBe(true)

    // Third-party record with structured tierEvent fields round-trips through pack/verify.
    const tpWav = makeWav(160)
    const tpSha = await sha256Hex(tpWav)
    const tpEnc: AuditumLayer = {
      schema: 'auditum.layer/1',
      kind: 'encounter',
      parent_ids: [],
      created_at: '2026-12-27T11:00:00Z',
      subject: 'Third-party geophysical recording',
      media_refs: ['m0'],
      capture_apparatus: { device: 'Geophone G1', sample_rate_hz: 48_000, channels: 1 },
      environment: { coarse_region: 'Andes ridge', setting: 'natural' },
      ext: { 'org.sonicfieldlabs.cosmoaudition/1': { channel: 'elf-z' } },
    }
    const tpGid = (await core.computeLayerId(tpEnc)).id
    const tpObs: ObservationLayer = {
      schema: 'auditum.layer/1',
      kind: 'observation',
      parent_ids: [tpGid],
      created_at: '2026-12-27T11:05:00Z',
      listener: { type: 'sensor', id: 'elf-sensor-01', label: 'ELF Sensor' },
      time_basis: 'media_offset_ms',
      media_ref: 'm0',
      claim_permissions: { heard_allowed: false, measured_allowed: true },
      tiers: [
        {
          name: 'telemetry',
          events: [
            {
              label: 'magnetic_flux',
              start_ms: 200,
              end_ms: 800,
              value: 41.7,
              value_status: 'known',
              unit: 'pT',
              basis: 'measured',
              confidence: 0.91,
              confidence_kind: 'calibrated_probability',
            },
            {
              label: 'speech_band',
              value_status: 'withheld',
              absence_reason: 'Withheld by local covenant',
              basis: 'undetermined',
            },
          ],
        },
      ],
    }
    const tpPacked = await core.packAuditum({
      projection: 'full',
      profiles: ['org.sonicfieldlabs.cosmoaudition/1'],
      layers: [tpEnc, tpObs],
      media: [
        {
          id: 'm0',
          status: 'embedded',
          sha256: tpSha,
          bytes: tpWav.byteLength,
          mime: 'audio/wav',
          path: `media/sha256/${tpSha}.wav`,
          duration_ms: 2_000,
          sample_rate_hz: 48_000,
          channels: 1,
        },
      ],
      mediaFiles: { [`media/sha256/${tpSha}.wav`]: tpWav },
    })
    const tpUnpacked = await core.unpackAuditum(tpPacked)
    const tpImported = await auditumToCestaItem({
      manifest: tpUnpacked.manifest as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['manifest'],
      layers: tpUnpacked.layers,
      entries: tpUnpacked.entries,
    })

    // Re-pack the imported third-party item and verify all structured tierEvent fields survive.
    const tpRepacked = await core.packAuditum(
      await cestaItemToAuditumBundleInput(tpImported.item, tpWav),
    )
    const tpRepackedVr = await core.verifyAuditumBytes(tpRepacked)
    expect(tpRepackedVr.valid, JSON.stringify(tpRepackedVr.errors)).toBe(true)
    const tpRepackedUnpacked = await core.unpackAuditum(tpRepacked)
    const reObs = [...tpRepackedUnpacked.layers.values()].find(
      (layer): layer is ObservationLayer => layer.kind === 'observation',
    )!
    expect(reObs.tiers[0]!.events[0]).toMatchObject({
      label: 'magnetic_flux',
      value: 41.7,
      unit: 'pT',
      value_status: 'known',
      confidence_kind: 'calibrated_probability',
    })
    expect(reObs.tiers[0]!.events[1]).toEqual({
      label: 'speech_band',
      value_status: 'withheld',
      absence_reason: 'Withheld by local covenant',
      basis: 'undetermined',
    })

    // Empty 12-second Listening Score validates under @auditum/core and round-trips without inventing silence.
    const emptyId = createStableId(1_724_600_000_000)
    const emptyScore: ListeningScore = assertValidListeningScore({
      id: emptyId,
      workspaceId: seedWorkspace.id,
      title: 'Empty 12-second score',
      durationMs: 12_000,
      tracks: [],
      codedSilences: [],
      createdByUserId: seedIds.userAna,
      createdAt: '2026-08-20T12:10:00.000Z',
      updatedAt: '2026-08-20T12:10:00.000Z',
      revision: 1,
    })
    const emptyCollection = await cestaScoreToAuditumCollection(emptyScore, {})
    core.validateCollection(emptyCollection)
    expect(core.evaluateScoreAtTime(emptyCollection, 6_000).coded_silence_active).toBe(false)
    const emptyRoundTrip = await auditumCollectionToCestaScore(emptyCollection)
    expect(emptyRoundTrip.score).toEqual(emptyScore)
    expect(emptyRoundTrip.score.codedSilences).toEqual([])
    expect(emptyRoundTrip.absentMembers).toEqual([])
  })

  it('scrubs coordinates, hidden place labels in context, and signed URLs before redacted authorization', async () => {
    const core = auditumCore!
    const { item: base, wavBytes } = await createSampleCestaItem()

    const sensitiveItem = assertValidItem({
      ...base,
      captureEvents: [
        {
          ...base.captureEvents[0]!,
          equipment: {
            recorder: 'MixPre-3 II (5.793888, -75.786444)',
            microphones: 'MKH 8020 https://cdn.example.org/m.wav?sig=deadbeef42',
            software: 'https://user:pass99@internal.example.org/sync',
            splOffsetDb: 14.2,
          },
          fieldContext: 'Morning field capture.',
        },
      ],
      listeningRecords: base.listeningRecords.map((rec) =>
        rec.agentProvenance
          ? {
              ...rec,
              context:
                'Recorded near SECRET NEST TREE 42B at 5.793888, -75.786444 (https://cdn.example.org/x?token=tok_live_999)',
              agentProvenance: {
                ...rec.agentProvenance,
                parameters: {
                  windowMs: 512,
                  modelRevision: 'v1.2?api_key=ak_live_888',
                  language: 'en 5°47\'38"N 75°47\'11"W',
                },
              },
            }
          : {
              ...rec,
              context: 'Listening at PRIVATE HOUSE PORCH (5.793222, -75.785111)',
            },
      ),
      rights: { ...base.rights, publicLocationPolicy: 'hidden' },
    })

    const packed = await core.packAuditum(
      await cestaItemToAuditumBundleInput(sensitiveItem, wavBytes),
    )
    const vr = await core.verifyAuditumBytes(packed)
    expect(vr.valid, JSON.stringify(vr.errors)).toBe(true)

    const exportCtx = {
      destination_audience: 'public_archive',
      evaluation_time: '2026-12-28T16:00:00Z',
      public_fields_reviewed: true,
      reviewed_profiles: [CESTA_AUDITUM_PROFILE],
    }
    const projected = await core.projectAuditum(packed, {
      context: exportCtx,
      targetProjection: 'redacted',
      authority: 'cesta-publisher',
      createdAt: '2026-12-28T15:59:00Z',
      stripAudiences: [AUDITUM_PRIVATE_PLACE_AUDIENCE],
      stripUnreleasedMedia: true,
    })

    expect(await core.authorizeExport(projected.bytes, exportCtx)).toBe(true)
    const decoder = new TextDecoder('utf-8', { fatal: false })
    for (const [entryPath, entryBytes] of projected.entries.entries()) {
      expect(entryPath.startsWith('disclosures/')).toBe(false)
      const text = decoder.decode(entryBytes)
      expect(text).not.toContain('5.793888')
      expect(text).not.toContain('-75.786444')
      expect(text).not.toContain('5.793222')
      expect(text).not.toContain('-75.785111')
      expect(text).not.toContain('SECRET NEST TREE 42B')
      expect(text).not.toContain('PRIVATE HOUSE PORCH')
      expect(text).not.toContain('deadbeef42')
      expect(text).not.toContain('user:pass99')
      expect(text).not.toContain('tok_live_999')
      expect(text).not.toContain('ak_live_888')
      expect(text).not.toContain("5°47'38")
    }

    // Short 2-character hidden place label ("Q7") never survives redacted export authorization.
    const shortQ7Item = assertValidItem({
      ...base,
      title: 'Canal session at Q7',
      locations: [
        {
          ...base.locations[0]!,
          label: 'Q7',
          privacy: 'hidden',
          municipality: undefined,
          administrativeArea: undefined,
          notes: undefined,
        },
        {
          ...base.locations[1]!,
          label: 'B2',
          privacy: 'hidden',
          municipality: undefined,
          administrativeArea: undefined,
          notes: undefined,
        },
      ],
      captureEvents: [
        {
          ...base.captureEvents[0]!,
          equipment: { recorder: 'MixPre-3 Q7', microphones: 'EQ700 Array', splOffsetDb: 14.2 },
          fieldContext: 'Morning rain.',
        },
      ],
      listeningRecords: base.listeningRecords.map((rec) => ({
        ...rec,
        context: 'Listening at Q7',
        body: 'Steady drizzle heard around q7.',
        ...(rec.agentProvenance
          ? {
              agentProvenance: {
                ...rec.agentProvenance,
                parameters: { windowMs: 512, modelRevision: 'rev-Q7' },
              },
            }
          : {}),
      })),
      rights: { ...base.rights, publicLocationPolicy: 'hidden' },
    })
    const packedQ7 = await core.packAuditum(
      await cestaItemToAuditumBundleInput(shortQ7Item, wavBytes),
    )
    const projectedQ7 = await core.projectAuditum(packedQ7, {
      context: exportCtx,
      targetProjection: 'redacted',
      authority: 'cesta-publisher',
      createdAt: '2026-12-28T15:59:00Z',
      stripAudiences: [AUDITUM_PRIVATE_PLACE_AUDIENCE],
      stripUnreleasedMedia: true,
    })
    expect(await core.authorizeExport(projectedQ7.bytes, exportCtx)).toBe(true)
    for (const [entryPath, entryBytes] of projectedQ7.entries.entries()) {
      expect(entryPath.startsWith('disclosures/')).toBe(false)
      const text = decoder.decode(entryBytes)
      expect(text).not.toMatch(/(?<![A-Za-z0-9])Q7(?![A-Za-z0-9])/iu)
    }
  })

  it('round-trips utc_iso+media_ref, sensor observed basis, absent-media bounds, and non-overriding coded silence against @auditum/core', async () => {
    const core = auditumCore!

    // 1. Verified third-party utc_iso observation with media_ref + sensor observed basis.
    const wav = makeWav(160)
    const wavSha = await sha256Hex(wav)
    const enc: AuditumLayer = {
      schema: 'auditum.layer/1',
      kind: 'encounter',
      parent_ids: [],
      created_at: '2026-12-27T11:00:00Z',
      subject: 'Sensor UTC observation with media_ref',
      media_refs: ['m0'],
      environment: { coarse_region: 'Coastal station', setting: 'natural' },
    }
    const gid = (await core.computeLayerId(enc)).id
    const sensorObs: ObservationLayer = {
      schema: 'auditum.layer/1',
      kind: 'observation',
      parent_ids: [gid],
      created_at: '2026-12-27T11:03:00Z',
      listener: { type: 'sensor', id: 'coastal-sensor-01', label: 'Coastal Sensor' },
      time_basis: 'utc_iso',
      media_ref: 'm0',
      claim_permissions: { heard_allowed: true, measured_allowed: true },
      tiers: [
        {
          name: 'arrivals',
          events: [
            {
              label: 'surf_surge',
              start_utc: '2026-12-27T11:00:10Z',
              end_utc: '2026-12-27T11:00:25Z',
              basis: 'observed',
            },
          ],
        },
      ],
    }
    const packedSensor = await core.packAuditum({
      projection: 'full',
      layers: [enc, sensorObs],
      media: [
        {
          id: 'm0',
          status: 'embedded',
          sha256: wavSha,
          bytes: wav.byteLength,
          mime: 'audio/wav',
          path: `media/sha256/${wavSha}.wav`,
          duration_ms: 30_000,
          sample_rate_hz: 48_000,
          channels: 1,
        },
      ],
      mediaFiles: { [`media/sha256/${wavSha}.wav`]: wav },
    })
    expect((await core.verifyAuditumBytes(packedSensor)).valid).toBe(true)

    const unpackedSensor = await core.unpackAuditum(packedSensor)
    const importedSensor = await auditumToCestaItem({
      manifest: unpackedSensor.manifest as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['manifest'],
      layers: unpackedSensor.layers,
      entries: unpackedSensor.entries,
    })
    const repackedSensor = await core.packAuditum(
      await cestaItemToAuditumBundleInput(importedSensor.item, wav),
    )
    const repackedSensorVr = await core.verifyAuditumBytes(repackedSensor)
    expect(repackedSensorVr.valid, JSON.stringify(repackedSensorVr.errors)).toBe(true)
    const repackedSensorObs = [...(await core.unpackAuditum(repackedSensor)).layers.values()].find(
      (layer): layer is ObservationLayer => layer.kind === 'observation',
    )!
    expect(repackedSensorObs.time_basis).toBe('utc_iso')
    expect(repackedSensorObs.media_ref).toBe('m0')
    expect(repackedSensorObs.listener.type).toBe('sensor')
    expect(repackedSensorObs.tiers[0]!.events[0]).toMatchObject({
      label: 'surf_surge',
      start_utc: '2026-12-27T11:00:10Z',
      end_utc: '2026-12-27T11:00:25Z',
      basis: 'observed',
    })

    // 2. Absent media descriptor (MASA listening analysis) preserves temporal bounds across pack/verify.
    const masaEnc: AuditumLayer = {
      schema: 'auditum.layer/1',
      kind: 'encounter',
      parent_ids: [],
      created_at: '2026-12-27T14:00:00Z',
      subject: 'MASA listening analysis with absent audio',
      media_refs: ['m0'],
      environment: { coarse_region: 'Studio room', setting: 'indoor' },
    }
    const masaGid = (await core.computeLayerId(masaEnc)).id
    const masaObs: ObservationLayer = {
      schema: 'auditum.layer/1',
      kind: 'observation',
      parent_ids: [masaGid],
      created_at: '2026-12-27T14:05:00Z',
      listener: { type: 'human', id: 'masa-listener', label: 'Session Listener' },
      time_basis: 'media_offset_ms',
      media_ref: 'm0',
      tiers: [
        {
          name: 'moves',
          events: [
            {
              label: 'room_tone_shift',
              start_ms: 12_000,
              end_ms: 45_000,
              basis: 'observed',
            },
          ],
        },
      ],
    }
    const packedMasa = await core.packAuditum({
      projection: 'absent',
      layers: [masaEnc, masaObs],
      media: [
        {
          id: 'm0',
          status: 'absent',
          absence_kind: 'not_retained',
          attributed_to: 'masa-studio',
          duration_ms: 180_000,
          sample_rate_hz: 48_000,
          channels: 2,
        },
      ],
    })
    expect((await core.verifyAuditumBytes(packedMasa)).valid).toBe(true)

    const unpackedMasa = await core.unpackAuditum(packedMasa)
    const importedMasa = await auditumToCestaItem({
      manifest: unpackedMasa.manifest as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['manifest'],
      layers: unpackedMasa.layers,
    })
    const repackedMasa = await core.packAuditum(
      await cestaItemToAuditumBundleInput(importedMasa.item, undefined, { projection: 'absent' }),
    )
    const repackedMasaVr = await core.verifyAuditumBytes(repackedMasa)
    expect(repackedMasaVr.valid, JSON.stringify(repackedMasaVr.errors)).toBe(true)
    expect(
      await core.authorizeExport(repackedMasa, {
        destination_audience: 'public_archive',
        evaluation_time: '2026-12-28T16:00:00Z',
        public_fields_reviewed: true,
        reviewed_profiles: [CESTA_AUDITUM_PROFILE],
        approved_absence_metadata: ['m0'],
      }),
    ).toBe(true)

    const repackedMasaUnpacked = await core.unpackAuditum(repackedMasa)
    expect(repackedMasaUnpacked.manifest.media[0]).toMatchObject({
      id: 'm0',
      status: 'absent',
      duration_ms: 180_000,
    })
    const repackedMasaObs = [...repackedMasaUnpacked.layers.values()].find(
      (layer): layer is ObservationLayer => layer.kind === 'observation',
    )!
    expect(repackedMasaObs.time_basis).toBe('media_offset_ms')
    expect(repackedMasaObs.media_ref).toBe('m0')
    expect(repackedMasaObs.tiers[0]!.events[0]).toMatchObject({
      label: 'room_tone_shift',
      start_ms: 12_000,
      end_ms: 45_000,
      basis: 'observed',
    })

    // 2b. Mixed absent m0 + embedded m1 round-trips through pack/verify without media_id collision.
    const mixedEnc: AuditumLayer = {
      schema: 'auditum.layer/1',
      kind: 'encounter',
      parent_ids: [],
      created_at: '2026-12-27T15:00:00Z',
      subject: 'Mixed absent m0 and embedded m1 live interop',
      media_refs: ['m0', 'm1'],
    }
    const mixedGid = (await core.computeLayerId(mixedEnc)).id
    const mixedObsM0: ObservationLayer = {
      schema: 'auditum.layer/1',
      kind: 'observation',
      parent_ids: [mixedGid],
      created_at: '2026-12-27T15:01:00Z',
      listener: { type: 'human', id: 'room-listener' },
      time_basis: 'media_offset_ms',
      media_ref: 'm0',
      tiers: [
        {
          name: 'room',
          events: [{ label: 'absent_onset', start_ms: 4_000, end_ms: 12_000, basis: 'observed' }],
        },
      ],
    }
    const mixedObsM1: ObservationLayer = {
      schema: 'auditum.layer/1',
      kind: 'observation',
      parent_ids: [mixedGid],
      created_at: '2026-12-27T15:02:00Z',
      listener: { type: 'human', id: 'ref-listener' },
      time_basis: 'media_offset_ms',
      media_ref: 'm1',
      tiers: [
        {
          name: 'ref',
          events: [{ label: 'embedded_onset', start_ms: 500, end_ms: 1_500, basis: 'observed' }],
        },
      ],
    }
    const packedMixed = await core.packAuditum({
      projection: 'full',
      layers: [mixedEnc, mixedObsM0, mixedObsM1],
      media: [
        {
          id: 'm0',
          status: 'absent',
          absence_kind: 'not_retained',
          attributed_to: 'masa-studio',
          duration_ms: 60_000,
        },
        {
          id: 'm1',
          status: 'embedded',
          sha256: wavSha,
          bytes: wav.byteLength,
          mime: 'audio/wav',
          path: `media/sha256/${wavSha}.wav`,
          duration_ms: 30_000,
          sample_rate_hz: 48_000,
          channels: 1,
        },
      ],
      mediaFiles: { [`media/sha256/${wavSha}.wav`]: wav },
    })
    expect((await core.verifyAuditumBytes(packedMixed)).valid).toBe(true)
    const unpackedMixed = await core.unpackAuditum(packedMixed)
    const importedMixedMedia = await auditumToCestaItem({
      manifest: unpackedMixed.manifest as unknown as Parameters<
        typeof auditumToCestaItem
      >[0]['manifest'],
      layers: unpackedMixed.layers,
      entries: unpackedMixed.entries,
    })
    const repackedMixed = await core.packAuditum(
      await cestaItemToAuditumBundleInput(importedMixedMedia.item, wav),
    )
    const repackedMixedVr = await core.verifyAuditumBytes(repackedMixed)
    expect(repackedMixedVr.valid, JSON.stringify(repackedMixedVr.errors)).toBe(true)
    const repackedMixedUnpacked = await core.unpackAuditum(repackedMixed)
    expect(repackedMixedUnpacked.manifest.media.find((m) => m.id === 'm0')).toMatchObject({
      id: 'm0',
      status: 'absent',
    })
    expect(repackedMixedUnpacked.manifest.media.find((m) => m.id === 'm1')).toMatchObject({
      id: 'm1',
      status: 'embedded',
    })
    const repackedM0Obs = [...repackedMixedUnpacked.layers.values()].find(
      (layer): layer is ObservationLayer =>
        layer.kind === 'observation' && layer.media_ref === 'm0',
    )
    expect(repackedM0Obs?.tiers[0]?.events[0]).toMatchObject({
      label: 'absent_onset',
      start_ms: 4_000,
      end_ms: 12_000,
    })

    // 3. Non-overriding coded silence (overrides_sound: false, mute: false) preserves evaluateScoreAtTime() semantics across round-trip.
    const gScore = unpackedSensor.manifest.genesis_id
    const hScore = unpackedSensor.manifest.head_ids
    const nonOverridingCollection: AuditumCollection = {
      schema: 'auditum.collection/1',
      collection_id: 'non-overriding-silence-roundtrip',
      collection_kind: 'listening_score',
      title: 'Non-overriding coded silence round-trip',
      created_at: '2026-12-28T12:00:00Z',
      members: [{ genesis_id: gScore, head_ids: hScore, status: 'present', duration_ms: 8_000 }],
      score_tracks: [
        {
          track_id: 'snd',
          kind: 'sound',
          cues: [
            { cue_id: 's1', start_ms: 0, end_ms: 8_000, member_genesis_id: gScore, media_id: 'm0' },
          ],
        },
        {
          track_id: 'sil-muted',
          kind: 'coded_silence',
          mute: true,
          cues: [{ cue_id: 'm1', start_ms: 1_000, end_ms: 2_000, overrides_sound: true }],
        },
        {
          track_id: 'sil-mixed',
          kind: 'coded_silence',
          mute: false,
          cues: [
            { cue_id: 'k-frac', start_ms: 1_000, end_ms: 1_000.4, overrides_sound: false },
            { cue_id: 'k-nonoverride', start_ms: 3_000, end_ms: 4_000, overrides_sound: false },
            { cue_id: 'k-active', start_ms: 5_000, end_ms: 6_000, overrides_sound: true },
          ],
        },
      ],
    }

    core.validateCollection(nonOverridingCollection)
    const beforeFractional = core.evaluateScoreAtTime(nonOverridingCollection, 1_000)
    expect(beforeFractional.coded_silence_active).toBe(true)
    expect(beforeFractional.sound_overridden_by_coded_silence).toBe(false)
    expect(beforeFractional.audible_sound_cues).toHaveLength(1)

    const beforeNonOverride = core.evaluateScoreAtTime(nonOverridingCollection, 3_500)
    expect(beforeNonOverride.coded_silence_active).toBe(true)
    expect(beforeNonOverride.sound_overridden_by_coded_silence).toBe(false)
    expect(beforeNonOverride.audible_sound_cues).toHaveLength(1)

    const importedMixed = await auditumCollectionToCestaScore(nonOverridingCollection)
    const soundAssetId =
      importedMixed.score.tracks[0]!.kind === 'sound'
        ? importedMixed.score.tracks[0]!.cues[0]!.audioAssetId
        : createStableId(1_724_600_999_000)

    const reexportedMixed = await cestaScoreToAuditumCollection(
      structuredClone(importedMixed.score),
      {
        assets: {
          [soundAssetId]: { genesisId: gScore, headIds: hScore, mediaId: 'm0' },
        },
      },
      { inactiveCodedSilences: importedMixed.inactiveCodedSilences },
    )
    core.validateCollection(reexportedMixed)

    // Fractional [1000, 1000.4) non-overriding coded silence remains active at t = 1000 ms.
    const afterFractional = core.evaluateScoreAtTime(reexportedMixed, 1_000)
    expect(afterFractional.coded_silence_active).toBe(true)
    expect(afterFractional.sound_overridden_by_coded_silence).toBe(false)
    expect(afterFractional.audible_sound_cues).toHaveLength(1)

    // Muted coded silence stays inactive at t = 1500 ms.
    const afterMuted = core.evaluateScoreAtTime(reexportedMixed, 1_500)
    expect(afterMuted.coded_silence_active).toBe(false)
    expect(afterMuted.sound_overridden_by_coded_silence).toBe(false)
    expect(afterMuted.audible_sound_cues).toHaveLength(1)

    // Non-overriding coded silence remains active without overriding overlapping sound.
    const afterNonOverride = core.evaluateScoreAtTime(reexportedMixed, 3_500)
    expect(afterNonOverride.coded_silence_active).toBe(true)
    expect(afterNonOverride.sound_overridden_by_coded_silence).toBe(false)
    expect(afterNonOverride.audible_sound_cues).toHaveLength(1)
    expect(afterNonOverride.suppressed_sound_cues).toHaveLength(0)

    // Active overriding coded silence continues to suppress overlapping sound.
    const afterActive = core.evaluateScoreAtTime(reexportedMixed, 5_500)
    expect(afterActive.coded_silence_active).toBe(true)
    expect(afterActive.sound_overridden_by_coded_silence).toBe(true)
    expect(afterActive.audible_sound_cues).toHaveLength(0)
    expect(afterActive.suppressed_sound_cues).toHaveLength(1)
  })
})
