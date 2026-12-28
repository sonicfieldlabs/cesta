import { describe, expect, it } from 'vitest'
import {
  addEditRecipe,
  addListeningRecord,
  assertValidItem,
  assertValidListeningScore,
  createAgentIdentity,
  createEditRecipe,
  createEditRecipeVersion,
  createStableId,
  provenanceForAgent,
  reviseListeningRecord,
  type AudioAsset,
  type Item,
  type ListeningRecord,
  type ListeningScore,
  type Location,
  type LocationPrivacy,
  type WorkstationNote,
} from '@cesta/domain'
import { strictestLocationPrivacy } from '@cesta/geospatial'
import { cloneSeedItems, seedIds, seedWorkspace } from '@cesta/testing'
import {
  AUDITUM_GOVERNANCE_PROFILE,
  AUDITUM_OWNER_LOCAL_AUDIENCE,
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
  sha256Hex,
  validateAuditumCollection,
  type AuditumCollection,
  type AuditumDisclosure,
  type AuditumLayer,
  type AuditumManifest,
  type DerivationLayer,
  type EncounterLayer,
  type ObservationLayer,
  type Sha256Ref,
} from '../src/index.js'

const BASE_TIME = new Date('2026-08-15T14:30:00.000Z')

function makeSyntheticWav(byteLength = 256): Uint8Array {
  const wav = new Uint8Array(byteLength)
  wav.set(new TextEncoder().encode('RIFF'), 0)
  const view = new DataView(wav.buffer)
  view.setUint32(4, byteLength - 8, true)
  wav.set(new TextEncoder().encode('WAVEfmt '), 8)
  for (let index = 16; index < byteLength; index += 1) {
    wav[index] = (index * 31) & 0xff
  }
  return wav
}

