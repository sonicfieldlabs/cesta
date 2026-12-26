import { describe, expect, it } from 'vitest'
import {
  applyActivityInheritance,
  applyBulkMetadata,
  assertPreservedItemHistory,
  addCaptureEvent,
  addEditRecipe,
  addListeningAnnotation,
  addListeningRecord,
  addMediaAttachment,
  attachAudioAsset,
  collectItemIssues,
  collectItemReadinessIssues,
  collectProjectTemplateIssues,
  createDefaultProjectTemplate,
  createEditRecipe,
  createEditRecipeVersion,
  createItemDraft,
  createStableId,
  deriveItemKind,
  DomainInvariantError,
  isStableId,
  removeAudioAsset,
  removeListeningRecord,
  removeMediaAttachment,
  reorderMediaAttachments,
  reviseListeningRecord,
  RevisionConflictError,
  transitionItem,
  transitionItemWithTemplate,
  updateCaptureEvent,
  updateItem,
  updateLocationGeometry,
  updateListeningRecord,
  updateMediaAttachment,
  type AudioAsset,
  type CaptureEvent,
  type Activity,
  type Item,
  type ListeningRecord,
  type Location,
  type MediaAttachment,
} from '../src/index.js'

const workspaceId = createStableId(1_723_000_000_000)
const projectId = createStableId(1_723_000_000_001)
const userId = createStableId(1_723_000_000_002)

function draft() {
  return createItemDraft({
    workspaceId,
    projectId,
    ownerUserId: userId,
    createdByUserId: userId,
    title: 'Test listening',
    visibility: 'project',
    language: 'en',
    rights: {
      license: 'all-rights-reserved',
      consentStatus: 'pending',
      sensitivity: 'normal',
      publicationAllowed: false,
      machineProcessingAllowed: false,
      publicLocationPolicy: 'hidden',
    },
  })
}

function audioAsset(itemId: ReturnType<typeof createStableId>): AudioAsset {
  return {
    id: createStableId(1_723_000_000_003),
    itemId,
    role: 'original',
    originalFilename: 'fixture.wav',
    storageUri: 'fixture://fixture.wav',
    mimeType: 'audio/wav',
    fileSizeBytes: 42,
    sha256: 'a'.repeat(64),
    durationMs: 1_000,
    embeddedMetadata: {},
    rawExtraction: {},
    ingestStatus: 'ready',
    createdAt: '2026-08-09T00:00:00.000Z',
  }
}

function listeningRecord(itemId: ReturnType<typeof createStableId>): ListeningRecord {
  return {
    id: createStableId(1_723_000_000_004),
    itemId,
    target: { type: 'item' },
    authorIdentityId: userId,
    actorKind: 'human',
    body: 'A separate situated account of listening.',
    language: 'en',
    visibility: 'project',
    statements: [],
    annotations: [],
    customFields: {},
    createdAt: '2026-08-09T00:00:00.000Z',
    updatedAt: '2026-08-09T00:00:00.000Z',
    revision: 1,
  }
}

function captureEvent(
  itemId: ReturnType<typeof createStableId>,
  assetId: ReturnType<typeof createStableId>,
): CaptureEvent {
  return {
    id: createStableId(1_723_000_000_005),
    itemId,
    assetId,
    recordistIdentityIds: [userId],
    equipment: {},
    customFields: {},
    createdAt: '2026-08-09T00:00:00.000Z',
    updatedAt: '2026-08-09T00:00:00.000Z',
    revision: 1,
  }
}

describe('stable IDs', () => {
  it('creates RFC 9562 UUIDv7 URNs', () => {
    const id = createStableId(1_723_000_000_000)
    expect(isStableId(id)).toBe(true)
    expect(id.split(':').at(-1)?.[14]).toBe('7')
  })
})

