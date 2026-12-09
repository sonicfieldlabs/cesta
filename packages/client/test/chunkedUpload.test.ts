import { describe, expect, it } from 'vitest'
import { uploadInChunks, type ChunkedUploadTarget } from '../src/chunked-upload.js'

function recordingTarget(failOnChunk?: number) {
  const calls: string[] = []
  const chunks: number[][] = []
  const target: ChunkedUploadTarget<string> = {
    async begin(size) {
      calls.push(`begin:${size}`)
      return 'upload-1'
    },
    async append(id, chunk) {
      if (chunks.length === failOnChunk) throw new Error('disk full')
      calls.push(`append:${id}:${chunk.byteLength}`)
      chunks.push([...chunk])
    },
    async finish(id) {
      calls.push(`finish:${id}`)
      return 'stored'
    },
    async abort(id) {
      calls.push(`abort:${id}`)
    },
  }
  return { target, calls, chunks }
}

describe('uploadInChunks', () => {
  it('sends a Blob in slices no larger than the chunk size, then finishes', async () => {
    const { target, calls, chunks } = recordingTarget()
    const data = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7])])
    await expect(uploadInChunks(data, target, 3)).resolves.toBe('stored')
    expect(calls).toEqual([
      'begin:7',
      'append:upload-1:3',
      'append:upload-1:3',
      'append:upload-1:1',
      'finish:upload-1',
    ])
    expect(chunks.flat()).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('aborts the upload when a chunk fails, and reports the failure', async () => {
    const { target, calls } = recordingTarget(1)
    const data = new Blob([new Uint8Array(10)])
    await expect(uploadInChunks(data, target, 4)).rejects.toThrow('disk full')
    expect(calls).toEqual(['begin:10', 'append:upload-1:4', 'abort:upload-1'])
  })

  it('refuses a chunk size that is not a positive integer', async () => {
    const { target, calls } = recordingTarget()
    await expect(uploadInChunks(new Blob(['x']), target, 0)).rejects.toThrow(RangeError)
    expect(calls).toEqual([])
  })
})
