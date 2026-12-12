import { describe, expect, it } from 'vitest'
import type { ProcessingJob } from '@cesta/audio-contracts'
import { createStableId, type AuditEvent, type Item } from '@cesta/domain'
import { seedItems, seedProjects, seedWorkspace } from '@cesta/testing'
import { createItemProjection } from '../src/projection.js'
import { assertWorkerSaveScope, InMemoryHostedStore, MAX_JOB_ATTEMPTS } from '../src/store.js'
import type { HostedJob, Principal, ProjectMembership } from '../src/types.js'

const principal: Principal = {
  userId: seedItems[0]!.ownerUserId,
  actorId: seedItems[0]!.ownerUserId,
  workspaceId: seedWorkspace.id,
  email: 'coordinator@example.test',
  displayName: 'Coordinator',
  locale: 'en',
}

const membership: ProjectMembership = {
  projectId: seedItems[0]!.projectId,
  userId: principal.userId,
  role: 'coordinator',
  createdAt: '2026-08-10T12:00:00.000Z',
}

function audit(entityId: Item['id']): AuditEvent {
  return {
    id: createStableId(Date.parse('2026-08-10T12:00:00.000Z')),
    entityType: 'item',
    entityId,
    eventType: 'item.created',
    actorUserId: principal.userId,
    occurredAt: '2026-08-10T12:00:00.000Z',
  }
}

async function storeWithProcessingItem(): Promise<{ store: InMemoryHostedStore; item: Item }> {
  const store = new InMemoryHostedStore({ workspace: seedWorkspace, projects: seedProjects })
  store.seedMembership(principal, membership)
  const item = structuredClone(seedItems[0]!)
  item.audioAssets = [{ ...item.audioAssets[0]!, ingestStatus: 'processing' as const }]
  await store.insertItem(principal.userId, item, createItemProjection(item), audit(item.id))
  return { store, item }
}

function readiedItem(item: Item): Item {
  return {
    ...item,
    audioAssets: item.audioAssets.map((asset) => ({ ...asset, ingestStatus: 'ready' as const })),
    revision: item.revision + 1,
    updatedAt: '2026-08-10T14:00:00.000Z',
  }
}

describe('in-memory worker save scope', () => {
  it('restricts technical fields and waveform references to the matching media lease', async () => {
    const { item } = await storeWithProcessingItem()
    const target = item.audioAssets[0]!
    const next = structuredClone(item)
    next.revision++
    next.audioAssets[0]!.durationMs = 42
    const lease = { type: 'extract_metadata' as const, payload: { assetId: target.id } }
    expect(assertWorkerSaveScope(item, next, lease).kind).toBe('metadata')
    expect(() =>
      assertWorkerSaveScope(item, next, { ...lease, payload: { assetId: createStableId() } }),
    ).toThrow()
    next.audioAssets[0]!.sha256 = 'b'.repeat(64)
    expect(() => assertWorkerSaveScope(item, next, lease)).toThrow()
    next.audioAssets = item.audioAssets
    next.customFields['cesta:derivatives'] = {
      waveform_peaks: 'objects/sha256/aa/' + 'a'.repeat(64),
    }
    const peaks = { ...lease, type: 'generate_waveform_peaks' as const }
    expect(assertWorkerSaveScope(item, next, peaks).kind).toBe('peaks')
    expect(() => assertWorkerSaveScope(item, { ...next, title: 'Out of scope' }, peaks)).toThrow()
    expect(() => assertWorkerSaveScope(item, next, lease)).toThrow()
  })

  it('permits flipping exactly one verified upload from processing to ready', async () => {
    const { store, item } = await storeWithProcessingItem()
    const next = readiedItem(item)
    const saved = await store.saveWorkerItem(next, item.revision, createItemProjection(next))
    expect(saved.audioAssets[0]?.ingestStatus).toBe('ready')
  })

  it('rejects a worker save that rewrites anything beyond the status flip', async () => {
    const { store, item } = await storeWithProcessingItem()

    const retitled = { ...readiedItem(item), title: 'Rewritten by a worker' }
    await expect(
      store.saveWorkerItem(retitled, item.revision, createItemProjection(retitled)),
    ).rejects.toMatchObject({ code: 'worker_item_scope' })

    const next = readiedItem(item)
    next.audioAssets = [{ ...next.audioAssets[0]!, originalFilename: 'renamed.wav' }]
    await expect(
      store.saveWorkerItem(next, item.revision, createItemProjection(next)),
    ).rejects.toMatchObject({ code: 'worker_asset_scope' })

    const removed = { ...readiedItem(item), audioAssets: [] }
    await expect(
      store.saveWorkerItem(removed, item.revision, createItemProjection(removed)),
    ).rejects.toMatchObject({ code: 'worker_asset_scope' })
  })

  it('rejects flipping an asset that never was processing', async () => {
    const store = new InMemoryHostedStore({ workspace: seedWorkspace, projects: seedProjects })
    store.seedMembership(principal, membership)
    const item = structuredClone(seedItems[0]!)
    await store.insertItem(principal.userId, item, createItemProjection(item), audit(item.id))
    const unchanged = { ...item, revision: item.revision + 1, updatedAt: item.updatedAt }
    await expect(
      store.saveWorkerItem(unchanged, item.revision, createItemProjection(unchanged)),
    ).rejects.toMatchObject({ code: 'worker_asset_scope' })
  })
})

