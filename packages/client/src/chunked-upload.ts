/** Size of each piece sent from the webview to the native Library. */
export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024

/** Largest attachment the desktop Library accepts (photos, sketches, documents, short videos). */
export const DESKTOP_ATTACHMENT_MAX_BYTES = 256 * 1024 * 1024

/** The same limit in the browser profile, where attachments live in IndexedDB. */
export const ATTACHMENT_MAX_BYTES = DESKTOP_ATTACHMENT_MAX_BYTES

export interface ChunkedUploadTarget<Result> {
  begin(sizeBytes: number): Promise<string>
  append(uploadId: string, chunk: Uint8Array): Promise<unknown>
  finish(uploadId: string): Promise<Result>
  abort(uploadId: string): Promise<unknown>
}

/**
 * Sends a Blob (a picked File or a recorder take) in fixed-size slices, so only one slice is in
 * memory at a time on either side. Any failure aborts the upload, which removes the partial file.
 */
export async function uploadInChunks<Result>(
  data: Blob,
  target: ChunkedUploadTarget<Result>,
  chunkBytes = UPLOAD_CHUNK_BYTES,
): Promise<Result> {
  if (!Number.isInteger(chunkBytes) || chunkBytes <= 0) {
    throw new RangeError('The upload chunk size must be a positive integer.')
  }
  const uploadId = await target.begin(data.size)
  try {
    for (let offset = 0; offset < data.size; offset += chunkBytes) {
      const slice = data.slice(offset, Math.min(offset + chunkBytes, data.size))
      await target.append(uploadId, new Uint8Array(await slice.arrayBuffer()))
    }
    return await target.finish(uploadId)
  } catch (caught) {
    await target.abort(uploadId).catch(() => undefined)
    throw caught
  }
}