async function buildRichCestaFixture(): Promise<{
  item: Item
  wavBytes: Uint8Array
  note: WorkstationNote
}> {
  const wavBytes = makeSyntheticWav(256)
  const wavSha = await sha256Hex(wavBytes)
  const base = cloneSeedItems()[0]!

  const primaryAsset: AudioAsset = {
    ...base.audioAssets[0]!,
    fileSizeBytes: wavBytes.byteLength,
    sha256: wavSha,
    durationMs: 30_000,
    sampleRateHz: 48_000,
    channels: 2,
  }

  const calibratedCapture = {
    ...base.captureEvents[0]!,
    assetId: primaryAsset.id,
    equipment: {
      recorder: 'Cesta Field Recorder',
      microphones: 'LOM Usi Pro Stereo Pair',
      splOffsetDb: 12.5,
      levelStats: { peakDbfs: -6.2, rmsDbfs: -24.8, clippedSamples: 0 },
    },
    fieldContext: 'Morning rain clearing beside the stone canal.',
  }

  const sensitiveCaptureLoc: Location = {
    ...base.locations[0]!,
    role: 'capture',
    geometry: { type: 'Point', coordinates: [-75.786123, 5.793456] },
    label: 'PRIVATE BENCH 42 BEHIND MILL',
    accuracyM: 4.5,
    altitudeM: 1912,
    privacy: 'blurred',
    municipality: 'Jericó',
    administrativeArea: 'Antioquia',
    countryCode: 'CO',
    notes: 'Exact gate coordinates — keep private.',
  }

  const hiddenListeningLoc: Location = {
    ...base.locations[1]!,
    role: 'listening',
    geometry: { type: 'Point', coordinates: [-75.785987, 5.793111] },
    label: 'SECRET COURTYARD STEP',
    accuracyM: 2.1,
    privacy: 'hidden',
  }

  // Mark seeded public accounts as public so they export as public observation layers.
  let item: Item = assertValidItem({
    ...base,
    acousticEnvironment: 'rural',
    recordingCategory: 'soundscape',
    audioAssets: [primaryAsset],
    captureEvents: [calibratedCapture],
    locations: [sensitiveCaptureLoc, hiddenListeningLoc],
    listeningRecords: base.listeningRecords.map((record) => ({
      ...record,
      visibility: 'public',
    })),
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

  // Append a human revision on the first public listening record.
  const firstHuman = item.listeningRecords[0]!
  item = reviseListeningRecord(
    item,
    firstHuman.id,
    {
      body: 'Second pass confirms the metallic tap occurs every four seconds behind the canal flow.',
    },
    item.revision,
    firstHuman.authorIdentityId,
    new Date('2026-08-15T15:00:00.000Z'),
  )

  // Append a public machine-authored Listening Record with AgentProvenance.
  const agent = createAgentIdentity(
    {
      workspaceId: seedWorkspace.id,
      projectId: item.projectId,
      actorId: createStableId(BASE_TIME.getTime() + 10),
      displayName: 'Acoustic Event Analyzer',
      providerOrRuntime: 'local-onnx-runtime',
      model: 'acoustic-events',
      modelVersion: '2.1.0',
      harness: 'cesta-analyzer',
      responsibleUserId: seedIds.userAna,
      responsiblePolicy: 'Machine observations require human review.',
      capabilities: ['get_item', 'create_listening_record'],
      enabled: true,
    },
    BASE_TIME,
  )

  const machineRecord: ListeningRecord = {
    id: createStableId(BASE_TIME.getTime() + 20),
    itemId: item.id,
    target: { type: 'asset', assetId: primaryAsset.id },
    authorIdentityId: agent.actorId,
    actorKind: 'agent',
    authorship: 'machine',
    title: 'Spectral periodicity pass',
    body: 'Detected narrowband transient bursts near 2.4 kHz between 15 s and 23 s.',
    language: 'en',
    visibility: 'public',
    epistemicSummary: ['measured', 'inferred'],
    agentProvenance: provenanceForAgent(agent, BASE_TIME, wavSha, { windowMs: 1000 }),
    statements: [
      {
        id: createStableId(BASE_TIME.getTime() + 21),
        category: 'measured',
        body: 'Peak spectral centroid at 2410 Hz.',
        confidence: 0.92,
        startMs: 15_100,
        endMs: 23_200,
      },
    ],
    annotations: [
      {
        id: createStableId(BASE_TIME.getTime() + 22),
        listeningRecordId: createStableId(BASE_TIME.getTime() + 20),
        targetAssetId: primaryAsset.id,
        startMs: 15_100,
        endMs: 23_200,
        body: 'Transient impact cluster',
        motivation: 'measuring',
        epistemicStatus: 'measured',
        confidence: 0.89,
        tags: ['transient', '2.4khz'],
        createdAt: BASE_TIME.toISOString(),
        updatedAt: BASE_TIME.toISOString(),
      },
    ],
    customFields: {},
    createdAt: BASE_TIME.toISOString(),
    updatedAt: BASE_TIME.toISOString(),
    revision: 1,
  }
  machineRecord.annotations[0]!.listeningRecordId = machineRecord.id
  item = addListeningRecord(item, machineRecord, BASE_TIME)

  // Append a versioned non-destructive Edit Recipe (v1 -> v2) with trim, fades, EQ, gain.
  const recipeV1 = createEditRecipe(
    item,
    {
      sourceAssetId: primaryAsset.id,
      name: 'Canal clean trim',
      operations: [
        { type: 'trim', startMs: 1_000, endMs: 25_000 },
        { type: 'fade_in', durationMs: 300, curve: 'qsin' },
        { type: 'fade_out', durationMs: 500, curve: 'linear' },
        {
          type: 'eq',
          highpass: { enabled: true, frequencyHz: 80 },
          bands: [{ enabled: true, frequencyHz: 2_400, gainDb: -2.5, q: 1.8 }],
          lowpass: { enabled: false, frequencyHz: 18_000 },
        },
        { type: 'gain', db: 1.5 },
      ],
      output: {
        container: 'wav',
        codec: 'pcm_s24le',
        sampleRatePolicy: 'preserve',
        channelPolicy: 'preserve',
      },
      createdByUserId: seedIds.userAna,
    },
    new Date('2026-08-15T16:00:00.000Z'),
  )
  item = addEditRecipe(item, recipeV1, new Date('2026-08-15T16:00:00.000Z'))

  const recipeV2 = createEditRecipeVersion(
    item,
    recipeV1.id,
    {
      name: 'Canal broadcast master',
      operations: [
        ...recipeV1.operations,
        {
          type: 'loudness_normalize',
          integratedLufs: -18,
          truePeakDbtp: -1.5,
          mode: 'two_pass',
        },
      ],
      output: {
        container: 'flac',
        sampleRatePolicy: '48000',
        channelPolicy: 'stereo',
      },
      createdByUserId: seedIds.userAna,
    },
    new Date('2026-08-15T16:10:00.000Z'),
  )
  item = addEditRecipe(item, recipeV2, new Date('2026-08-15T16:10:00.000Z'))

  const note: WorkstationNote = {
    id: createStableId(BASE_TIME.getTime() + 99),
    workspaceId: seedWorkspace.id,
    projectId: item.projectId,
    title: 'Field context note',
    body: 'Compare this capture with the afternoon market walk.',
    language: 'en',
    tags: ['context', 'comparison'],
    createdByUserId: seedIds.userAna,
    createdAt: '2026-08-15T16:20:00.000Z',
    updatedAt: '2026-08-15T16:20:00.000Z',
    revision: 1,
  }

  return { item, wavBytes, note }
}

async function bundleInputToUnpacked(
  bundle: Awaited<ReturnType<typeof cestaItemToAuditumBundleInput>>,
  options: { dropDisclosures?: boolean } = {},
) {
  const layers = new Map<Sha256Ref, AuditumLayer>()
  for (const layer of bundle.layers) {
    const computed = await computeAuditumLayerId(layer)
    layers.set(computed.id, layer)
  }
  const disclosures = new Map<Sha256Ref, AuditumDisclosure>()
  if (!options.dropDisclosures) {
    for (const disc of bundle.disclosures ?? []) {
      const computed = await computeAuditumDisclosureId(disc)
      disclosures.set(computed.id, disc)
    }
  }
  const entries = new Map<string, Uint8Array>()
  if (bundle.mediaFiles instanceof Map) {
    for (const [path, bytes] of bundle.mediaFiles.entries()) entries.set(path, bytes)
  } else if (bundle.mediaFiles) {
    for (const [path, bytes] of Object.entries(bundle.mediaFiles)) entries.set(path, bytes)
  }
  const manifest: AuditumManifest = {
    format: 'auditum/1',
    spec_revision: bundle.specRevision,
    profiles: [...(bundle.profiles ?? [])],
    required_profiles: [...(bundle.requiredProfiles ?? [])],
    genesis_id: bundle.genesisId!,
    head_ids: [...layers.keys()].slice(-1),
    logical_ids: [...(bundle.logicalIds ?? [])],
    projection: options.dropDisclosures ? 'redacted' : bundle.projection,
    media: bundle.media,
    entries: {},
  }
  return { manifest, layers, disclosures, entries }
}

describe('RFC 8785 JCS canonicalization', () => {
  it('serializes sparse arrays as JSON null holes rather than empty slots', () => {
    const sparse = new Array<number>(3)
    sparse[0] = 1
    sparse[2] = 3
    expect(canonicalizeJcs(sparse)).toBe('[1,null,3]')
    expect(JSON.parse(canonicalizeJcs(sparse))).toEqual([1, null, 3])
    expect(canonicalizeJcs([undefined, -0, 'ok'])).toBe('[null,0,"ok"]')
  })
})

describe('Cesta <-> Auditum Record Item adapter', () => {
  it('converts a rich Cesta Item into an embedded AuditumBundleInput and round-trips losslessly', async () => {
    const { item, wavBytes, note } = await buildRichCestaFixture()
    const bundle = await cestaItemToAuditumBundleInput(item, wavBytes, { notes: [note] })

    expect(bundle.projection).toBe('full')
    expect(bundle.profiles).toContain(CESTA_AUDITUM_PROFILE)
    expect(bundle.profiles).toContain(AUDITUM_GOVERNANCE_PROFILE)
    expect(bundle.logicalIds).toEqual([item.id])
    expect(bundle.media).toHaveLength(1)
    expect(bundle.media[0]).toMatchObject({
      id: 'm0',
      status: 'embedded',
      bytes: wavBytes.byteLength,
      mime: 'audio/wav',
      sample_rate_hz: 48_000,
      channels: 2,
    })

    const encounter = bundle.layers.find(
      (layer): layer is EncounterLayer => layer.kind === 'encounter',
    )!
    expect(encounter.capture_apparatus).toMatchObject({
      device: 'Cesta Field Recorder',
      microphones: ['LOM Usi Pro Stereo Pair'],
      sample_rate_hz: 48_000,
      channels: 2,
    })
    expect(encounter.capture_apparatus?.notes).toContain('SPL calibration offset: +12.5 dB')
    expect(encounter.environment?.coarse_region).toMatch(/^grid:blurred\(/)
    expect(encounter.environment?.setting).toBe('rural')

    // Zero private location leakage in ANY public layer.
    const publicLayersJson = JSON.stringify(bundle.layers)
    expect(publicLayersJson).not.toContain('PRIVATE BENCH 42')
    expect(publicLayersJson).not.toContain('SECRET COURTYARD STEP')
    expect(publicLayersJson).not.toContain('-75.786123')
    expect(publicLayersJson).not.toContain('5.793456')
    expect(publicLayersJson).not.toContain('-75.785987')
    expect(publicLayersJson).not.toContain('5.793111')

    // Exact GPS is isolated in disclosures/ under audience "private_place".
    const locDisclosures = bundle.disclosures!.filter((d) => d.category === 'location')
    expect(locDisclosures).toHaveLength(2)
    expect(locDisclosures.every((d) => d.audience === AUDITUM_PRIVATE_PLACE_AUDIENCE)).toBe(true)

    // Public human revision chain & machine observation layers.
    const observations = bundle.layers.filter(
      (layer): layer is ObservationLayer => layer.kind === 'observation',
    )
    expect(observations).toHaveLength(4)
    const machineObs = observations.find((obs) => obs.listener.type === 'model')!
    expect(machineObs.claim_permissions?.heard_allowed).toBe(false)
    expect(machineObs.input_rendition).toMatchObject({
      submitted_sha256: item.audioAssets[0]!.sha256,
      binding_basis: 'verified',
    })

    const revisedHumanObs = observations.find(
      (obs) => obs.context_policy === 'informed' && (obs.context_layer_ids?.length ?? 0) === 1,
    )
    expect(revisedHumanObs).toBeDefined()
    expect(revisedHumanObs!.parent_ids).toEqual(revisedHumanObs!.context_layer_ids)

    // Non-destructive edit recipes as reversible derivation layers (v1 -> v2).
    const derivations = bundle.layers.filter(
      (layer): layer is DerivationLayer => layer.kind === 'derivation',
    )
    expect(derivations).toHaveLength(2)
    expect(derivations.every((d) => d.operation === 'cesta.edit_recipe')).toBe(true)
    expect(derivations.every((d) => d.reversibility === 'reversible')).toBe(true)
    expect(derivations.every((d) => d.new_subject === false)).toBe(true)
    const v1Id = (await computeAuditumLayerId(derivations[0]!)).id
    expect(derivations[1]!.parent_ids).toEqual([v1Id])

    // Round-trip back to Cesta (full archive with disclosures intact).
    const unpacked = await bundleInputToUnpacked(bundle)
    const imported = await auditumToCestaItem(unpacked)

    expect(imported.isCestaOrigin).toBe(true)
    expect(imported.item.id).toBe(item.id)
    expect(imported.mediaBytesByAssetId.get(item.audioAssets[0]!.id)).toEqual(wavBytes)
    expect(imported.item.captureEvents[0]?.equipment).toMatchObject({
      recorder: 'Cesta Field Recorder',
      microphones: 'LOM Usi Pro Stereo Pair',
      splOffsetDb: 12.5,
    })
    expect(imported.item.locations).toHaveLength(2)
    expect(imported.item.locations[0]?.geometry).toEqual(item.locations[0]?.geometry)
    expect(imported.item.listeningRecords).toHaveLength(4)
    expect(imported.item.listeningRecords.some((r) => r.revisesRecordId !== undefined)).toBe(true)
    expect(imported.item.editRecipes).toHaveLength(2)
    expect(imported.item.editRecipes![0]?.operations).toEqual(item.editRecipes![0]?.operations)
    expect(imported.notes).toHaveLength(1)

    // Redacted archive (disclosures stripped) restores generalized grid cell only.
    const unpackedRedacted = await bundleInputToUnpacked(bundle, { dropDisclosures: true })
    const importedRedacted = await auditumToCestaItem(unpackedRedacted)
    expect(importedRedacted.item.locations).toHaveLength(1)
    expect(importedRedacted.item.locations[0]?.geometry).toBeUndefined()
    expect(importedRedacted.item.locations[0]?.publicGeometry?.type).toBe('Polygon')
    expect(importedRedacted.item.locations[0]?.label).toBe('Generalized location')
    expect(JSON.stringify(importedRedacted.item)).not.toContain('PRIVATE BENCH 42')
    expect(JSON.stringify(importedRedacted.item)).not.toContain('-75.786123')
  })

  it('isolates hidden locations, equipment credentials, agent secrets, and private listening accounts into disclosures', async () => {
    const { item: base, wavBytes } = await buildRichCestaFixture()
    const syntheticApiKey = ['sk', 'synthetic', 'secret', 'key', '987654321'].join('-')
    const syntheticBearer = 'Bearer tok_synthetic_bearer_xyz123456'
    const privateBody = 'Confidential personal reflection naming a private neighbor.'
    const hiddenFieldContext = 'Recorded behind House 14 on Calle Privada.'

    const privateRecord: ListeningRecord = {
      id: createStableId(BASE_TIME.getTime() + 400),
      itemId: base.id,
      target: { type: 'asset', assetId: base.audioAssets[0]!.id },
      authorIdentityId: seedIds.userAna,
      actorKind: 'human',
      authorship: 'human',
      title: 'Private reflection',
      body: privateBody,
      language: 'en',
      visibility: 'private',
      epistemicSummary: ['heard'],
      statements: [
        {
          id: createStableId(BASE_TIME.getTime() + 401),
          category: 'heard',
          body: 'Private whispered phrase not for release.',
        },
      ],
      annotations: [],
      customFields: {},
      createdAt: '2026-08-15T17:00:00.000Z',
      updatedAt: '2026-08-15T17:00:00.000Z',
      revision: 1,
    }

    const withSecrets: Item = assertValidItem({
      ...base,
      captureEvents: [
        {
          ...base.captureEvents[0]!,
          equipment: {
            recorder: 'Sound Devices MixPre-3',
            microphones: 'LOM Usi Pro',
            splOffsetDb: 12.5,
            api_key: syntheticApiKey,
            authorization: syntheticBearer,
            gps_raw: { lat: 5.793456, lon: -75.786123 },
            unapprovedBlob: { internalNote: 'private-operator-code' },
          },
          fieldContext: hiddenFieldContext,
        },
      ],
      listeningRecords: [
        ...base.listeningRecords.map((rec) =>
          rec.agentProvenance
            ? {
                ...rec,
                agentProvenance: {
                  ...rec.agentProvenance,
                  parameters: {
                    windowMs: 1000,
                    apiKey: syntheticApiKey,
                    endpointUrl: 'https://user:pass@internal.local/v1?token=secret',
                  },
                },
              }
            : rec,
        ),
        privateRecord,
      ],
      rights: {
        ...base.rights,
        publicLocationPolicy: 'hidden',
      },
    })

    const bundle = await cestaItemToAuditumBundleInput(withSecrets, wavBytes)
    const publicJson = JSON.stringify(bundle.layers)

    // None of the hidden location, API keys, private equipment blobs, or private listening prose appear in public layers.
    expect(publicJson).not.toContain(syntheticApiKey)
    expect(publicJson).not.toContain(syntheticBearer)
    expect(publicJson).not.toContain('private-operator-code')
    expect(publicJson).not.toContain('internal.local')
    expect(publicJson).not.toContain(privateBody)
    expect(publicJson).not.toContain('Private whispered phrase')
    expect(publicJson).not.toContain(hiddenFieldContext)
    expect(publicJson).not.toContain('-75.786123')
    expect(publicJson).not.toContain('5.793456')

    const encounter = bundle.layers[0] as EncounterLayer
    expect(encounter.environment?.coarse_region).toBeUndefined()
    expect(encounter.environment?.notes).toBeUndefined()

    // Disclosures isolate each sensitive class cleanly.
    const disclosures = bundle.disclosures ?? []
    expect(disclosures.some((d) => d.audience === AUDITUM_PRIVATE_PLACE_AUDIENCE)).toBe(true)
    expect(disclosures.some((d) => d.audience === AUDITUM_PRIVATE_LISTENING_AUDIENCE)).toBe(true)
    expect(disclosures.some((d) => d.audience === AUDITUM_OWNER_LOCAL_AUDIENCE)).toBe(true)

    // Full unredacted import restores private listening account and private equipment losslessly.
    const fullImported = await auditumToCestaItem(await bundleInputToUnpacked(bundle))
    expect(fullImported.item.listeningRecords.some((r) => r.id === privateRecord.id)).toBe(true)
    expect(fullImported.item.captureEvents[0]?.equipment.api_key).toBe(syntheticApiKey)
    expect(fullImported.item.captureEvents[0]?.fieldContext).toBe(hiddenFieldContext)

    // Redacted import (disclosures dropped) contains ZERO leaked data and remains domain-valid.
    const redactedImported = await auditumToCestaItem(
      await bundleInputToUnpacked(bundle, { dropDisclosures: true }),
    )
    const redactedJson = JSON.stringify(redactedImported.item)
    expect(redactedJson).not.toContain(syntheticApiKey)
    expect(redactedJson).not.toContain(syntheticBearer)
    expect(redactedJson).not.toContain(privateBody)
    expect(redactedJson).not.toContain(hiddenFieldContext)
    expect(redactedImported.item.locations).toHaveLength(0)
    expect(redactedImported.item.listeningRecords.some((r) => r.id === privateRecord.id)).toBe(
      false,
    )
  })

  it('scrubs coordinates, hidden place labels, and signed-query credentials from allowlisted scalars and listening context', async () => {
    const { item: base, wavBytes } = await buildRichCestaFixture()
    const coordRecorder = 'MixPre-3 at 5.793456, -75.786123'
    const signedMic =
      'LOM Usi https://cdn.example.org/cal.json?sig=deadbeef99&X-Amz-Signature=amzsig123'
    const userinfoSoftware = 'https://operator:pass123@recorder.example.org/fw'
    const signedModelRev = 'v2.1?token=tok_signed_999&api_key=key_secret_456'
    const dmsLanguage = 'en 5°47\'36"N 75°47\'10"W'
    const sensitiveContext =
      'Listening beside SECRET COURTYARD STEP (5.793111, -75.785987) via https://archive.example.org/ref?sig=abc987'

    const hardenedItem: Item = assertValidItem({
      ...base,
      captureEvents: [
        {
          ...base.captureEvents[0]!,
          equipment: {
            recorder: coordRecorder,
            microphones: signedMic,
            software: userinfoSoftware,
            splOffsetDb: 12.5,
          },
          fieldContext: 'Morning rain clearing beside the stone canal.',
        },
      ],
      listeningRecords: base.listeningRecords.map((rec, index) => {
        if (rec.agentProvenance) {
          return {
            ...rec,
            context: sensitiveContext,
            agentProvenance: {
              ...rec.agentProvenance,
              parameters: {
                windowMs: 1000,
                modelRevision: signedModelRev,
                language: dmsLanguage,
              },
            },
          }
        }
        return index === 0 ? { ...rec, context: sensitiveContext } : rec
      }),
      rights: { ...base.rights, publicLocationPolicy: 'hidden' },
    })

    const bundle = await cestaItemToAuditumBundleInput(hardenedItem, wavBytes)
    const publicJson = JSON.stringify(bundle.layers)

    expect(publicJson).not.toContain('5.793456')
    expect(publicJson).not.toContain('-75.786123')
    expect(publicJson).not.toContain('5.793111')
    expect(publicJson).not.toContain('-75.785987')
    expect(publicJson).not.toContain('SECRET COURTYARD STEP')
    expect(publicJson).not.toContain('deadbeef99')
    expect(publicJson).not.toContain('amzsig123')
    expect(publicJson).not.toContain('operator:pass123')
    expect(publicJson).not.toContain('tok_signed_999')
    expect(publicJson).not.toContain('key_secret_456')
    expect(publicJson).not.toContain("5°47'36")
    expect(publicJson).not.toContain('abc987')

    const ownerLocalDisclosures = (bundle.disclosures ?? []).filter(
      (d) => d.audience === AUDITUM_OWNER_LOCAL_AUDIENCE,
    )
    expect(ownerLocalDisclosures.length).toBeGreaterThanOrEqual(3)

    // Full import restores original equipment, agent parameters, and listening context.
    const fullImported = await auditumToCestaItem(await bundleInputToUnpacked(bundle))
    expect(fullImported.item.captureEvents[0]?.equipment).toMatchObject({
      recorder: coordRecorder,
      microphones: signedMic,
      software: userinfoSoftware,
      splOffsetDb: 12.5,
    })
    const fullMachine = fullImported.item.listeningRecords.find((r) => r.agentProvenance)!
    expect(fullMachine.agentProvenance?.parameters).toMatchObject({
      windowMs: 1000,
      modelRevision: signedModelRev,
      language: dmsLanguage,
    })
    expect(fullMachine.context).toBe(sensitiveContext)

    // Redacted import drops all isolated values cleanly.
    const redactedImported = await auditumToCestaItem(
      await bundleInputToUnpacked(bundle, { dropDisclosures: true }),
    )
    const redactedJson = JSON.stringify(redactedImported.item)
    expect(redactedJson).not.toContain('5.793456')
    expect(redactedJson).not.toContain('SECRET COURTYARD STEP')
    expect(redactedJson).not.toContain('deadbeef99')
    expect(redactedJson).not.toContain('operator:pass123')
    expect(redactedJson).not.toContain('tok_signed_999')
    expect(redactedJson).not.toContain("5°47'36")
    expect(redactedJson).not.toContain('abc987')
    expect(redactedImported.item.listeningRecords.every((r) => r.context === undefined)).toBe(true)

    // Short 2-character ASCII hidden place label ("Q7") is also scrubbed across equipment,
    // agent parameters, listening context, encounter title, and observation prose, while
    // leaving unrelated substrings like "EQ700" untouched.
    const shortLabelItem: Item = assertValidItem({
      ...base,
      title: 'Dawn chorus near Q7',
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
          equipment: {
            recorder: 'MixPre-3 at Q7',
            microphones: 'EQ700 Stereo Pair',
            splOffsetDb: 12.5,
          },
          fieldContext: 'Morning field capture.',
        },
      ],
      listeningRecords: base.listeningRecords.map((rec) =>
        rec.agentProvenance
          ? {
              ...rec,
              body: 'Peak energy recorded around q7.',
              context: 'Station Q7',
              agentProvenance: {
                ...rec.agentProvenance,
                parameters: { windowMs: 1000, modelRevision: 'v2-Q7' },
              },
            }
          : { ...rec, body: 'Heard wind at Q7.', context: 'Beside Q7' },
      ),
      rights: { ...base.rights, publicLocationPolicy: 'hidden' },
    })

    const shortLabelBundle = await cestaItemToAuditumBundleInput(shortLabelItem, wavBytes)
    const shortLabelPublicJson = JSON.stringify(shortLabelBundle.layers)
    expect(shortLabelPublicJson).not.toMatch(/(?<![A-Za-z0-9])Q7(?![A-Za-z0-9])/iu)
    expect(shortLabelPublicJson).toContain('EQ700 Stereo Pair')
  })

  it('sets input_rendition.binding_basis to unknown when submitted digest does not match verified bytes', async () => {
    const { item: base, wavBytes } = await buildRichCestaFixture()
    const mismatchedDigest = 'f'.repeat(64)
    const withMismatch: Item = assertValidItem({
      ...base,
      listeningRecords: base.listeningRecords.map((rec) =>
        rec.agentProvenance
          ? {
              ...rec,
              agentProvenance: {
                ...rec.agentProvenance,
                inputAssetSha256: mismatchedDigest,
              },
            }
          : rec,
      ),
    })

    // Even when embedded WAV bytes are supplied, a mismatched 64-hex inputAssetSha256 is NOT verified.
    const embeddedBundle = await cestaItemToAuditumBundleInput(withMismatch, wavBytes)
    const embeddedMachine = embeddedBundle.layers.find(
      (layer): layer is ObservationLayer =>
        layer.kind === 'observation' && layer.listener.type === 'model',
    )!
    expect(embeddedMachine.input_rendition?.submitted_sha256).toBe(mismatchedDigest)
    expect(embeddedMachine.input_rendition?.binding_basis).toBe('unknown')

    // Sidecar mode without audio bytes also marks binding_basis as unknown even when hashes match metadata.
    const sidecarBundle = await cestaItemToAuditumBundleInput(base, undefined, { mode: 'sidecar' })
    const sidecarMachine = sidecarBundle.layers.find(
      (layer): layer is ObservationLayer =>
        layer.kind === 'observation' && layer.listener.type === 'model',
    )!
    expect(sidecarMachine.input_rendition?.submitted_sha256).toBe(base.audioAssets[0]!.sha256)
    expect(sidecarMachine.input_rendition?.binding_basis).toBe('unknown')
  })

  it('rejects direct projection: redacted fail-closed so projection_receipt layers cannot be bypassed', async () => {
    const { item, wavBytes } = await buildRichCestaFixture()
    await expect(
      cestaItemToAuditumBundleInput(item, wavBytes, { projection: 'redacted' }),
    ).rejects.toThrow(/projectAuditum/)
  })

  it('supports lightweight external sidecar mode and listening-only items', async () => {
    const { item } = await buildRichCestaFixture()
    const sidecarBundle = await cestaItemToAuditumBundleInput(item, undefined, {
      mode: 'sidecar',
      externalResolvers: { [item.audioAssets[0]!.id]: ['https://archive.example.org/m0.wav'] },
    })

    expect(sidecarBundle.projection).toBe('thin')
    expect(sidecarBundle.mediaFiles).toBeUndefined()
    expect(sidecarBundle.media[0]).toMatchObject({
      id: 'm0',
      status: 'external',
      sha256: item.audioAssets[0]!.sha256,
      bytes: item.audioAssets[0]!.fileSizeBytes,
      resolvers: [
        `cas:sha256:${item.audioAssets[0]!.sha256}`,
        'https://archive.example.org/m0.wav',
      ],
    })

    // Listening-only Cesta Item (no audio assets) records honest non_audio absence.
    const listeningOnly = cloneSeedItems().find((candidate) => candidate.audioAssets.length === 0)!
    const nonAudioBundle = await cestaItemToAuditumBundleInput(listeningOnly)
    const enc = nonAudioBundle.layers.find((l): l is EncounterLayer => l.kind === 'encounter')!
    expect(nonAudioBundle.media).toEqual([])
    expect(enc.media_absence).toMatchObject({ absence_kind: 'non_audio' })
  })

  it('rejects mismatched audio payload bytes against recorded Asset metadata', async () => {
    const { item, wavBytes } = await buildRichCestaFixture()
    const tampered = new Uint8Array(wavBytes)
    tampered[tampered.length - 1] = (tampered[tampered.length - 1]! + 1) & 0xff
    await expect(cestaItemToAuditumBundleInput(item, tampered)).rejects.toThrow(
      /does not match recorded size/,
    )
  })

  it('enforces the GPS privacy policy matrix across all location and item policy combinations', async () => {
    const policies: LocationPrivacy[] = ['exact', 'blurred', 'area_only', 'hidden']
    const base = cloneSeedItems()[0]!
    const sensitive = 'PRIVATE FRONT DOOR 999'

    for (const locPrivacy of policies) {
      for (const itemPolicy of policies) {
        const candidate: Item = assertValidItem({
          ...base,
          locations: [
            {
              ...base.locations[0]!,
              role: 'capture',
              geometry: { type: 'Point', coordinates: [-75.786123, 5.793456] },
              label: sensitive,
              privacy: locPrivacy,
              accuracyM: 2,
              altitudeM: 1800,
            },
          ],
          captureEvents: [{ ...base.captureEvents[0]!, locationId: base.locations[0]!.id }],
          listeningRecords: base.listeningRecords.map((r) => ({ ...r, locationId: undefined })),
          rights: { ...base.rights, publicLocationPolicy: itemPolicy },
        })

        const bundle = await cestaItemToAuditumBundleInput(candidate, undefined, {
          mode: 'sidecar',
        })
        const publicText = JSON.stringify(bundle.layers)
        expect(publicText).not.toContain(sensitive)
        expect(publicText).not.toContain('-75.786123')
        expect(publicText).not.toContain('5.793456')

        const enc = bundle.layers[0] as EncounterLayer
        const effective = strictestLocationPrivacy(locPrivacy, itemPolicy)
        if (effective === 'hidden') {
          expect(enc.environment?.coarse_region).toBeUndefined()
        } else {
          expect(enc.environment?.coarse_region).toBeTruthy()
        }
        const locDiscs = bundle.disclosures!.filter((d) => d.category === 'location')
        expect(locDiscs).toHaveLength(1)
        expect(locDiscs[0]!.audience).toBe('private_place')
      }
    }
  })

  it('preserves structured third-party tierEvent fields (value, unit, value_status, absence_reason) across import and re-export', async () => {
    const wavBytes = makeSyntheticWav(128)
    const wavSha = await sha256Hex(wavBytes)

    const enc: EncounterLayer = {
      schema: 'auditum.layer/1',
      kind: 'encounter',
      parent_ids: [],
      created_at: '2026-12-27T11:00:00Z',
      occurred_at: '2026-12-27T10:55:00Z',
      time_zone: 'America/Bogota',
      subject: 'Planetary ELF sensor observation',
      media_refs: ['m0'],
      capture_apparatus: {
        device: 'Induction Coil Array',
        sample_rate_hz: 48_000,
        channels: 1,
      },
      environment: {
        coarse_region: 'Highland observatory',
        setting: 'natural',
      },
      ext: {
        'org.sonicfieldlabs.cosmoaudition/1': { station_code: 'OBS-01' },
      },
    }
    const gid = (await computeAuditumLayerId(enc)).id

    const sensorObs: ObservationLayer = {
      schema: 'auditum.layer/1',
      kind: 'observation',
      parent_ids: [gid],
      created_at: '2026-12-27T11:05:12Z',
      listener: { type: 'sensor', id: 'cosmo-elf-01', label: 'Cosmoaudition ELF Pipeline' },
      time_basis: 'media_offset_ms',
      media_ref: 'm0',
      apparatus: {
        provider_id: 'cosmoaudition',
        model_id: 'schumann-tracker',
        version: '0.4.0',
      },
      claim_permissions: { heard_allowed: false, measured_allowed: true },
      tiers: [
        {
          name: 'planetary_indices',
          events: [
            {
              start_ms: 1_000,
              end_ms: 4_000,
              label: 'schumann_fundamental',
              value: 7.83,
              value_status: 'known',
              unit: 'Hz',
              confidence: 0.96,
              confidence_kind: 'calibrated_probability',
              basis: 'measured',
            },
            {
              label: 'local_voice_channel',
              value_status: 'withheld',
              absence_reason: 'Human speech withheld by observatory privacy policy',
              basis: 'undetermined',
            },
          ],
        },
      ],
      summary: 'Schumann resonance measurement with withheld voice check.',
    }
    const obsId = (await computeAuditumLayerId(sensorObs)).id

    const manifest: AuditumManifest = {
      format: 'auditum/1',
      profiles: ['org.sonicfieldlabs.cosmoaudition/1'],
      required_profiles: [],
      genesis_id: gid,
      head_ids: [obsId],
      logical_ids: ['urn:example:cosmo:0042'],
      projection: 'full',
      media: [
        {
          id: 'm0',
          status: 'embedded',
          sha256: wavSha,
          bytes: wavBytes.byteLength,
          mime: 'audio/wav',
          path: `media/sha256/${wavSha}.wav`,
          duration_ms: 10_000,
          sample_rate_hz: 48_000,
          channels: 1,
        },
      ],
      entries: {},
    }

    const imported = await auditumToCestaItem({
      manifest,
      layers: new Map<Sha256Ref, AuditumLayer>([
        [gid, enc],
        [obsId, sensorObs],
      ]),
      entries: new Map([[`media/sha256/${wavSha}.wav`, wavBytes]]),
    })

    expect(imported.isCestaOrigin).toBe(false)
    expect(imported.preservedProfiles).toEqual(['org.sonicfieldlabs.cosmoaudition/1'])
    expect(imported.item.listeningRecords).toHaveLength(1)
    expect(imported.item.listeningRecords[0]!.epistemicSummary).not.toContain('heard')

    // Re-export and verify structured tierEvent fields survive intact.
    const reexported = await cestaItemToAuditumBundleInput(imported.item, wavBytes)
    const reObs = reexported.layers.find(
      (layer): layer is ObservationLayer => layer.kind === 'observation',
    )!
    expect(reObs.tiers).toHaveLength(1)
    expect(reObs.tiers[0]!.name).toBe('planetary_indices')
    expect(reObs.tiers[0]!.events[0]).toMatchObject({
      label: 'schumann_fundamental',
      value: 7.83,
      value_status: 'known',
      unit: 'Hz',
      confidence: 0.96,
      confidence_kind: 'calibrated_probability',
      basis: 'measured',
    })
    expect(reObs.tiers[0]!.events[1]).toEqual({
      label: 'local_voice_channel',
      value_status: 'withheld',
      absence_reason: 'Human speech withheld by observatory privacy policy',
      basis: 'undetermined',
    })
    expect(Object.hasOwn(reObs.tiers[0]!.events[1]!, 'value')).toBe(false)
  })

  it('preserves utc_iso observations with media_ref, sensor observed basis when permitted, and absent-media temporal bounds', async () => {
    const wavBytes = makeSyntheticWav(128)
    const wavSha = await sha256Hex(wavBytes)

    // 1. utc_iso observation carrying media_ref + sensor observation allowing observed basis.
    const enc: EncounterLayer = {
      schema: 'auditum.layer/1',
      kind: 'encounter',
      parent_ids: [],
      created_at: '2026-12-27T11:00:00Z',
      subject: 'Hydrophone station timeline',
      media_refs: ['m0'],
      environment: { coarse_region: 'Estuary station', setting: 'natural' },
    }
    const gid = (await computeAuditumLayerId(enc)).id

    const utcSensorObs: ObservationLayer = {
      schema: 'auditum.layer/1',
      kind: 'observation',
      parent_ids: [gid],
      created_at: '2026-12-27T11:02:00Z',
      listener: { type: 'sensor', id: 'hydrophone-01', label: 'Estuary Hydrophone' },
      time_basis: 'utc_iso',
      media_ref: 'm0',
      claim_permissions: { heard_allowed: true, measured_allowed: true },
      tiers: [
        {
          name: 'arrivals',
          events: [
            {
              label: 'vessel_passage',
              start_utc: '2026-12-27T11:00:15Z',
              end_utc: '2026-12-27T11:00:45Z',
              basis: 'observed',
            },
          ],
        },
      ],
      summary: 'UTC-anchored sensor arrival on media m0.',
    }
    const obsId = (await computeAuditumLayerId(utcSensorObs)).id

    const manifest: AuditumManifest = {
      format: 'auditum/1',
      profiles: [],
      required_profiles: [],
      genesis_id: gid,
      head_ids: [obsId],
      logical_ids: ['urn:example:hydro:01'],
      projection: 'full',
      media: [
        {
          id: 'm0',
          status: 'embedded',
          sha256: wavSha,
          bytes: wavBytes.byteLength,
          mime: 'audio/wav',
          path: `media/sha256/${wavSha}.wav`,
          duration_ms: 60_000,
          sample_rate_hz: 48_000,
          channels: 1,
        },
      ],
      entries: {},
    }

    const imported = await auditumToCestaItem({
      manifest,
      layers: new Map<Sha256Ref, AuditumLayer>([
        [gid, enc],
        [obsId, utcSensorObs],
      ]),
      entries: new Map([[`media/sha256/${wavSha}.wav`, wavBytes]]),
    })
    const reexported = await cestaItemToAuditumBundleInput(imported.item, wavBytes)
    const reObs = reexported.layers.find(
      (layer): layer is ObservationLayer => layer.kind === 'observation',
    )!
    expect(reObs.time_basis).toBe('utc_iso')
    expect(reObs.media_ref).toBe('m0')
    expect(reObs.listener.type).toBe('sensor')
    expect(reObs.claim_permissions?.heard_allowed).toBe(true)
    expect(reObs.tiers[0]!.events[0]).toMatchObject({
      label: 'vessel_passage',
      start_utc: '2026-12-27T11:00:15Z',
      end_utc: '2026-12-27T11:00:45Z',
      basis: 'observed',
    })

    // 1b. Sensor observation with omitted claim_permissions also preserves observed basis.
    const implicitPermSensorObs: ObservationLayer = {
      ...utcSensorObs,
      created_at: '2026-12-27T11:03:00Z',
    }
    delete implicitPermSensorObs.claim_permissions
    const implicitObsId = (await computeAuditumLayerId(implicitPermSensorObs)).id
    const importedImplicit = await auditumToCestaItem({
      manifest: { ...manifest, head_ids: [implicitObsId] },
      layers: new Map<Sha256Ref, AuditumLayer>([
        [gid, enc],
        [implicitObsId, implicitPermSensorObs],
      ]),
      entries: new Map([[`media/sha256/${wavSha}.wav`, wavBytes]]),
    })
    const reexportedImplicit = await cestaItemToAuditumBundleInput(importedImplicit.item, wavBytes)
    const reObsImplicit = reexportedImplicit.layers.find(
      (layer): layer is ObservationLayer => layer.kind === 'observation',
    )!
    expect(reObsImplicit.claim_permissions).toBeUndefined()
    expect(reObsImplicit.tiers[0]!.events[0]?.basis).toBe('observed')

    // 2. Absent media descriptor (MASA-style listening analysis) preserves duration_ms and start_ms/end_ms.
    const masaEnc: EncounterLayer = {
      schema: 'auditum.layer/1',
      kind: 'encounter',
      parent_ids: [],
      created_at: '2026-12-27T14:00:00Z',
      subject: 'MASA live listening analysis without retained audio',
      media_refs: ['m0'],
      environment: { coarse_region: 'Listening studio', setting: 'indoor' },
    }
    const masaGid = (await computeAuditumLayerId(masaEnc)).id
    const masaObs: ObservationLayer = {
      schema: 'auditum.layer/1',
      kind: 'observation',
      parent_ids: [masaGid],
      created_at: '2026-12-27T14:05:00Z',
      listener: { type: 'human', id: 'masa-listener-01', label: 'Session Listener' },
      time_basis: 'media_offset_ms',
      media_ref: 'm0',
      tiers: [
        {
          name: 'listening_moves',
          events: [
            {
              label: 'low_drone_entry',
              start_ms: 12_000,
              end_ms: 45_000,
              basis: 'observed',
            },
          ],
        },
      ],
      summary: 'Timed listening analysis anchored to an absent live-room recording.',
    }
    const masaObsId = (await computeAuditumLayerId(masaObs)).id
    const masaManifest: AuditumManifest = {
      format: 'auditum/1',
      profiles: [],
      required_profiles: [],
      genesis_id: masaGid,
      head_ids: [masaObsId],
      logical_ids: ['urn:example:masa:session-01'],
      projection: 'absent',
      media: [
        {
          id: 'm0',
          status: 'absent',
          absence_kind: 'not_retained',
          attributed_to: 'masa-studio',
          duration_ms: 180_000,
          sample_rate_hz: 48_000,
          channels: 2,
          note: 'Live room audio not retained',
        },
      ],
      entries: {},
    }

    const masaImported = await auditumToCestaItem({
      manifest: masaManifest,
      layers: new Map<Sha256Ref, AuditumLayer>([
        [masaGid, masaEnc],
        [masaObsId, masaObs],
      ]),
    })
    expect(masaImported.item.audioAssets).toEqual([])
    expect(masaImported.item.listeningRecords[0]!.statements[0]).toMatchObject({
      startMs: 12_000,
      endMs: 45_000,
    })

    const masaReexported = await cestaItemToAuditumBundleInput(masaImported.item, undefined, {
      projection: 'absent',
    })
    expect(masaReexported.media).toEqual([
      {
        id: 'm0',
        status: 'absent',
        absence_kind: 'not_retained',
        attributed_to: 'masa-studio',
        duration_ms: 180_000,
        sample_rate_hz: 48_000,
        channels: 2,
        note: 'Live room audio not retained',
      },
    ])
    const masaReObs = masaReexported.layers.find(
      (layer): layer is ObservationLayer => layer.kind === 'observation',
    )!
    expect(masaReObs.time_basis).toBe('media_offset_ms')
    expect(masaReObs.media_ref).toBe('m0')
    expect(masaReObs.tiers[0]!.events[0]).toMatchObject({
      label: 'low_drone_entry',
      start_ms: 12_000,
      end_ms: 45_000,
      basis: 'observed',
    })

    // 3. Mixed absent m0 + embedded m1 preserves both media IDs without renumbering collision.
    const mixedEnc: EncounterLayer = {
      schema: 'auditum.layer/1',
      kind: 'encounter',
      parent_ids: [],
      created_at: '2026-12-27T15:00:00Z',
      subject: 'Mixed absent m0 and embedded m1 encounter',
      media_refs: ['m0', 'm1'],
    }
    const mixedGid = (await computeAuditumLayerId(mixedEnc)).id
    const obsOnAbsentM0: ObservationLayer = {
      schema: 'auditum.layer/1',
      kind: 'observation',
      parent_ids: [mixedGid],
      created_at: '2026-12-27T15:01:00Z',
      listener: { type: 'human', id: 'listener-m0', label: 'Room Listener' },
      time_basis: 'media_offset_ms',
      media_ref: 'm0',
      tiers: [
        {
          name: 'room',
          events: [
            { label: 'absent_stream_cue', start_ms: 5_000, end_ms: 15_000, basis: 'observed' },
          ],
        },
      ],
    }
    const obsOnEmbeddedM1: ObservationLayer = {
      schema: 'auditum.layer/1',
      kind: 'observation',
      parent_ids: [mixedGid],
      created_at: '2026-12-27T15:02:00Z',
      listener: { type: 'human', id: 'listener-m1', label: 'Archive Listener' },
      time_basis: 'media_offset_ms',
      media_ref: 'm1',
      tiers: [
        {
          name: 'reference',
          events: [{ label: 'embedded_stream_cue', start_ms: 100, end_ms: 900, basis: 'observed' }],
        },
      ],
    }
    const obsM0Id = (await computeAuditumLayerId(obsOnAbsentM0)).id
    const obsM1Id = (await computeAuditumLayerId(obsOnEmbeddedM1)).id
    const mixedManifest: AuditumManifest = {
      format: 'auditum/1',
      profiles: [],
      required_profiles: [],
      genesis_id: mixedGid,
      head_ids: [obsM0Id, obsM1Id].sort(),
      logical_ids: ['urn:example:mixed:01'],
      projection: 'full',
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
          bytes: wavBytes.byteLength,
          mime: 'audio/wav',
          path: `media/sha256/${wavSha}.wav`,
          duration_ms: 10_000,
          sample_rate_hz: 48_000,
          channels: 1,
        },
      ],
      entries: {},
    }

    const mixedImported = await auditumToCestaItem({
      manifest: mixedManifest,
      layers: new Map<Sha256Ref, AuditumLayer>([
        [mixedGid, mixedEnc],
        [obsM0Id, obsOnAbsentM0],
        [obsM1Id, obsOnEmbeddedM1],
      ]),
      entries: new Map([[`media/sha256/${wavSha}.wav`, wavBytes]]),
    })
    const mixedReexported = await cestaItemToAuditumBundleInput(mixedImported.item, wavBytes)
    expect(mixedReexported.media.find((m) => m.id === 'm0')).toMatchObject({
      id: 'm0',
      status: 'absent',
      duration_ms: 60_000,
    })
    expect(mixedReexported.media.find((m) => m.id === 'm1')).toMatchObject({
      id: 'm1',
      status: 'embedded',
      sha256: wavSha,
    })
    const reMixedObs = mixedReexported.layers.filter(
      (layer): layer is ObservationLayer => layer.kind === 'observation',
    )
    const reM0Obs = reMixedObs.find((o) => o.media_ref === 'm0')
    const reM1Obs = reMixedObs.find((o) => o.media_ref === 'm1')
    expect(reM0Obs?.tiers[0]?.events[0]).toMatchObject({
      label: 'absent_stream_cue',
      start_ms: 5_000,
      end_ms: 15_000,
    })
    expect(reM1Obs?.tiers[0]?.events[0]).toMatchObject({
      label: 'embedded_stream_cue',
      start_ms: 100,
      end_ms: 900,
    })
  })
})

