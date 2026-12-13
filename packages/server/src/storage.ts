import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, link, mkdir, open, stat, unlink } from 'node:fs/promises'
import { basename, dirname, resolve, sep } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { HostedError } from './errors.js'

export interface ObjectReceipt {
  key: string
  sizeBytes: number
  sha256: string
}

export interface PutObjectOptions {
  // Enforced while streaming: a source that yields more bytes than this is
  // aborted and its partial write discarded, so a client cannot fill the disk
  // by streaming past its declared upload size.
  maxSizeBytes?: number
}

export interface ObjectStore {
  put(key: string, source: Readable, options?: PutObjectOptions): Promise<ObjectReceipt>
  read(key: string, range?: { start: number; end: number }): Promise<Readable>
  head(key: string): Promise<ObjectReceipt | null>
  promote(temporaryKey: string, immutableKey: string): Promise<ObjectReceipt>
  deleteTemporary(key: string): Promise<void>
}

function validateObjectKey(key: string): string[] {
  if (key.length === 0 || key.length > 1024 || key.startsWith('/') || key.endsWith('/')) {
    throw new HostedError(400, 'invalid_object_key', 'The object key is not valid.')
  }
  const segments = key.split('/')
  if (
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === '.' ||
        segment === '..' ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment),
    )
  ) {
    throw new HostedError(400, 'invalid_object_key', 'The object key is not valid.')
  }
  return segments
}

function objectTooLargeError(): HostedError {
  return new HostedError(413, 'upload_too_large', 'The upload stream exceeds its declared size.')
}

async function digestFile(path: string): Promise<{ sizeBytes: number; sha256: string }> {
  const hash = createHash('sha256')
  let sizeBytes = 0
  for await (const chunk of createReadStream(path)) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    sizeBytes += buffer.byteLength
    hash.update(buffer)
  }
  return { sizeBytes, sha256: hash.digest('hex') }
}

const MAX_HEAD_CACHE_ENTRIES = 4_096

interface CachedHeadEntry {
  sizeBytes: number
  sha256: string
  mtimeMs: number
  ctimeMs: number
  ino: number
}

export class LocalFilesystemObjectStore implements ObjectStore {
  readonly root: string
  private readonly headCache = new Map<string, CachedHeadEntry>()

  constructor(root: string) {
    if (!root.trim()) throw new TypeError('The object-store root is required.')
    this.root = resolve(root)
  }

  private rememberHead(
    key: string,
    info: { size: number; mtimeMs: number; ctimeMs: number; ino: number },
    sizeBytes: number,
    sha256: string,
  ): void {
    this.headCache.delete(key)
    this.headCache.set(key, {
      sizeBytes,
      sha256,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
      ino: info.ino,
    })
    while (this.headCache.size > MAX_HEAD_CACHE_ENTRIES) {
      const oldest = this.headCache.keys().next().value
      if (oldest === undefined) break
      this.headCache.delete(oldest)
    }
  }

  private pathFor(key: string): string {
    const segments = validateObjectKey(key)
    const candidate = resolve(this.root, ...segments)
    if (candidate !== this.root && !candidate.startsWith(`${this.root}${sep}`)) {
      throw new HostedError(400, 'invalid_object_key', 'The object key escapes its storage root.')
    }
    return candidate
  }

