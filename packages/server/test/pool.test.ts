import { beforeEach, describe, expect, it } from 'vitest'
import { createStableId, RevisionConflictError, type StableId } from '@cesta/domain'
import { seedProjects, seedWorkspace } from '@cesta/testing'
import {
  hashOpaqueToken,
  HostedError,
  HostedWorkflow,
  InMemoryHostedStore,
  MemoryObjectStore,
  type Principal,
  type UpsertPoolItemInput,
} from '../src/index.js'

const project = seedProjects[0]!
let now = Date.parse('2026-12-07T09:00:00.000Z')
const clock = () => new Date(now)

let store: InMemoryHostedStore
let workflow: HostedWorkflow
let coordinator: Principal

async function accept(role: 'coordinator' | 'contributor', name: string) {
  const token = `cesta_invite_${name}_${'t'.repeat(40)}`
  store.seedInvitation({
    id: createStableId(now + name.length),
    workspaceId: seedWorkspace.id,
    projectId: project.id,
    email: `${name}@example.test`,
    role,
    tokenHash: hashOpaqueToken(token),
    expiresAt: '2026-12-14T00:00:00.000Z',
    createdAt: '2026-12-07T00:00:00.000Z',
  })
  return workflow.acceptInvitation(token, name, 'en')
}

async function rejects(promise: Promise<unknown>, status: number, code: string) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(HostedError)
  expect((error as HostedError).statusCode).toBe(status)
  expect((error as HostedError).code).toBe(code)
}

