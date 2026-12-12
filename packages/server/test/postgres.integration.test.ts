import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createStableId, type StableId } from '@cesta/domain'
import { Pool } from 'pg'
import {
  createItemProjection,
  hashOpaqueToken,
  HostedError,
  HostedWorkflow,
  MemoryObjectStore,
  PostgresHostedStore,
  type Principal,
  runPostgresMigrations,
  type UpsertPoolItemInput,
} from '../src/index.js'

const connectionString = process.env.CESTA_TEST_POSTGRES_URL
// CI sets CESTA_REQUIRE_POSTGRES_TESTS so a missing database fails the run instead of skipping.
if (!connectionString && process.env.CESTA_REQUIRE_POSTGRES_TESTS === '1') {
  throw new Error('CESTA_TEST_POSTGRES_URL is required when CESTA_REQUIRE_POSTGRES_TESTS=1.')
}
const describePostgres = connectionString ? describe : describe.skip

const fixtureTime = Date.now()
const invitationToken = `postgres-milestone-6-invitation-token-${fixtureTime}`
const ids: Record<'workspace' | 'project' | 'invitation' | 'job', StableId> = {
  workspace: createStableId(fixtureTime),
  project: createStableId(fixtureTime + 1),
  invitation: createStableId(fixtureTime + 2),
  job: createStableId(fixtureTime + 3),
}

