import appPackage from '../package.json' with { type: 'json' }
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { Pool } from 'pg'
import type { JobType, ProcessingJob } from '@cesta/audio-contracts'
import type { Item, StableId } from '@cesta/domain'
import { serializeItemSidecar } from '@cesta/export'
import {
  requireRestoredPair,
  createItemProjection,
  LocalFilesystemObjectStore,
  PostgresHostedStore,
  type HostedJob,
} from '@cesta/server'
import { FfmpegEditRenderer, type HostedEditRenderer } from './edit-renderer.js'
import { FfmpegHostedMediaPipeline, type HostedMediaPipeline } from './media-pipeline.js'
import { isRevisionConflict, sweepStaleJobDirectories } from './worker-io.js'

export * from './edit-renderer.js'
export * from './media-pipeline.js'
export {
  downloadVerifiedSource,
  isRevisionConflict,
  sweepStaleJobDirectories,
  toolVersion,
} from './worker-io.js'

/** Saves retried after a revision conflict before the job fails. */
export const WORKER_SAVE_ATTEMPTS = 3

export interface WorkerQueue {
  claimNextJob(
    workerId: string,
    startedAt: string,
    jobTypes?: ProcessingJob['type'][],
  ): Promise<HostedJob | null>
  settleJob(job: ProcessingJob): Promise<void>
  heartbeatJob?(jobId: StableId, attemptCount: number, at: string): Promise<boolean>
  requeueStaleJobs?(staleBefore: string): Promise<number>
  /** Puts a running attempt back in the queue (worker shutdown). False if it was not running. */
  releaseJob?(jobId: StableId, attemptCount: number): Promise<boolean>
}

export interface HostedWorkerSource {
  getWorkerItem(itemId: StableId): Promise<Item | null>
  saveWorkerItem(
    item: Item,
    expectedRevision: number,
    projection: ReturnType<typeof createItemProjection>,
    job?: Pick<ProcessingJob, 'id' | 'attemptCount'>,
  ): Promise<Item>
}

export interface HostedWorkerDependencies {
  queue: WorkerQueue
  source: HostedWorkerSource
  workerId: string
  reportProgress?: () => Promise<void>
  editRenderer?: HostedEditRenderer
  mediaPipeline?: HostedMediaPipeline
  clock?: () => Date
}

const baselineJobTypes: JobType[] = ['validate_audio', 'write_sidecar']
const mediaPipelineJobTypes: JobType[] = [
  'extract_metadata',
  'generate_preview',
  'generate_waveform_peaks',
]

function payloadRecord(job: ProcessingJob): Record<string, unknown> {
  if (typeof job.payload !== 'object' || job.payload === null) {
    throw new Error('The job payload must be an object.')
  }
  return job.payload
}

function payloadItemId(job: ProcessingJob): StableId {
  const value = payloadRecord(job).itemId
  if (typeof value !== 'string' || !value.startsWith('urn:uuid:')) {
    throw new Error('The job payload does not contain an Item ID.')
  }
  return value as StableId
}

/**
 * Saves a worker result. When someone else saved the Item meanwhile, the result is applied again
 * to the newer revision (`reapply`) instead of failing the job; `reapply` returning null means the
 * newer revision already holds it.
 */
async function saveWorkerResult(
  source: HostedWorkerSource,
  job: ProcessingJob,
  base: Item,
  next: Item,
  reapply?: (current: Item) => Item | null,
): Promise<void> {
  let expected = base.revision
  let candidate: Item | null = next
  for (let attempt = 1; ; attempt += 1) {
    try {
      await source.saveWorkerItem(candidate, expected, createItemProjection(candidate), job)
      return
    } catch (error) {
      if (!isRevisionConflict(error) || !reapply || attempt >= WORKER_SAVE_ATTEMPTS) throw error
      const current = await source.getWorkerItem(base.id)
      if (!current) {
        throw new Error('The Item aggregate is unavailable to the worker.', { cause: error })
      }
      candidate = reapply(current)
      if (!candidate) return
      expected = current.revision
    }
  }
}

function markVerifiedReady(item: Item, assetId: unknown): Item | null {
  if (typeof assetId !== 'string') return null
  const audioAssets = item.audioAssets.map((asset) =>
    asset.id === assetId && asset.ingestStatus === 'processing'
      ? { ...asset, ingestStatus: 'ready' as const }
      : asset,
  )
  if (!audioAssets.some((asset, index) => asset !== item.audioAssets[index])) return null
  return { ...item, audioAssets, revision: item.revision + 1, updatedAt: new Date().toISOString() }
}

