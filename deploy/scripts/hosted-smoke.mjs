import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

import { base, stateFile } from './smoke-config.mjs'

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function request(path, { token, method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(base.origin + path, {
    method,
    signal: AbortSignal.timeout(30000),
    redirect: 'error',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    ...(body ? { body: body instanceof Uint8Array ? body : JSON.stringify(body) } : {}),
  })
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`)
  return {
    data: response.headers.get('content-type')?.includes('json')
      ? JSON.parse(bytes.toString('utf8'))
      : bytes,
    response,
  }
}

function fixtureWave() {
  const samples = 8_000
  const bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8_000, 24)
  bytes.writeUInt32LE(16_000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(samples * 2, 40)
  for (let index = 0; index < samples; index += 1) {
    bytes.writeInt16LE(
      Math.round(8_000 * Math.sin((2 * Math.PI * 440 * index) / 8_000)),
      44 + index * 2,
    )
  }
  return bytes
}

async function waitForJob(token, jobId) {
  for (let attempt = 0; attempt < 90; attempt += 1) {
    const { data } = await request(`/api/v1/jobs/${encodeURIComponent(jobId)}`, { token })
    if (data.data.job.state === 'succeeded') return data.data.job
    if (data.data.job.state === 'failed') throw new Error(`${jobId}: ${data.data.job.errorMessage}`)
    await sleep(2_000)
  }
  throw new Error(`${jobId} did not finish within three minutes.`)
}

let state
try {
  state = JSON.parse(await readFile(stateFile, 'utf8'))
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

if (!state) {
  const invite = process.env.CESTA_BOOTSTRAP_INVITE_TOKEN
  if (!invite) throw new Error('CESTA_BOOTSTRAP_INVITE_TOKEN is required for the first smoke run.')
  const accepted = await request('/api/v1/auth/invitations/accept', {
    method: 'POST',
    body: { token: invite, displayName: 'Hosted smoke', locale: 'en' },
  })
  const token = accepted.data.data.sessionToken
  const projectId = accepted.data.data.projectId
  const activity = await request('/api/v1/activities', {
    token,
    method: 'POST',
    body: { projectId, title: { en: 'Fixture', es: 'Prueba' }, municipality: 'Fixture' },
  })
  const created = await request('/api/v1/items', {
    token,
    method: 'POST',
    body: {
      projectId,
      activityId: activity.data.data.id,
      title: 'Disposable hosted render smoke',
      summary: 'Synthetic WAV',
      visibility: 'project',
      rights: {
        rightsHolder: 'Private fixture holder',
        consentStatus: 'granted',
        publicationAllowed: true,
        downloadPolicy: 'preview_only',
        publicLocationPolicy: 'hidden',
      },
    },
  })
  const itemId = created.data.data.id
  const wave = fixtureWave()
  const uploaded = await request(`/api/v1/items/${encodeURIComponent(itemId)}/assets/uploads`, {
    token,
    method: 'POST',
    body: {
      originalFilename: 'hosted-smoke.wav',
      declaredMimeType: 'audio/wav',
      sizeBytes: wave.length,
      sha256: sha256(wave),
    },
  })
  const uploadId = uploaded.data.data.id
  await request(`/api/v1/uploads/${encodeURIComponent(uploadId)}/parts?partNumber=1`, {
    token,
    method: 'POST',
    body: wave,
    headers: { 'content-type': 'application/octet-stream' },
  })
  const completed = await request(`/api/v1/uploads/${encodeURIComponent(uploadId)}/complete`, {
    token,
    method: 'POST',
  })
  const originalId = completed.data.data.audioAssets[0].id
  let current
  for (let attempt = 0; attempt < 90; attempt += 1) {
    current = await request(`/api/v1/items/${encodeURIComponent(itemId)}`, { token })
    const fixture = current.data.data
    if (
      fixture.audioAssets[0]?.ingestStatus === 'ready' &&
      fixture.audioAssets[0]?.extractorName === 'ffprobe' &&
      fixture.audioAssets.some((a) => a.role === 'web_preview') &&
      fixture.customFields['cesta:derivatives']?.waveform_peaks
    )
      break
    await sleep(2_000)
  }
  if (
    !current.data.data.audioAssets.some((a) => a.role === 'web_preview') ||
    current.data.data.audioAssets[0]?.ingestStatus !== 'ready' ||
    current.data.data.audioAssets[0]?.extractorName !== 'ffprobe' ||
    !current.data.data.customFields['cesta:derivatives']?.waveform_peaks
  )
    throw new Error('The complete media pipeline did not finish.')
  const recipe = await request(`/api/v1/items/${encodeURIComponent(itemId)}/edit-recipes`, {
    token,
    method: 'POST',
    body: {
      expectedRevision: current.data.data.revision,
      sourceAssetId: originalId,
      name: 'Smoke excerpt',
      operations: [{ type: 'trim', startMs: 0, endMs: 500 }],
      output: { container: 'wav', sampleRatePolicy: 'preserve', channelPolicy: 'preserve' },
    },
  })
  const render = await request(
    `/api/v1/items/${encodeURIComponent(itemId)}/edit-recipes/${encodeURIComponent(recipe.data.data.id)}/render`,
    { token, method: 'POST' },
  )
  await waitForJob(token, render.data.data.job.id)
  state = {
    token,
    itemId,
    originalId,
    originalSha256: sha256(wave),
    renderJobId: render.data.data.job.id,
  }
  await writeFile(stateFile, JSON.stringify(state), { mode: 0o600, flag: 'wx' })
}

const item = (
  await request(`/api/v1/items/${encodeURIComponent(state.itemId)}`, { token: state.token })
).data.data
const original = item.audioAssets.find((asset) => asset.id === state.originalId)
const derivative = item.audioAssets.find((asset) => asset.role === 'edited_derivative')
if (original?.sha256 !== state.originalSha256 || !derivative)
  throw new Error('Original or derivative metadata is missing.')
if (derivative.sourceAssetId !== original.id || derivative.editRecipeId === undefined)
  throw new Error('Derivative provenance is incomplete.')
const source = await request('/api/v1/assets/' + encodeURIComponent(original.id) + '/content', {
  token: state.token,
})
if (sha256(source.data) !== state.originalSha256) throw new Error('Original bytes changed.')
const streamed = await request(`/api/v1/assets/${encodeURIComponent(derivative.id)}/content`, {
  token: state.token,
})
if (sha256(streamed.data) !== derivative.sha256)
  throw new Error('Rendered bytes do not match the stored checksum.')
const ranged = await request(`/api/v1/assets/${encodeURIComponent(derivative.id)}/content`, {
  token: state.token,
  headers: { range: 'bytes=0-3' },
})
if (ranged.response.status !== 206 || ranged.data.length !== 4)
  throw new Error('Hosted byte-range playback failed.')
console.log(
  JSON.stringify({
    status: 'ok',
    itemId: state.itemId,
    originalSha256: original.sha256,
    derivativeSha256: derivative.sha256,
    derivativeBytes: streamed.data.length,
  }),
)