describe('Cesta Listening Score <-> Auditum Tier 2 collection adapter', () => {
  const workspaceId = createStableId(1_724_000_000_000)
  const projectId = createStableId(1_724_000_000_001)
  const userId = createStableId(1_724_000_000_002)
  const noteId = createStableId(1_724_000_000_003)
  const listeningRecordId = createStableId(1_724_000_000_004)
  const assetId = createStableId(1_724_000_000_005)
  const forgottenAssetId = createStableId(1_724_000_000_006)

  function buildScoreFixture(): { score: ListeningScore; note: WorkstationNote } {
    const scoreId = createStableId(1_724_000_001_000)
    const textTrackId = createStableId(1_724_000_001_001)
    const listeningTrackId = createStableId(1_724_000_001_002)
    const soundTrackId = createStableId(1_724_000_001_003)
    const volumeLaneId = createStableId(1_724_000_001_010)
    const panLaneId = createStableId(1_724_000_001_011)

    const note: WorkstationNote = {
      id: noteId,
      workspaceId,
      projectId,
      title: 'Threshold cue',
      body: 'Listen through the coded silence without filling the gap.',
      language: 'en',
      tags: ['silence', 'attention'],
      createdByUserId: userId,
      createdAt: '2026-08-15T12:00:00.000Z',
      updatedAt: '2026-08-15T12:00:00.000Z',
      revision: 1,
    }

    const score: ListeningScore = assertValidListeningScore({
      id: scoreId,
      workspaceId,
      projectId,
      title: 'Canal, breath, and coded silence',
      description: 'Three tracks with overlapping coded silence and a forgotten member.',
      durationMs: 12_000,
      tracks: [
        {
          id: textTrackId,
          scoreId,
          kind: 'text',
          name: 'Text',
          order: 0,
          cues: [
            {
              id: createStableId(1_724_000_001_020),
              trackId: textTrackId,
              kind: 'text',
              order: 0,
              startMs: 0,
              durationMs: 7_000,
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
              id: createStableId(1_724_000_001_021),
              trackId: listeningTrackId,
              kind: 'listening',
              order: 0,
              startMs: 2_000,
              durationMs: 4_000,
              listeningRecordId,
            },
          ],
        },
        {
          id: soundTrackId,
          scoreId,
          kind: 'sound',
          name: 'Canal field',
          order: 2,
          mixer: { gainDb: -3, pan: 0.25, muted: false, solo: false },
          automationLanes: [
            {
              id: volumeLaneId,
              trackId: soundTrackId,
              parameter: 'volume',
              interpolation: 'linear',
              order: 0,
              points: [
                {
                  id: createStableId(1_724_000_001_030),
                  laneId: volumeLaneId,
                  order: 0,
                  timeMs: 1_000,
                  value: -10,
                },
                {
                  id: createStableId(1_724_000_001_031),
                  laneId: volumeLaneId,
                  order: 1,
                  timeMs: 9_000,
                  value: 0,
                },
              ],
            },
            {
              id: panLaneId,
              trackId: soundTrackId,
              parameter: 'pan',
              interpolation: 'linear',
              order: 1,
              points: [
                {
                  id: createStableId(1_724_000_001_032),
                  laneId: panLaneId,
                  order: 0,
                  timeMs: 1_000,
                  value: -0.5,
                },
                {
                  id: createStableId(1_724_000_001_033),
                  laneId: panLaneId,
                  order: 1,
                  timeMs: 9_000,
                  value: 0.5,
                },
              ],
            },
          ],
          cues: [
            {
              id: createStableId(1_724_000_001_022),
              trackId: soundTrackId,
              kind: 'sound',
              order: 0,
              startMs: 1_000,
              durationMs: 8_000,
              audioAssetId: assetId,
              sourceStartMs: 500,
              sourceEndMs: 8_500,
              fadeIn: { durationMs: 250, curve: 'qsin' },
              fadeOut: { durationMs: 400, curve: 'exp' },
            },
            {
              id: createStableId(1_724_000_001_023),
              trackId: soundTrackId,
              kind: 'sound',
              order: 1,
              startMs: 9_000,
              durationMs: 2_000,
              audioAssetId: forgottenAssetId,
              sourceStartMs: 0,
              sourceEndMs: 2_000,
            },
          ],
        },
      ],
      codedSilences: [
        {
          id: createStableId(1_724_000_001_040),
          scoreId,
          kind: 'coded_silence',
          label: 'Hold the canal absence',
          description: 'Intentional coded silence overriding sound from 3 s to 5 s.',
          order: 0,
          startMs: 3_000,
          durationMs: 2_000,
        },
      ],
      createdByUserId: userId,
      createdAt: '2026-08-15T12:00:00.000Z',
      updatedAt: '2026-08-15T12:05:00.000Z',
      revision: 2,
    })

    return { score, note }
  }

  it('round-trips a Listening Score with automation, coded silence, and forgotten members', async () => {
    const { score, note } = buildScoreFixture()
    const gPresent = `sha256:${'1'.repeat(64)}` as Sha256Ref
    const hPresent = `sha256:${'a'.repeat(64)}` as Sha256Ref
    const lPresent = `sha256:${'b'.repeat(64)}` as Sha256Ref
    const gForgotten = `sha256:${'2'.repeat(64)}` as Sha256Ref

    const collection = await cestaScoreToAuditumCollection(score, {
      assets: {
        [assetId]: {
          genesisId: gPresent,
          headIds: [hPresent],
          mediaId: 'm0',
          durationMs: 30_000,
        },
        [forgottenAssetId]: {
          genesisId: gForgotten,
          status: 'forgotten',
          absenceReason: 'Withdrawn by recordist after workshop.',
        },
      },
      listeningRecords: {
        [listeningRecordId]: {
          genesisId: gPresent,
          headIds: [hPresent],
          layerId: lPresent,
          text: 'Water masks a distant motor.',
        },
      },
      notes: { [noteId]: note },
    })

    expect(collection.schema).toBe('auditum.collection/1')
    expect(collection.collection_kind).toBe('listening_score')
    expect(collection.members).toHaveLength(2)

    const imported = await auditumCollectionToCestaScore(collection)
    expect(imported.score).toEqual(score)
    expect(imported.notes).toHaveLength(1)
    expect(imported.absentMembers).toEqual([
      {
        genesisId: gForgotten,
        status: 'forgotten',
        absenceReason: 'Withdrawn by recordist after workshop.',
      },
    ])
  })

  it('omits forgotten member transcripts and scrubs local paths and secrets across cues and ext', async () => {
    const { score, note } = buildScoreFixture()
    const gPresent = `sha256:${'1'.repeat(64)}` as Sha256Ref
    const hPresent = `sha256:${'a'.repeat(64)}` as Sha256Ref
    const gForgotten = `sha256:${'2'.repeat(64)}` as Sha256Ref
    const lForgotten = `sha256:${'f'.repeat(64)}` as Sha256Ref

    const leakyNote: WorkstationNote = {
      ...note,
      title: 'Check file:///Users/alice/private.wav',
      body: 'Original at ~/secret/take1.wav and C:\\Users\\bob\\key.txt and http://127.0.0.1:8080/api with Bearer sk-secret-token-123456',
    }

    const collection = await cestaScoreToAuditumCollection(score, {
      assets: {
        [assetId]: { genesisId: gPresent, headIds: [hPresent], mediaId: 'm0' },
        [forgottenAssetId]: {
          genesisId: gForgotten,
          status: 'forgotten',
          absenceReason: 'Withdrawn by participant',
        },
      },
      listeningRecords: {
        [listeningRecordId]: {
          genesisId: gForgotten,
          status: 'forgotten',
          absenceReason: 'Withdrawn by participant',
          layerId: lForgotten,
          text: 'FORGOTTEN VERBATIM TRANSCRIPT MUST NOT SURVIVE',
        },
      },
      notes: { [noteId]: leakyNote },
    })

    const serialized = JSON.stringify(collection)
    expect(serialized).not.toContain('FORGOTTEN VERBATIM TRANSCRIPT')
    expect(serialized).not.toContain(lForgotten)
    expect(serialized).not.toContain('file://')
    expect(serialized).not.toContain('/Users/alice/private.wav')
    expect(serialized).not.toContain('~/secret/take1.wav')
    expect(serialized).not.toContain('C:\\\\Users\\\\bob')
    expect(serialized).not.toContain('127.0.0.1')
    expect(serialized).not.toContain('sk-secret-token-123456')

    const listeningCue = collection.score_tracks!.find((t) => t.kind === 'listening')!.cues[0]!
    expect(listeningCue.text).toBeUndefined()
    expect(listeningCue.layer_id).toBeUndefined()
    expect(listeningCue.absence_reason).toBe('Withdrawn by participant')
  })

  it('enforces fail_closed export, conflicting member status detection, and strict import validation', async () => {
    const { score, note } = buildScoreFixture()
    const gPresent = `sha256:${'1'.repeat(64)}` as Sha256Ref
    const hPresent = `sha256:${'a'.repeat(64)}` as Sha256Ref
    const gForgotten = `sha256:${'2'.repeat(64)}` as Sha256Ref

    // Export under fail_closed rejects forgotten/absent members.
    await expect(
      cestaScoreToAuditumCollection(
        score,
        {
          assets: {
            [assetId]: { genesisId: gPresent, headIds: [hPresent] },
            [forgottenAssetId]: {
              genesisId: gForgotten,
              status: 'forgotten',
              absenceReason: 'Withdrawn',
            },
          },
          listeningRecords: {
            [listeningRecordId]: { genesisId: gPresent, headIds: [hPresent] },
          },
          notes: { [noteId]: note },
        },
        { missingMemberPolicy: 'fail_closed' },
      ),
    ).rejects.toThrow(/fail_closed/)

    // Conflicting duplicate genesis_id statuses fail closed.
    await expect(
      cestaScoreToAuditumCollection(score, {
        assets: {
          [assetId]: { genesisId: gPresent, headIds: [hPresent], status: 'present' },
          [forgottenAssetId]: {
            genesisId: gPresent,
            status: 'forgotten',
            absenceReason: 'Conflict',
          },
        },
      }),
    ).rejects.toThrow(/Conflicting member status/)

    // Import rejects undeclared member references and reversed cue intervals.
    const baseValid: AuditumCollection = {
      schema: 'auditum.collection/1',
      collection_id: 'invalid-check',
      collection_kind: 'listening_score',
      title: 'Validation check',
      created_at: '2026-12-28T11:00:00Z',
      members: [{ genesis_id: gPresent, head_ids: [hPresent], status: 'present' }],
      score_tracks: [
        {
          track_id: 'snd',
          kind: 'sound',
          cues: [{ cue_id: 'c1', start_ms: 5_000, end_ms: 2_000, member_genesis_id: gPresent }],
        },
      ],
    }
    await expect(auditumCollectionToCestaScore(baseValid)).rejects.toThrow(/reversed interval/)

    const undeclaredMemberCol: AuditumCollection = {
      ...baseValid,
      score_tracks: [
        {
          track_id: 'snd',
          kind: 'sound',
          cues: [{ cue_id: 'c1', start_ms: 0, end_ms: 2_000, member_genesis_id: gForgotten }],
        },
      ],
    }
    await expect(auditumCollectionToCestaScore(undeclaredMemberCol)).rejects.toThrow(
      /undeclared member/,
    )

    const reversedSourceCol: AuditumCollection = {
      ...baseValid,
      score_tracks: [
        {
          track_id: 'snd',
          kind: 'sound',
          cues: [
            {
              cue_id: 'c1',
              start_ms: 0,
              end_ms: 2_000,
              member_genesis_id: gPresent,
              source_start_ms: 3_000,
              source_end_ms: 1_000,
            },
          ],
        },
      ],
    }
    await expect(auditumCollectionToCestaScore(reversedSourceCol)).rejects.toThrow(
      /reversed source interval/,
    )
  })

  it('preserves muted and non-overriding coded-silence semantics and avoids inventing silences for empty scores', async () => {
    const g1 = `sha256:${'5'.repeat(64)}` as Sha256Ref
    const h1 = `sha256:${'d'.repeat(64)}` as Sha256Ref

    // 1. Muted coded-silence track and overrides_sound: false cue MUST NOT become active CodedSilences.
    const mixedSilenceCol: AuditumCollection = {
      schema: 'auditum.collection/1',
      collection_id: 'silence-semantics',
      collection_kind: 'listening_score',
      title: 'Coded silence activation semantics',
      created_at: '2026-12-28T11:00:00Z',
      members: [{ genesis_id: g1, head_ids: [h1], status: 'present', duration_ms: 8_000 }],
      score_tracks: [
        {
          track_id: 'snd',
          kind: 'sound',
          cues: [{ cue_id: 's1', start_ms: 0, end_ms: 8_000, member_genesis_id: g1 }],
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
            { cue_id: 'k-nonoverride', start_ms: 3_000, end_ms: 4_000, overrides_sound: false },
            { cue_id: 'k-active', start_ms: 5_000, end_ms: 6_000, overrides_sound: true },
          ],
        },
      ],
    }

    const importedMixed = await auditumCollectionToCestaScore(mixedSilenceCol)
    expect(importedMixed.score.codedSilences).toHaveLength(1)
    expect(importedMixed.score.codedSilences[0]).toMatchObject({
      startMs: 5_000,
      durationMs: 1_000,
    })
    expect(importedMixed.inactiveCodedSilences).toHaveLength(2)
    expect(importedMixed.inactiveCodedSilences.map((s) => s.cueId)).toEqual(['m1', 'k-nonoverride'])

    // Re-exporting preserves non-overriding (overrides_sound: false, mute: false) and muted coded silences.
    const reexportedDirect = await cestaScoreToAuditumCollection(importedMixed.score, {
      assets: {
        [importedMixed.score.tracks[0]!.kind === 'sound'
          ? importedMixed.score.tracks[0]!.cues[0]!.audioAssetId
          : assetId]: {
          genesisId: g1,
          headIds: [h1],
          mediaId: 'm0',
        },
      },
    })
    const reexportedSilTracks = reexportedDirect.score_tracks!.filter(
      (t) => t.kind === 'coded_silence',
    )
    const reexportedNonOverride = reexportedSilTracks
      .flatMap((t) => t.cues.map((c) => ({ trackMuted: t.mute === true, cue: c })))
      .find((entry) => entry.cue.cue_id === 'k-nonoverride')
    expect(reexportedNonOverride).toBeDefined()
    expect(reexportedNonOverride!.trackMuted).toBe(false)
    expect(reexportedNonOverride!.cue.overrides_sound).toBe(false)

    const reexportedMuted = reexportedSilTracks
      .flatMap((t) => t.cues.map((c) => ({ trackMuted: t.mute === true, cue: c })))
      .find((entry) => entry.cue.cue_id === 'm1')
    expect(reexportedMuted).toBeDefined()
    expect(reexportedMuted!.trackMuted).toBe(true)
    expect(reexportedMuted!.cue.overrides_sound).toBe(true)

    // Explicit inactiveCodedSilences option works on cloned scores too.
    const reexportedExplicit = await cestaScoreToAuditumCollection(
      structuredClone(importedMixed.score),
      {
        assets: {
          [importedMixed.score.tracks[0]!.kind === 'sound'
            ? importedMixed.score.tracks[0]!.cues[0]!.audioAssetId
            : assetId]: {
            genesisId: g1,
            headIds: [h1],
            mediaId: 'm0',
          },
        },
      },
      { inactiveCodedSilences: importedMixed.inactiveCodedSilences },
    )
    expect(
      reexportedExplicit
        .score_tracks!.filter((t) => t.kind === 'coded_silence')
        .flatMap((t) => t.cues)
        .map((c) => c.cue_id),
    ).toContain('k-nonoverride')

    // 2. Empty 12-second Cesta score round-trips cleanly with ZERO invented coded silences.
    const emptyScore: ListeningScore = assertValidListeningScore({
      id: createStableId(1_724_000_009_000),
      workspaceId,
      projectId,
      title: 'Twelve seconds of open time',
      durationMs: 12_000,
      tracks: [],
      codedSilences: [],
      createdByUserId: userId,
      createdAt: '2026-08-15T12:00:00.000Z',
      updatedAt: '2026-08-15T12:00:00.000Z',
      revision: 1,
    })

    const emptyCol = await cestaScoreToAuditumCollection(emptyScore, {})
    const reimportedEmpty = await auditumCollectionToCestaScore(emptyCol)
    expect(reimportedEmpty.score).toEqual(emptyScore)
    expect(reimportedEmpty.score.codedSilences).toEqual([])
    expect(reimportedEmpty.score.tracks).toEqual([])
    expect(reimportedEmpty.absentMembers).toEqual([])
  })

  it('surfaces unmapped score sources as honest unavailable members', async () => {
    const { score } = buildScoreFixture()
    const collection = await cestaScoreToAuditumCollection(score, {})
    expect(collection.members.length).toBeGreaterThanOrEqual(2)
    expect(collection.members.every((m) => m.status === 'unavailable')).toBe(true)
    expect(collection.members.every((m) => typeof m.absence_reason === 'string')).toBe(true)
  })

  it('imports a third-party Auditum constellation into a valid Cesta ListeningScore', async () => {
    const g1 = `sha256:${'3'.repeat(64)}` as Sha256Ref
    const g2 = `sha256:${'4'.repeat(64)}` as Sha256Ref
    const h1 = `sha256:${'c'.repeat(64)}` as Sha256Ref

    const constellation: AuditumCollection = {
      schema: 'auditum.collection/1',
      collection_id: 'constellation-river-echoes',
      collection_kind: 'constellation',
      missing_member_policy: 'surface_absence',
      title: 'River Echoes Constellation',
      created_at: '2026-12-28T10:00:00Z',
      members: [
        { genesis_id: g1, head_ids: [h1], status: 'present', offset_ms: 0, duration_ms: 4_000 },
        {
          genesis_id: g2,
          status: 'forgotten',
          absence_reason: 'Community requested removal',
          offset_ms: 4_000,
          duration_ms: 2_500,
        },
      ],
    }

    const imported = await auditumCollectionToCestaScore(constellation)
    expect(imported.collectionKind).toBe('constellation')
    expect(imported.score.title).toBe('River Echoes Constellation')
    expect(imported.score.durationMs).toBe(6_500)
    expect(imported.score.tracks).toHaveLength(1)
    expect(imported.score.tracks[0]?.kind).toBe('sound')
    expect(imported.score.codedSilences).toHaveLength(1)
    expect(imported.score.codedSilences[0]).toMatchObject({
      startMs: 4_000,
      durationMs: 2_500,
      description: 'Community requested removal',
    })
    expect(imported.absentMembers).toEqual([
      {
        genesisId: g2,
        status: 'forgotten',
        absenceReason: 'Community requested removal',
      },
    ])
  })

  it('imports a third-party Auditum listening_score with cue automation and coded silence', async () => {
    const g1 = `sha256:${'5'.repeat(64)}` as Sha256Ref
    const h1 = `sha256:${'d'.repeat(64)}` as Sha256Ref
    const thirdPartyScore: AuditumCollection = {
      schema: 'auditum.collection/1',
      collection_id: 'external-score-01',
      collection_kind: 'listening_score',
      missing_member_policy: 'surface_absence',
      title: 'External Listening Score',
      created_at: '2026-12-28T11:00:00Z',
      members: [{ genesis_id: g1, head_ids: [h1], status: 'present', duration_ms: 8_000 }],
      score_tracks: [
        {
          track_id: 'snd-main',
          kind: 'sound',
          label: 'Main field',
          gain_db: 18,
          pan: -0.3,
          cues: [
            {
              cue_id: 'c1',
              start_ms: 0,
              end_ms: 6_000,
              member_genesis_id: g1,
              media_id: 'm0',
              source_start_ms: 1_000,
              source_end_ms: 7_000,
              fade_in_ms: 200,
              fade_out_ms: 300,
              automation: [
                {
                  parameter: 'gain_db',
                  points: [
                    { at_ms: 0, value: -12 },
                    { at_ms: 6_000, value: 0 },
                  ],
                },
              ],
            },
          ],
        },
        {
          track_id: 'txt-main',
          kind: 'text',
          label: 'Notes',
          cues: [{ cue_id: 't1', start_ms: 500, end_ms: 3_500, text: 'Listen to the low hum.' }],
        },
        {
          track_id: 'sil-main',
          kind: 'coded_silence',
          cues: [
            {
              cue_id: 'k1',
              start_ms: 2_000,
              end_ms: 3_000,
              overrides_sound: true,
              absence_reason: 'Intentional acoustic rest',
            },
          ],
        },
      ],
    }

    const imported = await auditumCollectionToCestaScore(thirdPartyScore)
    expect(imported.score.durationMs).toBe(6_000)
    expect(imported.score.tracks).toHaveLength(2)
    const sound = imported.score.tracks.find((t) => t.kind === 'sound')!
    expect(sound.mixer.gainDb).toBe(12)
    expect(sound.automationLanes).toHaveLength(1)
    expect(sound.automationLanes[0]?.parameter).toBe('volume')
    expect(imported.notes).toHaveLength(1)
    expect(imported.notes[0]?.body).toBe('Listen to the low hum.')
    expect(imported.score.codedSilences).toHaveLength(1)
    expect(imported.score.codedSilences[0]).toMatchObject({
      startMs: 2_000,
      durationMs: 1_000,
      label: 'Intentional acoustic rest',
    })
  })

  it('rejects undeclared note member links, omits absent-member text notes on import, and enforces strict collection schema rules', async () => {
    const { score, note } = buildScoreFixture()
    const gPresent = `sha256:${'1'.repeat(64)}` as Sha256Ref
    const hPresent = `sha256:${'a'.repeat(64)}` as Sha256Ref
    const gUndeclared = `sha256:${'9'.repeat(64)}` as Sha256Ref
    const gForgotten = `sha256:${'2'.repeat(64)}` as Sha256Ref

    // 1. Note linked to an undeclared member fails closed (never silently detached as ordinary text).
    await expect(
      cestaScoreToAuditumCollection(
        score,
        {
          assets: {
            [assetId]: { genesisId: gPresent, headIds: [hPresent], mediaId: 'm0' },
            [forgottenAssetId]: { genesisId: gPresent, headIds: [hPresent], mediaId: 'm0' },
          },
          listeningRecords: {
            [listeningRecordId]: { genesisId: gPresent, headIds: [hPresent] },
          },
          notes: {
            [noteId]: { ...note, memberGenesisId: gUndeclared },
          },
        },
        { missingMemberPolicy: 'fail_closed' },
      ),
    ).rejects.toThrow(/undeclared member/)

    // 2. Local file paths in collectionId and logicalIds are rejected fail-closed.
    await expect(
      cestaScoreToAuditumCollection(
        score,
        {
          assets: {
            [assetId]: { genesisId: gPresent, headIds: [hPresent], mediaId: 'm0' },
            [forgottenAssetId]: { genesisId: gPresent, headIds: [hPresent], mediaId: 'm0' },
          },
          listeningRecords: {
            [listeningRecordId]: { genesisId: gPresent, headIds: [hPresent] },
          },
          notes: { [noteId]: note },
        },
        { collectionId: 'file:///tmp/local-score.json' },
      ),
    ).rejects.toThrow(/unsafe local path/)

    await expect(
      cestaScoreToAuditumCollection(score, {
        assets: {
          [assetId]: {
            genesisId: gPresent,
            headIds: [hPresent],
            mediaId: 'm0',
            logicalIds: ['/var/private/clip.wav'],
          },
          [forgottenAssetId]: { genesisId: gPresent, headIds: [hPresent], mediaId: 'm0' },
        },
        listeningRecords: {
          [listeningRecordId]: { genesisId: gPresent, headIds: [hPresent] },
        },
        notes: { [noteId]: note },
      }),
    ).rejects.toThrow(/unsafe local path/)

    // 3. Invalid mediaId on export fails closed.
    await expect(
      cestaScoreToAuditumCollection(score, {
        assets: {
          [assetId]: { genesisId: gPresent, headIds: [hPresent], mediaId: 'bad media/id!' },
          [forgottenAssetId]: { genesisId: gPresent, headIds: [hPresent], mediaId: 'm0' },
        },
        listeningRecords: {
          [listeningRecordId]: { genesisId: gPresent, headIds: [hPresent] },
        },
        notes: { [noteId]: note },
      }),
    ).rejects.toThrow(/Invalid mediaId/)

    // 4. Importing a text cue referencing an absent member never restores its content as a WorkstationNote.
    const absentTextCollection: AuditumCollection = {
      schema: 'auditum.collection/1',
      collection_id: 'absent-text-check',
      collection_kind: 'listening_score',
      missing_member_policy: 'surface_absence',
      title: 'Absent text member import check',
      created_at: '2026-12-28T11:00:00Z',
      members: [
        { genesis_id: gPresent, head_ids: [hPresent], status: 'present' },
        { genesis_id: gForgotten, status: 'forgotten', absence_reason: 'Withdrawn' },
      ],
      score_tracks: [
        {
          track_id: 'txt-1',
          kind: 'text',
          cues: [
            {
              cue_id: 't-forgotten',
              start_ms: 0,
              end_ms: 3_000,
              member_genesis_id: gForgotten,
              text: 'FORGOTTEN NOTE TEXT MUST NOT BECOME WORKSTATION NOTE',
              absence_reason: 'Withdrawn',
            },
          ],
        },
      ],
    }
    const importedAbsentText = await auditumCollectionToCestaScore(absentTextCollection)
    expect(importedAbsentText.notes).toEqual([])
    expect(importedAbsentText.score.tracks[0]?.cues).toEqual([])
    expect(importedAbsentText.absentMembers).toHaveLength(1)

    // 5. validateAuditumCollection enforces full collection schema parity.
    const baseCol: AuditumCollection = {
      schema: 'auditum.collection/1',
      collection_id: 'schema-parity',
      collection_kind: 'listening_score',
      title: 'Schema parity',
      created_at: '2026-12-28T11:00:00Z',
      members: [{ genesis_id: gPresent, head_ids: [hPresent], status: 'present' }],
      score_tracks: [
        {
          track_id: 'snd-1',
          kind: 'sound',
          cues: [{ cue_id: 'c1', start_ms: 0, end_ms: 1_000, member_genesis_id: gPresent }],
        },
      ],
    }

    // Conflicting absence_reason on duplicated present member.
    expect(() =>
      validateAuditumCollection({
        ...baseCol,
        members: [
          { genesis_id: gPresent, head_ids: [hPresent], status: 'present' },
          {
            genesis_id: gPresent,
            head_ids: [hPresent],
            status: 'present',
            absence_reason: 'Conflicting reason',
          },
        ],
      }),
    ).toThrow(/conflicting status or absence_reason/)

    // Duplicate head_ids.
    expect(() =>
      validateAuditumCollection({
        ...baseCol,
        members: [{ genesis_id: gPresent, head_ids: [hPresent, hPresent], status: 'present' }],
      }),
    ).toThrow(/Duplicate head_id/)

    // Malformed media_id.
    expect(() =>
      validateAuditumCollection({
        ...baseCol,
        score_tracks: [
          {
            track_id: 'snd-1',
            kind: 'sound',
            cues: [
              {
                cue_id: 'c1',
                start_ms: 0,
                end_ms: 1_000,
                member_genesis_id: gPresent,
                media_id: '../bad',
              },
            ],
          },
        ],
      }),
    ).toThrow(/invalid media_id/)

    // Non-boolean mute / solo / overrides_sound.
    expect(() =>
      validateAuditumCollection({
        ...baseCol,
        score_tracks: [
          {
            track_id: 'snd-1',
            kind: 'sound',
            mute: 'true' as unknown as boolean,
            cues: [],
          },
        ],
      }),
    ).toThrow(/mute must be a boolean/)

    expect(() =>
      validateAuditumCollection({
        ...baseCol,
        score_tracks: [
          {
            track_id: 'snd-1',
            kind: 'sound',
            solo: 1 as unknown as boolean,
            cues: [],
          },
        ],
      }),
    ).toThrow(/solo must be a boolean/)

    // Empty tie relation_type.
    expect(() =>
      validateAuditumCollection({
        ...baseCol,
        ties: [{ from_genesis_id: gPresent, to_genesis_id: gPresent, relation_type: '   ' }],
      }),
    ).toThrow(/relation_type/)

    // Unsafe local path or credential in ties[].note fails closed in validateAuditumCollection.
    expect(() =>
      validateAuditumCollection({
        ...baseCol,
        ties: [
          {
            from_genesis_id: gPresent,
            to_genesis_id: gPresent,
            relation_type: 'echoes',
            note: 'Local file:///tmp/private.wav with Bearer sk-secret-token-123456',
          },
        ],
      }),
    ).toThrow(/unsafe local path, unsafe URL, or credential/)

    // Fractional sub-millisecond non-overriding silence [1000, 1000.4) preserves exact bounds.
    const fractionalSilenceCol: AuditumCollection = {
      ...baseCol,
      score_tracks: [
        ...baseCol.score_tracks!,
        {
          track_id: 'sil-frac',
          kind: 'coded_silence',
          mute: false,
          cues: [{ cue_id: 'f1', start_ms: 1_000, end_ms: 1_000.4, overrides_sound: false }],
        },
      ],
    }
    const importedFractional = await auditumCollectionToCestaScore(fractionalSilenceCol)
    expect(importedFractional.inactiveCodedSilences).toEqual([
      {
        trackId: 'sil-frac',
        cueId: 'f1',
        startMs: 1_000,
        endMs: 1_000.4,
        trackMuted: false,
        overridesSound: false,
      },
    ])
    const fracAssetId =
      importedFractional.score.tracks[0]!.kind === 'sound'
        ? importedFractional.score.tracks[0]!.cues[0]!.audioAssetId
        : assetId
    const reexportedFractional = await cestaScoreToAuditumCollection(importedFractional.score, {
      assets: { [fracAssetId]: { genesisId: gPresent, headIds: [hPresent], mediaId: 'm0' } },
    })
    const reFracCue = reexportedFractional.score_tracks!.find((t) => t.kind === 'coded_silence')!
      .cues[0]!
    expect(reFracCue.start_ms).toBe(1_000)
    expect(reFracCue.end_ms).toBe(1_000.4)
    expect(reFracCue.overrides_sound).toBe(false)

    // Export scrubs unsafe locators in ties[].note.
    const exportedWithTies = await cestaScoreToAuditumCollection(
      score,
      {
        assets: {
          [assetId]: { genesisId: gPresent, headIds: [hPresent], mediaId: 'm0' },
          [forgottenAssetId]: { genesisId: gPresent, headIds: [hPresent], mediaId: 'm0' },
        },
        listeningRecords: {
          [listeningRecordId]: { genesisId: gPresent, headIds: [hPresent] },
        },
        notes: { [noteId]: note },
      },
      {
        ties: [
          {
            from_genesis_id: gPresent,
            to_genesis_id: gPresent,
            relation_type: 'echoes',
            note: 'Compared against file:///tmp/private/ref.wav',
          },
        ],
      },
    )
    expect(exportedWithTies.ties?.[0]?.note).not.toContain('file://')
    expect(exportedWithTies.ties?.[0]?.note).not.toContain('/tmp/private/ref.wav')
  })
})