  async put(key: string, source: Readable, options?: PutObjectOptions): Promise<ObjectReceipt> {
    const destination = this.pathFor(key)
    await mkdir(dirname(destination), { recursive: true, mode: 0o750 })
    const temporary = `${destination}.partial-${randomUUID()}`
    const hash = createHash('sha256')
    let sizeBytes = 0
    const meter = new PassThrough()
    meter.on('data', (chunk: Buffer) => {
      sizeBytes += chunk.byteLength
      if (options?.maxSizeBytes !== undefined && sizeBytes > options.maxSizeBytes) {
        meter.destroy(objectTooLargeError())
        return
      }
      hash.update(chunk)
    })

    try {
      await pipeline(source, meter, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }))
      const handle = await open(temporary, 'r')
      await handle.sync()
      await handle.close()
      try {
        await link(temporary, destination)
        await chmod(destination, 0o440)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const existing = await digestFile(destination)
        const incomingHash = hash.copy().digest('hex')
        if (existing.sizeBytes !== sizeBytes || existing.sha256 !== incomingHash) {
          throw new HostedError(
            409,
            'object_key_collision',
            'An immutable object already exists with different content.',
          )
        }
      }
      const sha256 = hash.digest('hex')
      const info = await stat(destination).catch(() => null)
      if (info) this.rememberHead(key, info, sizeBytes, sha256)
      return { key, sizeBytes, sha256 }
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  }

  async read(key: string, range?: { start: number; end: number }): Promise<Readable> {
    const path = this.pathFor(key)
    try {
      await stat(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new HostedError(404, 'object_not_found', 'The requested object does not exist.')
      }
      throw error
    }
    return createReadStream(path, range)
  }

  async head(key: string): Promise<ObjectReceipt | null> {
    const path = this.pathFor(key)
    try {
      const info = await stat(path)
      const cached = this.headCache.get(key)
      if (
        cached &&
        cached.sizeBytes === info.size &&
        cached.mtimeMs === info.mtimeMs &&
        cached.ctimeMs === info.ctimeMs &&
        cached.ino === info.ino
      ) {
        return { key, sizeBytes: cached.sizeBytes, sha256: cached.sha256 }
      }
      const digest = await digestFile(path)
      this.rememberHead(key, info, digest.sizeBytes, digest.sha256)
      return { key, ...digest }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.headCache.delete(key)
        return null
      }
      throw error
    }
  }

  async promote(temporaryKey: string, immutableKey: string): Promise<ObjectReceipt> {
    if (!temporaryKey.startsWith('uploads/')) {
      throw new HostedError(400, 'not_temporary_object', 'Only upload objects can be promoted.')
    }
    if (!immutableKey.startsWith('objects/sha256/')) {
      throw new HostedError(
        400,
        'not_immutable_object',
        'The destination is not immutable storage.',
      )
    }
    const source = this.pathFor(temporaryKey)
    const destination = this.pathFor(immutableKey)
    const sourceDigest = await digestFile(source)
    await mkdir(dirname(destination), { recursive: true, mode: 0o750 })
    try {
      await link(source, destination)
      await chmod(destination, 0o440)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const existing = await digestFile(destination)
      if (
        existing.sizeBytes !== sourceDigest.sizeBytes ||
        existing.sha256 !== sourceDigest.sha256
      ) {
        throw new HostedError(
          409,
          'object_key_collision',
          'An immutable object already exists with different content.',
        )
      }
    }
    await unlink(source)
    this.headCache.delete(temporaryKey)
    const destInfo = await stat(destination).catch(() => null)
    if (destInfo)
      this.rememberHead(immutableKey, destInfo, sourceDigest.sizeBytes, sourceDigest.sha256)
    return { key: immutableKey, ...sourceDigest }
  }

  async deleteTemporary(key: string): Promise<void> {
    if (!key.startsWith('uploads/')) {
      throw new HostedError(400, 'immutable_object', 'Immutable objects cannot be deleted here.')
    }
    this.headCache.delete(key)
    await unlink(this.pathFor(key)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

export class MemoryObjectStore implements ObjectStore {
  private readonly objects = new Map<string, Buffer>()

  async put(key: string, source: Readable, options?: PutObjectOptions): Promise<ObjectReceipt> {
    validateObjectKey(key)
    const chunks: Buffer[] = []
    let sizeBytes = 0
    for await (const chunk of source) {
      const buffer = Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(chunk)
      sizeBytes += buffer.byteLength
      if (options?.maxSizeBytes !== undefined && sizeBytes > options.maxSizeBytes) {
        source.destroy()
        throw objectTooLargeError()
      }
      chunks.push(buffer)
    }
    const data = Buffer.concat(chunks)
    const existing = this.objects.get(key)
    if (existing && !existing.equals(data)) {
      throw new HostedError(
        409,
        'object_key_collision',
        'An immutable object already exists with different content.',
      )
    }
    this.objects.set(key, data)
    return receiptFor(key, data)
  }

  async read(key: string, range?: { start: number; end: number }): Promise<Readable> {
    validateObjectKey(key)
    const data = this.objects.get(key)
    if (!data)
      throw new HostedError(404, 'object_not_found', 'The requested object does not exist.')
    return Readable.from(Buffer.from(range ? data.subarray(range.start, range.end + 1) : data))
  }

  async head(key: string): Promise<ObjectReceipt | null> {
    validateObjectKey(key)
    const data = this.objects.get(key)
    return data ? receiptFor(key, data) : null
  }

  async promote(temporaryKey: string, immutableKey: string): Promise<ObjectReceipt> {
    if (!temporaryKey.startsWith('uploads/') || !immutableKey.startsWith('objects/sha256/')) {
      throw new HostedError(400, 'invalid_promotion', 'The object promotion is not valid.')
    }
    const data = this.objects.get(temporaryKey)
    if (!data) throw new HostedError(404, 'object_not_found', 'The upload object does not exist.')
    const existing = this.objects.get(immutableKey)
    if (existing && !existing.equals(data)) {
      throw new HostedError(
        409,
        'object_key_collision',
        'An immutable object already exists with different content.',
      )
    }
    this.objects.set(immutableKey, Buffer.from(data))
    this.objects.delete(temporaryKey)
    return receiptFor(immutableKey, data)
  }

  async deleteTemporary(key: string): Promise<void> {
    if (!key.startsWith('uploads/')) {
      throw new HostedError(400, 'immutable_object', 'Immutable objects cannot be deleted here.')
    }
    this.objects.delete(key)
  }
}

function receiptFor(key: string, data: Buffer): ObjectReceipt {
  return {
    key,
    sizeBytes: data.byteLength,
    sha256: createHash('sha256').update(data).digest('hex'),
  }
}

export function sanitizeFilename(value: string): string {
  const normalized = value.normalize('NFC').replace(/\p{Cc}/gu, '_')
  const safe = basename(normalized).replace(/[\\/]/g, '_').trim()
  if (!safe || safe === '.' || safe === '..') return 'upload.bin'
  return safe.slice(0, 255)
}

export type SupportedAudioMime =
  | 'audio/wav'
  | 'audio/flac'
  | 'audio/mpeg'
  | 'audio/ogg'
  | 'audio/mp4'
  | 'audio/aiff'
  | 'audio/webm'

export function sniffAudioMime(prefix: Uint8Array): SupportedAudioMime | undefined {
  const bytes = Buffer.from(prefix)
  if (bytes.length >= 12) {
    const head = bytes.subarray(0, 4).toString('ascii')
    const kind = bytes.subarray(8, 12).toString('ascii')
    if ((head === 'RIFF' || head === 'RF64') && kind === 'WAVE') return 'audio/wav'
    if (head === 'FORM' && (kind === 'AIFF' || kind === 'AIFC')) return 'audio/aiff'
  }
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'fLaC') return 'audio/flac'
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'OggS') return 'audio/ogg'
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return 'audio/webm'
  }
  if (bytes.length >= 3 && bytes.subarray(0, 3).toString('ascii') === 'ID3') return 'audio/mpeg'
  if (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    (bytes[1]! & 0xe0) === 0xe0 &&
    (bytes[1]! & 0x18) !== 0x08 && // MPEG version != reserved
    (bytes[1]! & 0x06) !== 0x00 && // layer != 00 (rejects ADTS AAC)
    (bytes[2]! & 0xf0) !== 0xf0 && // bitrate index != 0xF (rejects 0xFFFF...)
    (bytes[2]! & 0x0c) !== 0x0c // sample rate index != reserved
  ) {
    return 'audio/mpeg'
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(4, 8).toString('ascii') === 'ftyp' &&
    ['M4A ', 'M4B ', 'isom', 'mp41', 'mp42', 'mp4a'].includes(
      bytes.subarray(8, 12).toString('ascii'),
    )
  ) {
    return 'audio/mp4'
  }
  return undefined
}

