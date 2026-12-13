import {
  Unzip,
  UnzipInflate,
  UnzipPassThrough,
  zip,
  type Unzipped,
  type Zippable,
} from 'fflate'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const FIXED_ZIP_MTIME = new Date('2000-01-01T00:00:00.000Z')
const MiB = 1024 * 1024
const browser = typeof window !== 'undefined'
const DEFAULT_MAX_FILES = browser ? 2_000 : 5_000
const DEFAULT_MAX_ARCHIVE_BYTES = (browser ? 64 : 512) * MiB
const DEFAULT_MAX_UNCOMPRESSED_BYTES = (browser ? 128 : 1_024) * MiB
const DEFAULT_MAX_FILE_BYTES = (browser ? 64 : 512) * MiB

export type ZipProgressStage = 'preflight' | 'extracting' | 'verifying' | 'committing' | 'complete'

export interface ZipLimits {
  maxFiles?: number
  maxArchiveBytes?: number
  maxUncompressedBytes?: number
  maxFileBytes?: number
  signal?: AbortSignal
  onProgress?: (stage: ZipProgressStage) => void
}

export interface ZipEstimate {
  fileCount: number
  archiveBytes: number
  uncompressedBytes: number
}

function canceled(): Error {
  return Object.assign(new Error('Cesta archive operation was canceled.'), { name: 'AbortError' })
}

function checkCanceled(signal?: AbortSignal): void {
  if (signal?.aborted) throw canceled()
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    const record = value as Record<string, unknown>
    const result: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) result[key] = canonicalValue(record[key])
    }
    return result
  }
  return value
}