describe('non-destructive edit recipes', () => {
  it('versions recipes and attributes a derivative without changing the original checksum', () => {
    const empty = draft()
    const original = audioAsset(empty.id)
    let item = attachAudioAsset(empty, original)
    const recipe = createEditRecipe(
      item,
      {
        sourceAssetId: original.id,
        name: 'Listening excerpt',
        operations: [
          { type: 'trim', startMs: 100, endMs: 900 },
          { type: 'fade_in', durationMs: 50, curve: 'qsin' },
          { type: 'gain', db: -1.5 },
        ],
        output: {
          container: 'wav',
          codec: 'pcm_s24le',
          sampleRatePolicy: 'preserve',
          channelPolicy: 'preserve',
        },
        createdByUserId: userId,
      },
      new Date('2026-08-10T18:00:00.000Z'),
    )
    item = addEditRecipe(item, recipe, new Date('2026-08-10T18:00:01.000Z'))
    const version = createEditRecipeVersion(
      item,
      recipe.id,
      {
        name: recipe.name,
        operations: [...recipe.operations.slice(0, 2), { type: 'gain', db: -3 }],
        output: recipe.output,
        createdByUserId: userId,
      },
      new Date('2026-08-10T18:00:02.000Z'),
    )
    item = addEditRecipe(item, version, new Date('2026-08-10T18:00:03.000Z'))
    item = attachAudioAsset(
      item,
      {
        ...original,
        id: createStableId(Date.parse('2026-08-10T18:00:04.000Z')),
        role: 'edited_derivative',
        sourceAssetId: original.id,
        editRecipeId: version.id,
        originalFilename: 'listening-excerpt-v2.wav',
        storageUri: 'derivatives/listening-excerpt-v2.wav',
        sha256: 'b'.repeat(64),
        durationMs: 800,
        createdAt: '2026-08-10T18:00:04.000Z',
      },
      new Date('2026-08-10T18:00:04.000Z'),
    )

    expect(item.audioAssets.find((asset) => asset.id === original.id)?.sha256).toBe(original.sha256)
    expect(item.editRecipes?.map((entry) => entry.version)).toEqual([1, 2])
    expect(item.audioAssets.at(-1)).toMatchObject({
      sourceAssetId: original.id,
      editRecipeId: version.id,
      role: 'edited_derivative',
    })
  })

  it('rejects ambiguous normalization and trim outside the source duration', () => {
    const empty = draft()
    const original = audioAsset(empty.id)
    const item = attachAudioAsset(empty, original)
    expect(() =>
      createEditRecipe(item, {
        sourceAssetId: original.id,
        name: 'Unsafe recipe',
        operations: [
          { type: 'trim', startMs: 0, endMs: 2_000 },
          { type: 'peak_normalize', targetDbfs: -1 },
          {
            type: 'loudness_normalize',
            integratedLufs: -18,
            truePeakDbtp: -1.5,
            mode: 'two_pass',
          },
        ],
        output: {
          container: 'wav',
          sampleRatePolicy: 'preserve',
          channelPolicy: 'preserve',
        },
        createdByUserId: userId,
      }),
    ).toThrow(/domain invariants/)
  })
})

describe('Item composition', () => {
  it('derives recording, listening, and mixed from relations', () => {
    const empty = draft()
    const audio = attachAudioAsset(empty, audioAsset(empty.id))
    expect(deriveItemKind(audio)).toBe('recording')

    const listeningOnly = addListeningRecord(empty, listeningRecord(empty.id))
    expect(deriveItemKind(listeningOnly)).toBe('listening')

    const mixed = addListeningRecord(audio, listeningRecord(audio.id))
    expect(deriveItemKind(mixed)).toBe('mixed')
  })

  it('moves between states when related records are added or removed', () => {
    const empty = draft()
    const recording = attachAudioAsset(empty, audioAsset(empty.id))
    const mixed = addListeningRecord(recording, listeningRecord(recording.id))
    const listening = removeAudioAsset(mixed, mixed.audioAssets[0]!.id)
    const emptyAgain = removeListeningRecord(
      listening,
      listening.listeningRecords[0]!.id,
      listening.revision,
      userId,
    )

    expect(recording.derivedKind).toBe('recording')
    expect(mixed.derivedKind).toBe('mixed')
    expect(listening.derivedKind).toBe('listening')
    expect(emptyAgain.derivedKind).toBeUndefined()
  })

  it('does not rewrite listening history when a referenced audio asset is removed', () => {
    const empty = draft()
    const asset = audioAsset(empty.id)
    const recording = attachAudioAsset(empty, asset)
    const withCapture = addCaptureEvent(recording, captureEvent(recording.id, asset.id))
    const baseRecord = listeningRecord(withCapture.id)
    const record = {
      ...baseRecord,
      target: { type: 'asset' as const, assetId: asset.id },
      annotations: [
        {
          id: createStableId(1_723_000_000_006),
          listeningRecordId: baseRecord.id,
          targetAssetId: asset.id,
          startMs: 100,
          body: 'A heard event.',
          motivation: 'describing' as const,
          epistemicStatus: 'heard' as const,
          tags: [],
          createdAt: '2026-08-09T00:00:00.000Z',
          updatedAt: '2026-08-09T00:00:00.000Z',
        },
      ],
    }
    const mixed = addListeningRecord(withCapture, record)

    expect(() => removeAudioAsset(mixed, asset.id)).toThrow(/used by a Listening Record/)
    expect(mixed.audioAssets).toContainEqual(asset)
    expect(mixed.listeningRecords[0]).toEqual(record)
  })

  it('rejects an empty submitted Item', () => {
    expect(() => transitionItem(draft(), 'submitted', 1)).toThrowError(
      /violates Cesta domain invariants/,
    )
  })
})