const mimeAliases: Record<string, SupportedAudioMime> = {
  'audio/wave': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/x-flac': 'audio/flac',
  'audio/mp3': 'audio/mpeg',
  'audio/x-m4a': 'audio/mp4',
  'audio/aac': 'audio/mp4',
  'audio/x-aiff': 'audio/aiff',
  'audio/aif': 'audio/aiff',
}

export function normalizeDeclaredAudioMime(value: string): SupportedAudioMime | undefined {
  const mime = value.split(';', 1)[0]!.trim().toLocaleLowerCase('en-US')
  if (
    [
      'audio/wav',
      'audio/flac',
      'audio/mpeg',
      'audio/ogg',
      'audio/mp4',
      'audio/aiff',
      'audio/webm',
    ].includes(mime)
  ) {
    return mime as SupportedAudioMime
  }
  return mimeAliases[mime]
}

export async function assembleUpload(
  store: ObjectStore,
  uploadId: string,
  partKeys: string[],
): Promise<{ temporaryKey: string; receipt: ObjectReceipt; prefix: Buffer }> {
  const temporaryKey = `uploads/${uploadId.replace(/^urn:uuid:/, '')}/assembled-${randomUUID()}`
  const output = new PassThrough()
  const receiptPromise = store.put(temporaryKey, output)
  const prefixChunks: Buffer[] = []
  let prefixLength = 0

  try {
    for (const partKey of partKeys) {
      const source = await store.read(partKey)
      for await (const chunk of source) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        if (prefixLength < 16) {
          const prefixPart = buffer.subarray(0, 16 - prefixLength)
          prefixChunks.push(prefixPart)
          prefixLength += prefixPart.byteLength
        }
        if (!output.write(buffer)) await once(output, 'drain')
      }
    }
    output.end()
    const receipt = await receiptPromise
    return { temporaryKey, receipt, prefix: Buffer.concat(prefixChunks) }
  } catch (error) {
    output.destroy(error as Error)
    await receiptPromise.catch(() => undefined)
    await store.deleteTemporary(temporaryKey).catch(() => undefined)
    throw error
  }
}
