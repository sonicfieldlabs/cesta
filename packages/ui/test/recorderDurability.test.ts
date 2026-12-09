import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FieldRecorderSession,
  recoverStoredTake,
  type FieldTake,
} from '../src/features/recorder/recorderEngine.js'
import {
  appendStoredChunk,
  beginStoredTake,
  deleteStoredTake,
  listRecoverableTakes,
  pruneEmptyStoredTakes,
  readStoredTakeChunks,
  updateStoredTake,
} from '../src/features/recorder/takeStore.js'

/** A fake AudioWorkletNode port: the test plays the processor's side of the protocol. */
class FakePort {
  onmessage: ((event: { data: unknown }) => void) | null = null
  posted: unknown[] = []
  postMessage(message: unknown) {
    this.posted.push(message)
  }
  emit(data: unknown) {
    this.onmessage?.({ data })
  }
}

function pcm(frames: number, fill: number): Int16Array<ArrayBuffer> {
  const chunk = new Int16Array(new ArrayBuffer(frames * 2))
  chunk.fill(fill)
  return chunk
}

function sessionWithWorklet(issues: unknown[] = []): {
  session: FieldRecorderSession
  port: FakePort
} {
  const port = new FakePort()
  const session = new FieldRecorderSession({
    onMeter: () => undefined,
    onError: () => undefined,
    onStorageIssue: (issue) => issues.push(issue),
  })
  const internals = session as unknown as {
    stream: unknown
    workletNode: unknown
    context: unknown
  }
  internals.stream = { getTracks: () => [] }
  internals.context = { sampleRate: 8_000, close: async () => undefined }
  internals.workletNode = {
    port,
    disconnect: () => undefined,
  }
  port.onmessage = ({ data }) =>
    (session as unknown as { handleWorkletMessage(data: unknown): void }).handleWorkletMessage(data)
  return { session, port }
}

afterEach(() => {
  vi.restoreAllMocks()
})

async function stopPosted(port: FakePort): Promise<void> {
  await vi.waitFor(() => expect(port.posted.at(-1)).toEqual({ type: 'stop' }))
}

describe('take store', () => {
  it('keeps every flushed chunk and rebuilds a WAV take after an interruption', async () => {
    const id = `take-${Date.now()}-a`
    await beginStoredTake({
      id,
      startedAt: '2026-12-07T15:00:00.000Z',
      sampleRate: 8_000,
      channels: 1,
      micLabel: 'Test mic',
      markers: [],
      splOffsetDb: null,
      levelStats: null,
    })
    await appendStoredChunk(id, 0, 4, pcm(4, 100).buffer)
    await appendStoredChunk(id, 1, 4, pcm(4, -100).buffer)
    await updateStoredTake(id, {
      markers: [{ id: 'm1', offsetMs: 500, label: 'owl' }],
    })

    const recoverable = await listRecoverableTakes()
    const stored = recoverable.find((take) => take.id === id)
    expect(stored).toMatchObject({ status: 'recording', chunkCount: 2, totalFrames: 8 })

    const chunks = await readStoredTakeChunks(id)
    expect(chunks.map((chunk) => Array.from(chunk))).toEqual([
      [100, 100, 100, 100],
      [-100, -100, -100, -100],
    ])

    const take = await recoverStoredTake(stored!)
    expect(take).toMatchObject({
      takeId: id,
      durationMs: 1,
      sampleRate: 8_000,
      channels: 1,
      recovered: true,
      truncated: true,
      markers: [{ id: 'm1', offsetMs: 500, label: 'owl' }],
    })
    expect(take!.file.size).toBe(44 + 16)

    await deleteStoredTake(id)
    expect((await listRecoverableTakes()).some((entry) => entry.id === id)).toBe(false)
    expect(await readStoredTakeChunks(id)).toEqual([])
  })

  it('prunes takes that never received audio', async () => {
    const id = `take-${Date.now()}-empty`
    await beginStoredTake({
      id,
      startedAt: '2026-12-07T15:00:00.000Z',
      sampleRate: 48_000,
      channels: 2,
      micLabel: 'Test mic',
      markers: [],
      splOffsetDb: null,
      levelStats: null,
    })
    expect((await listRecoverableTakes()).some((entry) => entry.id === id)).toBe(false)
    expect(await pruneEmptyStoredTakes()).toBeGreaterThanOrEqual(1)
  })
})

describe('field recorder session durability', () => {
  it('persists chunks as they arrive and marks the copy stopped when the worklet answers', async () => {
    const { session, port } = sessionWithWorklet()
    await session.startRecording({ channels: 1, format: 'wav' })
    const takeId = session.getTakeId()
    expect(takeId).not.toBeNull()
    expect(port.posted[0]).toMatchObject({ type: 'record', channels: 1 })

    port.emit({ type: 'chunk', data: pcm(8, 7).buffer, frames: 8 })
    port.emit({ type: 'chunk', data: pcm(8, 9).buffer, frames: 8 })
    session.setTakeMarkers([{ id: 'mk', offsetMs: 10, label: 'wind' }])

    const stopping = session.stopRecording([{ id: 'mk', offsetMs: 10, label: 'wind' }], 12.5)
    await stopPosted(port)
    port.emit({ type: 'stopped', recordedFrames: 16 })
    const take = (await stopping) as FieldTake
    expect(take).toMatchObject({
      takeId,
      durationMs: 2,
      splOffsetDb: 12.5,
      markers: [{ id: 'mk', offsetMs: 10, label: 'wind' }],
    })
    expect(take.truncated).toBeUndefined()
    expect(take.file.size).toBe(44 + 32)

    const stored = (await listRecoverableTakes()).find((entry) => entry.id === takeId)
    expect(stored).toMatchObject({
      status: 'stopped',
      chunkCount: 2,
      totalFrames: 16,
      splOffsetDb: 12.5,
    })
    await deleteStoredTake(takeId!)
  })

  it('finalizes from the chunks already flushed when the worklet never replies to stop', async () => {
    const { session, port } = sessionWithWorklet()
    await session.startRecording({ channels: 1, format: 'wav' })
    port.emit({ type: 'chunk', data: pcm(8, 1).buffer, frames: 8 })

    const take = (await session.stopRecording([], null, { replyTimeoutMs: 30 })) as FieldTake
    expect(port.posted.at(-1)).toEqual({ type: 'stop' })
    expect(take.truncated).toBe(true)
    expect(take.durationMs).toBe(1)
    await deleteStoredTake(take.takeId!)
  })

  it('reports a failed safety copy once and keeps recording in memory', async () => {
    const issues: unknown[] = []
    const { session, port } = sessionWithWorklet(issues)
    await session.startRecording({ channels: 1, format: 'wav' })
    const takeId = session.getTakeId()!
    // Simulate storage loss under the recorder: the take record disappears.
    await deleteStoredTake(takeId)
    port.emit({ type: 'chunk', data: pcm(8, 3).buffer, frames: 8 })
    port.emit({ type: 'chunk', data: pcm(8, 4).buffer, frames: 8 })
    const stopping = session.stopRecording([], null)
    await stopPosted(port)
    port.emit({ type: 'stopped', recordedFrames: 16 })
    const take = (await stopping) as FieldTake
    expect(take.durationMs).toBe(2)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ kind: 'write_failed' })
  })
})