describe('revision protection', () => {
  it('accepts a legacy in-place revision while new explicit records use additive lineage', () => {
    const base = draft()
    const legacy = { ...listeningRecord(base.id), revision: 2 }

    expect(addListeningRecord(base, legacy).listeningRecords).toEqual([legacy])
  })

  it('rejects a stale optimistic update', () => {
    const empty = draft()
    const item = addListeningRecord(empty, listeningRecord(empty.id))
    expect(() =>
      updateItem(item, { title: 'Changed' }, item.revision - 1, new Date(), createStableId()),
    ).toThrowError(RevisionConflictError)
  })

  it('revises one attributed listening without flattening another record', () => {
    const empty = draft()
    const first = listeningRecord(empty.id)
    const second: ListeningRecord = {
      ...listeningRecord(empty.id),
      id: createStableId(1_723_000_000_014),
      authorIdentityId: createStableId(1_723_000_000_015),
      body: 'A second, non-equivalent account.',
    }
    const withFirst = addListeningRecord(empty, first)
    const withBoth = addListeningRecord(withFirst, second)
    const updated = updateListeningRecord(
      withBoth,
      first.id,
      {
        body: 'The first account remains independently editable.',
        epistemicSummary: ['heard', 'inferred'],
      },
      withBoth.revision,
      first.authorIdentityId,
      new Date('2026-08-09T01:00:00.000Z'),
    )

    expect(updated.listeningRecords).toHaveLength(3)
    expect(updated.listeningRecords[0]).toEqual(first)
    expect(updated.listeningRecords[1]).toEqual(second)
    expect(updated.listeningRecords[2]).toMatchObject({
      body: 'The first account remains independently editable.',
      revisesRecordId: first.id,
      revision: 2,
    })
  })

  it('revises only the current locally owned human account as an additive version', () => {
    const base = draft()
    const first = { ...listeningRecord(base.id), authorship: 'human' as const }
    const withFirst = addListeningRecord(base, first)
    const revised = reviseListeningRecord(
      withFirst,
      first.id,
      { body: 'A later, explicitly revised human account.' },
      withFirst.revision,
      first.authorIdentityId,
      new Date('2026-08-11T12:00:00.000Z'),
    )

    expect(revised.listeningRecords).toHaveLength(2)
    expect(revised.listeningRecords[0]?.body).toBe(first.body)
    expect(revised.listeningRecords[1]).toMatchObject({
      body: 'A later, explicitly revised human account.',
      revisesRecordId: first.id,
      authorship: 'human',
      revision: 2,
    })
    expect(() =>
      reviseListeningRecord(
        revised,
        first.id,
        { body: 'Divergent edit' },
        revised.revision,
        first.authorIdentityId,
      ),
    ).toThrow(/current locally owned human version/)
  })

  it('does not permit machine-authored listening records to be edited', () => {
    const base = draft()
    const machine: ListeningRecord = {
      ...listeningRecord(base.id),
      id: createStableId(1_723_000_010_000),
      actorKind: 'agent',
      authorship: 'machine',
      agentProvenance: {
        model: 'fixture',
        modelVersion: '1',
        providerOrRuntime: 'local',
        harness: 'test',
        executedAt: '2026-08-11T12:00:00.000Z',
      },
    }
    const withMachine = addListeningRecord(base, machine)

    expect(() =>
      updateListeningRecord(
        withMachine,
        machine.id,
        { body: 'Rewritten machine output' },
        withMachine.revision,
        machine.authorIdentityId,
      ),
    ).toThrow(/immutable/)
    expect(() =>
      removeListeningRecord(
        withMachine,
        machine.id,
        withMachine.revision,
        machine.authorIdentityId,
      ),
    ).toThrow(/locally owned human/)
  })

  it('refuses a new machine account attributed to its responsible user', () => {
    const base = draft()
    const record = listeningRecord(base.id)
    const machine: ListeningRecord = {
      ...record,
      id: createStableId(1_723_000_011_000),
      actorKind: 'agent',
      authorship: 'machine',
      agentProvenance: {
        model: 'fixture',
        modelVersion: '1',
        providerOrRuntime: 'local',
        harness: 'test',
        executedAt: '2026-08-11T12:00:00.000Z',
        responsibleUserId: record.authorIdentityId,
      },
    }
    expect(() => addListeningRecord(base, machine)).toThrow(/needs its own actor/)
    const agentId = createStableId(1_723_000_012_000)
    const attributed = addListeningRecord(base, {
      ...machine,
      authorIdentityId: agentId,
      agentProvenance: { ...machine.agentProvenance!, agentIdentityId: agentId },
    })
    expect(attributed.listeningRecords.at(-1)?.authorIdentityId).toBe(agentId)
  })

  it('rejects structured heard claims in machine-authored accounts', () => {
    const base = draft()
    const machine: ListeningRecord = {
      ...listeningRecord(base.id),
      id: createStableId(1_723_000_010_100),
      actorKind: 'agent',
      authorship: 'machine',
      epistemicSummary: ['heard'],
      statements: [
        {
          id: createStableId(1_723_000_010_101),
          category: 'heard',
          body: 'The model claims that it heard an event.',
        },
      ],
      agentProvenance: {
        model: 'fixture',
        modelVersion: '1',
        providerOrRuntime: 'local',
        harness: 'test',
        executedAt: '2026-08-11T12:00:00.000Z',
      },
    }

    expect(collectItemIssues({ ...base, listeningRecords: [machine] }).join(' ')).toContain(
      'cannot claim that it heard',
    )
  })

  it('rejects divergent human revision branches', () => {
    const base = draft()
    const first = { ...listeningRecord(base.id), authorship: 'human' as const }
    const second = {
      ...first,
      id: createStableId(1_723_000_010_201),
      revisesRecordId: first.id,
      revision: 2,
    }
    const divergent = {
      ...second,
      id: createStableId(1_723_000_010_202),
    }

    expect(
      collectItemIssues({ ...base, listeningRecords: [first, second, divergent] }).join(' '),
    ).toContain('more than one direct revision')
  })

  it('attaches a time range to the correct listening record', () => {
    const empty = draft()
    const asset = audioAsset(empty.id)
    const recording = attachAudioAsset(empty, asset)
    const record = {
      ...listeningRecord(recording.id),
      target: { type: 'asset' as const, assetId: asset.id },
    }
    const mixed = addListeningRecord(recording, record)
    const annotation = {
      id: createStableId(1_723_000_000_016),
      listeningRecordId: record.id,
      targetAssetId: asset.id,
      startMs: 250,
      endMs: 720,
      body: 'A bounded heard event.',
      motivation: 'describing' as const,
      epistemicStatus: 'heard' as const,
      tags: ['event'],
      createdAt: '2026-08-09T00:00:00.000Z',
      updatedAt: '2026-08-09T00:00:00.000Z',
    }
    const annotated = addListeningAnnotation(
      mixed,
      record.id,
      annotation,
      mixed.revision,
      record.authorIdentityId,
    )

    expect(annotated.listeningRecords[0]?.annotations).toEqual([])
    expect(annotated.listeningRecords[1]).toMatchObject({
      revisesRecordId: record.id,
      revision: 2,
    })
    expect(annotated.listeningRecords[1]?.annotations[0]).toMatchObject({
      body: annotation.body,
      listeningRecordId: annotated.listeningRecords[1]?.id,
    })
    expect(annotated.listeningRecords[1]?.annotations[0]?.id).not.toBe(annotation.id)
  })
})