describe('in-memory stale job requeue', () => {
  const queuedJob: ProcessingJob = {
    id: 'urn:uuid:019c0000-0000-7000-8000-000000000910',
    type: 'validate_audio',
    resourceIds: [seedItems[0]!.id],
    state: 'queued',
    payload: {},
    attemptCount: 0,
    toolVersions: {},
    outputArtifactIds: [],
    createdAt: '2026-08-09T00:00:00.000Z',
  }

  it('requeues expired leases until the attempt cap, then settles the job failed', async () => {
    const store = new InMemoryHostedStore({ workspace: seedWorkspace, projects: seedProjects })
    store.seedMembership(principal, membership)
    const hostedJob: HostedJob = { projectId: membership.projectId, job: queuedJob }
    await store.queueJob(principal.userId, hostedJob, audit(seedItems[0]!.id))

    for (let attempt = 1; attempt < MAX_JOB_ATTEMPTS; attempt += 1) {
      const claimed = await store.claimNextJob('poisoned-worker', '2026-08-10T00:00:00.000Z')
      expect(claimed?.job.attemptCount).toBe(attempt)
      expect(await store.requeueStaleJobs('2026-08-10T01:00:00.000Z')).toBe(1)
    }

    const final = await store.claimNextJob('poisoned-worker', '2026-08-10T00:00:00.000Z')
    expect(final?.job.attemptCount).toBe(MAX_JOB_ATTEMPTS)
    expect(await store.requeueStaleJobs('2026-08-10T01:00:00.000Z')).toBe(0)

    const settled = await store.getJob(principal.userId, queuedJob.id)
    expect(settled?.job.state).toBe('failed')
    expect(settled?.job.errorCode).toBe('job_attempts_exhausted')
    expect(settled?.job.errorMessage).toContain(`${MAX_JOB_ATTEMPTS}`)
    expect(await store.claimNextJob('poisoned-worker', '2026-08-10T02:00:00.000Z')).toBeNull()
  })

  it('fences a stale attempt from settling or saving after a new claim', async () => {
    const { store, item } = await storeWithProcessingItem()
    await store.queueJob(
      principal.userId,
      { projectId: membership.projectId, job: queuedJob },
      audit(item.id),
    )
    const first = (await store.claimNextJob('worker-a', '2026-08-10T00:00:00.000Z'))!.job
    expect(await store.requeueStaleJobs('2026-08-10T01:00:00.000Z')).toBe(1)
    const second = (await store.claimNextJob('worker-b', '2026-08-10T02:00:00.000Z'))!.job
    expect(await store.heartbeatJob(first.id, first.attemptCount, '2026-08-10T02:01:00.000Z')).toBe(
      false,
    )
    expect(
      await store.heartbeatJob(second.id, second.attemptCount, '2026-08-10T02:01:00.000Z'),
    ).toBe(true)
    const next = readiedItem(item)
    await expect(
      store.saveWorkerItem(next, item.revision, createItemProjection(next), first),
    ).rejects.toMatchObject({ code: 'job_lease_lost' })
    await store.settleJob({ ...first, state: 'failed', completedAt: '2026-08-10T02:02:00.000Z' })
    expect((await store.getJob(principal.userId, first.id))?.job.state).toBe('running')
    await store.saveWorkerItem(next, item.revision, createItemProjection(next), second)
    await store.settleJob({
      ...second,
      state: 'succeeded',
      completedAt: '2026-08-10T02:03:00.000Z',
    })
    expect((await store.getJob(principal.userId, first.id))?.job.state).toBe('succeeded')
  })

  it('releases a running attempt to the queue and fences it from saving afterwards', async () => {
    const { store, item } = await storeWithProcessingItem()
    await store.queueJob(
      principal.userId,
      { projectId: membership.projectId, job: queuedJob },
      audit(item.id),
    )
    const first = (await store.claimNextJob('worker-a', '2026-08-10T00:00:00.000Z'))!.job
    expect(await store.releaseJob(first.id, first.attemptCount + 1)).toBe(false)
    expect(await store.releaseJob(first.id, first.attemptCount)).toBe(true)
    const released = await store.getJob(principal.userId, first.id)
    expect(released?.job).toMatchObject({ state: 'queued', attemptCount: 1 })
    expect(released?.job.startedAt).toBeUndefined()
    expect(await store.releaseJob(first.id, first.attemptCount)).toBe(false)
    const second = (await store.claimNextJob('worker-b', '2026-08-10T00:05:00.000Z'))!.job
    expect(second.attemptCount).toBe(2)
    const next = readiedItem(item)
    await expect(
      store.saveWorkerItem(next, item.revision, createItemProjection(next), first),
    ).rejects.toMatchObject({ code: 'job_lease_lost' })
  })
})
