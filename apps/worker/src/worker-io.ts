import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { execFile } from 'node:child_process'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { RevisionConflictError, type AudioAsset } from '@cesta/domain'
import type { ObjectStore } from '@cesta/server'

export interface VerifiedSource {
  temporary: string
  inputPath: string
}

/**
 * Copies an immutable source object into a fresh temporary directory, hashing it on the way, so
 * each job reads the object once. The directory lives under `os.tmpdir()`, which honours `TMPDIR`
 * (the compose stack points it at a disk-backed volume sized for the upload limit).
 */
export async function downloadVerifiedSource(
  objectStore: ObjectStore,
  source: AudioAsset,
  prefix: string,
): Promise<VerifiedSource> {
  const head = await objectStore.head(source.storageUri)
  if (!head || head.sha256 !== source.sha256) {
    throw new Error('The source checksum does not match its immutable Asset record.')
  }
  const temporary = await mkdtemp(join(tmpdir(), prefix))
  const inputPath = join(temporary, `source${extname(source.originalFilename) || '.audio'}`)
  try {
    const hash = createHash('sha256')
    await pipeline(
      await objectStore.read(source.storageUri),
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          hash.update(chunk)
          callback(null, chunk)
        },
      }),
      createWriteStream(inputPath, { flags: 'wx' }),
    )
    if (hash.digest('hex') !== source.sha256) {
      throw new Error('Downloaded source checksum mismatch.')
    }
    return { temporary, inputPath }
  } catch (error) {
    await rm(temporary, { recursive: true, force: true })
    throw error
  }
}

const versionCache = new Map<string, Promise<string>>()

/** First line of `<command> -version`, asked once per process and command. */
export function toolVersion(command: string): Promise<string> {
  let cached = versionCache.get(command)
  if (!cached) {
    cached = new Promise<string>((resolve, reject) => {
      execFile(command, ['-version'], { timeout: 30_000 }, (error, stdout) => {
        if (error) reject(error)
        else resolve(stdout.split('\n', 1)[0] || command)
      })
    })
    // A failed probe (binary missing at that moment) is not cached.
    cached.catch(() => versionCache.delete(command))
    versionCache.set(command, cached)
  }
  return cached
}

export function isRevisionConflict(error: unknown): boolean {
  return (
    error instanceof RevisionConflictError ||
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'revision_conflict')
  )
}

const JOB_DIRECTORY_PREFIXES = ['cesta-edit-', 'cesta-media-']

/**
 * Removes job directories that a killed worker left behind. Only directories older than `maxAgeMs`
 * go, so a sibling worker sharing the volume keeps the ones it is using.
 */
export async function sweepStaleJobDirectories(
  root = tmpdir(),
  maxAgeMs = 6 * 60 * 60 * 1000,
  now = Date.now(),
): Promise<number> {
  let removed = 0
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch {
    return 0
  }
  for (const name of entries) {
    if (!JOB_DIRECTORY_PREFIXES.some((prefix) => name.startsWith(prefix))) continue
    const path = join(root, name)
    try {
      const info = await stat(path)
      if (!info.isDirectory() || now - info.mtimeMs < maxAgeMs) continue
      await rm(path, { recursive: true, force: true })
      removed += 1
    } catch {
      // Gone already, or not ours to remove.
    }
  }
  return removed
}
