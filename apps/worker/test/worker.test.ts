import appPackage from '../package.json' with { type: 'json' }
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { ProcessingJob } from '@cesta/audio-contracts'
import {
  addEditRecipe,
  createEditRecipe,
  createStableId,
  RevisionConflictError,
  type AuditEvent,
  type Item,
} from '@cesta/domain'
import {
  createItemProjection,
  InMemoryHostedStore,
  MemoryObjectStore,
  type Principal,
  type ProjectMembership,
} from '@cesta/server'
import { seedItems, seedProjects, seedWorkspace } from '@cesta/testing'
import {
  compileFilters,
  FfmpegEditRenderer,
  FfmpegHostedMediaPipeline,
  parseLoudnormJson,
  PeakAccumulator,
  processNextHostedJob,
  renderArguments,
  runHostedWorker,
  sweepStaleJobDirectories,
  WORKER_SAVE_ATTEMPTS,
  type WorkerQueue,
} from '../src/index.js'

const job: ProcessingJob = {
  id: 'urn:uuid:019c0000-0000-7000-8000-000000000900',
  type: 'write_sidecar',
  resourceIds: [seedItems[0]!.id],
  state: 'queued',
  payload: {},
  attemptCount: 0,
  toolVersions: {},
  outputArtifactIds: [],
  createdAt: '2026-08-09T00:00:00.000Z',
}

