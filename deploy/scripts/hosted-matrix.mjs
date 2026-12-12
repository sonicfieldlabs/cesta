// Synthetic, disposable, single-project fixture only. Publishes and then withdraws the smoke Item.
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { base, stateFile } from './smoke-config.mjs'

const state = JSON.parse(await readFile(stateFile, 'utf8'))
const admin = state.token
const key = () => randomBytes(32).toString('hex')
async function check(path, status, token, body, method = body ? 'POST' : 'GET', headers = {}) {
  const bytes = Buffer.isBuffer(body)
  const response = await fetch(base.origin + '/api/v1' + path, {
    method,
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
    headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'content-type': bytes ? 'application/octet-stream' : 'application/json' } : {}),
      ...headers,
    },
    body: bytes ? body : JSON.stringify(body),
  })
  const raw = Buffer.from(await response.arrayBuffer())
  const value = response.headers.get('content-type')?.includes('json')
    ? JSON.parse(raw.toString())
    : raw
  const label =
    method + ' ' + path.replace(/workshop-codes\/.+/u, 'workshop-codes/[redacted]').split('?')[0]
  console.log(label, response.status)
  assert.equal(response.status, status, label + ' ' + (value?.error?.code ?? ''))
  return { data: value.data ?? value, headers: response.headers }
}
const itemPath = '/items/' + encodeURIComponent(state.itemId)
const get = async (...args) => (await check(...args)).data
let fixture = await get(itemPath, 200, admin)
assert.equal(fixture.title, 'Disposable hosted render smoke')
assert.equal(fixture.status, 'draft')
const projectId = fixture.projectId
const project = '/projects/' + encodeURIComponent(projectId)
const codes = project + '/workshop-codes'
await check('/projects', 401)
await check('/projects', 200, admin)
await check('/openapi.json', 200)
assert.equal((await get('/pool/info', 200)).mode, 'shared-pool')
await check('/items?projectId=' + encodeURIComponent(projectId), 200, admin)
const template = await get(project + '/template', 200, admin)
const settings = {
  expectedRevision: template.revision,
  ...Object.fromEntries(
    [
      'name',
      'fields',
      'allowedGeometryTypes',
      'defaultLocationPrivacy',
      'publicationRequiresConsent',
      'publicationRequiresRightsHolder',
    ].map((k) => [k, template[k]]),
  ),
}
await check(project + '/template', 200, admin, settings, 'PATCH')
await check(project + '/template', 409, admin, settings, 'PATCH')
const failedRetry = '/jobs/' + encodeURIComponent(state.renderJobId) + '/retry'
await check(failedRetry, 409, admin, undefined, 'POST')
await check('/activities?projectId=' + encodeURIComponent(projectId), 200, admin)
await check('/items', 400, admin, { projectId })
const { code } = await get(codes, 201, admin, { maxUses: 4 })
const join = { code, displayName: 'Participant', deviceKey: key() }
const participant = await get('/pool/join', 201, null, join)
assert.equal(participant.role, 'contributor')
const again = await get('/pool/join', 201, null, join)
assert.equal(again.principal.userId, participant.principal.userId)
const member = again.sessionToken
await check(codes, 403, member, {})
await check(project + '/template', 403, member, settings, 'PATCH')
const syncId = 'urn:uuid:01990a00-0000-7000-8000-' + key().slice(0, 12)
const syncPath = '/pool/items/' + encodeURIComponent(syncId)
const change = {
  projectId,
  title: 'Sync receipt',
  summary: 'Synthetic',
  visibility: 'project',
  language: 'en',
  tags: [],
  locations: [],
  rights: { consentStatus: 'pending', publicationAllowed: false },
}
const receipt = await get(syncPath, 201, member, change, 'PUT')
assert.equal((await get(syncPath, 200, member, change, 'PUT')).revision, receipt.revision)
await check(syncPath, 409, member, { ...change, title: 'Conflict' }, 'PUT')
const bulk = {
  items: [{ itemId: syncId, expectedRevision: receipt.revision }],
  addTags: ['verified'],
}
await check('/items/bulk-metadata', 200, admin, bulk)
await check('/items/bulk-metadata', 409, admin, bulk)
await check(codes + '/' + code, 204, admin, undefined, 'DELETE')
await check('/pool/join', 404, null, join)
const viewerKey = key()
async function invite(role) {
  const { token } = await get(project + '/invitations', 201, admin, {
    email: role + '-' + key().slice(0, 8) + '@example.test',
    role,
  })
  return (
    await get('/auth/invitations/accept', 201, null, {
      token,
      displayName: role,
      deviceKey: role === 'viewer' ? viewerKey : key(),
    })
  ).sessionToken
}
await invite('viewer')
const facilitator = await invite('facilitator')
const device = { projectId, deviceKey: viewerKey }
await check('/auth/sessions/renew', 401, null, { projectId, deviceKey: key() })
const renewed = await get('/auth/sessions/renew', 201, null, device)
assert.equal(renewed.role, 'viewer')
await check('/items', 403, renewed.sessionToken, { projectId, title: 'Denied' })
await check('/auth/session', 204, renewed.sessionToken, device, 'DELETE')
await check('/projects', 401, renewed.sessionToken)
await check('/auth/sessions/renew', 401, null, device)
const viewer2 = await invite('viewer')
await check(project + '/audit-events', 403, viewer2)
await check(itemPath + '/export', 403, viewer2)
await check(itemPath + '/export', 200, admin)
const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
assert.deepEqual((await get('/research/mcp', 200, admin, rpc)).result.tools, [])
assert.equal(
  (
    await get('/research/mcp', 200, admin, {
      ...rpc,
      method: 'tools/call',
      params: { name: 'cesta.get_item', arguments: { itemId: fixture.id } },
    })
  ).error.code,
  -32602,
)
const publicItem = '/public' + itemPath
await check(publicItem, 404)
const photo = tinyJpegWithExif()
fixture = await get(
  itemPath +
    '/attachments?filename=test.jpg&mimeType=image/jpeg&visibility=public&altText=Test&expectedRevision=' +
    fixture.revision,
  201,
  admin,
  photo,
)
const attachmentPath = itemPath + '/attachments/' + encodeURIComponent(fixture.attachments[0].id)
fixture = await get(
  attachmentPath,
  200,
  admin,
  { expectedRevision: fixture.revision, caption: 'Synthetic image' },
  'PATCH',
)
const file = '/attachments/' + encodeURIComponent(fixture.attachments[0].id) + '/content'
await check('/public' + file, 404)
await check(file, 200, admin)
const revise = () => ({ expectedRevision: fixture.revision })
fixture = await get(itemPath + '/submit', 200, admin, revise())
await check(itemPath + '/reviews', 403, member, { ...revise(), decision: 'approved' })
fixture = await get(itemPath + '/reviews', 200, facilitator, { ...revise(), decision: 'approved' })
await check(itemPath + '/publication', 403, facilitator, revise())
fixture = await get(itemPath + '/publication', 200, admin, revise())
const pub = await get(publicItem, 200)
assert(!/Private fixture holder|objects\/sha256|ownerUserId|test\.jpg/u.test(JSON.stringify(pub)))
assert(!(await get('/public' + file, 200)).includes('GPSLatitude'))
const assetPath = (id) => '/public/assets/' + encodeURIComponent(id) + '/content'
const preview = fixture.audioAssets.find((a) => a.role === 'web_preview')
const media = assetPath(preview.id)
const bytes = await get(media, 200)
assert.equal(createHash('sha256').update(bytes).digest('hex'), preview.sha256)
const range = { range: 'bytes=0-3' }
const partial = await check(media, 206, null, undefined, 'GET', range)
assert.deepEqual(partial.data, bytes.subarray(0, 4))
assert.equal(partial.headers.get('content-range'), 'bytes 0-3/' + bytes.length)
await check(media, 416, null, undefined, 'GET', { range: 'bytes=999999999-' })
await check(assetPath(state.originalId), 404)
const exports = [
  '',
  '/items',
  '/dataset.json',
  '/items.csv',
  '/locations.geojson',
  '/dataset.zip',
].map((s) => '/public' + project + s)
for (const route of exports.slice(0, -1)) await check(route, 200)
const zip = await check(exports.at(-1), 200)
const tag = { 'if-none-match': zip.headers.get('etag') }
assert.equal(
  tag['if-none-match'],
  '"sha256-' + createHash('sha256').update(zip.data).digest('hex') + '"',
)
await check(exports.at(-1), 304, null, undefined, 'GET', tag)
const withdraw = '/pool' + itemPath + '/withdrawal'
await check(withdraw, 403, viewer2, { projectId, ...revise() })
await check(withdraw, 200, admin, { projectId, ...revise() })
await check(withdraw, 409, admin, { projectId, ...revise() })
for (const route of [publicItem, media, '/public' + file, ...exports])
  await check(route, 404, null, undefined, 'GET', { ...range, ...tag })
fixture = await get(itemPath, 200, admin)
await check(
  attachmentPath + '?expectedRevision=' + fixture.revision,
  200,
  admin,
  undefined,
  'DELETE',
)
await check(file, 403, admin)
await check('/public' + file, 404)
await check(project + '/audit-events', 200, admin)
await check('/auth/session', 204, member, undefined, 'DELETE')
console.log('Hosted role and publication matrix passed')

function tinyJpegWithExif() {
  const segment = (marker, payload) => {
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
