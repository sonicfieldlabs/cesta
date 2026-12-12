import assert from 'node:assert/strict'
import test from 'node:test'
import { poolPayloadFor, syncItemsWithPool } from '../../packages/client/dist/index.js'
import { itemsToFeatureCollection } from '../../packages/geospatial/dist/index.js'
import { createPublicItemProjection } from '../../packages/export/dist/index.js'
import {
  HostedWorkflow,
  InMemoryHostedStore,
  MemoryObjectStore,
} from '../../packages/server/dist/index.js'
import {
  seedIds,
  seedItems,
  seedProjects,
  seedProjectTemplates,
  seedWorkspace,
} from '../../packages/testing/dist/index.js'

const item = seedItems.find((candidate) => candidate.id === seedIds.itemWater)
const location = item.locations.find((candidate) => candidate.geometry?.type === 'Point')
const policy = { shareExactLocations: false }
const config = { ...policy, userId: item.ownerUserId, role: 'coordinator' }
const context = {
  workspaceId: item.workspaceId,
  localProjectId: item.projectId,
  ownerUserId: item.ownerUserId,
  actorId: item.contributors[0].actorId,
}

// Start with an agreed revision so a failed join, initial conflict or empty ledger
// cannot masquerade as protecting a private edit.
async function syncEdit(remote, change, connection = config) {
  const writes = []
  const sync = (local, ledger) =>
    syncItemsWithPool({
      config: connection,
      context,
      ledger,
      localItems: [local],
      saveLocalItem: async (value) => value,
      transport: {
        listRemoteItems: async () => [globalThis.structuredClone(remote)],
        upsertItem: async (_config, id, payload) => {
          writes.push({ id, payload: JSON.parse(JSON.stringify(payload)) })
          return remote
        },
      },
    })
  const first = await sync(globalThis.structuredClone(remote), {})
  assert.deepEqual(first.errors, [])
  assert.deepEqual(first.conflicts, [])
  assert.ok(first.ledger[remote.id])
  assert.equal(writes.length, 0)
  const result = await sync(change(globalThis.structuredClone(remote)), first.ledger)
  assert.deepEqual(result.errors, [])
  return writes
}

const shared = { ...item, status: 'draft', visibility: 'project', locations: [] }

test('A permitted edit reaches the synthetic Pool after baseline sync', async () => {
  const writes = await syncEdit(shared, (current) => ({ ...current, title: 'Shared revision' }))
  assert.equal(writes.length, 1)
  assert.equal(writes[0].payload.title, 'Shared revision')
})

test('Making an already synced Item private stops outbound edits', async () => {
  const writes = await syncEdit(shared, (current) => ({
    ...current,
    visibility: 'private',
    title: 'Private revision',
  }))
  assert.equal(writes.length, 0, 'Default sync sent an update after the Item became private')
})

test('All roles respect Private and the exact location switch for both owners', async () => {
  const other = seedItems.find((candidate) => candidate.ownerUserId !== config.userId)
  for (const role of [
    'administrator',
    'coordinator',
    'facilitator',
    'contributor',
    'cataloger',
    'viewer',
  ]) {
    for (const ownerUserId of [config.userId, other.ownerUserId]) {
      for (const privacy of ['exact', 'blurred', 'area_only', 'hidden']) {
        const local = {
          ...shared,
          ownerUserId,
          rights: { ...shared.rights, publicLocationPolicy: 'exact' },
          locations: [{ ...location, privacy }],
        }
        const connection = { ...config, role }
        const writes = await syncEdit(
          local,
          (current) => ({
            ...current,
            title: 'Approved title',
            locations: current.locations.map((loc) => ({
              ...loc,
              label: 'sensitive label',
              notes: 'sensitive note',
              geometry: { type: 'Point', coordinates: [-72.123456, 5.234567] },
            })),
          }),
          connection,
        )
        const allowed =
          role !== 'viewer' && (role !== 'contributor' || ownerUserId === config.userId)
        assert.equal(writes.length, allowed ? 1 : 0)
        assert.doesNotMatch(JSON.stringify(writes), /sensitive|72\.123456|5\.234567/u)
        for (const shareExactLocations of [false, true]) {
          assert.equal(
            (
              await syncEdit(
                local,
                (current) => ({ ...current, title: 'Private revision', visibility: 'private' }),
                { ...connection, shareExactLocations },
              )
            ).length,
            0,
          )
        }
      }
    }
  }
})