export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(canonicalValue(value), null, 2)}\n`
}

export function utf8(value: string): Uint8Array {
  return encoder.encode(value)
}

export function decodeUtf8(value: Uint8Array): string {
  return decoder.decode(value)
}

export async function sha256(value: Uint8Array): Promise<string> {
  const input =
    value.buffer instanceof ArrayBuffer ? (value as Uint8Array<ArrayBuffer>) : new Uint8Array(value)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', input)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function isControlCharacter(character: string): boolean {
  const codePoint = character.codePointAt(0)
  return codePoint !== undefined && (codePoint <= 31 || codePoint === 127)
}

export function assertPortablePath(path: string): string {
  if (
    path.length === 0 ||
    path.length > 1024 ||
    path.startsWith('/') ||
    path.includes('\\') ||
    path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..') ||
    [...path].some(isControlCharacter)
  ) {
    throw new Error(`Unsafe path in Cesta archive: ${path || '<empty>'}`)
  }
  return path
}

const ALREADY_COMPRESSED_EXT =
  /\.(?:mp3|flac|ogg|oga|opus|m4a|aac|webm|mp4|jpe?g|png|webp|avif|zip|gz|zst)$/iu

export async function createZip(
  files: Readonly<Record<string, Uint8Array>>,
  limits: ZipLimits = {},
): Promise<Uint8Array> {
  checkCanceled(limits.signal)
  const entries = Object.entries(files)
  const uncompressedBytes = entries.reduce((total, [, data]) => total + data.byteLength, 0)
  if (entries.length > (limits.maxFiles ?? DEFAULT_MAX_FILES))
    throw new Error('Cesta archive contains too many files.')
  if (uncompressedBytes > (limits.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES))
    throw new Error('Cesta archive exceeds the uncompressed size limit.')
  const zippable: Zippable = {}
  const seen = new Set<string>()
  for (const path of Object.keys(files).sort()) {
    const data = files[path]
    if (!data) continue
    if (data.byteLength > (limits.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES))
      throw new Error(`Cesta archive file exceeds the size limit: ${path}`)
    const portable = assertPortablePath(path)
    const normalized = portable.normalize('NFC').toLocaleLowerCase('en-US')
    if (seen.has(normalized)) throw new Error(`Duplicate Cesta archive path: ${path}`)
    seen.add(normalized)
    zippable[portable] = ALREADY_COMPRESSED_EXT.test(portable)
      ? [data, { mtime: FIXED_ZIP_MTIME, level: 0 }]
      : [data, { mtime: FIXED_ZIP_MTIME }]
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error, data?: Uint8Array) => {
      if (settled) return
      settled = true
      limits.signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else if (data) resolve(data)
    }
    let terminate: (() => void) | undefined
    const onAbort = () => {
      terminate?.()
      finish(canceled())
    }
    limits.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      terminate = zip(zippable, { level: 6, mtime: FIXED_ZIP_MTIME }, (error, data) => {
        if (error) finish(error)
        else if (data.byteLength > (limits.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES))
          finish(new Error('Cesta archive exceeds the compressed size limit.'))
        else finish(undefined, data)
      })
      if (limits.signal?.aborted) onAbort()
    } catch (error) {
      finish(error as Error)
    }
  })
}

/** Inspect the central directory before fflate allocates output buffers. ZIP64 is intentionally unsupported. */
export function estimateZip(archive: Uint8Array, limits: ZipLimits = {}): ZipEstimate {
  checkCanceled(limits.signal)
  if (archive.byteLength > (limits.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES))
    throw new Error('Cesta archive exceeds the compressed size limit.')
  if (archive.byteLength < 22) throw new Error('Invalid Cesta ZIP archive.')
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
  let end = -1
  for (let at = archive.byteLength - 22; at >= Math.max(0, archive.byteLength - 65_557); at--) {
    if (
      view.getUint32(at, true) === 0x06054b50 &&
      at + 22 + view.getUint16(at + 20, true) === archive.byteLength
    ) {
      end = at
      break
    }
  }
  if (end < 0 || view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0)
    throw new Error('Invalid or multi-disk Cesta ZIP archive.')
  const fileCount = view.getUint16(end + 10, true)
  const centralBytes = view.getUint32(end + 12, true)
  const centralOffset = view.getUint32(end + 16, true)
  if (
    fileCount !== view.getUint16(end + 8, true) ||
    fileCount === 0xffff ||
    centralBytes === 0xffffffff ||
    centralOffset === 0xffffffff
  )
    throw new Error('ZIP64 or multi-disk Cesta archives are not supported.')
  if (fileCount > (limits.maxFiles ?? DEFAULT_MAX_FILES))
    throw new Error('Cesta archive contains too many files.')
  if (centralOffset + centralBytes > end) throw new Error('Invalid Cesta ZIP directory.')
  const seen = new Set<string>()
  let at = centralOffset
  let uncompressedBytes = 0
  for (let index = 0; index < fileCount; index++) {
    checkCanceled(limits.signal)
    if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50)
      throw new Error('Invalid Cesta ZIP directory entry.')
    const flags = view.getUint16(at + 8, true)
    const compression = view.getUint16(at + 10, true)
    const compressedBytes = view.getUint32(at + 20, true)
    const fileBytes = view.getUint32(at + 24, true)
    const nameLength = view.getUint16(at + 28, true)
    const extraLength = view.getUint16(at + 30, true)
    const commentLength = view.getUint16(at + 32, true)
    const localOffset = view.getUint32(at + 42, true)
    const next = at + 46 + nameLength + extraLength + commentLength
    if (
      next > centralOffset + centralBytes ||
      localOffset + 30 > centralOffset ||
      view.getUint32(localOffset, true) !== 0x04034b50
    )
      throw new Error('Invalid Cesta ZIP directory entry.')
    if (
      flags & 1 ||
      (compression !== 0 && compression !== 8) ||
      compressedBytes === 0xffffffff ||
      fileBytes === 0xffffffff
    )
      throw new Error('Unsupported Cesta ZIP entry.')
    const nameBytes = archive.subarray(at + 46, at + 46 + nameLength)
    if (!(flags & 0x800) && nameBytes.some((byte) => byte > 127))
      throw new Error('Cesta ZIP filenames must use UTF-8.')
    const path = assertPortablePath(decodeUtf8(nameBytes))
    const portable = path.normalize('NFC').toLocaleLowerCase('en-US')
    if (seen.has(portable)) throw new Error(`Duplicate Cesta archive path: ${path}`)
    seen.add(portable)
    if (fileBytes > (limits.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES))
      throw new Error(`Cesta archive file exceeds the size limit: ${path}`)
    uncompressedBytes += fileBytes
    if (uncompressedBytes > (limits.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES))
      throw new Error('Cesta archive exceeds the uncompressed size limit.')
    at = next
  }
  if (at !== centralOffset + centralBytes) throw new Error('Invalid Cesta ZIP directory.')
  limits.onProgress?.('preflight')
  return { fileCount, archiveBytes: archive.byteLength, uncompressedBytes }
}

function concatChunks(chunks: Uint8Array[], totalLength: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

export async function readZip(archive: Uint8Array, limits: ZipLimits = {}): Promise<Unzipped> {
  estimateZip(archive, limits)
  checkCanceled(limits.signal)
  limits.onProgress?.('extracting')

  const maxFiles = limits.maxFiles ?? DEFAULT_MAX_FILES
  const maxFileBytes = limits.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
  const maxUncompressedBytes = limits.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES

  return new Promise((resolve, reject) => {
    let settled = false
    const activeFiles = new Set<{ terminate: () => void }>()
    const finish = (error?: Error, files?: Unzipped) => {
      if (settled) return
      settled = true
      limits.signal?.removeEventListener('abort', onAbort)
      if (error) {
        for (const active of activeFiles) {
          try {
            active.terminate()
          } catch {
            // ignore termination errors during abort/error teardown
          }
        }
        activeFiles.clear()
        reject(error)
      } else if (files) {
        limits.onProgress?.('complete')
        resolve(files)
      }
    }
    const onAbort = () => finish(canceled())
    limits.signal?.addEventListener('abort', onAbort, { once: true })
    if (limits.signal?.aborted) {
      onAbort()
      return
    }

    const files: Unzipped = {}
    let totalFiles = 0
    let totalBytes = 0

    const stream = new Unzip((file) => {
      if (settled) return
      totalFiles += 1
      if (totalFiles > maxFiles) {
        finish(new Error('Cesta archive contains too many files.'))
        return
      }
      const chunks: Uint8Array[] = []
      let fileBytes = 0
      activeFiles.add(file)
      file.ondata = (error, chunk, final) => {
        if (settled) return
        if (error) {
          finish(error)
          return
        }
        if (chunk.byteLength > 0) {
          fileBytes += chunk.byteLength
          totalBytes += chunk.byteLength
          if (fileBytes > maxFileBytes) {
            finish(new Error(`Cesta archive file exceeds the size limit: ${file.name}`))
            return
          }
          if (totalBytes > maxUncompressedBytes) {
            finish(new Error('Cesta archive exceeds the uncompressed size limit.'))
            return
          }
          chunks.push(chunk)
        }
        if (final) {
          activeFiles.delete(file)
          files[file.name] = concatChunks(chunks, fileBytes)
        }
      }
      file.start()
    })
    stream.register(UnzipPassThrough)
    stream.register(UnzipInflate)

    try {
      // Feed in 64 KiB slices so a ZIP bomb with forged central-directory sizes aborts
      // immediately once actual inflated output crosses maxFileBytes / maxUncompressedBytes.
      const sliceSize = 64 * 1024
      for (let offset = 0; offset < archive.byteLength && !settled; offset += sliceSize) {
        checkCanceled(limits.signal)
        const end = Math.min(offset + sliceSize, archive.byteLength)
        stream.push(archive.subarray(offset, end), end >= archive.byteLength)
      }
      if (archive.byteLength === 0 && !settled) {
        stream.push(archive, true)
      }
      if (!settled) finish(undefined, files)
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

export function safeFilename(value: string): string {
  const normalized = [...value.normalize('NFC')]
    .map((character) => (isControlCharacter(character) ? '_' : character))
    .join('')
  const basename = normalized.split(/[\\/]/u).at(-1)?.trim() ?? ''
  const safe = basename.replace(/[^\p{L}\p{N}._ -]+/gu, '_').replace(/\s+/gu, ' ')
  return safe && safe !== '.' && safe !== '..' ? safe.slice(0, 180) : 'asset.bin'
}
