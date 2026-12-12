import { createHash } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { createStableId, type Item, type ProjectRole } from '@cesta/domain'
import { serializeItemSidecar, verifyStaticPublicDatasetArchive } from '@cesta/export'
import {
  hashOpaqueToken,
  HostedWorkflow,
  InMemoryHostedStore,
  MemoryObjectStore,
  type InvitationRecord,
} from '@cesta/server'
import { seedProjects, seedWorkspace } from '@cesta/testing'
import { buildServer } from '../src/server.js'

const project = seedProjects[0]!
const store = new InMemoryHostedStore({ workspace: seedWorkspace, projects: [project] })
const objectStore = new MemoryObjectStore()
let tick = Date.parse('2026-08-10T12:00:00.000Z')
const workflow = new HostedWorkflow(store, objectStore, {
  clock: () => new Date((tick += 1_000)),
})
const server = buildServer({ workflow })
afterAll(async () => server.close())

const invitations = new Map<ProjectRole, string>()
for (const [index, role] of (
  ['coordinator', 'facilitator', 'contributor', 'viewer'] as const
).entries()) {
  const token = `cesta_invite_${role}_${'x'.repeat(40)}`
  invitations.set(role, token)
  const invitation: InvitationRecord = {
    id: createStableId(Date.parse('2026-08-10T10:00:00.000Z') + index),
    workspaceId: seedWorkspace.id,
    projectId: project.id,
    email: `${role}@example.test`,
    role,
    tokenHash: hashOpaqueToken(token),
    expiresAt: '2026-08-17T10:00:00.000Z',
    createdAt: '2026-08-10T10:00:00.000Z',
  }
  store.seedInvitation(invitation)
}