test('Sharing off excludes the original point even under an exact public policy', () => {
  const point = { ...location, publicGeometry: undefined }
  const source = {
    ...shared,
    locations: [{ ...point, privacy: 'exact' }],
    rights: { ...shared.rights, publicLocationPolicy: 'exact' },
  }
  const coordinates = JSON.stringify(point.geometry.coordinates)
  assert.ok(
    JSON.stringify(poolPayloadFor(source, { shareExactLocations: true })).includes(coordinates),
  )
  const sent = poolPayloadFor(source, policy)
  assert.ok(
    !JSON.stringify(sent).includes(coordinates),
    'Exact coordinates survived in the outbound Pool payload',
  )
})

test('Staff editing another owner’s hidden location cannot send new notes with sharing off', async () => {
  const other = seedItems.find((candidate) => candidate.ownerUserId !== config.userId)
  assert.ok(other, 'Need two distinct owners')
  const remote = {
    ...shared,
    ownerUserId: other.ownerUserId,
    locations: [{ ...location, privacy: 'hidden' }],
  }
  const memo = 'New synthetic location memo'
  const writes = await syncEdit(remote, (current) => ({
    ...current,
    locations: current.locations.map((loc) => ({ ...loc, notes: memo })),
  }))
  assert.ok(
    !JSON.stringify(writes).includes(memo),
    'A newly entered location note was sent back to the Pool',
  )
})

for (const [reason, change] of [
  ['consent withdrawn', { consentStatus: 'withdrawn' }],
  ['marked confidential', { sensitivity: 'confidential' }],
  [
    'consent withdrawn and marked confidential',
    { consentStatus: 'withdrawn', sensitivity: 'confidential' },
  ],
]) {
  test('Public access ends when ' + reason, async () => {
    const store = new InMemoryHostedStore({
      workspace: seedWorkspace,
      projects: seedProjects,
      projectTemplates: seedProjectTemplates,
    })
    const principal = {
      userId: config.userId,
      actorId: context.actorId,
      email: 'qualification@example.test',
      workspaceId: item.workspaceId,
    }
    store.seedMembership(principal, {
      userId: config.userId,
      projectId: item.projectId,
      role: 'coordinator',
    })
    const workflow = new HostedWorkflow(store, new MemoryObjectStore())
    const published = {
      ...item,
      status: 'published',
      visibility: 'public',
      rights: {
        ...item.rights,
        rightsHolder: 'Synthetic collective',
        publicationAllowed: true,
        consentStatus: 'granted',
      },
    }
    await store.insertItem(principal.userId, published, createPublicItemProjection(published), {})
    assert.equal((await workflow.getPublicItem(published.id)).id, published.id)
    const edited = await workflow.upsertPoolItem(principal, published.id, {
      ...poolPayloadFor(published, { shareExactLocations: true }),
      projectId: published.projectId,
      expectedRevision: published.revision,
      rights: { ...published.rights, ...change },
    })
    for (const [key, value] of Object.entries(change)) assert.equal(edited.item.rights[key], value)
    await assert.rejects(
      workflow.getPublicItem(published.id),
      { statusCode: 404, code: 'item_not_found' },
      'Item remains publicly readable after ' + reason,
    )
  })
}

test('Public map rejects private titles and IDs', () => {
  const source = {
    ...item,
    visibility: 'private',
    status: 'published',
    rights: { ...item.rights, publicationAllowed: true, consentStatus: 'granted' },
  }
  assert.ok(itemsToFeatureCollection([source], 'exact').features.length)
  assert.deepEqual(itemsToFeatureCollection([source], 'public').features, [])
  assert.ok(
    itemsToFeatureCollection([{ ...source, visibility: 'public' }], 'public').features.length,
  )
})

test('Private revisions, copied prose and rights notes stay out of transfers', () => {
  const record = {
    ...item.listeningRecords[0],
    id: 'v1',
    visibility: 'public',
    body: 'Earlier synthetic version',
  }
  const revision = {
    ...record,
    id: 'v2',
    visibility: 'private',
    revisesRecordId: record.id,
    body: 'Private correction',
  }
  const source = {
    ...item,
    summary: record.body,
    listeningRecords: [record, revision],
    rights: { ...item.rights, notes: 'Registry only' },
  }
  assert.equal(
    createPublicItemProjection({ ...source, listeningRecords: [record] }).listeningRecords.length,
    1,
  )
  for (const transfer of [
    createPublicItemProjection(source),
    poolPayloadFor(source, policy),
    poolPayloadFor(source, { shareExactLocations: true }),
  ]) {
    assert.doesNotMatch(
      JSON.stringify(transfer),
      /Earlier synthetic version|Private correction|Registry only/,
    )
  }
  assert.equal(source.listeningRecords.length, 2)
})