describe('spatial assertions', () => {
  const exactPoint = { type: 'Point' as const, coordinates: [-75.7861, 5.7934] as [number, number] }
  const publicPoint = { type: 'Point' as const, coordinates: [-75.786, 5.793] as [number, number] }

  function situatedDraft() {
    const item = draft()
    const location: Location = {
      id: createStableId(1_723_000_000_020),
      role: 'capture',
      geometry: exactPoint,
      publicGeometry: publicPoint,
      bbox: [-75.7861, 5.7934, -75.7861, 5.7934],
      label: 'Jerico',
      source: 'manual',
      privacy: 'blurred',
      createdAt: '2026-08-09T00:00:00.000Z',
      updatedAt: '2026-08-09T00:00:00.000Z',
    }
    return updateItem(item, { locations: [location] }, item.revision, new Date(), createStableId())
  }

  it('edits public geometry without changing the exact assertion', () => {
    const item = situatedDraft()
    const generalized = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [-75.8, 5.78],
          [-75.77, 5.78],
          [-75.77, 5.81],
          [-75.8, 5.78],
        ],
      ] as [number, number][][],
    }
    const next = updateLocationGeometry(
      item,
      item.locations[0]!.id,
      'public',
      generalized,
      item.revision,
    )
    expect(next.locations[0]?.geometry).toEqual(exactPoint)
    expect(next.locations[0]?.publicGeometry).toEqual(generalized)
  })

  it('edits exact geometry without changing the public assertion', () => {
    const item = situatedDraft()
    const moved = { type: 'Point' as const, coordinates: [-75.79, 5.8] as [number, number] }
    const next = updateLocationGeometry(item, item.locations[0]!.id, 'exact', moved, item.revision)
    expect(next.locations[0]?.geometry).toEqual(moved)
    expect(next.locations[0]?.bbox).toEqual([-75.79, 5.8, -75.79, 5.8])
    expect(next.locations[0]?.publicGeometry).toEqual(publicPoint)
  })

  it('rejects incomplete routes and unclosed polygons', () => {
    const item = situatedDraft()
    expect(() =>
      updateLocationGeometry(
        item,
        item.locations[0]!.id,
        'exact',
        { type: 'LineString', coordinates: [[-75.79, 5.8]] },
        item.revision,
      ),
    ).toThrow(/violates Cesta domain invariants/)
  })
})

describe('provenance guards', () => {
  it('requires machine provenance for an agent listening', () => {
    const item = draft()
    const record = { ...listeningRecord(item.id), actorKind: 'agent' as const }
    const invalid = {
      ...item,
      listeningRecords: [record],
      derivedKind: 'listening' as const,
    }
    expect(collectItemIssues(invalid)).toContain(
      `Listening Record ${record.id} requires agent provenance.`,
    )
  })

  it('records human provenance when capture context is reviewed', () => {
    const empty = draft()
    const asset = audioAsset(empty.id)
    const recording = attachAudioAsset(empty, asset)
    const event = captureEvent(recording.id, asset.id)
    const withCapture = addCaptureEvent(recording, event)
    const reviewed = updateCaptureEvent(
      withCapture,
      event.id,
      {
        startedAt: {
          local: '2026-08-09T09:14',
          timeZone: 'America/Bogota',
          utc: '2026-08-09T14:14:00.000Z',
          source: 'user',
          confirmed: true,
        },
        equipment: { recorder: 'Synthetic recorder' },
        fieldContext: 'Entered after reviewing the preserved original.',
      },
      withCapture.revision,
      userId,
      new Date('2026-08-09T18:00:00.000Z'),
    )

    expect(reviewed.captureEvents[0]?.revision).toBe(2)
    expect(reviewed.captureEvents[0]?.startedAt?.confirmed).toBe(true)
    expect(reviewed.provenance[`/capture_events/${event.id}/startedAt`]).toMatchObject({
      source: 'user',
      sourceField: 'metadata_review',
      actorId: userId,
      acceptedByUser: true,
    })
  })

  it('rejects an annotation outside a known audio duration', () => {
    const empty = draft()
    const asset = audioAsset(empty.id)
    const recording = attachAudioAsset(empty, asset)
    const baseRecord = listeningRecord(recording.id)
    const invalid = {
      ...recording,
      listeningRecords: [
        {
          ...baseRecord,
          target: { type: 'asset' as const, assetId: asset.id },
          annotations: [
            {
              id: createStableId(1_723_000_000_017),
              listeningRecordId: baseRecord.id,
              targetAssetId: asset.id,
              startMs: 900,
              endMs: 1_200,
              body: 'This range is invalid.',
              motivation: 'describing' as const,
              epistemicStatus: 'heard' as const,
              tags: [],
              createdAt: '2026-08-09T00:00:00.000Z',
              updatedAt: '2026-08-09T00:00:00.000Z',
            },
          ],
        },
      ],
      derivedKind: 'mixed' as const,
    }

    expect(collectItemIssues(invalid)).toContain(
      `Annotation ${invalid.listeningRecords[0]!.annotations[0]!.id} extends beyond the target Audio Asset.`,
    )
  })
})