async function executeSupportedJob(
  source: HostedWorkerSource,
  hostedJob: HostedJob,
  editRenderer?: HostedEditRenderer,
  mediaPipeline?: HostedMediaPipeline,
  signal?: AbortSignal,
): Promise<{ toolVersions: Record<string, string>; outputArtifactIds?: StableId[] }> {
  const job = hostedJob.job
  if (job.type === 'validate_audio') {
    const verification = payloadRecord(job).verifiedUpload
    if (typeof verification !== 'object' || verification === null) {
      throw new Error('Verified upload evidence is missing.')
    }
    const evidence = verification as Record<string, unknown>
    if (
      typeof evidence.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(evidence.sha256) ||
      typeof evidence.sizeBytes !== 'number' ||
      evidence.sizeBytes <= 0 ||
      typeof evidence.mimeType !== 'string' ||
      !evidence.mimeType.startsWith('audio/')
    ) {
      throw new Error('Verified upload evidence is incomplete.')
    }
    // Validation is the last gate in the current hosted pipeline, so flip the
    // preserved original out of 'processing'; otherwise it stays there forever.
    const assetId = payloadRecord(job).assetId
    const item = await source.getWorkerItem(payloadItemId(job))
    const next = item ? markVerifiedReady(item, assetId) : null
    if (item && next) {
      await saveWorkerResult(source, job, item, next, (current) =>
        markVerifiedReady(current, assetId),
      )
    }
    return { toolVersions: { uploadVerifier: `cesta-server-${appPackage.version}` } }
  }

  const item = await source.getWorkerItem(payloadItemId(job))
  if (!item) throw new Error('The Item aggregate is unavailable to the worker.')
  if (
    (job.type === 'render_edit_recipe' || job.type === 'generate_preview') &&
    job.outputArtifactIds.length &&
    job.outputArtifactIds.every((id) => item.audioAssets.some((asset) => asset.id === id))
  ) {
    return { toolVersions: job.toolVersions, outputArtifactIds: job.outputArtifactIds }
  }
  if (job.type === 'render_edit_recipe') {
    if (!editRenderer) throw new Error('The hosted Edit Recipe renderer is not configured.')
    const recipeId = payloadRecord(job).recipeId
    if (typeof recipeId !== 'string' || !recipeId.startsWith('urn:uuid:')) {
      throw new Error('The render job payload does not contain an Edit Recipe ID.')
    }
    const recipe = item.editRecipes?.find((candidate) => candidate.id === recipeId)
    if (!recipe) throw new Error('The queued Edit Recipe is unavailable.')
    const rendered = await editRenderer.render(item, recipe, signal)
    if (signal?.aborted) throw new Error('The worker lost ownership of this job attempt.')
    await saveWorkerResult(source, job, item, rendered.item, rendered.reapply)
    return { toolVersions: rendered.toolVersions, outputArtifactIds: [rendered.asset.id] }
  }
  if (
    job.type === 'extract_metadata' ||
    job.type === 'generate_preview' ||
    job.type === 'generate_waveform_peaks'
  ) {
    if (!mediaPipeline) throw new Error('The hosted media pipeline is not configured.')
    const assetId = payloadRecord(job).assetId
    if (typeof assetId !== 'string' || !assetId.startsWith('urn:uuid:')) {
      throw new Error(`The ${job.type} job payload does not contain an Audio Asset ID.`)
    }
    const result =
      job.type === 'extract_metadata'
        ? await mediaPipeline.extractMetadata(item, assetId as StableId, signal)
        : job.type === 'generate_preview'
          ? await mediaPipeline.generatePreview(item, assetId as StableId, signal)
          : await mediaPipeline.generateWaveformPeaks(item, assetId as StableId, signal)
    if (signal?.aborted) throw new Error('The worker lost ownership of this job attempt.')
    if (result.item !== item) {
      await saveWorkerResult(source, job, item, result.item, result.reapply)
    }
    return { toolVersions: result.toolVersions, outputArtifactIds: result.outputArtifactIds }
  }
  serializeItemSidecar(item)
  return { toolVersions: { sidecarSerializer: 'cesta-schema-0.1.0' } }
}