describe('worker contracts', () => {
  it('claims and settles a supported hosted verification job', async () => {
    const verificationJob: ProcessingJob = {
      ...job,
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000901',
      type: 'validate_audio',
      payload: {
        itemId: seedItems[0]!.id,
        verifiedUpload: {
          sha256: 'a'.repeat(64),
          sizeBytes: 44,
          mimeType: 'audio/wav',
        },
      },
    }
    let settled: ProcessingJob | undefined
    const queue: WorkerQueue = {
      claimNextJob: async (_workerId, startedAt, types) => {
        expect(types).toEqual(['validate_audio', 'write_sidecar'])
        return {
          projectId: seedItems[0]!.projectId,
          job: { ...verificationJob, state: 'running', startedAt, attemptCount: 1 },
        }
      },
      settleJob: async (next) => {
        settled = next
      },
    }
    const processed = await processNextHostedJob({
      queue,
      source: {
        getWorkerItem: async () => seedItems[0]!,
        saveWorkerItem: async (item) => item,
      },
      workerId: 'test-worker',
      clock: () => new Date('2026-08-10T14:00:00.000Z'),
    })
    expect(processed?.job.state).toBe('succeeded')
    expect(processed?.job.toolVersions.uploadVerifier).toBe(`cesta-server-${appPackage.version}`)
    expect(settled).toEqual(processed?.job)
  })

  it('maps linear fades to the tri curve ffmpeg actually implements', () => {
    const base = {
      ...structuredClone(seedItems[0]!),
      listeningRecords: [],
      derivedKind: 'recording' as const,
    }
    const source = base.audioAssets[0]!
    const recipe = createEditRecipe(
      base,
      {
        sourceAssetId: source.id,
        name: 'Linear fades',
        operations: [
          { type: 'fade_in', durationMs: 100, curve: 'linear' },
          { type: 'fade_out', durationMs: 200, curve: 'linear' },
        ],
        output: {
          container: 'wav',
          sampleRatePolicy: 'preserve',
          channelPolicy: 'preserve',
        },
        createdByUserId: base.createdByUserId,
      },
      new Date('2026-08-10T14:00:00.000Z'),
    )
    const { filters } = compileFilters(recipe, source)
    expect(filters).toEqual([
      'afade=t=in:st=0:d=0.100000:curve=tri',
      `afade=t=out:st=${((source.durationMs! - 200) / 1000).toFixed(6)}:d=0.200000:curve=tri`,
    ])
  })

  it('renders, hashes, attributes, and persists a hosted derivative with FFmpeg', async () => {
    const fixture = fileURLToPath(
      new URL('../../../fixtures/public/demo/ANTIOQUIA_001_BWF.wav', import.meta.url),
    )
    const bytes = await readFile(fixture)
    const checksum = createHash('sha256').update(bytes).digest('hex')
    const objectKey = `objects/sha256/${checksum.slice(0, 2)}/${checksum}`
    const objectStore = new MemoryObjectStore()
    await objectStore.put(objectKey, Readable.from(bytes))
    const base = {
      ...structuredClone(seedItems[0]!),
      listeningRecords: [],
      derivedKind: 'recording' as const,
    }
    const sourceAsset = {
      ...base.audioAssets[0]!,
      storageUri: objectKey,
      fileSizeBytes: bytes.byteLength,
      sha256: checksum,
      sampleRateHz: 48_000,
      channels: 2,
      ingestStatus: 'ready' as const,
    }
    base.audioAssets = [sourceAsset]
    const recipe = createEditRecipe(
      base,
      {
        sourceAssetId: sourceAsset.id,
        name: 'Hosted excerpt',
        operations: [
          { type: 'trim', startMs: 500, endMs: 2_500 },
          { type: 'fade_in', durationMs: 100, curve: 'qsin' },
          { type: 'gain', db: -2 },
        ],
        output: {
          container: 'wav',
          sampleRatePolicy: 'preserve',
          channelPolicy: 'mono',
        },
        createdByUserId: base.createdByUserId,
      },
      new Date('2026-08-10T14:00:00.000Z'),
    )
    const item = addEditRecipe(base, recipe, new Date('2026-08-10T14:00:01.000Z'))
    const renderJob: ProcessingJob = {
      ...job,
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000902',
      type: 'render_edit_recipe',
      resourceIds: [item.id, sourceAsset.id, recipe.id],
      payload: { itemId: item.id, sourceAssetId: sourceAsset.id, recipeId: recipe.id },
    }
    let settled: ProcessingJob | undefined
    let saved = item
    const queue: WorkerQueue = {
      claimNextJob: async (_workerId, startedAt, types) => {
        expect(types).toEqual(['validate_audio', 'write_sidecar', 'render_edit_recipe'])
        return {
          projectId: item.projectId,
          job: { ...renderJob, state: 'running', startedAt, attemptCount: 1 },
        }
      },
      settleJob: async (next) => {
        settled = next
      },
    }
    const processed = await processNextHostedJob({
      queue,
      source: {
        getWorkerItem: async () => item,
        saveWorkerItem: async (next) => {
          saved = next
          return next
        },
      },
      editRenderer: new FfmpegEditRenderer(objectStore),
      workerId: 'ffmpeg-test-worker',
      clock: () => new Date('2026-08-10T14:01:00.000Z'),
    })

    expect(processed?.job.state).toBe('succeeded')
    expect(processed?.job.outputArtifactIds).toHaveLength(1)
    expect(settled).toEqual(processed?.job)
    expect(saved.audioAssets[0]?.sha256).toBe(checksum)
    expect(await objectStore.head(objectKey)).toMatchObject({ sha256: checksum })
    expect(saved.audioAssets.at(-1)).toMatchObject({
      role: 'edited_derivative',
      sourceAssetId: sourceAsset.id,
      editRecipeId: recipe.id,
      durationMs: 2_000,
      channels: 1,
      ingestStatus: 'ready',
    })
  })

  it('extracts metadata, generates a public web preview, and computes waveform peaks', async () => {
    const fixture = fileURLToPath(
      new URL('../../../fixtures/public/demo/ANTIOQUIA_001_BWF.wav', import.meta.url),
    )
    const bytes = await readFile(fixture)
    const checksum = createHash('sha256').update(bytes).digest('hex')
    const objectKey = `objects/sha256/${checksum.slice(0, 2)}/${checksum}`
    const objectStore = new MemoryObjectStore()
    await objectStore.put(objectKey, Readable.from(bytes))
    const base = {
      ...structuredClone(seedItems[0]!),
      listeningRecords: [],
      derivedKind: 'recording' as const,
    }
    const sourceAsset = {
      ...base.audioAssets[0]!,
      storageUri: objectKey,
      fileSizeBytes: bytes.byteLength,
      sha256: checksum,
      durationMs: undefined,
      sampleRateHz: undefined,
      channels: undefined,
      ingestStatus: 'ready' as const,
    }
    base.audioAssets = [sourceAsset]
    let current: Item = base
    const mediaPipeline = new FfmpegHostedMediaPipeline(objectStore)

    for (const type of [
      'extract_metadata',
      'generate_preview',
      'generate_waveform_peaks',
    ] as const) {
      const nextJob: ProcessingJob = {
        ...job,
        id: createStableId(),
        type,
        resourceIds: [current.id, sourceAsset.id],
        payload: { itemId: current.id, assetId: sourceAsset.id },
      }
      const processed = await processNextHostedJob({
        queue: {
          claimNextJob: async (_workerId, startedAt) => ({
            projectId: current.projectId,
            job: { ...nextJob, state: 'running', startedAt, attemptCount: 1 },
          }),
          settleJob: async () => undefined,
        },
        source: {
          getWorkerItem: async () => current,
          saveWorkerItem: async (next) => {
            current = next
            return next
          },
        },
        mediaPipeline,
        workerId: 'media-pipeline-test-worker',
      })
      expect(processed?.job.errorMessage).toBeUndefined()
      expect(processed?.job.state).toBe('succeeded')
    }

    expect(current.audioAssets[0]?.sampleRateHz).toBe(48_000)
    expect(current.audioAssets[0]?.channels).toBe(2)
    expect(current.audioAssets[0]?.durationMs).toBeGreaterThan(5_000)
    const preview = current.audioAssets.find((asset) => asset.role === 'web_preview')
    expect(preview).toBeDefined()
    expect(preview?.mimeType).toBe('audio/mpeg')
    expect(preview?.ingestStatus).toBe('ready')
    expect(await objectStore.head(preview!.storageUri)).toBeTruthy()
    const derivatives = current.customFields['cesta:derivatives'] as Record<string, string>
    expect(derivatives?.waveform_peaks).toMatch(/^objects\/sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u)
    expect(await objectStore.head(derivatives.waveform_peaks!)).toBeTruthy()
  })
})

