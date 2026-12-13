import appPackage from '../package.json' with { type: 'json' }
import { describe, expect, it, vi } from 'vitest'
import {
  addListeningRecord,
  assertExternalProcessingAllowed,
  createAgentIdentity,
  createDisabledResearchPolicy,
  createStableId,
  provenanceForAgent,
  reviseListeningRecord,
  type ListeningRecord,
} from '@cesta/domain'
import { cloneSeedItems, seedIds, seedWorkspace } from '@cesta/testing'
import {
  CestaMcpPrototype,
  validatePluginManifest,
  CestaPluginRegistry,
  exportListeningRecordToAkousma,
  importListeningRecordFromAkousma,
  type AkousmaRecord,
  type CestaPluginManifest,
} from '../src/index.js'

const now = new Date('2026-08-10T20:00:00.000Z')
const responsibleUserId = seedIds.userAna

function agent() {
  return createAgentIdentity(
    {
      workspaceId: seedWorkspace.id,
      projectId: seedIds.projectRivers,
      actorId: createStableId(now.getTime() + 1),
      displayName: 'Akousmatic listener',
      providerOrRuntime: 'local-test-runtime',
      model: 'listening-model',
      modelVersion: '1.0.0',
      harness: 'cesta-integration-test',
      responsibleUserId,
      responsiblePolicy: 'Research records require human review before publication.',
      capabilities: ['get_item', 'create_listening_record', 'export_record'],
      enabled: true,
    },
    now,
  )
}