function tinyPng(): Buffer {
  const chunk = (type: string, payload: Buffer) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(payload.length)
    return Buffer.concat([length, Buffer.from(type, 'latin1'), payload, Buffer.alloc(4)])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(4, 0)
  ihdr.writeUInt32BE(4, 4)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('tEXt', Buffer.from('Comment\0GPSLatitude 6.2442', 'latin1')),
    chunk('IDAT', Buffer.from([1])),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

describePostgres('PostgreSQL Milestone 6 workflow', () => {
  let coordinator: Principal | undefined
  let pool: Pool
  let store: PostgresHostedStore
  let workflow: HostedWorkflow
  let objects: MemoryObjectStore

  beforeAll(async () => {
    pool = new Pool({ connectionString: connectionString! })
    await runPostgresMigrations(pool, resolve('../../deploy/postgres/migrations'))
    store = new PostgresHostedStore(pool)
    await store.bootstrap({
      workspaceId: ids.workspace,
      projectId: ids.project,
      invitationId: ids.invitation,
      email: 'coordinator@postgres.test',
      invitationTokenHash: hashOpaqueToken(invitationToken),
      workspaceName: { en: 'Restore test', es: 'Prueba de restauración' },
      projectSlug: `postgres-milestone-6-${fixtureTime}`,
      projectTitle: { en: 'River records', es: 'Registros del río' },
      defaultLanguage: 'en',
      defaultVisibility: 'project',
      defaultLocationPrivacy: 'blurred',
      now: '2026-08-10T14:00:00.000Z',
      invitationExpiresAt: '2026-08-17T14:00:00.000Z',
    })
    objects = new MemoryObjectStore()
    workflow = new HostedWorkflow(store, objects, {
      clock: () => new Date('2026-08-10T15:00:00.000Z'),
    })
  }, 30_000)

  afterAll(async () => {
    if (pool) {
      await pool.query('delete from cesta.projects where id = $1', [
        ids.project.replace('urn:uuid:', ''),
      ])
      await pool.query('delete from cesta.users where workspace_id = $1', [
        ids.workspace.replace('urn:uuid:', ''),
      ])
      await pool.query('delete from cesta.workspaces where id = $1', [
        ids.workspace.replace('urn:uuid:', ''),
      ])
    }
    await pool?.end()
  })

  it('persists templates, Activity inheritance, atomic bulk edits, retry, and audit events', async () => {
    const accepted = await workflow.acceptInvitation(invitationToken, 'Postgres Coordinator', 'en')
    const principal = accepted.principal
    coordinator = principal

    const initialTemplate = await workflow.getProjectTemplate(principal, ids.project)
    const template = await workflow.updateProjectTemplate(principal, ids.project, {
      expectedRevision: initialTemplate.revision,
      name: { en: 'Field record', es: 'Registro de campo' },
      fields: initialTemplate.fields.map((field) =>
        field.key === 'municipality' ? { ...field, requirement: 'submission' as const } : field,
      ),
      allowedGeometryTypes: initialTemplate.allowedGeometryTypes,
      defaultLocationPrivacy: 'blurred',
      publicationRequiresConsent: true,
      publicationRequiresRightsHolder: true,
    })
    expect(template.name).toEqual({ en: 'Field record', es: 'Registro de campo' })

    const activity = await workflow.createActivity(principal, {
      projectId: ids.project,
      title: { en: 'Recorder walk', es: 'Caminata con grabadora' },
      municipality: 'Jericó',
      defaultTags: ['recorder-folder', 'walk'],
      defaultVisibility: 'project',
      defaultRights: { consentStatus: 'granted' },
    })
    const item = await workflow.createItem(principal, {
      projectId: ids.project,
      activityId: activity.id,
      title: 'Recorder file 001',
    })
    expect(item.customFields['cesta:municipality']).toBe('Jericó')
    expect(item.provenance['/tags/walk']?.source).toBe('inherited')

    const upload = await workflow.createUpload(principal, item.id, {
      originalFilename: 'race.wav',
      declaredMimeType: 'audio/wav',
      sizeBytes: 5,
      sha256: 'a'.repeat(64),
    })
    const competing = await Promise.allSettled([
      workflow.uploadPart(principal, upload.id, 1, Readable.from(Buffer.alloc(3))),
      workflow.uploadPart(principal, upload.id, 2, Readable.from(Buffer.alloc(3))),
    ])
    expect(competing.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(competing.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(
      (await store.listUploadParts(principal.userId, upload.id)).reduce(
        (sum, part) => sum + part.sizeBytes,
        0,
      ),
    ).toBe(3)
    const firstPart = (await store.listUploadParts(principal.userId, upload.id))[0]!
    await workflow.uploadPart(
      principal,
      upload.id,
      firstPart.partNumber,
      Readable.from(Buffer.from([1, 2, 3])),
    )
    expect(await objects.head(firstPart.objectKey)).toBeNull()
    expect((await store.listUploadParts(principal.userId, upload.id))[0]?.sha256).not.toBe(
      firstPart.sha256,
    )

    const [bulkEdited] = await workflow.bulkUpdateItems(principal, {
      items: [{ itemId: item.id, expectedRevision: item.revision }],
      addTags: ['catalog-reviewed'],
      rights: { consentStatus: 'restricted' },
    })
    expect(bulkEdited?.tags).toContain('catalog-reviewed')
    expect(bulkEdited?.provenance['/tags/walk']?.source).toBe('inherited')
    expect(bulkEdited?.provenance['/tags/catalog-reviewed']?.source).toBe('user')

    await pool.query(
      `insert into cesta.processing_jobs (
        id, project_id, type, resource_ids, state, payload, attempt_count,
        error_code, error_message, tool_versions, output_artifact_ids, created_at, completed_at
      ) values ($1, $2, 'write_sidecar', $3::uuid[], 'failed', '{}'::jsonb, 1,
        'controlled_failure', 'Controlled integration failure.', '{}'::jsonb, '{}'::uuid[], $4, $4)`,
      [
        ids.job.replace('urn:uuid:', ''),
        ids.project.replace('urn:uuid:', ''),
        [item.id.replace('urn:uuid:', '')],
        '2026-08-10T15:00:00.000Z',
      ],
    )
    const retried = await workflow.retryJob(principal, ids.job)
    expect(retried.job).toMatchObject({ state: 'queued', attemptCount: 1 })
    expect(retried.job.errorCode).toBeUndefined()

    const audits = await workflow.listAuditEvents(principal, ids.project)
    expect(audits.map((audit) => audit.eventType)).toEqual(
      expect.arrayContaining([
        'project_template.updated',
        'activity.created',
        'item.metadata_bulk_updated',
        'job.retried',
      ]),
    )

    const another = await workflow.createItem(principal, {
      projectId: ids.project,
      title: 'Recorder file 002',
    })
    const firstPage = await store.listItems(principal.userId, { projectId: ids.project, limit: 1 })
    expect(firstPage.total).toBe(2)
    expect(firstPage.nextCursor).toBeDefined()
    const secondPage = await store.listItems(principal.userId, {
      projectId: ids.project,
      limit: 1,
      cursor: firstPage.nextCursor,
    })
    expect(secondPage.total).toBe(2)
    expect(new Set([firstPage.data[0]?.id, secondPage.data[0]?.id])).toEqual(
      new Set([item.id, another.id]),
    )
    await expect(
      store.listItems(principal.userId, {
        projectId: ids.project,
        limit: 1,
        cursor: ids.job,
      }),
    ).rejects.toMatchObject({ code: 'invalid_cursor' })

    const firstAttempt = (await store.claimNextJob('worker-a', '2026-08-10T15:01:00.000Z'))!.job
    expect(await store.requeueStaleJobs('2026-08-10T15:02:00.000Z')).toBe(1)
    const secondAttempt = (await store.claimNextJob('worker-b', '2026-08-10T15:03:00.000Z'))!.job
    expect(
      await store.heartbeatJob(
        firstAttempt.id,
        firstAttempt.attemptCount,
        '2026-08-10T15:04:00.000Z',
      ),
    ).toBe(false)
    expect(
      await store.heartbeatJob(
        secondAttempt.id,
        secondAttempt.attemptCount,
        '2026-08-10T15:04:00.000Z',
      ),
    ).toBe(true)
    await expect(
      store.saveWorkerItem(
        bulkEdited!,
        bulkEdited!.revision,
        createItemProjection(bulkEdited!),
        firstAttempt,
      ),
    ).rejects.toMatchObject({ code: 'job_lease_lost' })
    await store.settleJob({
      ...firstAttempt,
      state: 'failed',
      completedAt: '2026-08-10T15:05:00.000Z',
    })
    expect((await store.getJob(principal.userId, ids.job))?.job.state).toBe('running')
    await store.settleJob({
      ...secondAttempt,
      state: 'succeeded',
      completedAt: '2026-08-10T15:06:00.000Z',
    })
    expect((await store.getJob(principal.userId, ids.job))?.job.state).toBe('succeeded')
  }, 30_000)

  async function publishWithFile() {
    const principal = coordinator!
    const activity = await workflow.createActivity(principal, {
      projectId: ids.project,
      title: { en: 'Review', es: 'Revisión' },
      municipality: 'Jericó',
    })
    const base = await workflow.createItem(principal, {
      projectId: ids.project,
      activityId: activity.id,
      title: 'Consent test',
      rights: { rightsHolder: 'Synthetic', consentStatus: 'granted', publicationAllowed: true },
    })
    const attached = await workflow.addAttachment(
      principal,
      base.id,
      {
        expectedRevision: base.revision,
        kind: 'sketch',
        filename: 'sample.png',
        mimeType: 'image/png',
        visibility: 'public',
      },
      Readable.from([tinyPng()]),
    )
    const submit = await workflow.submitItem(principal, base.id, attached.revision)
    const review = await workflow.reviewItem(principal, base.id, submit.revision, 'approved')
    const published = await workflow.publishItem(principal, base.id, review.revision)
    const attachmentId = attached.attachments![0]!.id
    expect(await store.getPublicItem(base.id)).toMatchObject({ id: base.id })
    expect(await store.getPublicAttachmentObject(attachmentId)).toBeTruthy()
    return { principal, base, published, attachmentId }
  }

  it('revokes anonymous access to the Item and file on a Pool consent withdrawal', async () => {
    const { principal, base, published, attachmentId } = await publishWithFile()
    const result = await workflow.upsertPoolItem(principal, base.id, {
      projectId: ids.project,
      expectedRevision: published.revision,
      title: published.title,
      summary: published.summary,
      language: published.language,
      tags: published.tags,
      locations: [],
      locationMode: 'preserve',
      visibility: published.visibility,
      rights: { ...published.rights, consentStatus: 'withdrawn' },
    })
    expect(result.item.status).toBe('draft')
    expect(await store.getPublicItem(base.id)).toBeNull()
    expect(await store.getPublicAttachmentObject(attachmentId)).toBeNull()
    expect(await store.listPublicItems(ids.project)).toEqual([])
    expect(await store.getPublicProject(ids.project)).toBeNull()
  })

  it('rechecks publication for files, templates and content under the anonymous role', async () => {
    const { principal, base, published, attachmentId } = await publishWithFile()
    const template = await workflow.getProjectTemplate(principal, ids.project)
    await workflow.updateProjectTemplate(principal, ids.project, {
      ...template,
      expectedRevision: template.revision,
      name: { en: 'Revised', es: 'Revisada' },
    })
    expect(await store.getPublicItem(base.id)).toBeNull()
    expect(await store.getPublicAttachmentObject(attachmentId)).toBeNull()
    expect(await store.listPublicItems(ids.project)).toEqual([])
    expect(await store.getPublicProject(ids.project)).toBeNull()
    const withdrawn = await workflow.withdrawPoolItem(
      principal,
      base.id,
      ids.project,
      published.revision,
    )
    const draft = (await store.getItem(principal.userId, base.id))!.item!
    expect(draft).toMatchObject({
      status: 'draft',
      visibility: 'private',
      revision: withdrawn.revision,
    })
    expect(draft.attachments![0]!.id).toBe(attachmentId)
  })

  it('stores a media-only Item and round-trips an attachment under RLS', async () => {
    const principal = coordinator!
    const created = await workflow.createItem(principal, {
      projectId: ids.project,
      title: 'Route sketch only',
    })
    const withSketch = await workflow.addAttachment(
      principal,
      created.id,
      {
        expectedRevision: created.revision,
        filename: 'mapa del río.png',
        mimeType: 'image/png',
        kind: 'sketch',
      },
      Readable.from([tinyPng()]),
    )
    // Before 0009 the derived_kind check refused 'media' and this save failed.
    expect(withSketch.derivedKind).toBe('media')
    expect((await store.getItem(principal.userId, created.id))?.item?.derivedKind).toBe('media')

    const attachment = withSketch.attachments![0]!
    expect(attachment).toMatchObject({ visibility: 'project', exifStripped: true })
    const access = await store.getAttachmentObject(principal.userId, attachment.id)
    expect(access).toMatchObject({
      objectKey: attachment.storageUri,
      attachment: { sha256: attachment.sha256, originalFilename: 'mapa del río.png' },
    })
    const bytes = await workflow.streamAttachment(principal, attachment.id)
    const chunks: Buffer[] = []
    for await (const chunk of bytes.body) chunks.push(chunk as Buffer)
    expect(Buffer.concat(chunks).toString('latin1')).not.toContain('GPSLatitude')
    expect(await store.getPublicAttachmentObject(attachment.id)).toBeNull()

    const removed = await workflow.removeAttachment(
      principal,
      created.id,
      attachment.id,
      withSketch.revision,
    )
    expect(removed.attachments).toBeUndefined()
    expect(await store.getAttachmentObject(principal.userId, attachment.id)).toBeNull()
  }, 30_000)
})

const poolTime = fixtureTime + 100
const poolInvitationToken = `postgres-shared-pool-invitation-token-${poolTime}`
const poolIds: Record<'workspace' | 'project' | 'invitation', StableId> = {
  workspace: createStableId(poolTime),
  project: createStableId(poolTime + 1),
  invitation: createStableId(poolTime + 2),
}

async function hostedFailure(promise: Promise<unknown>): Promise<HostedError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(HostedError)
  return error as HostedError
}

describePostgres('PostgreSQL Shared Pool', () => {
  let pool: Pool
  let workflow: HostedWorkflow

  beforeAll(async () => {
    pool = new Pool({ connectionString: connectionString! })
    await runPostgresMigrations(pool, resolve('../../deploy/postgres/migrations'))
    const store = new PostgresHostedStore(pool)
    await store.bootstrap({
      workspaceId: poolIds.workspace,
      projectId: poolIds.project,
      invitationId: poolIds.invitation,
      email: 'pool-coordinator@postgres.test',
      invitationTokenHash: hashOpaqueToken(poolInvitationToken),
      workspaceName: { en: 'Pool test', es: 'Prueba del pool' },
      projectSlug: `postgres-shared-pool-${poolTime}`,
      projectTitle: { en: 'Workshop', es: 'Taller' },
      defaultLanguage: 'en',
      defaultVisibility: 'project',
      defaultLocationPrivacy: 'blurred',
      now: '2026-12-07T08:00:00.000Z',
      invitationExpiresAt: '2026-12-14T08:00:00.000Z',
    })
    workflow = new HostedWorkflow(store, new MemoryObjectStore(), {
      clock: () => new Date('2026-12-07T09:00:00.000Z'),
    })
  }, 30_000)

  afterAll(async () => {
    if (pool) {
      await pool.query('delete from cesta.projects where id = $1', [
        poolIds.project.replace('urn:uuid:', ''),
      ])
      await pool.query('delete from cesta.users where workspace_id = $1', [
        poolIds.workspace.replace('urn:uuid:', ''),
      ])
      await pool.query('delete from cesta.workspaces where id = $1', [
        poolIds.workspace.replace('urn:uuid:', ''),
      ])
    }
    await pool?.end()
  })

  it('stores hashed workshop codes, rejoins a device, and upserts pool Items by id', async () => {
    const coordinatorDevice = `pg-coordinator-${'d'.repeat(32)}`
    const signedIn = await workflow.acceptInvitation(
      poolInvitationToken,
      'Pool Coordinator',
      'en',
      coordinatorDevice,
    )
    expect(signedIn.renewable).toBe(true)
    const coordinator = signedIn.principal
    const storedKeys = await pool.query<{ key_hash: string }>(
      'select key_hash from cesta.session_renewal_keys where project_id = $1',
      [poolIds.project.replace('urn:uuid:', '')],
    )
    expect(storedKeys.rows).toHaveLength(1)
    expect(storedKeys.rows[0]?.key_hash).not.toContain(coordinatorDevice)
    const renewed = await workflow.renewSession(poolIds.project, coordinatorDevice)
    // Bootstrap invitations grant the administrator role. Renewal must preserve it.
    expect(renewed).toMatchObject({
      role: 'administrator',
      projectId: poolIds.project,
      principal: { userId: coordinator.userId },
    })
    expect((await workflow.authenticate(`Bearer ${renewed.sessionToken}`)).userId).toBe(
      coordinator.userId,
    )
    expect(
      (await hostedFailure(workflow.renewSession(poolIds.project, `pg-unknown-${'u'.repeat(32)}`)))
        .code,
    ).toBe('renewal_key_invalid')

    const issued = await workflow.createWorkshopCode(coordinator, poolIds.project, { maxUses: 2 })
    const stored = await pool.query<{ code_hash: string; uses: number }>(
      'select code_hash, uses from cesta.workshop_codes where project_id = $1',
      [poolIds.project.replace('urn:uuid:', '')],
    )
    expect(stored.rows).toHaveLength(1)
    expect(stored.rows[0]?.code_hash).toMatch(/^[a-f0-9]{64}$/)
    expect(stored.rows[0]?.code_hash).not.toContain(issued.code)

    const deviceKey = `pg-device-${'k'.repeat(32)}`
    const first = await workflow.joinWorkshop({
      code: issued.code.toLowerCase(),
      displayName: 'Ana',
      deviceKey,
    })
    const again = await workflow.joinWorkshop({
      code: issued.code,
      displayName: 'Ana R.',
      deviceKey,
    })
    expect(first.rejoined).toBe(false)
    expect(again.rejoined).toBe(true)
    expect(again.principal.userId).toBe(first.principal.userId)
    expect(
      (
        await pool.query<{ uses: number }>(
          'select uses from cesta.workshop_codes where code_hash = $1',
          [stored.rows[0]!.code_hash],
        )
      ).rows[0]?.uses,
    ).toBe(1)

    const itemId = createStableId(poolTime + 10)
    const locationId = createStableId(poolTime + 11)
    const input: UpsertPoolItemInput = {
      projectId: poolIds.project,
      title: 'Plaza bells',
      summary: 'At noon.',
      visibility: 'project',
      language: 'en',
      tags: ['bells'],
      locations: [
        {
          id: locationId,
          role: 'capture',
          label: 'Generalized location',
          source: 'device',
          privacy: 'blurred',
          publicGeometry: {
            type: 'Polygon',
            coordinates: [
              [
                [-74.08, 4.7],
                [-74.07, 4.7],
                [-74.07, 4.71],
                [-74.08, 4.71],
                [-74.08, 4.7],
              ],
            ],
          },
        },
      ],
      rights: {
        license: 'CC-BY-4.0',
        consentStatus: 'not_required',
        sensitivity: 'normal',
        publicationAllowed: false,
        machineProcessingAllowed: false,
        publicLocationPolicy: 'blurred',
      },
    }
    const created = await workflow.upsertPoolItem(first.principal, itemId, input)
    expect(created.created).toBe(true)
    expect(created.item.id).toBe(itemId)
    expect(created.item.locations[0]?.id).toBe(locationId)
    const unchanged = await workflow.upsertPoolItem(first.principal, itemId, {
      ...input,
      expectedRevision: created.item.revision,
    })
    expect(unchanged.created).toBe(false)
    expect(unchanged.item.revision).toBe(created.item.revision)

    const hijack = await hostedFailure(
      workflow.upsertPoolItem(first.principal, createStableId(poolTime + 12), input),
    )
    expect(hijack.statusCode).toBe(409)
    expect(hijack.code).toBe('location_id_conflict')

    await workflow.revokeWorkshopCode(coordinator, poolIds.project, issued.code)
    const revoked = await hostedFailure(
      workflow.joinWorkshop({
        code: issued.code,
        displayName: 'Ben',
        deviceKey: `pg-ben-${'k'.repeat(32)}`,
      }),
    )
    expect(revoked.statusCode).toBe(404)
  }, 30_000)
})