export async function processNextHostedJob(
  dependencies: HostedWorkerDependencies,
  signal?: AbortSignal,
): Promise<HostedJob | null> {
  const clock = dependencies.clock ?? (() => new Date())
  const claimedTypes: JobType[] = [
    ...baselineJobTypes,
    ...(dependencies.editRenderer ? (['render_edit_recipe'] as JobType[]) : []),
    ...(dependencies.mediaPipeline ? mediaPipelineJobTypes : []),
  ]
  const claimed = await dependencies.queue.claimNextJob(
    dependencies.workerId,
    clock().toISOString(),
    claimedTypes,
  )
  if (!claimed) return null

  const jobController = new AbortController()
  const onAbort = () => jobController.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) onAbort()
  let leaseLost = false
  let consecutiveHeartbeatErrors = 0
  const maxTransientHeartbeatErrors = 3
  const heartbeat = dependencies.queue.heartbeatJob
    ? setInterval(() => {
        void dependencies.queue.heartbeatJob!(
          claimed.job.id,
          claimed.job.attemptCount,
          clock().toISOString(),
        )
          .then(async (owned) => {
            if (owned) {
              consecutiveHeartbeatErrors = 0
              await dependencies.reportProgress?.()
            } else {
              leaseLost = true
              jobController.abort()
            }
          })
          .catch((error: unknown) => {
            consecutiveHeartbeatErrors += 1
            console.error(
              `[cesta-worker] heartbeat failed (${consecutiveHeartbeatErrors}/${maxTransientHeartbeatErrors}):`,
              error,
            )
            if (consecutiveHeartbeatErrors >= maxTransientHeartbeatErrors) {
              leaseLost = true
              jobController.abort()
            }
          })
      }, 30_000)
    : undefined

  let settled: ProcessingJob
  let interrupted = false
  try {
    const result = await executeSupportedJob(
      dependencies.source,
      claimed,
      dependencies.editRenderer,
      dependencies.mediaPipeline,
      jobController.signal,
    )
    settled = {
      ...claimed.job,
      state: 'succeeded',
      progress: { completed: 1, total: 1, unit: 'steps', message: 'Completed' },
      toolVersions: { ...claimed.job.toolVersions, ...result.toolVersions },
      outputArtifactIds: result.outputArtifactIds ?? claimed.job.outputArtifactIds,
      completedAt: clock().toISOString(),
    }
  } catch (error) {
    // Shutdown (SIGTERM) aborts the attempt; the job goes back to the queue rather than failing.
    interrupted = Boolean(signal?.aborted) && !leaseLost
    settled = {
      ...claimed.job,
      state: 'failed',
      errorCode: 'job_execution_failed',
      errorMessage: error instanceof Error ? error.message : 'The worker job failed.',
      completedAt: clock().toISOString(),
    }
  }
  if (heartbeat) clearInterval(heartbeat)
  signal?.removeEventListener('abort', onAbort)
  if (leaseLost) return null
  if (interrupted && dependencies.queue.releaseJob) {
    await dependencies.queue.releaseJob(claimed.job.id, claimed.job.attemptCount)
    return null
  }
  await dependencies.queue.settleJob(settled)
  return { projectId: claimed.projectId, job: settled }
}

export async function runHostedWorker(
  dependencies: HostedWorkerDependencies,
  signal: AbortSignal,
  pollIntervalMs = 1_000,
  staleLeaseMs = 15 * 60_000,
): Promise<void> {
  const clock = dependencies.clock ?? (() => new Date())
  let lastSweepAt = 0
  while (!signal.aborted) {
    let claimedSomething = false
    try {
      // Requeue jobs whose worker died mid-run; without this a crashed claim
      // leaves the job 'running' forever and retry refuses to touch it.
      const nowMs = clock().getTime()
      if (dependencies.queue.requeueStaleJobs && nowMs - lastSweepAt >= pollIntervalMs * 30) {
        lastSweepAt = nowMs
        await dependencies.queue.requeueStaleJobs(new Date(nowMs - staleLeaseMs).toISOString())
      }
      claimedSomething = (await processNextHostedJob(dependencies, signal)) !== null
      if (!signal.aborted) await dependencies.reportProgress?.()
    } catch (error) {
      // Transient claim/settle failures (dropped connections and the like)
      // must not kill the worker process; back off and poll again.
      console.error('[cesta-worker] poll iteration failed:', error)
    }
    if (claimedSomething) continue
    try {
      await delay(pollIntervalMs, undefined, { signal })
    } catch (error) {
      if (!signal.aborted) throw error
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl && !process.env.PGHOST) {
    throw new Error('DATABASE_URL or PostgreSQL PG* variables are required for the hosted worker.')
  }
  const pool = new Pool({
    ...(databaseUrl ? { connectionString: databaseUrl } : {}),
    max: Number(process.env.CESTA_WORKER_DATABASE_POOL_SIZE ?? 2),
    ...(process.env.CESTA_DATABASE_SSL === 'true' ? { ssl: { rejectUnauthorized: true } } : {}),
  })
  pool.on('error', () => console.error('[cesta-worker] lost idle database connection'))
  const store = new PostgresHostedStore(pool)
  const objectRoot = process.env.CESTA_OBJECT_ROOT
  if (!objectRoot) throw new Error('CESTA_OBJECT_ROOT is required for the hosted worker.')
  if (process.env.CESTA_GENERATION) await requireRestoredPair(pool, objectRoot)
  const objectStore = new LocalFilesystemObjectStore(objectRoot)
  const swept = await sweepStaleJobDirectories()
  if (swept > 0) console.info(`[cesta-worker] removed ${swept} stale job directories`)
  let lastProgress = 0
  async function reportProgress() {
    if (Date.now() - lastProgress < 10000) return
    await writeFile(join(objectRoot!, '.cesta-worker'), '')
    if (process.env.CESTA_WORKER_PROGRESS_FILE)
      await writeFile(process.env.CESTA_WORKER_PROGRESS_FILE, '')
    lastProgress = Date.now()
  }
  const renderer = new FfmpegEditRenderer(objectStore)
  const mediaPipeline = new FfmpegHostedMediaPipeline(objectStore)
  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort())
  process.once('SIGTERM', () => controller.abort())
  try {
    await runHostedWorker(
      {
        queue: store,
        reportProgress,
        source: store,
        editRenderer: renderer,
        mediaPipeline,
        workerId: process.env.CESTA_WORKER_ID ?? `worker-${process.pid}`,
      },
      controller.signal,
      Number(process.env.CESTA_WORKER_POLL_MS ?? 1_000),
    )
  } finally {
    await pool.end()
  }
}