function poolInput(overrides: Partial<UpsertPoolItemInput> = {}): UpsertPoolItemInput {
  return {
    projectId: project.id,
    title: 'Plaza bells',
    summary: 'At noon.',
    visibility: 'project',
    language: 'en',
    tags: ['bells'],
    locations: [
      {
        id: createStableId(now + 7),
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
      license: 'CC BY 4.0',
      consentStatus: 'not_required',
      sensitivity: 'normal',
      publicationAllowed: false,
      machineProcessingAllowed: false,
      publicLocationPolicy: 'blurred',
    },
    ...overrides,
  }
}

beforeEach(async () => {
  now = Date.parse('2026-12-07T09:00:00.000Z')
  store = new InMemoryHostedStore({ workspace: seedWorkspace, projects: [project] })
  workflow = new HostedWorkflow(store, new MemoryObjectStore(), { clock })
  coordinator = (await accept('coordinator', 'coordinator')).principal
})

describe('workshop codes', () => {
  it('lets only coordinators issue codes, and joins contributors with them', async () => {
    const contributor = await accept('contributor', 'contrib')
    await rejects(
      workflow.createWorkshopCode(contributor.principal, project.id),
      403,
      'workshop_code_forbidden',
    )
    const { code, expiresAt, maxUses } = await workflow.createWorkshopCode(coordinator, project.id)
    expect(code).toMatch(/^CESTA-[A-HJ-NP-Z2-9]{6}$/)
    expect(expiresAt).toBe('2026-12-07T17:00:00.000Z')
    expect(maxUses).toBe(40)
    const joined = await workflow.joinWorkshop({ code: code.toLowerCase(), displayName: 'Ana' })
    expect(joined.role).toBe('contributor')
    expect(joined.rejoined).toBe(false)
    expect(await workflow.authenticate(`Bearer ${joined.sessionToken}`)).toMatchObject({
      userId: joined.principal.userId,
    })
  })

  it('reuses the participant for the same device without using up the code', async () => {
    const { code } = await workflow.createWorkshopCode(coordinator, project.id, { maxUses: 1 })
    const deviceKey = `ana-device-${'k'.repeat(32)}`
    const first = await workflow.joinWorkshop({ code, displayName: 'Ana', deviceKey })
    const again = await workflow.joinWorkshop({ code, displayName: 'Ana R.', deviceKey })
    expect(again.rejoined).toBe(true)
    expect(again.principal.userId).toBe(first.principal.userId)
    expect(again.principal.displayName).toBe('Ana R.')
    expect(again.sessionToken).not.toBe(first.sessionToken)
    // The single use went to Ana; another device is turned away.
    await rejects(
      workflow.joinWorkshop({ code, displayName: 'Ben', deviceKey: `ben-${'k'.repeat(32)}` }),
      409,
      'workshop_code_exhausted',
    )
  })

  it('refuses expired, revoked and unknown codes, and codes whose issuer lost the role', async () => {
    const expiring = await workflow.createWorkshopCode(coordinator, project.id, {
      expiresInHours: 1,
    })
    now += 60 * 60 * 1000
    await rejects(
      workflow.joinWorkshop({ code: expiring.code, displayName: 'Ana' }),
      410,
      'workshop_code_expired',
    )

    const revoked = await workflow.createWorkshopCode(coordinator, project.id)
    expect(await workflow.revokeWorkshopCode(coordinator, project.id, revoked.code)).toBe(true)
    expect(await workflow.revokeWorkshopCode(coordinator, project.id, revoked.code)).toBe(false)
    await rejects(
      workflow.joinWorkshop({ code: revoked.code, displayName: 'Ana' }),
      404,
      'workshop_code_not_found',
    )
    await rejects(
      workflow.joinWorkshop({ code: 'CESTA-NOPE22', displayName: 'Ana' }),
      404,
      'workshop_code_not_found',
    )

    const live = await workflow.createWorkshopCode(coordinator, project.id)
    store.seedMembership(coordinator, {
      projectId: project.id,
      userId: coordinator.userId,
      role: 'contributor',
      createdAt: '2026-12-07T09:00:00.000Z',
    })
    await rejects(
      workflow.joinWorkshop({ code: live.code, displayName: 'Ana' }),
      403,
      'workshop_code_issuer_inactive',
    )
  })
})

describe('pool item upsert (D4)', () => {
  async function contributor(name: string) {
    const { code } = await workflow.createWorkshopCode(coordinator, project.id)
    return (await workflow.joinWorkshop({ code, displayName: name })).principal
  }

  it('creates under the device id and treats a repeated push as a no-op', async () => {
    const ana = await contributor('Ana')
    const itemId = createStableId(now + 100)
    const input = poolInput()
    const created = await workflow.upsertPoolItem(ana, itemId, input)
    expect(created.created).toBe(true)
    expect(created.item.id).toBe(itemId)
    expect(created.item.ownerUserId).toBe(ana.userId)
    expect(created.item.rights.license).toBe('CC-BY-4.0')
    expect(created.item.locations[0]!.id).toBe(input.locations[0]!.id)

    // A retry after a lost response (no revision yet) and a push at the current revision
    // with the same metadata both leave the Item as it is.
    const retried = await workflow.upsertPoolItem(ana, itemId, input)
    expect(retried).toMatchObject({ created: false, item: { revision: created.item.revision } })
    const same = await workflow.upsertPoolItem(ana, itemId, {
      ...input,
      expectedRevision: created.item.revision,
    })
    expect(same.item.revision).toBe(created.item.revision)
    const page = await workflow.listItems(ana, { projectId: project.id, limit: 50 })
    expect(page.data).toHaveLength(1)
  })

  it('updates only at the expected revision and only for those who may edit', async () => {
    const ana = await contributor('Ana')
    const ben = await contributor('Ben')
    const itemId = createStableId(now + 200)
    const { item } = await workflow.upsertPoolItem(ana, itemId, poolInput())

    const updated = await workflow.upsertPoolItem(ana, itemId, {
      ...poolInput({ title: 'Plaza bells at noon' }),
      expectedRevision: item.revision,
    })
    expect(updated.item.title).toBe('Plaza bells at noon')
    expect(updated.item.revision).toBe(item.revision + 1)

    await expect(
      workflow.upsertPoolItem(ana, itemId, {
        ...poolInput({ title: 'Stale' }),
        expectedRevision: item.revision,
      }),
    ).rejects.toBeInstanceOf(RevisionConflictError)
    await rejects(
      workflow.upsertPoolItem(ben, itemId, {
        ...poolInput({ title: 'Not mine' }),
        expectedRevision: updated.item.revision,
      }),
      403,
      'item_update_forbidden',
    )
    await rejects(
      workflow.upsertPoolItem(ana, createStableId(now + 201), {
        ...poolInput(),
        expectedRevision: 1,
      }),
      404,
      'item_not_found',
    )
  })

  it('never overwrites or moves records it cannot see', async () => {
    const ana = await contributor('Ana')
    const ben = await contributor('Ben')
    const privateId = createStableId(now + 300)
    const input = poolInput({ visibility: 'private' })
    await workflow.upsertPoolItem(ana, privateId, input)
    // Ben cannot read Ana's private Item, so its id is simply taken.
    await rejects(
      workflow.upsertPoolItem(ben, privateId, poolInput({ title: 'Hijack' })),
      409,
      'pool_item_conflict',
    )
    // A Location id belongs to one Item only.
    await rejects(
      workflow.upsertPoolItem(ben, createStableId(now + 301), {
        ...poolInput(),
        locations: input.locations,
      }),
      409,
      'location_id_conflict',
    )
    await rejects(
      workflow.upsertPoolItem(ana, createStableId(now + 302), {
        ...poolInput(),
        locations: [input.locations[0]!, { ...input.locations[0]! }],
      }),
      400,
      'duplicate_location_id',
    )
    const stored = await workflow.getItem(coordinator, privateId)
    expect('ownerUserId' in stored && stored.title).toBe('Plaza bells')
  })

  it('keeps contributors to the projection of other participants', async () => {
    const ana = await contributor('Ana')
    const ben = await contributor('Ben')
    const itemId = createStableId(now + 400) as StableId
    await workflow.upsertPoolItem(ana, itemId, {
      ...poolInput(),
      locations: [
        {
          ...poolInput().locations[0]!,
          label: 'Under the bridge',
          geometry: { type: 'Point', coordinates: [-74.0721, 4.711] },
          notes: 'Private note',
        },
      ],
    })
    const page = await workflow.listItems(ben, { projectId: project.id, limit: 50 })
    const seen = page.data[0]!
    expect('ownerUserId' in seen).toBe(false)
    expect(JSON.stringify(seen)).not.toContain('Private note')
    expect(JSON.stringify(seen)).not.toContain('-74.0721')
  })
})