describe('Acousmata adapter', () => {
  it('keeps human and machine listening records distinct and preserves unknown source fields', () => {
    const identity = agent()
    const original = cloneSeedItems()[0]!
    const machine: ListeningRecord = {
      id: createStableId(now.getTime() + 2),
      itemId: original.id,
      target: { type: 'asset', assetId: original.audioAssets[0]!.id },
      authorIdentityId: identity.actorId,
      actorKind: 'agent',
      authorship: 'machine',
      title: 'Machine account',
      body: 'A recurring narrow-band event is measured in the selected recording.',
      language: 'en',
      visibility: 'project',
      epistemicSummary: ['measured'],
      agentProvenance: provenanceForAgent(identity, now, original.audioAssets[0]!.sha256, {
        windowMs: 2_000,
      }),
      statements: [
        {
          id: createStableId(now.getTime() + 3),
          category: 'measured',
          body: 'The recurring event is present in the analysis output.',
        },
      ],
      annotations: [],
      customFields: {},
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      revision: 1,
    }
    const mixed = addListeningRecord(original, machine, now)

    expect(mixed.listeningRecords.some((record) => record.actorKind === 'human')).toBe(true)
    expect(mixed.listeningRecords.some((record) => record.actorKind === 'agent')).toBe(true)

    const exported = exportListeningRecordToAkousma({ item: mixed, recordId: machine.id })
    expect(exported.schema_version).toBe('1.6.0')
    expect(exported.auditum).toMatchObject({
      listenings: [{ listener_type: 'agent' }],
    })
    expect(exported.annotations).toEqual({ 'cesta.annotations': [] })
    const withExtension: AkousmaRecord = {
      ...exported,
      future_top_level_field: { retained: true },
    }
    const destination = { ...original, listeningRecords: [] }
    const imported = importListeningRecordFromAkousma({
      item: destination,
      akousma: withExtension,
      authorIdentityId: responsibleUserId,
      agentIdentity: identity,
      now: new Date(now.getTime() + 10_000),
    })

    const unmapped = importListeningRecordFromAkousma({
      item: destination,
      akousma: {
        ...exported,
        audio: { ...exported.audio!, content_hash: 'sha256:' + 'f'.repeat(64) },
        location: { lat: 1, lon: 2, label: 'private source marker' },
      },
      authorIdentityId: responsibleUserId,
      agentIdentity: identity,
    })
    expect(unmapped.record.target.type).toBe('item')
    expect(unmapped.location?.privacy).toBe('hidden')
    const again = exportListeningRecordToAkousma({
      item: unmapped.item,
      recordId: unmapped.record.id,
    })
    expect(JSON.stringify(again)).not.toContain('private source marker')
    expect(again.audio?.uri).toBeUndefined()
    expect(() =>
      importListeningRecordFromAkousma({
        item: destination,
        akousma: { ...exported, schema_version: '99.0.0' },
        authorIdentityId: responsibleUserId,
      }),
    ).toThrow(/Unsupported/)
    expect(imported.record.actorKind).toBe('agent')
    expect(imported.record.authorship).toBe('machine')
    expect(imported.record.agentProvenance).toMatchObject({
      agentIdentityId: identity.id,
      model: identity.model,
      responsibleUserId,
    })
    expect(
      (imported.record.customFields['cesta:akousmaSource'] as AkousmaRecord).future_top_level_field,
    ).toEqual({ retained: true })
  })

  it('maps canonical auditum listener types without relabeling ecological listeners as agents', () => {
    const identity = agent()
    const original = cloneSeedItems()[0]!
    const human = original.listeningRecords[0]!
    const exported = exportListeningRecordToAkousma({ item: original, recordId: human.id })
    const communitySource = structuredClone(exported)
    ;(
      communitySource.auditum as { listenings: Array<{ listener_type: string }> }
    ).listenings[0]!.listener_type = 'community'
    const ecologicalSource = structuredClone(exported)
    ;(
      ecologicalSource.auditum as { listenings: Array<{ listener_type: string }> }
    ).listenings[0]!.listener_type = 'habitat'
    const pluralSource = structuredClone(exported)
    const pluralListenings = (
      pluralSource.auditum as { listenings: Array<Record<string, unknown>> }
    ).listenings
    pluralListenings.push({
      ...pluralListenings[0]!,
      listening_id: 'lst_agent_distinct',
      listener_id: identity.actorId,
      listener_type: 'agent',
    })
    const destination = { ...original, listeningRecords: [] }

    const community = importListeningRecordFromAkousma({
      item: destination,
      akousma: communitySource,
      authorIdentityId: human.authorIdentityId,
      now: new Date(now.getTime() + 30_000),
    })
    const ecological = importListeningRecordFromAkousma({
      item: destination,
      akousma: ecologicalSource,
      authorIdentityId: human.authorIdentityId,
      now: new Date(now.getTime() + 40_000),
    })
    const plural = importListeningRecordFromAkousma({
      item: destination,
      akousma: pluralSource,
      authorIdentityId: human.authorIdentityId,
      agentIdentity: identity,
      now: new Date(now.getTime() + 50_000),
    })

    expect(community.record).toMatchObject({ actorKind: 'collective', authorship: 'human' })
    expect(ecological.record).toMatchObject({ actorKind: 'collective', authorship: 'machine' })
    expect(ecological.record.agentProvenance).toBeUndefined()
    expect(ecological.record.epistemicSummary).not.toContain('heard')
    expect(ecological.record.statements.map((statement) => statement.category)).not.toContain(
      'heard',
    )
    expect(ecological.record.customFields['cesta:akousmaListenerTypes']).toEqual(['habitat'])
    expect(
      exportListeningRecordToAkousma({ item: ecological.item, recordId: ecological.record.id })
        .auditum,
    ).toMatchObject({ listenings: [{ listener_type: 'habitat' }] })
    expect(plural.record).toMatchObject({ actorKind: 'hybrid', authorship: 'machine' })
    expect(plural.record.customFields['cesta:akousmaListenerTypes']).toEqual(['human', 'agent'])
    expect(
      (
        exportListeningRecordToAkousma({ item: plural.item, recordId: plural.record.id })
          .auditum as { listenings: Array<{ listener_type: string }> }
      ).listenings.map((listening) => listening.listener_type),
    ).toEqual(['human', 'agent'])
  })

  it('imports a human Akousma revision onto the matching local head', () => {
    const listeningOnly = cloneSeedItems().find(
      (candidate) => candidate.audioAssets.length === 0 && candidate.listeningRecords.length > 0,
    )!
    const original = listeningOnly.listeningRecords[0]!
    const revisedItem = reviseListeningRecord(
      listeningOnly,
      original.id,
      { body: 'A later human account preserved as an additive revision.' },
      listeningOnly.revision,
      original.authorIdentityId,
      new Date('2026-08-11T13:00:00.000Z'),
    )
    const revision = revisedItem.listeningRecords.at(-1)!
    const exportedOriginal = exportListeningRecordToAkousma({
      item: listeningOnly,
      recordId: original.id,
    })
    const exportedRevision = exportListeningRecordToAkousma({
      item: revisedItem,
      recordId: revision.id,
    })
    const destination = { ...listeningOnly, listeningRecords: [] }
    const importedOriginal = importListeningRecordFromAkousma({
      item: destination,
      akousma: exportedOriginal,
      authorIdentityId: original.authorIdentityId,
      now: new Date('2026-08-11T14:00:00.000Z'),
    })
    const importedRevision = importListeningRecordFromAkousma({
      item: importedOriginal.item,
      akousma: exportedRevision,
      authorIdentityId: original.authorIdentityId,
      now: new Date('2026-08-11T14:01:00.000Z'),
    })

    expect(importedRevision.record).toMatchObject({
      authorship: 'human',
      revisesRecordId: importedOriginal.record.id,
      revision: 2,
      body: revision.body,
    })
    expect(importedRevision.item.listeningRecords[0]).toEqual(importedOriginal.record)
  })

  it('imports an Akousma record into a media-only Item and derives mixed kind', () => {
    const listeningOnly = cloneSeedItems().find(
      (candidate) => candidate.audioAssets.length === 0 && candidate.listeningRecords.length > 0,
    )!
    const original = listeningOnly.listeningRecords[0]!
    const exported = exportListeningRecordToAkousma({
      item: listeningOnly,
      recordId: original.id,
    })
    const mediaOnly = {
      ...listeningOnly,
      audioAssets: [],
      listeningRecords: [],
      attachments: [
        {
          id: createStableId(1_723_000_000_401),
          itemId: listeningOnly.id,
          kind: 'image' as const,
          originalFilename: 'field-photo.jpg',
          storageUri: 'browser-media://photo',
          mimeType: 'image/jpeg',
          fileSizeBytes: 1024,
          sha256: 'd'.repeat(64),
          visibility: 'private' as const,
          order: 0,
          createdAt: '2026-08-11T12:00:00.000Z',
        },
      ],
      derivedKind: 'media' as const,
    }
    const imported = importListeningRecordFromAkousma({
      item: mediaOnly,
      akousma: exported,
      authorIdentityId: original.authorIdentityId,
      now: new Date('2026-08-11T14:30:00.000Z'),
    })
    expect(imported.item.derivedKind).toBe('mixed')
    expect(imported.item.attachments).toHaveLength(1)
    expect(imported.item.listeningRecords).toHaveLength(1)
  })

  it('omits location unless an explicit export scope is requested', () => {
    const item = cloneSeedItems()[0]!
    const record = item.listeningRecords.find((candidate) => candidate.locationId)!
    expect(exportListeningRecordToAkousma({ item, recordId: record.id }).location).toBeUndefined()
    expect(
      exportListeningRecordToAkousma({ item, recordId: record.id, locationScope: 'exact' })
        .location,
    ).toMatchObject({ lat: expect.any(Number), lon: expect.any(Number) })
    const exact = {
      ...item,
      locations: item.locations.map((location) => ({ ...location, privacy: 'exact' as const })),
      rights: { ...item.rights, publicLocationPolicy: 'exact' as const },
    }
    expect(
      exportListeningRecordToAkousma({ item: exact, recordId: record.id, locationScope: 'public' })
        .location,
    ).toMatchObject({ lat: expect.any(Number), lon: expect.any(Number) })
    const tightened = {
      ...exact,
      rights: { ...exact.rights, publicLocationPolicy: 'blurred' as const },
    }
    expect(
      exportListeningRecordToAkousma({
        item: tightened,
        recordId: record.id,
        locationScope: 'public',
      }).location,
    ).toBeUndefined()
  })
})