describe('hosted worker resilience', () => {
  it('marks a verified original ready through the real store scope guard', async () => {
    const base = {
      ...structuredClone(seedItems[0]!),
      listeningRecords: [],
      derivedKind: 'recording' as const,
    }
    base.audioAssets = [{ ...base.audioAssets[0]!, ingestStatus: 'processing' as const }]
    const assetId = base.audioAssets[0]!.id
    const principal: Principal = {
      userId: base.ownerUserId,
      actorId: base.ownerUserId,
      workspaceId: seedWorkspace.id,
      email: 'coordinator@example.test',
      displayName: 'Coordinator',
      locale: 'en',
    }
    const membership: ProjectMembership = {
      projectId: base.projectId,
      userId: principal.userId,
      role: 'coordinator',
      createdAt: '2026-08-10T12:00:00.000Z',
    }
    const audit: AuditEvent = {
      id: createStableId(Date.parse('2026-08-10T12:00:00.000Z')),
      entityType: 'item',
      entityId: base.id,
      eventType: 'item.created',
      actorUserId: principal.userId,
      occurredAt: '2026-08-10T12:00:00.000Z',
    }
    // The real in-memory store enforces the same worker-save scope guard as
    // Postgres, so this round trip fails if the validate shape regresses.
    const store = new InMemoryHostedStore({ workspace: seedWorkspace, projects: seedProjects })
    store.seedMembership(principal, membership)
    await store.insertItem(principal.userId, base, createItemProjection(base), audit)
    const verificationJob: ProcessingJob = {
      ...job,
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000903',
      type: 'validate_audio',
      payload: {
        itemId: base.id,
        assetId,
        verifiedUpload: { sha256: 'a'.repeat(64), sizeBytes: 44, mimeType: 'audio/wav' },
      },
    }
    const queue: WorkerQueue = {
      claimNextJob: async (_workerId, startedAt) => ({
        projectId: base.projectId,
        job: { ...verificationJob, state: 'running', startedAt, attemptCount: 1 },
      }),
      settleJob: async () => undefined,
    }
    const processed = await processNextHostedJob({
      queue,
      source: {
        getWorkerItem: async () => structuredClone(base),
        saveWorkerItem: (item, expectedRevision, projection) =>
          store.saveWorkerItem(item, expectedRevision, projection),
      },
      workerId: 'test-worker',
      clock: () => new Date('2026-08-10T14:00:00.000Z'),
    })
    expect(processed?.job.state).toBe('succeeded')
    const stored = await store.getItem(principal.userId, base.id)
    expect(stored?.item?.audioAssets[0]?.ingestStatus).toBe('ready')
    expect(stored?.item?.revision).toBe(base.revision + 1)
  })

  it('keeps polling after a transient queue failure instead of exiting', async () => {
    let claims = 0
    const controller = new AbortController()
    const queue: WorkerQueue = {
      claimNextJob: async () => {
        claims += 1
        if (claims === 1) throw new Error('connection reset')
        controller.abort()
        return null
      },
      settleJob: async () => undefined,
    }
    await runHostedWorker(
      {
        queue,
        source: {
          getWorkerItem: async () => seedItems[0]!,
          saveWorkerItem: async (item) => item,
        },
        workerId: 'test-worker',
        clock: () => new Date('2026-08-10T14:00:00.000Z'),
      },
      controller.signal,
      1,
    )
    expect(claims).toBeGreaterThanOrEqual(2)
  })

  it('requeues leases abandoned by a dead worker', async () => {
    const stale: string[] = []
    const controller = new AbortController()
    const queue: WorkerQueue = {
      claimNextJob: async () => {
        controller.abort()
        return null
      },
      settleJob: async () => undefined,
      requeueStaleJobs: async (staleBefore) => {
        stale.push(staleBefore)
        return 1
      },
    }
    await runHostedWorker(
      {
        queue,
        source: {
          getWorkerItem: async () => seedItems[0]!,
          saveWorkerItem: async (item) => item,
        },
        workerId: 'test-worker',
        clock: () => new Date('2026-08-10T14:00:00.000Z'),
      },
      controller.signal,
      1,
      60_000,
    )
    expect(stale).toEqual(['2026-08-10T13:59:00.000Z'])
  })

  it('compiles bounded parametric EQ operations in compileFilters', () => {
    const source = seedItems[0]!.audioAssets[0]!
    const { filters } = compileFilters(
      {
        id: 'urn:uuid:019c0000-0000-7000-8000-000000000950',
        familyId: 'urn:uuid:019c0000-0000-7000-8000-000000000950',
        itemId: seedItems[0]!.id,
        sourceAssetId: source.id,
        version: 1,
        name: 'EQ test',
        operations: [
          {
            type: 'eq',
            highpass: { enabled: true, frequencyHz: 85 },
            bands: [
              { enabled: true, frequencyHz: 250, gainDb: -3, q: 1.2 },
              { enabled: true, frequencyHz: 1000, gainDb: 0, q: 1.0 },
            ],
            lowpass: { enabled: true, frequencyHz: 14_000 },
          },
        ],
        output: { container: 'wav', sampleRatePolicy: 'preserve', channelPolicy: 'preserve' },
        createdByUserId: seedItems[0]!.ownerUserId,
        createdAt: '2026-08-10T14:00:00.000Z',
      },
      source,
    )
    expect(filters).toEqual([
      'highpass=f=85.00',
      'equalizer=f=250.00:t=q:w=1.2000:g=-3.0000',
      'lowpass=f=14000.00',
    ])
  })
})