describe('Milestone 6 project readiness', () => {
  function activity(): Activity {
    return {
      id: createStableId(1_723_000_000_030),
      projectId,
      title: { en: 'River walk', es: 'Caminata del río' },
      startsAt: '2026-08-09T14:00:00.000Z',
      placeLabel: 'Jericó, Antioquia',
      municipality: 'Jericó',
      defaultTags: ['river', 'walk'],
      defaultVisibility: 'project',
      defaultRights: {
        license: 'CC-BY-4.0',
        consentStatus: 'granted',
        publicationAllowed: true,
      },
      instructions: {
        en: 'Keep the recorder running between stations.',
        es: 'Mantén la grabadora encendida entre estaciones.',
      },
      createdByUserId: userId,
      revision: 1,
      createdAt: '2026-08-09T00:00:00.000Z',
      updatedAt: '2026-08-09T00:00:00.000Z',
    }
  }

  function requiredTemplate() {
    const template = createDefaultProjectTemplate(
      projectId,
      userId,
      new Date('2026-08-09T00:00:00.000Z'),
    )
    return {
      ...template,
      fields: template.fields.map((field) =>
        field.key === 'activityId' || field.key === 'municipality'
          ? { ...field, requirement: 'submission' as const }
          : field,
      ),
    }
  }

  it('keeps initial capture permissive and enforces configured fields at submission', () => {
    const empty = draft()
    const item = attachAudioAsset(empty, audioAsset(empty.id))
    const template = requiredTemplate()

    expect(collectItemIssues(item)).toEqual([])
    expect(
      collectItemReadinessIssues(item, template, 'submission').map((issue) => issue.field),
    ).toEqual(expect.arrayContaining(['activityId', 'municipality', 'consentStatus']))
    expect(() => transitionItemWithTemplate(item, 'submitted', template, item.revision)).toThrow(
      /not ready for submission/,
    )
  })

  it('inherits one walk across a batch while preserving explicit exceptions', () => {
    const walk = activity()
    const firstDraft = draft()
    const first = attachAudioAsset(firstDraft, audioAsset(firstDraft.id))
    const secondDraft = createItemDraft({
      workspaceId,
      projectId,
      ownerUserId: userId,
      createdByUserId: userId,
      title: 'Second recorder file',
      visibility: 'private',
      language: 'en',
      rights: firstDraft.rights,
    })
    const secondAsset = { ...audioAsset(secondDraft.id), id: createStableId(1_723_000_000_031) }
    const second = attachAudioAsset(secondDraft, secondAsset)
    const inherited = [first, second].map((item) =>
      applyActivityInheritance(item, walk, item.revision),
    )
    const exception = applyBulkMetadata(
      inherited[1]!,
      {
        addTags: ['interview'],
        visibility: 'restricted',
        rights: { consentStatus: 'restricted' },
      },
      inherited[1]!.revision,
      userId,
    )

    expect(inherited.every((item) => item.activityId === walk.id)).toBe(true)
    expect(inherited[0]?.customFields['cesta:municipality']).toBe('Jericó')
    expect(inherited[0]?.provenance['/visibility']?.source).toBe('inherited')
    expect(inherited[1]?.visibility).toBe('private')
    expect(inherited[1]?.rights).toMatchObject({
      publicationAllowed: false,
      consentStatus: 'pending',
    })
    expect(exception.tags).toEqual(expect.arrayContaining(['river', 'walk', 'interview']))
    expect(exception.visibility).toBe('restricted')
    expect(exception.provenance['/visibility']?.source).toBe('user')
    expect(exception.provenance['/tags/river']?.source).toBe('inherited')
    expect(exception.provenance['/tags/interview']).toMatchObject({
      source: 'user',
      sourceField: 'bulk_metadata_editor',
    })
    expect(exception.provenance['/rights/license']?.source).toBe('inherited')
    expect(exception.provenance['/rights/consentStatus']).toMatchObject({
      source: 'user',
      sourceField: 'bulk_metadata_editor',
    })
  })

  it('does not attribute inherited consent or publication to someone editing rights notes', () => {
    const item = draft()
    const rights = { ...item.rights, consentStatus: 'granted' as const, publicationAllowed: true }
    const edited = updateItem(
      { ...item, rights },
      { rights: { ...rights, notes: 'Check original agreement' } },
      item.revision,
      new Date(),
      userId,
    )
    expect(edited.provenance['/rights/notes']?.acceptedByUser).toBe(true)
    expect(edited.provenance['/rights/publicationAllowed']).toBeUndefined()
    expect(edited.provenance['/rights/consentStatus']).toBeUndefined()
  })

  it('validates bilingual template labels and publication rights independently', () => {
    const template = requiredTemplate()
    const invalidTemplate = {
      ...template,
      fields: template.fields.map((field, index) =>
        index === 0 ? { ...field, label: { en: 'Title' } } : field,
      ),
    }
    expect(collectProjectTemplateIssues(invalidTemplate)).toContain(
      'Template field title requires English and Spanish labels.',
    )

    const base = draft()
    const inherited = applyActivityInheritance(
      attachAudioAsset(base, audioAsset(base.id)),
      activity(),
      2,
    )
    const named = updateItem(
      inherited,
      {
        rights: {
          ...inherited.rights,
          consentStatus: 'granted',
          publicationAllowed: true,
          rightsHolder: 'River collective',
        },
      },
      inherited.revision,
      new Date(),
      createStableId(),
    )
    expect(collectItemReadinessIssues(named, template, 'publication')).toEqual([])
  })
})