describe('external-processing boundary', () => {
  it('is deny-by-default without affecting ordinary local records', () => {
    const identity = agent()
    const item = cloneSeedItems()[0]!
    const policy = createDisabledResearchPolicy(item.projectId, responsibleUserId, now)
    expect(() =>
      assertExternalProcessingAllowed({
        policy,
        agent: identity,
        capability: 'get_item',
        item,
      }),
    ).toThrow(/External processing is not permitted/)

    const human = {
      ...item.listeningRecords[0]!,
      id: createStableId(now.getTime() + 20_000),
      statements: [],
      annotations: [],
    }
    expect(addListeningRecord(item, human, now).listeningRecords).toHaveLength(
      item.listeningRecords.length + 1,
    )
  })
})

describe('research extension prototypes', () => {
  it('registers plugins disabled and requires external plugins to declare network access', () => {
    const registry = new CestaPluginRegistry()
    const manifest: CestaPluginManifest = {
      apiVersion: 'cesta.plugin/v0.1',
      id: 'org.sonicfield.akousma',
      name: 'Akousma bridge',
      version: '0.1.0',
      description: 'A declared adapter boundary.',
      kinds: ['listening_adapter'],
      execution: 'external',
      permissions: ['read_metadata'],
      entrypoint: 'https://example.invalid/adapter',
    }
    expect(() => registry.register(manifest)).toThrow(/network_access/)
    registry.register({ ...manifest, permissions: ['read_metadata', 'network_access'] })
    for (const patch of [
      { permissions: ['sudo'] },
      { execution: 'shell' },
      { kinds: ['remote_admin'] },
      { name: 3 },
      { apiVersion: 'next' },
      { extra: true },
      { entrypoint: 'file:plugin' },
    ]) {
      expect(() =>
        validatePluginManifest({ ...manifest, permissions: ['network_access'], ...patch }),
      ).toThrow()
    }
    expect(registry.list()[0]).toMatchObject({ enabled: false })
  })

  it('rejects malformed arguments and unsupported grants and cancels host work', async () => {
    const call = vi.fn(async () => new Promise<Record<string, unknown>>(() => {}))
    const server = new CestaMcpPrototype({
      capabilities: async () => ['get_item', 'not_granted' as never],
      call,
    })
    const req = { jsonrpc: '2.0' as const, id: 1, method: 'tools/call' as const }
    expect(
      await server.handle({ ...req, method: 'server/discover', params: {} }, null),
    ).toMatchObject({
      result: { serverInfo: { name: 'cesta-research', version: appPackage.version } },
    })
    for (const args of [
      {},
      { itemId: 123 },
      { itemId: 'bad id' },
      { itemId: seedIds.itemWater, extra: true },
    ]) {
      expect(
        await server.handle({ ...req, params: { name: 'cesta.get_item', arguments: args } }, null),
      ).toMatchObject({ error: { code: -32602 } })
    }
    expect(
      await server.handle({ ...req, params: { name: 'cesta.not_granted' } }, null),
    ).toMatchObject({ error: { code: -32602 } })
    expect(
      await server.handle(
        { ...req, method: 'server/discover', params: { protocolVersion: 'next' } },
        null,
      ),
    ).toMatchObject({ error: { code: -32602 } })
    expect(call).not.toHaveBeenCalled()
    const abort = new AbortController()
    const pending = server.handle(
      { ...req, params: { name: 'cesta.get_item', arguments: { itemId: seedIds.itemWater } } },
      null,
      abort.signal,
    )
    await Promise.resolve()
    abort.abort()
    expect(await pending).toMatchObject({ error: { code: -32800 } })
    expect(call).toHaveBeenCalledOnce()
  })

  it('exposes only host-authorized MCP tools and returns structured results', async () => {
    const server = new CestaMcpPrototype({
      capabilities: async () => ['get_item'] as const,
      call: async (_context, capability, argumentsValue) => ({
        capability,
        itemId: argumentsValue.itemId,
      }),
    })
    const listed = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, undefined)
    expect(listed).toMatchObject({ result: { tools: [{ name: 'cesta.get_item' }] } })

    const called = await server.handle(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'cesta.get_item', arguments: { itemId: seedIds.itemWater } },
      },
      undefined,
    )
    expect(called).toMatchObject({
      result: { structuredContent: { capability: 'get_item', itemId: seedIds.itemWater } },
    })
  })

  it('omits private item rights.notes from Akousma exports and forbids machine "heard" in MCP schemas', async () => {
    const item = cloneSeedItems()[0]!
    item.rights.notes = 'Private phone number and internal consent note'
    const record = item.listeningRecords[0]!
    const exported = exportListeningRecordToAkousma({ item, recordId: record.id })
    expect(exported.provenance.rights_note).toBeUndefined()
    expect(JSON.stringify(exported)).not.toContain('Private phone number')

    const call = vi.fn(async () => ({ ok: true }))
    const server = new CestaMcpPrototype({
      capabilities: async () => ['create_listening_record', 'attach_annotation'],
      call,
    })
    const badRecord = await server.handle(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'cesta.create_listening_record',
          arguments: {
            itemId: item.id,
            agentId: createStableId(1_723_000_000_900),
            expectedRevision: item.revision,
            body: 'Detected rain.',
            epistemicSummary: ['heard'],
          },
        },
      },
      null,
    )
    expect(badRecord).toMatchObject({ error: { code: -32602 } })

    const badAnnotation = await server.handle(
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'cesta.attach_annotation',
          arguments: {
            itemId: item.id,
            recordId: record.id,
            agentId: createStableId(1_723_000_000_900),
            expectedRevision: item.revision,
            targetAssetId: item.audioAssets[0]!.id,
            startMs: 0,
            body: 'Detected onset.',
            epistemicStatus: 'heard',
          },
        },
      },
      null,
    )
    expect(badAnnotation).toMatchObject({ error: { code: -32602 } })
    expect(call).not.toHaveBeenCalled()
  })
})