async function sineFixture(sampleRate: number, seconds: number, channels = 1): Promise<Buffer> {
  const { execFile } = await import('node:child_process')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'cesta-sine-'))
  const path = join(directory, 'sine.wav')
  try {
    await new Promise<void>((resolve, reject) =>
      execFile(
        'ffmpeg',
        [
          '-hide_banner',
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          `sine=frequency=440:sample_rate=${sampleRate}:duration=${seconds}`,
          '-ac',
          String(channels),
          '-c:a',
          'pcm_s16le',
          path,
        ],
        (error) => (error ? reject(error) : resolve()),
      ),
    )
    return await readFile(path)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function itemWithSource(bytes: Buffer, objectStore: MemoryObjectStore, sampleRateHz: number) {
  const checksum = createHash('sha256').update(bytes).digest('hex')
  const objectKey = `objects/sha256/${checksum.slice(0, 2)}/${checksum}`
  await objectStore.put(objectKey, Readable.from(bytes))
  const base = {
    ...structuredClone(seedItems[0]!),
    listeningRecords: [],
    derivedKind: 'recording' as const,
  }
  const sourceAsset = {
    ...base.audioAssets[0]!,
    originalFilename: 'sine.wav',
    storageUri: objectKey,
    fileSizeBytes: bytes.byteLength,
    sha256: checksum,
    durationMs: 2_000,
    sampleRateHz,
    channels: 1,
    ingestStatus: 'ready' as const,
  }
  base.audioAssets = [sourceAsset]
  return { base, sourceAsset }
}

describe('audio pipeline regressions (Phase 3)', () => {
  it('keeps the source sample rate through two-pass loudness normalisation', async () => {
    const objectStore = new MemoryObjectStore()
    const { base, sourceAsset } = await itemWithSource(
      await sineFixture(44_100, 2),
      objectStore,
      44_100,
    )
    const recipe = createEditRecipe(
      base,
      {
        sourceAssetId: sourceAsset.id,
        name: 'Loudness',
        operations: [
          { type: 'loudness_normalize', integratedLufs: -23, truePeakDbtp: -1, mode: 'two_pass' },
        ],
        output: { container: 'wav', sampleRatePolicy: 'preserve', channelPolicy: 'preserve' },
        createdByUserId: base.createdByUserId,
      },
      new Date('2026-12-07T10:00:00.000Z'),
    )
    const item = addEditRecipe(base, recipe, new Date('2026-12-07T10:00:01.000Z'))
    const rendered = await new FfmpegEditRenderer(objectStore).render(item, recipe)
    expect(rendered.asset.sampleRateHz).toBe(44_100)
    expect(rendered.asset.durationMs).toBeGreaterThanOrEqual(1_990)
  })

  it('writes an explicit rate for preserve and leaves a chosen rate alone', () => {
    const base = {
      ...structuredClone(seedItems[0]!),
      listeningRecords: [],
      derivedKind: 'recording' as const,
    }
    const recipe = createEditRecipe(
      base,
      {
        sourceAssetId: base.audioAssets[0]!.id,
        name: 'Rate',
        operations: [{ type: 'gain', db: -1 }],
        output: { container: 'wav', sampleRatePolicy: 'preserve', channelPolicy: 'preserve' },
        createdByUserId: base.createdByUserId,
      },
      new Date('2026-12-07T10:00:00.000Z'),
    )
    expect(renderArguments(recipe, 'in.wav', 'out.wav', [], 96_000)).toEqual(
      expect.arrayContaining(['-ar', '96000']),
    )
    const chosen = { ...recipe, output: { ...recipe.output, sampleRatePolicy: '48000' as const } }
    const args = renderArguments(chosen, 'in.wav', 'out.wav', [], 96_000)
    expect(args[args.indexOf('-ar') + 1]).toBe('48000')
    expect(args.filter((arg) => arg === '-ar')).toHaveLength(1)
  })

  it('computes peaks over the whole stream in bounded memory', () => {
    const accumulator = new PeakAccumulator(240)
    const samples = 3_000_001
    const pcm = Buffer.alloc(samples * 2)
    for (let index = 0; index < samples; index += 1) pcm.writeInt16LE(1_000, index * 2)
    pcm.writeInt16LE(32_000, (samples - 1) * 2)
    // Odd chunk sizes split samples across chunks.
    for (let offset = 0; offset < pcm.length; offset += 4_097) {
      accumulator.push(pcm.subarray(offset, Math.min(pcm.length, offset + 4_097)))
    }
    const peaks = accumulator.finish()
    expect(accumulator.samples).toBe(samples)
    expect(peaks).toHaveLength(240)
    expect(peaks.at(-1)).toBe(1)
    expect(peaks[0]).toBeCloseTo(1_000 / 32_000, 3)
    const resolution = accumulator.finishResolution(256)
    expect(resolution.points).toBe(256)
    expect(resolution.minimum).toHaveLength(256)
    expect(resolution.maximum).toHaveLength(256)
    expect(resolution.maximum.at(-1)).toBeCloseTo(32_000 / 32_768, 3)
  })

  it('rejects mono right-channel downmix and non-finite parameters, and parses noisy loudnorm stderr', () => {
    const baseItem = structuredClone(seedItems[0]!)
    const monoAsset = { ...baseItem.audioAssets[0]!, channels: 1, durationMs: 2_000 }
    const recipeBase = {
      id: createStableId(),
      familyId: createStableId(),
      itemId: baseItem.id,
      sourceAssetId: monoAsset.id,
      version: 1,
      name: 'Invalid check',
      operations: [],
      output: {
        container: 'wav' as const,
        sampleRatePolicy: 'preserve' as const,
        channelPolicy: 'preserve' as const,
      },
      createdByUserId: baseItem.ownerUserId,
      createdAt: '2026-08-15T00:00:00.000Z',
    }
    expect(() =>
      compileFilters(
        { ...recipeBase, operations: [{ type: 'mono_downmix', strategy: 'right' }] },
        monoAsset,
      ),
    ).toThrow(/at least 2 channels/)
    expect(() =>
      compileFilters(
        { ...recipeBase, operations: [{ type: 'gain', db: Number.POSITIVE_INFINITY }] },
        monoAsset,
      ),
    ).toThrow(/Invalid gain value/)

    const noisyStderr = [
      '[Parsed_loudnorm_0 @ 0x1] {',
      '  "input_i" : "-23.10",',
      '  "input_tp" : "-1.50",',
      '  "input_lra" : "6.20",',
      '  "input_thresh" : "-33.40",',
      '  "target_offset" : "0.10"',
      '}',
      'trailing metadata note {not_loudnorm: true}',
    ].join('\n')
    expect(parseLoudnormJson(noisyStderr)).toMatchObject({
      input_i: '-23.10',
      target_offset: '0.10',
    })
  })

  it('applies a result again when the Item was saved meanwhile', async () => {
    const base = {
      ...structuredClone(seedItems[0]!),
      listeningRecords: [],
      derivedKind: 'recording' as const,
    }
    base.audioAssets = [{ ...base.audioAssets[0]!, ingestStatus: 'processing' as const }]
    const newer: Item = {
      ...structuredClone(base),
      title: 'Renamed meanwhile',
      revision: base.revision + 1,
    }
    const saves: Array<{ item: Item; expected: number }> = []
    const processed = await processNextHostedJob({
      queue: {
        claimNextJob: async (_workerId, startedAt) => ({
          projectId: base.projectId,
          job: {
            ...job,
            type: 'validate_audio',
            state: 'running',
            startedAt,
            attemptCount: 1,
            payload: {
              itemId: base.id,
              assetId: base.audioAssets[0]!.id,
              verifiedUpload: { sha256: 'a'.repeat(64), sizeBytes: 44, mimeType: 'audio/wav' },
            },
          },
        }),
        settleJob: async () => undefined,
      },
      source: {
        getWorkerItem: async () => (saves.length === 0 ? base : newer),
        saveWorkerItem: async (item, expected) => {
          saves.push({ item, expected })
          if (expected !== newer.revision) throw new RevisionConflictError(expected, newer.revision)
          return item
        },
      },
      workerId: 'test-worker',
    })
    expect(processed?.job.state).toBe('succeeded')
    expect(saves).toHaveLength(2)
    expect(saves[1]!.expected).toBe(newer.revision)
    expect(saves[1]!.item.title).toBe('Renamed meanwhile')
    expect(saves[1]!.item.audioAssets[0]?.ingestStatus).toBe('ready')
  })

  it('gives up after repeated revision conflicts and fails the job', async () => {
    const base = {
      ...structuredClone(seedItems[0]!),
      listeningRecords: [],
      derivedKind: 'recording' as const,
    }
    base.audioAssets = [{ ...base.audioAssets[0]!, ingestStatus: 'processing' as const }]
    let revision = base.revision
    let saves = 0
    const processed = await processNextHostedJob({
      queue: {
        claimNextJob: async (_workerId, startedAt) => ({
          projectId: base.projectId,
          job: {
            ...job,
            type: 'validate_audio',
            state: 'running',
            startedAt,
            attemptCount: 1,
            payload: {
              itemId: base.id,
              assetId: base.audioAssets[0]!.id,
              verifiedUpload: { sha256: 'a'.repeat(64), sizeBytes: 44, mimeType: 'audio/wav' },
            },
          },
        }),
        settleJob: async () => undefined,
      },
      source: {
        getWorkerItem: async () => ({ ...base, revision }),
        saveWorkerItem: async (_item, expected) => {
          saves += 1
          revision += 1
          throw new RevisionConflictError(expected, revision)
        },
      },
      workerId: 'test-worker',
    })
    expect(saves).toBe(WORKER_SAVE_ATTEMPTS)
    expect(processed?.job.state).toBe('failed')
  })

  it('releases a running job back to the queue on shutdown instead of failing it', async () => {
    const controller = new AbortController()
    const released: Array<[string, number]> = []
    let settled = false
    const base = { ...structuredClone(seedItems[0]!), listeningRecords: [] }
    const processed = await processNextHostedJob(
      {
        queue: {
          claimNextJob: async (_workerId, startedAt) => ({
            projectId: base.projectId,
            job: {
              ...job,
              type: 'render_edit_recipe',
              state: 'running',
              startedAt,
              attemptCount: 2,
              payload: {
                itemId: base.id,
                recipeId: 'urn:uuid:019c0000-0000-7000-8000-000000000990',
              },
            },
          }),
          settleJob: async () => {
            settled = true
          },
          releaseJob: async (jobId, attemptCount) => {
            released.push([jobId, attemptCount])
            return true
          },
        },
        source: {
          getWorkerItem: async () => ({
            ...base,
            editRecipes: [
              {
                id: 'urn:uuid:019c0000-0000-7000-8000-000000000990',
              } as unknown as NonNullable<Item['editRecipes']>[number],
            ],
          }),
          saveWorkerItem: async (item) => item,
        },
        editRenderer: {
          render: (_item, _recipe, signal) =>
            new Promise((_resolve, reject) => {
              signal?.addEventListener('abort', () => reject(new Error('ffmpeg killed')))
              setTimeout(() => controller.abort(), 5)
            }),
        },
        workerId: 'test-worker',
      },
      controller.signal,
    )
    expect(processed).toBeNull()
    expect(settled).toBe(false)
    expect(released).toEqual([[job.id, 2]])
  })
})

describe('worker temporary space', () => {
  it('sweeps job directories older than the limit and leaves recent and foreign ones', async () => {
    const { mkdtemp, mkdir, readdir, rm, utimes } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const root = await mkdtemp(join(tmpdir(), 'cesta-sweep-test-'))
    try {
      const old = new Date(Date.now() - 7 * 60 * 60 * 1000)
      for (const name of ['cesta-edit-old', 'cesta-media-old', 'cesta-edit-new', 'other-old']) {
        await mkdir(join(root, name))
        if (name.endsWith('old')) await utimes(join(root, name), old, old)
      }
      expect(await sweepStaleJobDirectories(root)).toBe(2)
      expect((await readdir(root)).sort()).toEqual(['cesta-edit-new', 'other-old'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('channel policy before normalisation', () => {
  it('measures a mono loudness render on the mono signal', async () => {
    const objectStore = new MemoryObjectStore()
    const { base, sourceAsset } = await itemWithSource(
      await sineFixture(48_000, 3, 2),
      objectStore,
      48_000,
    )
    base.audioAssets = [{ ...sourceAsset, channels: 2 }]
    const recipe = createEditRecipe(
      base,
      {
        sourceAssetId: sourceAsset.id,
        name: 'Mono loudness',
        operations: [
          { type: 'loudness_normalize', integratedLufs: -20, truePeakDbtp: -1, mode: 'two_pass' },
        ],
        output: { container: 'wav', sampleRatePolicy: 'preserve', channelPolicy: 'mono' },
        createdByUserId: base.createdByUserId,
      },
      new Date('2026-12-07T10:00:00.000Z'),
    )
    expect(compileFilters(recipe, base.audioAssets[0]!).filters.at(-1)).toBe(
      'aformat=channel_layouts=mono',
    )
    const item = addEditRecipe(base, recipe, new Date('2026-12-07T10:00:01.000Z'))
    const rendered = await new FfmpegEditRenderer(objectStore).render(item, recipe)
    expect(rendered.asset.channels).toBe(1)
    const stored = await objectStore.read(rendered.asset.storageUri)
    const chunks: Buffer[] = []
    for await (const chunk of stored) chunks.push(chunk as Buffer)
    const { spawnSync } = await import('node:child_process')
    const report = spawnSync(
      'ffmpeg',
      ['-hide_banner', '-nostats', '-i', 'pipe:0', '-af', 'ebur128', '-f', 'null', '-'],
      { input: Buffer.concat(chunks) },
    )
    const summary = report.stderr.toString('utf8')
    const integrated = Number(
      summary
        .slice(summary.lastIndexOf('Integrated loudness:'))
        .match(/I:\s*(-?\d+(?:\.\d+)?) LUFS/u)?.[1],
    )
    expect(integrated).toBeCloseTo(-20, 0)
  })
})