describe('aggregate identity and numeric guards', () => {
  it('rejects a repeated Audio Asset, Location, or Listening Record ID', () => {
    const asset = audioAsset(draft().id)
    const base = draft()
    const withAsset = attachAudioAsset(base, { ...asset, itemId: base.id })
    const duplicated = {
      ...withAsset,
      audioAssets: [...withAsset.audioAssets, { ...withAsset.audioAssets[0]! }],
    }
    expect(collectItemIssues(duplicated)).toContain(`Audio Asset ${asset.id} is repeated.`)

    const record = listeningRecord(base.id)
    const withRecord = addListeningRecord(base, record)
    const duplicatedRecords = {
      ...withRecord,
      listeningRecords: [...withRecord.listeningRecords, { ...withRecord.listeningRecords[0]! }],
    }
    expect(collectItemIssues(duplicatedRecords)).toContain(
      `Listening Record ${record.id} is repeated.`,
    )
  })

  it('deduplicates tags on update so exported sidecars stay re-importable', () => {
    const updated = updateItem(
      draft(),
      { tags: ['water', 'water', ' water '] },
      1,
      new Date(),
      createStableId(),
    )
    expect(updated.tags).toEqual(['water'])
    expect(collectItemIssues(updated)).toEqual([])
  })

  it('requires whole-millisecond annotation and target timecodes', () => {
    const base = draft()
    const asset = { ...audioAsset(base.id), itemId: base.id }
    const withAsset = attachAudioAsset(base, asset)
    const record = { ...listeningRecord(base.id), itemId: withAsset.id }
    const withRecord = addListeningRecord(withAsset, record)
    const fractional = {
      ...withRecord,
      listeningRecords: [
        {
          ...withRecord.listeningRecords[0]!,
          annotations: [
            {
              id: createStableId(1_723_000_000_009),
              listeningRecordId: record.id,
              targetAssetId: asset.id,
              startMs: 15.5,
              body: 'A fractional timecode.',
              motivation: 'describing' as const,
              tags: [],
              createdAt: '2026-08-09T00:00:00.000Z',
              updatedAt: '2026-08-09T00:00:00.000Z',
              revision: 1,
            },
          ],
        },
      ],
    }
    // Deliberately invalid shape: the point is that validation catches it.
    expect(collectItemIssues(fractional as unknown as Item).join(' ')).toContain(
      'whole milliseconds',
    )
  })

  it('guards removals with the expected revision', () => {
    const base = draft()
    const asset = { ...audioAsset(base.id), itemId: base.id }
    const withAsset = attachAudioAsset(base, asset)
    expect(() => removeAudioAsset(withAsset, asset.id, withAsset.revision - 1)).toThrow(
      RevisionConflictError,
    )
    expect(removeAudioAsset(withAsset, asset.id, withAsset.revision).audioAssets).toHaveLength(0)

    const record = { ...listeningRecord(base.id), itemId: base.id }
    const withRecord = addListeningRecord(base, record)
    expect(() =>
      removeListeningRecord(
        withRecord,
        record.id,
        withRecord.revision - 1,
        record.authorIdentityId,
      ),
    ).toThrow(RevisionConflictError)
  })

  it('drops stale inherited rights when an Activity no longer sets them', () => {
    const generous: Activity = {
      id: createStableId(1_723_000_000_010),
      projectId,
      title: { en: 'Open activity' },
      defaultTags: [],
      defaultVisibility: 'project',
      defaultRights: { license: 'CC-BY-4.0' },
      createdByUserId: userId,
      revision: 1,
      createdAt: '2026-08-09T00:00:00.000Z',
      updatedAt: '2026-08-09T00:00:00.000Z',
    }
    const silent: Activity = { ...generous, id: createStableId(1_723_000_000_011) }
    delete silent.defaultRights

    const inherited = applyActivityInheritance(draft(), generous, 1)
    expect(inherited.rights.license).toBe('CC-BY-4.0')
    expect(inherited.provenance['/rights/license']?.inheritedFromId).toBe(generous.id)

    const reassigned = applyActivityInheritance(inherited, silent, inherited.revision)
    // The license value survives as a plain item value, but it must no longer
    // claim to be inherited from an Activity that never set it.
    expect(reassigned.provenance['/rights/license']).toBeUndefined()
  })
})