async function accept(role: ProjectRole): Promise<string> {
  const response = await server.inject({
    method: 'POST',
    url: '/api/v1/auth/invitations/accept',
    payload: {
      token: invitations.get(role),
      displayName: role,
      locale: 'en',
    },
  })
  expect(response.statusCode).toBe(201)
  return response.json().data.sessionToken as string
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` }
}

// Synthetic JPEG structure with an EXIF block that names a location.
function tinyJpegWithExif(): Buffer {
  const segment = (marker: number, payload: Buffer) => {
    const header = Buffer.from([0xff, marker, 0, 0])
    header.writeUInt16BE(payload.length + 2, 2)
    return Buffer.concat([header, payload])
  }
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe1, Buffer.from('Exif\0\0GPSLatitude 6.2442', 'latin1')),
    segment(0xc0, Buffer.from([8, 0, 2, 0, 3, 1, 1, 0x11, 0])),
    segment(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0xd9]),
  ])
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
    chunk('IDAT', Buffer.from([1])),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function tinyWave(): Buffer {
  const sampleData = Buffer.from([0, 0, 1, 0])
  const wave = Buffer.alloc(44 + sampleData.byteLength)
  wave.write('RIFF', 0, 'ascii')
  wave.writeUInt32LE(wave.byteLength - 8, 4)
  wave.write('WAVE', 8, 'ascii')
  wave.write('fmt ', 12, 'ascii')
  wave.writeUInt32LE(16, 16)
  wave.writeUInt16LE(1, 20)
  wave.writeUInt16LE(1, 22)
  wave.writeUInt32LE(8_000, 24)
  wave.writeUInt32LE(16_000, 28)
  wave.writeUInt16LE(2, 32)
  wave.writeUInt16LE(16, 34)
  wave.write('data', 36, 'ascii')
  wave.writeUInt32LE(sampleData.byteLength, 40)
  sampleData.copy(wave, 44)
  return wave
}

describe('Cesta Milestones 5–7 hosted workflow', () => {
  it('serves health and a complete OpenAPI 3.1 contract', async () => {
    const health = await server.inject({ method: 'GET', url: '/api/v1/health' })
    expect(health.statusCode).toBe(200)
    expect(health.json()).toEqual({ status: 'ok', service: 'cesta-api' })

    const contract = await server.inject({ method: 'GET', url: '/api/v1/openapi.json' })
    expect(contract.statusCode).toBe(200)
    expect(contract.json()).toMatchObject({
      openapi: '3.1.0',
      paths: {
        '/auth/invitations/accept': {},
        '/research/mcp': {},
        '/items/{itemId}/assets/uploads': {},
        '/items/{itemId}/reviews': {},
        '/items/{itemId}/publication': {},
        '/items/{itemId}/edit-recipes': {},
        '/items/{itemId}/edit-recipes/{recipeId}/render': {},
        '/items/bulk-metadata': {},
        '/public/projects/{projectId}': {},
        '/public/projects/{projectId}/dataset.zip': {},
        '/public/assets/{assetId}/content': {},
        '/projects/{projectId}/template': {},
        '/activities': {},
        '/jobs/{jobId}/retry': {},
        '/assets/{assetId}/content': {},
      },
    })
  })

  it('preserves Fastify client error status codes', async () => {
    const malformed = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/invitations/accept',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    })
    expect(malformed.statusCode).toBe(400)
    expect(malformed.json().error.code).toBe('invalid_request')

    const unsupported = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/invitations/accept',
      headers: { 'content-type': 'application/x-unknown' },
      payload: 'unsupported',
    })
    expect(unsupported.statusCode).toBe(415)
  })

  it('enforces invite-only upload, review, publication, privacy, and sidecar parity', async () => {
    const unauthenticated = await server.inject({
      method: 'GET',
      url: `/api/v1/items?projectId=${encodeURIComponent(project.id)}`,
    })
    expect(unauthenticated.statusCode).toBe(401)

    const [coordinatorToken, facilitatorToken, contributorToken, viewerToken] = await Promise.all([
      accept('coordinator'),
      accept('facilitator'),
      accept('contributor'),
      accept('viewer'),
    ])

    const disabledResearch = await server.inject({
      method: 'POST',
      url: '/api/v1/research/mcp',
      headers: auth(coordinatorToken),
      payload: { jsonrpc: '2.0', id: 9, method: 'tools/list' },
    })
    expect(disabledResearch.statusCode).toBe(200)
    expect(disabledResearch.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 9,
      result: { tools: [] },
    })

    const replayedInvite = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/invitations/accept',
      payload: {
        token: invitations.get('contributor'),
        displayName: 'replayed',
      },
    })
    expect(replayedInvite.statusCode).toBe(400)
    expect(replayedInvite.json().error.code).toBe('invalid_invitation')

    const templateResponse = await server.inject({
      method: 'GET',
      url: `/api/v1/projects/${encodeURIComponent(project.id)}/template`,
      headers: auth(coordinatorToken),
    })
    expect(templateResponse.statusCode).toBe(200)
    const template = templateResponse.json().data
    const templateUpdate = await server.inject({
      method: 'PATCH',
      url: `/api/v1/projects/${encodeURIComponent(project.id)}/template`,
      headers: auth(coordinatorToken),
      payload: {
        expectedRevision: template.revision,
        name: { en: 'Field record', es: 'Registro de campo' },
        fields: template.fields.map((field: { key: string }) =>
          ['activityId', 'municipality'].includes(field.key)
            ? { ...field, requirement: 'submission', visible: true }
            : field,
        ),
        allowedGeometryTypes: template.allowedGeometryTypes,
        defaultLocationPrivacy: template.defaultLocationPrivacy,
        publicationRequiresConsent: true,
        publicationRequiresRightsHolder: true,
      },
    })
    expect(templateUpdate.statusCode).toBe(200)
    expect(templateUpdate.json().data.name).toEqual({
      en: 'Field record',
      es: 'Registro de campo',
    })

    const activityResponse = await server.inject({
      method: 'POST',
      url: '/api/v1/activities',
      headers: auth(facilitatorToken),
      payload: {
        projectId: project.id,
        title: { en: 'Recorder walk', es: 'Caminata con grabadora' },
        municipality: 'Jericó',
        placeLabel: 'Jericó, Antioquia',
        defaultTags: ['recorder-folder', 'walk'],
        defaultVisibility: 'project',
      },
    })
    expect(activityResponse.statusCode).toBe(201)
    const activityId = activityResponse.json().data.id as string

    const createdResponse = await server.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: auth(contributorToken),
      payload: {
        projectId: project.id,
        activityId,
        title: 'Milestone 5 field recording',
        summary: 'A private original with a deliberately distinct public location.',
        visibility: 'project',
        language: 'en',
        tags: ['field', 'acceptance'],
        locations: [
          {
            role: 'capture',
            label: 'Restricted field site',
            geometry: { type: 'Point', coordinates: [-75.5, 6.2] },
            publicGeometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [-74.1, 6.9],
                  [-73.9, 6.9],
                  [-73.9, 7.1],
                  [-74.1, 7.1],
                  [-74.1, 6.9],
                ],
              ],
            },
            source: 'manual',
            privacy: 'area_only',
            notes: 'restricted exact-location note',
          },
        ],
        rights: {
          rightsHolder: 'Field recordist collective',
          consentStatus: 'granted',
          publicationAllowed: true,
          publicLocationPolicy: 'area_only',
        },
      },
    })
    expect(createdResponse.statusCode).toBe(201)
    let item = createdResponse.json().data as Item
    expect(item.status).toBe('draft')
    expect(item.tags).toEqual(
      expect.arrayContaining(['field', 'acceptance', 'recorder-folder', 'walk']),
    )
    expect(item.customFields['cesta:municipality']).toBe('Jericó')
    expect(item.provenance['/activityId']).toMatchObject({
      source: 'inherited',
      inheritedFromId: activityId,
    })

    const wave = tinyWave()
    const sha256 = createHash('sha256').update(wave).digest('hex')
    const uploadResponse = await server.inject({
      method: 'POST',
      url: `/api/v1/items/${encodeURIComponent(item.id)}/assets/uploads`,
      headers: auth(contributorToken),
      payload: {
        originalFilename: '../../FIELD Ω.WAV',
        declaredMimeType: 'audio/wav',
        sizeBytes: wave.byteLength,
        sha256,
      },
    })
    expect(uploadResponse.statusCode).toBe(201)
    const uploadId = uploadResponse.json().data.id as string
    expect(uploadResponse.json().data.originalFilename).toBe('FIELD Ω.WAV')

    const partResponse = await server.inject({
      method: 'POST',
      url: `/api/v1/uploads/${encodeURIComponent(uploadId)}/parts?partNumber=1`,
      headers: {
        ...auth(contributorToken),
        'content-type': 'application/octet-stream',
      },
      payload: wave,
    })
    expect(partResponse.statusCode).toBe(201)
    expect(partResponse.json().data).toMatchObject({ sizeBytes: wave.byteLength, sha256 })

    const completeResponse = await server.inject({
      method: 'POST',
      url: `/api/v1/uploads/${encodeURIComponent(uploadId)}/complete`,
      headers: auth(contributorToken),
    })
    expect(completeResponse.statusCode).toBe(200)
    item = completeResponse.json().data as Item
    expect(item.audioAssets).toHaveLength(1)
    expect(item.audioAssets[0]).toMatchObject({
      role: 'original',
      sha256,
      ingestStatus: 'processing',
    })
    expect(item.audioAssets[0]!.storageUri).toMatch(/^objects\/sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/)
    const assetId = item.audioAssets[0]!.id

    const recipeResponse = await server.inject({
      method: 'POST',
      url: `/api/v1/items/${encodeURIComponent(item.id)}/edit-recipes`,
      headers: auth(contributorToken),
      payload: {
        expectedRevision: item.revision,
        sourceAssetId: assetId,
        name: 'Hosted excerpt',
        operations: [
          { type: 'trim', startMs: 0, endMs: 1 },
          { type: 'gain', db: -3 },
        ],
        output: {
          container: 'wav',
          sampleRatePolicy: 'preserve',
          channelPolicy: 'mono',
        },
      },
    })
    expect(recipeResponse.statusCode).toBe(200)
    const recipe = recipeResponse.json().data
    expect(recipe).toMatchObject({ version: 1, sourceAssetId: assetId })

    const renderResponse = await server.inject({
      method: 'POST',
      url: `/api/v1/items/${encodeURIComponent(item.id)}/edit-recipes/${encodeURIComponent(recipe.id)}/render`,
      headers: auth(contributorToken),
    })
    expect(renderResponse.statusCode).toBe(200)
    expect(renderResponse.json().data.job).toMatchObject({
      type: 'render_edit_recipe',
      state: 'queued',
    })
    const editedItemResponse = await server.inject({
      method: 'GET',
      url: `/api/v1/items/${encodeURIComponent(item.id)}`,
      headers: auth(contributorToken),
    })
    item = editedItemResponse.json().data as Item
    expect(item.editRecipes).toEqual([expect.objectContaining({ id: recipe.id, version: 1 })])

    const queued = await store.claimNextJob(
      'acceptance-worker',
      new Date(tick + 1_000).toISOString(),
    )
    expect(queued?.job).toMatchObject({ state: 'running', type: 'validate_audio' })
    await store.settleJob({
      ...queued!.job,
      state: 'failed',
      errorCode: 'fixture_failure',
      errorMessage: 'Controlled processing failure.',
      completedAt: new Date(tick + 1_500).toISOString(),
    })
    const retryResponse = await server.inject({
      method: 'POST',
      url: `/api/v1/jobs/${encodeURIComponent(queued!.job.id)}/retry`,
      headers: auth(coordinatorToken),
    })
    expect(retryResponse.statusCode).toBe(200)
    expect(retryResponse.json().data.job).toMatchObject({
      state: 'queued',
      attemptCount: 1,
    })
    expect(retryResponse.json().data.job).not.toHaveProperty('errorCode')

    const attachmentsUrl = `/api/v1/items/${encodeURIComponent(item.id)}/attachments`
    const jpeg = tinyJpegWithExif()
    const wrongType = await server.inject({
      method: 'POST',
      url: `${attachmentsUrl}?expectedRevision=${item.revision}&filename=a.png&mimeType=image/png`,
      headers: { ...auth(contributorToken), 'content-type': 'application/octet-stream' },
      payload: jpeg,
    })
    expect(wrongType.statusCode).toBe(422)
    const svg = await server.inject({
      method: 'POST',
      url: `${attachmentsUrl}?expectedRevision=${item.revision}&filename=a.svg&mimeType=image/svg%2Bxml`,
      headers: { ...auth(contributorToken), 'content-type': 'application/octet-stream' },
      payload: Buffer.from('<svg/>'),
    })
    expect(svg.statusCode).toBe(400)
    const viewerCannotAttach = await server.inject({
      method: 'POST',
      url: `${attachmentsUrl}?expectedRevision=${item.revision}&filename=a.jpg&mimeType=image/jpeg`,
      headers: { ...auth(viewerToken), 'content-type': 'application/octet-stream' },
      payload: jpeg,
    })
    expect(viewerCannotAttach.statusCode).toBe(403)

    const publicPhoto = await server.inject({
      method: 'POST',
      url:
        `${attachmentsUrl}?expectedRevision=${item.revision}&filename=${encodeURIComponent('Río.jpg')}` +
        `&mimeType=image/jpeg&visibility=public&altText=River&sha256=${createHash('sha256').update(jpeg).digest('hex')}`,
      headers: { ...auth(contributorToken), 'content-type': 'application/octet-stream' },
      payload: jpeg,
    })
    expect(publicPhoto.statusCode).toBe(201)
    item = publicPhoto.json().data as Item
    const photo = item.attachments![0]!
    expect(photo).toMatchObject({
      kind: 'image',
      originalFilename: 'Río.jpg',
      mimeType: 'image/jpeg',
      visibility: 'public',
      exifStripped: true,
      width: 3,
      height: 2,
    })
    expect(photo.fileSizeBytes).toBeLessThan(jpeg.length)

    const projectSketch = await server.inject({
      method: 'POST',
      url: `${attachmentsUrl}?expectedRevision=${item.revision}&filename=map.png&mimeType=image/png&kind=sketch`,
      headers: { ...auth(contributorToken), 'content-type': 'application/octet-stream' },
      payload: tinyPng(),
    })
    expect(projectSketch.statusCode).toBe(201)
    item = projectSketch.json().data as Item
    const sketch = item.attachments![1]!
    expect(sketch).toMatchObject({ kind: 'sketch', visibility: 'project', order: 1 })

    const storedPhoto = await server.inject({
      method: 'GET',
      url: `/api/v1/attachments/${encodeURIComponent(photo.id)}/content`,
      headers: auth(coordinatorToken),
    })
    expect(storedPhoto.statusCode).toBe(200)
    expect(storedPhoto.headers['content-type']).toBe('image/jpeg')
    expect(storedPhoto.rawPayload.toString('latin1')).not.toContain('GPSLatitude')
    expect(createHash('sha256').update(storedPhoto.rawPayload).digest('hex')).toBe(photo.sha256)
    const viewerCannotRead = await server.inject({
      method: 'GET',
      url: `/api/v1/attachments/${encodeURIComponent(photo.id)}/content`,
      headers: auth(viewerToken),
    })
    expect(viewerCannotRead.statusCode).toBe(403)
    const notYetPublic = await server.inject({
      method: 'GET',
      url: `/api/v1/public/attachments/${encodeURIComponent(photo.id)}/content`,
    })
    expect(notYetPublic.statusCode).toBe(404)

    const renamedSketch = await server.inject({
      method: 'PATCH',
      url: `${attachmentsUrl}/${encodeURIComponent(sketch.id)}`,
      headers: auth(contributorToken),
      payload: { expectedRevision: item.revision, caption: 'Route sketch' },
    })
    expect(renamedSketch.statusCode).toBe(200)
    item = renamedSketch.json().data as Item
    expect(item.attachments![1]).toMatchObject({ caption: 'Route sketch', visibility: 'project' })

    const submittedResponse = await server.inject({
      method: 'POST',
      url: `/api/v1/items/${encodeURIComponent(item.id)}/submit`,
      headers: auth(contributorToken),
      payload: { expectedRevision: item.revision },
    })
    expect(submittedResponse.statusCode).toBe(200)
    item = submittedResponse.json().data as Item
    expect(item.status).toBe('submitted')

    const contributorCannotReview = await server.inject({
      method: 'POST',
      url: `/api/v1/items/${encodeURIComponent(item.id)}/reviews`,
      headers: auth(contributorToken),
      payload: { expectedRevision: item.revision, decision: 'approved' },
    })
    expect(contributorCannotReview.statusCode).toBe(403)

    const reviewedResponse = await server.inject({
      method: 'POST',
      url: `/api/v1/items/${encodeURIComponent(item.id)}/reviews`,
      headers: auth(facilitatorToken),
      payload: {
        expectedRevision: item.revision,
        decision: 'approved',
        note: 'Rights and public geometry reviewed.',
      },
    })
    expect(reviewedResponse.statusCode).toBe(200)
    item = reviewedResponse.json().data as Item
    expect(item.status).toBe('reviewed')

    const facilitatorCannotPublish = await server.inject({
      method: 'POST',
      url: `/api/v1/items/${encodeURIComponent(item.id)}/publication`,
      headers: auth(facilitatorToken),
      payload: { expectedRevision: item.revision },
    })
    expect(facilitatorCannotPublish.statusCode).toBe(403)

    const publishedResponse = await server.inject({
      method: 'POST',
      url: `/api/v1/items/${encodeURIComponent(item.id)}/publication`,
      headers: auth(coordinatorToken),
      payload: { expectedRevision: item.revision },
    })
    expect(publishedResponse.statusCode).toBe(200)
    item = publishedResponse.json().data as Item
    expect(item).toMatchObject({ status: 'published', visibility: 'public' })

    const publicItem = await server.inject({
      method: 'GET',
      url: `/api/v1/public/items/${encodeURIComponent(item.id)}`,
    })
    expect(publicItem.json().data.attachments).toEqual([
      expect.objectContaining({ id: photo.id, altText: 'River' }),
    ])
    expect(JSON.stringify(publicItem.json().data)).not.toContain('Río.jpg')
    const publicPhotoBytes = await server.inject({
      method: 'GET',
      url: `/api/v1/public/attachments/${encodeURIComponent(photo.id)}/content`,
    })
    expect(publicPhotoBytes.statusCode).toBe(200)
    expect(publicPhotoBytes.headers['content-disposition']).toBe('inline')
    expect(publicPhotoBytes.headers['x-content-type-options']).toBe('nosniff')
    expect(publicPhotoBytes.rawPayload.toString('latin1')).not.toContain('GPSLatitude')
    const publicSketch = await server.inject({
      method: 'GET',
      url: `/api/v1/public/attachments/${encodeURIComponent(sketch.id)}/content`,
    })
    expect(publicSketch.statusCode).toBe(404)

    const viewerItemResponse = await server.inject({
      method: 'GET',
      url: `/api/v1/items/${encodeURIComponent(item.id)}`,
      headers: auth(viewerToken),
    })
    expect(viewerItemResponse.statusCode).toBe(200)
    const viewerJson = viewerItemResponse.json().data
    expect(viewerJson).not.toHaveProperty('ownerUserId')
    expect(viewerJson.locations[0]).not.toHaveProperty('geometry')
    expect(viewerJson.locations[0]).not.toHaveProperty('notes')
    expect(JSON.stringify(viewerJson)).not.toContain('-75.5')
    expect(JSON.stringify(viewerJson)).not.toContain('objects/sha256')
    expect(viewerJson.audioAssets).toEqual([])

    const viewerExactFilter = await server.inject({
      method: 'GET',
      url: `/api/v1/items?projectId=${encodeURIComponent(project.id)}&bbox=-75.51,6.19,-75.49,6.21`,
      headers: auth(viewerToken),
    })
    expect(viewerExactFilter.statusCode).toBe(200)
    // A tiny viewport inside a broad public cell can match, but the response
    // still carries only the cell, never the private point.
    expect(viewerExactFilter.json().total).toBe(1)
    expect(JSON.stringify(viewerExactFilter.json())).not.toContain('"coordinates":[-75.5,6.2]')

    const acrossAntimeridian = await server.inject({
      method: 'GET',
      url: `/api/v1/items?projectId=${encodeURIComponent(project.id)}&bbox=170,-20,-170,-10`,
      headers: auth(coordinatorToken),
    })
    expect(acrossAntimeridian.statusCode).toBe(200)
    expect(acrossAntimeridian.json().total).toBe(0)
    const invertedLatitude = await server.inject({
      method: 'GET',
      url: `/api/v1/items?projectId=${encodeURIComponent(project.id)}&bbox=-76,7,-75,6`,
      headers: auth(coordinatorToken),
    })
    expect(invertedLatitude.statusCode).toBe(400)
    const aroundTheWorld = await server.inject({
      method: 'GET',
      url: `/api/v1/items?projectId=${encodeURIComponent(project.id)}&bbox=-80,-90,-170,90`,
      headers: auth(coordinatorToken),
    })
    expect(aroundTheWorld.json().total).toBe(1)

    const coordinatorExactFilter = await server.inject({
      method: 'GET',
      url: `/api/v1/items?projectId=${encodeURIComponent(project.id)}&bbox=-75.51,6.19,-75.49,6.21`,
      headers: auth(coordinatorToken),
    })
    expect(coordinatorExactFilter.statusCode).toBe(200)
    expect(coordinatorExactFilter.json().total).toBe(1)

    const captureRoleFilter = await server.inject({
      method: 'GET',
      url: `/api/v1/items?projectId=${encodeURIComponent(project.id)}&locationRole=capture`,
      headers: auth(viewerToken),
    })
    expect(captureRoleFilter.statusCode).toBe(200)
    expect(captureRoleFilter.json().total).toBe(1)

    const listeningRoleFilter = await server.inject({
      method: 'GET',
      url: `/api/v1/items?projectId=${encodeURIComponent(project.id)}&locationRole=listening`,
      headers: auth(viewerToken),
    })
    expect(listeningRoleFilter.statusCode).toBe(200)
    expect(listeningRoleFilter.json().total).toBe(0)

    const viewerAsset = await server.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeURIComponent(assetId)}/content`,
      headers: auth(viewerToken),
    })
    expect(viewerAsset.statusCode).toBe(403)

    const ownerAsset = await server.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeURIComponent(assetId)}/content`,
      headers: auth(contributorToken),
    })
    expect(ownerAsset.statusCode).toBe(200)
    expect(ownerAsset.rawPayload).toEqual(wave)

    for (const [range, start, end] of [
      ['bytes=0-3', 0, 3],
      ['bytes=20-', 20, wave.byteLength - 1],
      ['bytes=-4', wave.byteLength - 4, wave.byteLength - 1],
    ] as const) {
      const partial = await server.inject({
        method: 'GET',
        url: `/api/v1/assets/${encodeURIComponent(assetId)}/content`,
        headers: { ...auth(contributorToken), range },
      })
      expect(partial.statusCode).toBe(206)
      expect(partial.headers['accept-ranges']).toBe('bytes')
      expect(partial.headers['content-range']).toBe(`bytes ${start}-${end}/${wave.byteLength}`)
      expect(partial.rawPayload).toEqual(wave.subarray(start, end + 1))
    }
    const invalidRange = await server.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeURIComponent(assetId)}/content`,
      headers: { ...auth(contributorToken), range: `bytes=${wave.byteLength}-` },
    })
    expect(invalidRange.statusCode).toBe(416)
    expect(invalidRange.headers['content-range']).toBe(`bytes */${wave.byteLength}`)
    const unchanged = await server.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeURIComponent(assetId)}/content`,
      headers: {
        ...auth(contributorToken),
        range: 'bytes=9999-',
        'if-none-match': ownerAsset.headers.etag as string,
      },
    })
    expect(unchanged.statusCode).toBe(304)
    const changedIfRange = await server.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeURIComponent(assetId)}/content`,
      headers: { ...auth(contributorToken), range: 'bytes=0-3', 'if-range': '"older"' },
    })
    expect(changedIfRange.statusCode).toBe(200)
    expect(changedIfRange.rawPayload).toEqual(wave)
    const forbiddenRange = await server.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeURIComponent(assetId)}/content`,
      headers: { ...auth(viewerToken), range: 'bytes=0-3' },
    })
    expect(forbiddenRange.statusCode).toBe(403)

    const publicResponse = await server.inject({
      method: 'GET',
      url: `/api/v1/public/items/${encodeURIComponent(item.id)}`,
    })
    expect(publicResponse.statusCode).toBe(200)
    expect(JSON.stringify(publicResponse.json())).not.toContain('-75.5')
    expect(JSON.stringify(publicResponse.json())).not.toContain('objects/sha256')

    const publicProject = await server.inject({
      method: 'GET',
      url: `/api/v1/public/projects/${encodeURIComponent(project.id)}`,
    })
    expect(publicProject.statusCode).toBe(200)
    expect(publicProject.json().data.items).toHaveLength(1)
    expect(JSON.stringify(publicProject.json())).not.toContain('Restricted field site')
    expect(JSON.stringify(publicProject.json())).not.toContain('Field recordist collective')

    const publicItems = await server.inject({
      method: 'GET',
      url: `/api/v1/public/projects/${encodeURIComponent(project.id)}/items`,
    })
    expect(publicItems.statusCode).toBe(200)
    expect(publicItems.json().total).toBe(1)

    const publicCsv = await server.inject({
      method: 'GET',
      url: `/api/v1/public/projects/${encodeURIComponent(project.id)}/items.csv`,
    })
    expect(publicCsv.statusCode).toBe(200)
    expect(publicCsv.headers['content-type']).toContain('text/csv')
    expect(publicCsv.body).toContain(item.id)
    expect(publicCsv.body).not.toContain('Field recordist collective')

    const publicGeoJson = await server.inject({
      method: 'GET',
      url: `/api/v1/public/projects/${encodeURIComponent(project.id)}/locations.geojson`,
    })
    expect(publicGeoJson.statusCode).toBe(200)
    expect(JSON.stringify(publicGeoJson.json())).not.toContain('-75.5')

    const publicArchive = await server.inject({
      method: 'GET',
      url: `/api/v1/public/projects/${encodeURIComponent(project.id)}/dataset.zip`,
    })
    expect(publicArchive.statusCode).toBe(200)
    const verifiedDataset = await verifyStaticPublicDatasetArchive(publicArchive.rawPayload)
    expect(verifiedDataset.items.map((candidate) => candidate.id)).toEqual([item.id])
    const archiveTag = publicArchive.headers.etag as string
    expect(archiveTag).toBe(
      `"sha256-${createHash('sha256').update(publicArchive.rawPayload).digest('hex')}"`,
    )
    const unchangedArchive = await server.inject({
      method: 'GET',
      url: `/api/v1/public/projects/${encodeURIComponent(project.id)}/dataset.zip`,
      headers: { 'if-none-match': archiveTag },
    })
    expect(unchangedArchive.statusCode).toBe(304)
    // A tight limit on a second server over the same workflow: the third download is refused.
    const limited = buildServer({
      workflow,
      publicExportRateLimit: { maxRequests: 2, windowMs: 60_000 },
    })
    const zipUrl = `/api/v1/public/projects/${encodeURIComponent(project.id)}/dataset.zip`
    expect((await limited.inject({ method: 'GET', url: zipUrl })).statusCode).toBe(200)
    expect((await limited.inject({ method: 'GET', url: zipUrl })).statusCode).toBe(200)
    const refusedZip = await limited.inject({ method: 'GET', url: zipUrl })
    expect(refusedZip.statusCode).toBe(429)
    expect(Number(refusedZip.headers['retry-after'])).toBeGreaterThan(0)
    await limited.close()

    const originalIsNotPublic = await server.inject({
      method: 'GET',
      url: `/api/v1/public/assets/${encodeURIComponent(assetId)}/content`,
    })
    expect(originalIsNotPublic.statusCode).toBe(404)

    const fullItemResponse = await server.inject({
      method: 'GET',
      url: `/api/v1/items/${encodeURIComponent(item.id)}`,
      headers: auth(coordinatorToken),
    })
    const fullItem = fullItemResponse.json().data as Item
    const serverExport = await server.inject({
      method: 'GET',
      url: `/api/v1/items/${encodeURIComponent(item.id)}/export`,
      headers: auth(coordinatorToken),
    })
    expect(serverExport.statusCode).toBe(200)
    expect(serverExport.json()).toEqual(serializeItemSidecar(fullItem))

    const viewerExport = await server.inject({
      method: 'GET',
      url: `/api/v1/items/${encodeURIComponent(item.id)}/export`,
      headers: auth(viewerToken),
    })
    expect(viewerExport.statusCode).toBe(403)

    const withdrawal = {
      method: 'POST' as const,
      url: '/api/v1/pool/items/' + encodeURIComponent(item.id) + '/withdrawal',
      payload: { projectId: project.id, expectedRevision: fullItem.revision },
    }
    expect((await server.inject({ ...withdrawal, headers: auth(viewerToken) })).statusCode).toBe(
      403,
    )
    const receipt = await server.inject({ ...withdrawal, headers: auth(coordinatorToken) })
    expect(receipt.statusCode).toBe(200)
    expect(receipt.json().data).toMatchObject({ id: item.id, revision: fullItem.revision + 1 })
    expect(
      (await server.inject({ ...withdrawal, headers: auth(coordinatorToken) })).statusCode,
    ).toBe(409)
    const publicBase = '/api/v1/public/projects/' + encodeURIComponent(project.id)
    for (const url of [
      zipUrl,
      publicBase,
      publicBase + '/items',
      publicBase + '/locations.geojson',
      publicBase + '/items.csv',
      '/api/v1/public/items/' + encodeURIComponent(item.id),
      '/api/v1/public/attachments/' + encodeURIComponent(photo.id) + '/content',
      ...fullItem.audioAssets.map(
        (asset) => '/api/v1/public/assets/' + encodeURIComponent(asset.id) + '/content',
      ),
    ]) {
      const denied = await server.inject({
        method: 'GET',
        url,
        headers: { 'if-none-match': archiveTag, range: 'bytes=0-3' },
      })
      expect(denied.statusCode, url).toBe(404)
    }

    const audits = await server.inject({
      method: 'GET',
      url: `/api/v1/projects/${encodeURIComponent(project.id)}/audit-events`,
      headers: auth(coordinatorToken),
    })
    expect(audits.statusCode).toBe(200)
    const eventTypes = audits.json().data.map((event: { eventType: string }) => event.eventType)
    expect(eventTypes).toEqual(
      expect.arrayContaining([
        'item.created',
        'asset.original_preserved',
        'item.submitted',
        'review.approved',
        'publication.published',
        'project_template.updated',
        'activity.created',
        'job.retried',
      ]),
    )
  })

  it('supports LAN Shared Pool workshop join codes, participant sessions, and revocation', async () => {
    const poolStore = new InMemoryHostedStore({ workspace: seedWorkspace, projects: [project] })
    const poolWorkflow = new HostedWorkflow(poolStore, new MemoryObjectStore())
    const poolServer = buildServer({ workflow: poolWorkflow })
    try {
      const info = await poolServer.inject({ method: 'GET', url: '/api/v1/pool/info' })
      expect(info.statusCode).toBe(200)
      expect(info.json()).toMatchObject({
        service: 'cesta-api',
        mode: 'shared-pool',
        transport: 'http-lan',
      })

      const coordInviteToken = `cesta_invite_lan_coord_${'y'.repeat(32)}`
      poolStore.seedInvitation({
        id: createStableId(Date.now()),
        workspaceId: seedWorkspace.id,
        projectId: project.id,
        email: 'lan-coordinator@example.test',
        role: 'coordinator',
        tokenHash: hashOpaqueToken(coordInviteToken),
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        createdAt: new Date().toISOString(),
      })

      const coordAccepted = await poolServer.inject({
        method: 'POST',
        url: '/api/v1/auth/invitations/accept',
        payload: { token: coordInviteToken, displayName: 'Coordinator', locale: 'en' },
      })
      expect(coordAccepted.statusCode).toBe(201)
      const coordToken = coordAccepted.json().data.sessionToken as string

      const codeRes = await poolServer.inject({
        method: 'POST',
        url: `/api/v1/projects/${encodeURIComponent(project.id)}/workshop-codes`,
        headers: auth(coordToken),
        payload: { label: 'Field Soundwalk', expiresInHours: 4, maxUses: 15 },
      })
      expect(codeRes.statusCode).toBe(201)
      const code = codeRes.json().data.code as string
      expect(code).toMatch(/^CESTA-[A-Z0-9]{6}$/)

      // Participant joins with only the short workshop code + display name
      const joinRes = await poolServer.inject({
        method: 'POST',
        url: '/api/v1/pool/join',
        payload: { code, displayName: 'Workshop Listener', locale: 'es' },
      })
      expect(joinRes.statusCode).toBe(201)
      const joined = joinRes.json().data as {
        sessionToken: string
        projectId: string
        role: string
      }
      expect(joined.projectId).toBe(project.id)
      expect(joined.role).toBe('contributor')

      // Participant can push an item to the shared pool
      const createRes = await poolServer.inject({
        method: 'POST',
        url: '/api/v1/items',
        headers: auth(joined.sessionToken),
        payload: {
          projectId: project.id,
          title: 'Courtyard raindrop study',
          summary: 'Captured during LAN workshop',
          visibility: 'project',
          language: 'es',
        },
      })
      expect(createRes.statusCode).toBe(201)

      // Coordinator revokes the workshop code; further joins fail cleanly
      const revokeRes = await poolServer.inject({
        method: 'DELETE',
        url: `/api/v1/projects/${encodeURIComponent(project.id)}/workshop-codes/${encodeURIComponent(code)}`,
        headers: auth(coordToken),
      })
      expect(revokeRes.statusCode).toBe(204)

      const rejectedJoin = await poolServer.inject({
        method: 'POST',
        url: '/api/v1/pool/join',
        payload: { code, displayName: 'Late Arrival', locale: 'en' },
      })
      expect(rejectedJoin.statusCode).toBe(404)
    } finally {
      await poolServer.close()
    }
  })
})