describe('Phase 2 media attachments and parametric EQ', () => {
  it('supports media-only Items, cover switching, reordering, and mixed derivation', () => {
    const base = draft()
    const first: MediaAttachment = {
      id: createStableId(1_723_000_000_081),
      itemId: base.id,
      kind: 'image',
      originalFilename: 'riverbank.jpg',
      storageUri: 'objects/sha256/ab/cd/first.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 240_000,
      sha256: 'a'.repeat(64),
      width: 1600,
      height: 1200,
      caption: 'Morning mist',
      isCover: true,
      order: 0,
      visibility: 'public',
      createdAt: '2026-08-09T14:00:00.000Z',
    }
    const second: MediaAttachment = {
      ...first,
      id: createStableId(1_723_000_000_082),
      kind: 'sketch',
      originalFilename: 'map-sketch.png',
      storageUri: 'objects/sha256/ef/01/second.png',
      mimeType: 'image/png',
      sha256: 'b'.repeat(64),
      isCover: false,
      order: 1,
    }

    const mediaOnly = addMediaAttachment(base, first)
    expect(mediaOnly.derivedKind).toBe('media')
    expect(transitionItem(mediaOnly, 'submitted', mediaOnly.revision).status).toBe('submitted')

    const withTwo = addMediaAttachment(mediaOnly, second)
    const promoted = updateMediaAttachment(
      withTwo,
      second.id,
      { isCover: true, caption: 'Annotated map' },
      withTwo.revision,
    )
    expect(promoted.attachments?.find((a) => a.id === first.id)?.isCover).toBe(false)
    expect(promoted.attachments?.find((a) => a.id === second.id)?.isCover).toBe(true)

    const reordered = reorderMediaAttachments(promoted, [second.id, first.id], promoted.revision)
    expect(reordered.attachments?.map((a) => a.id)).toEqual([second.id, first.id])
    expect(reordered.attachments?.map((a) => a.order)).toEqual([0, 1])

    const mixed = attachAudioAsset(reordered, audioAsset(reordered.id))
    expect(mixed.derivedKind).toBe('mixed')

    const removed = removeMediaAttachment(reordered, second.id, reordered.revision)
    expect(removed.attachments).toHaveLength(1)
    expect(removed.attachments?.[0]?.order).toBe(0)
  })

  it('validates 5-stage parametric EQ bounds in Edit Recipes', () => {
    const base = draft()
    const withAudio = attachAudioAsset(base, audioAsset(base.id))
    const validRecipe = createEditRecipe(withAudio, {
      sourceAssetId: withAudio.audioAssets[0]!.id,
      name: 'Wind cleanup',
      operations: [
        {
          type: 'eq',
          highpass: { enabled: true, frequencyHz: 90 },
          bands: [
            { enabled: true, frequencyHz: 220, gainDb: -3, q: 1.4 },
            { enabled: true, frequencyHz: 2800, gainDb: 2.5, q: 1.0 },
          ],
          lowpass: { enabled: true, frequencyHz: 14_000 },
        },
      ],
      output: { container: 'wav', sampleRatePolicy: 'preserve', channelPolicy: 'preserve' },
      createdByUserId: userId,
    })
    const saved = addEditRecipe(withAudio, validRecipe)
    expect(collectItemIssues(saved)).toEqual([])

    expect(() =>
      createEditRecipe(withAudio, {
        sourceAssetId: withAudio.audioAssets[0]!.id,
        name: 'Out of bounds EQ',
        operations: [
          {
            type: 'eq',
            highpass: { enabled: true, frequencyHz: 5 },
            bands: [{ enabled: true, frequencyHz: 1000, gainDb: 32, q: 0.05 }],
            lowpass: { enabled: false, frequencyHz: 16_000 },
          },
        ],
        output: { container: 'wav', sampleRatePolicy: 'preserve', channelPolicy: 'preserve' },
        createdByUserId: userId,
      }),
    ).toThrow(/violates Cesta domain invariants/)
    const invalidItem: Item = {
      ...withAudio,
      editRecipes: [
        {
          id: createStableId(1_723_000_000_089),
          familyId: createStableId(1_723_000_000_089),
          itemId: withAudio.id,
          sourceAssetId: withAudio.audioAssets[0]!.id,
          version: 1,
          name: 'Out of bounds EQ',
          operations: [
            {
              type: 'eq',
              highpass: { enabled: true, frequencyHz: 5 },
              bands: [{ enabled: true, frequencyHz: 1000, gainDb: 32, q: 0.05 }],
              lowpass: { enabled: false, frequencyHz: 16_000 },
            },
          ],
          output: { container: 'wav', sampleRatePolicy: 'preserve', channelPolicy: 'preserve' },
          createdByUserId: userId,
          createdAt: '2026-08-09T14:00:00.000Z',
        },
      ],
    }
    expect(collectItemIssues(invalidItem).join(' ')).toContain('EQ')
  })

  it('validates controlled vocabulary values on optional template fields when populated', () => {
    const base = draft()
    const item = attachAudioAsset(base, audioAsset(base.id))
    const template = createDefaultProjectTemplate(projectId, userId)
    template.fields.push({
      key: 'custom:habitat',
      label: { en: 'Habitat', es: 'Hábitat' },
      visible: true,
      requirement: 'optional',
      editableBy: 'participant',
      vocabulary: [
        { value: 'forest', label: { en: 'Forest', es: 'Bosque' } },
        { value: 'river', label: { en: 'River', es: 'Río' } },
      ],
    })

    // Empty optional field stays valid.
    expect(
      collectItemReadinessIssues(item, template, 'submission').some(
        (issue) => issue.code === 'vocabulary_value_invalid',
      ),
    ).toBe(false)

    // Populated optional field with out-of-vocabulary value is flagged.
    const invalidOptional: Item = {
      ...item,
      customFields: { ...item.customFields, habitat: 'glacier' },
    }
    const issues = collectItemReadinessIssues(invalidOptional, template, 'submission')
    expect(issues).toContainEqual(
      expect.objectContaining({
        code: 'vocabulary_value_invalid',
        field: 'custom:habitat',
      }),
    )
  })

  it('protects preservation_master assets in persisted item history', () => {
    const base = draft()
    const master: AudioAsset = {
      ...audioAsset(base.id),
      role: 'preservation_master',
    }
    const saved = attachAudioAsset(base, master)
    const stripped: Item = {
      ...saved,
      audioAssets: [],
      derivedKind: undefined,
      revision: saved.revision + 1,
    }
    let caught: unknown
    try {
      assertPreservedItemHistory(saved, stripped)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(DomainInvariantError)
    expect((caught as DomainInvariantError).issues.join(' ')).toContain('Preservation Master')
  })

  it('refuses removeAudioAsset when referenced by an Edit Recipe or derived Audio Asset', () => {
    const base = draft()
    const source = audioAsset(base.id)
    const withSource = attachAudioAsset(base, source)
    const recipe = createEditRecipe(withSource, {
      sourceAssetId: source.id,
      name: 'Trimmed master',
      operations: [{ type: 'trim', startMs: 0, endMs: 500 }],
      output: { container: 'wav', sampleRatePolicy: 'preserve', channelPolicy: 'preserve' },
      createdByUserId: userId,
    })
    const withRecipe = addEditRecipe(withSource, recipe)
    expect(() => removeAudioAsset(withRecipe, source.id, withRecipe.revision)).toThrow(
      /used by an Edit Recipe/,
    )

    const preview: AudioAsset = {
      ...audioAsset(base.id),
      id: createStableId(1_723_000_000_091),
      role: 'web_preview',
      sourceAssetId: source.id,
    }
    const withDerivative = attachAudioAsset(withSource, preview)
    expect(() => removeAudioAsset(withDerivative, source.id, withDerivative.revision)).toThrow(
      /used by a derived Asset/,
    )
  })

  it('rejects duplicate IDs in reorderMediaAttachments', () => {
    const base = draft()
    const first: MediaAttachment = {
      id: createStableId(1_723_000_000_092),
      itemId: base.id,
      kind: 'image',
      originalFilename: 'a.jpg',
      storageUri: 'browser-media://a',
      mimeType: 'image/jpeg',
      fileSizeBytes: 120,
      sha256: 'b'.repeat(64),
      visibility: 'project',
      order: 0,
      createdAt: '2026-08-09T00:00:00.000Z',
    }
    const second: MediaAttachment = {
      ...first,
      id: createStableId(1_723_000_000_093),
      originalFilename: 'b.jpg',
      order: 1,
    }
    const withTwo = addMediaAttachment(addMediaAttachment(base, first), second)
    expect(() => reorderMediaAttachments(withTwo, [first.id, first.id], withTwo.revision)).toThrow(
      DomainInvariantError,
    )
  })

  it('bumps item revision by exactly +1 when applyBulkMetadata combines activity inheritance and patches', () => {
    const empty = draft()
    const base = attachAudioAsset(empty, audioAsset(empty.id))
    const walk: Activity = {
      id: createStableId(1_723_000_000_094),
      projectId,
      title: { en: 'Morning Walk' },
      defaultTags: ['walk'],
      defaultVisibility: 'project',
      createdByUserId: userId,
      revision: 1,
      createdAt: '2026-08-09T00:00:00.000Z',
      updatedAt: '2026-08-09T00:00:00.000Z',
    }
    const updated = applyBulkMetadata(
      base,
      { activity: walk, addTags: ['dawn'], visibility: 'restricted' },
      base.revision,
      userId,
    )
    expect(updated.revision).toBe(base.revision + 1)
    expect(updated.activityId).toBe(walk.id)
    expect(updated.tags).toEqual(expect.arrayContaining(['walk', 'dawn']))
    expect(updated.visibility).toBe('restricted')
  })
})
