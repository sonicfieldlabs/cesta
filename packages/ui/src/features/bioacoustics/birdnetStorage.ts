import { BIRDNET_FILE_LIST, BIRDNET_MANIFEST, BIRDNET_TOTAL_BYTES } from './birdnetManifest.js'
import { resolveBirdnetBaseUrl, type BirdnetConfig } from './birdnetConfig.js'

export const BIRDNET_CACHE_NAME = 'cesta-birdnet-2.4'
export const BIRDNET_CACHE_PREFIX = 'https://cesta.local/birdnet/2.4/'

export interface BirdnetInstallStatus {
  supported: boolean
  installed: boolean
  cachedFiles: number
  totalFiles: number
  cachedBytes: number
  totalBytes: number
  missingFiles: string[]
}

export interface BirdnetDownloadProgress {
  file: string
  completedFiles: number
  totalFiles: number
  completedBytes: number
  totalBytes: number
  percent: number
}

export function birdnetCacheSupported(): boolean {
  return typeof caches !== 'undefined' && typeof crypto !== 'undefined' && Boolean(crypto.subtle)
}

export function cacheKeyFor(relativePath: string): string {
  return `${BIRDNET_CACHE_PREFIX}${relativePath}`
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function getBirdnetInstallStatus(options?: {
  verify?: boolean
}): Promise<BirdnetInstallStatus> {
  if (!birdnetCacheSupported()) {
    return {
      supported: false,
      installed: false,
      cachedFiles: 0,
      totalFiles: BIRDNET_FILE_LIST.length,
      cachedBytes: 0,
      totalBytes: BIRDNET_TOTAL_BYTES,
      missingFiles: [...BIRDNET_FILE_LIST],
    }
  }
  const cache = await caches.open(BIRDNET_CACHE_NAME)
  const missingFiles: string[] = []
  let cachedBytes = 0
  for (const file of BIRDNET_FILE_LIST) {
    const spec = BIRDNET_MANIFEST.files[file]!
    const ok = options?.verify
      ? Boolean(await verifiedBytes(cache, file))
      : await hasVerifiedEntry(cache, file, spec.size, spec.sha256)
    if (ok) {
      cachedBytes += spec.size
    } else {
      missingFiles.push(file)
    }
  }
  return {
    supported: true,
    installed: missingFiles.length === 0,
    cachedFiles: BIRDNET_FILE_LIST.length - missingFiles.length,
    totalFiles: BIRDNET_FILE_LIST.length,
    cachedBytes,
    totalBytes: BIRDNET_TOTAL_BYTES,
    missingFiles,
  }
}

async function hasVerifiedEntry(
  cache: Cache,
  path: string,
  expectedSize: number,
  expectedSha256: string,
): Promise<boolean> {
  const hit = await cache.match(cacheKeyFor(path))
  if (!hit) return false
  // Fast path: entries written by downloadBirdnetModel / importBirdnetFromFiles were verified
  // byte-for-byte before caching and carry their manifest digest + byte length in headers.
  // Legacy or unverified entries still fall back to full SHA-256 verification.
  if (
    hit.headers.get('x-cesta-sha256') === expectedSha256 &&
    hit.headers.get('x-cesta-size') === String(expectedSize)
  ) {
    return true
  }
  return Boolean(await verifiedBytes(cache, path))
}

function contentTypeFor(relativePath: string): string {
  if (relativePath.endsWith('.json')) return 'application/json'
  if (relativePath.endsWith('.txt')) return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}

/**
 * Downloads all missing BirdNET 2.4 files from the configured source (pinned
 * official commit or user custom mirror), verifying every file's SHA-256 digest
 * against `BIRDNET_MANIFEST` before writing to Cache Storage.
 */
export async function downloadBirdnetModel(
  config: BirdnetConfig,
  onProgress: (progress: BirdnetDownloadProgress) => void = () => undefined,
  options: { signal?: AbortSignal; fetcher?: typeof fetch } = {},
): Promise<BirdnetInstallStatus> {
  if (!birdnetCacheSupported()) {
    throw new Error('Cache Storage and WebCrypto SHA-256 are required to install BirdNET 2.4.')
  }
  const baseUrl = resolveBirdnetBaseUrl(config)
  const fetcher = options.fetcher ?? fetch
  const cache = await caches.open(BIRDNET_CACHE_NAME)
  let completedFiles = 0
  let completedBytes = 0

  for (const file of BIRDNET_FILE_LIST) {
    if (options.signal?.aborted) {
      throw new DOMException('BirdNET download aborted.', 'AbortError')
    }
    const spec = BIRDNET_MANIFEST.files[file]!
    const targetKey = cacheKeyFor(file)
    const cached = await verifiedBytes(cache, file)
    if (!cached) {
      const response = await fetcher(`${baseUrl}/${file}`, {
        cache: 'no-cache',
        credentials: 'omit',
        redirect: 'error',
        signal: options.signal,
      })
      if (!response.ok) {
        throw new Error(`Failed to download ${file} (HTTP ${response.status}).`)
      }
      const bytes = await response.arrayBuffer()
      const actualHash = await sha256Hex(bytes)
      if (actualHash !== spec.sha256) {
        throw new Error(
          `SHA-256 mismatch for ${file}: expected ${spec.sha256.slice(0, 12)}…, received ${actualHash.slice(0, 12)}….`,
        )
      }
      options.signal?.throwIfAborted()
      await cache.put(
        targetKey,
        new Response(bytes, {
          status: 200,
          headers: {
            'content-type': contentTypeFor(file),
            'x-cesta-sha256': spec.sha256,
            'x-cesta-size': String(spec.size),
          },
        }),
      )
    }
    completedFiles += 1
    completedBytes += spec.size
    onProgress({
      file,
      completedFiles,
      totalFiles: BIRDNET_FILE_LIST.length,
      completedBytes,
      totalBytes: BIRDNET_TOTAL_BYTES,
      percent: Math.round((completedBytes / BIRDNET_TOTAL_BYTES) * 100),
    })
  }

  return getBirdnetInstallStatus()
}

/**
 * Installs BirdNET 2.4 from a user-selected local folder (for completely
 * offline workshops / USB drives), verifying every file's SHA-256 hash.
 */
export async function importBirdnetFromFiles(
  files: FileList | File[],
  onProgress: (progress: BirdnetDownloadProgress) => void = () => undefined,
): Promise<BirdnetInstallStatus> {
  if (!birdnetCacheSupported()) {
    throw new Error('Cache Storage and WebCrypto SHA-256 are required to install BirdNET 2.4.')
  }
  const byRelativePath = new Map<string, File>()
  for (const file of Array.from(files)) {
    const webkitRel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? file.name
    const normalized = webkitRel.replace(/\\/gu, '/')
    for (const expected of BIRDNET_FILE_LIST) {
      if (normalized === expected || normalized.endsWith(`/${expected}`)) {
        byRelativePath.set(expected, file)
      }
    }
  }

  const missing = BIRDNET_FILE_LIST.filter((expected) => !byRelativePath.has(expected))
  if (missing.length > 0) {
    throw new Error(
      `Local BirdNET folder is missing ${missing.length} required file(s): ${missing.slice(0, 3).join(', ')}.`,
    )
  }

  const cache = await caches.open(BIRDNET_CACHE_NAME)
  let completedFiles = 0
  let completedBytes = 0

  for (const expected of BIRDNET_FILE_LIST) {
    const spec = BIRDNET_MANIFEST.files[expected]!
    const file = byRelativePath.get(expected)!
    const bytes = await file.arrayBuffer()
    const actualHash = await sha256Hex(bytes)
    if (actualHash !== spec.sha256) {
      throw new Error(
        `SHA-256 mismatch for local file ${expected}: expected ${spec.sha256.slice(0, 12)}…, received ${actualHash.slice(0, 12)}….`,
      )
    }
    await cache.put(
      cacheKeyFor(expected),
      new Response(bytes, {
        status: 200,
        headers: {
          'content-type': contentTypeFor(expected),
          'x-cesta-sha256': spec.sha256,
          'x-cesta-size': String(spec.size),
        },
      }),
    )
    completedFiles += 1
    completedBytes += spec.size
    onProgress({
      file: expected,
      completedFiles,
      totalFiles: BIRDNET_FILE_LIST.length,
      completedBytes,
      totalBytes: BIRDNET_TOTAL_BYTES,
      percent: Math.round((completedBytes / BIRDNET_TOTAL_BYTES) * 100),
    })
  }

  return getBirdnetInstallStatus()
}

export async function removeBirdnetModel(): Promise<void> {
  if (typeof caches !== 'undefined') {
    await caches.delete(BIRDNET_CACHE_NAME)
  }
}

async function verifiedBytes(cache: Cache, path: string) {
  const spec = BIRDNET_MANIFEST.files[path]
  if (!spec) return null
  const key = cacheKeyFor(path)
  const hit = await cache.match(key)
  if (!hit) return null
  const bytes = await hit.arrayBuffer()
  if (bytes.byteLength === spec.size && (await sha256Hex(bytes)) === spec.sha256) return bytes
  await cache.delete(key)
  return null
}

export async function readCachedBirdnetText(relativePath: string): Promise<string | null> {
  if (typeof caches === 'undefined') return null
  const cache = await caches.open(BIRDNET_CACHE_NAME)
  const hit = await verifiedBytes(cache, relativePath)
  return hit ? new TextDecoder().decode(hit) : null
}

/** A verified model file from the cache, as bytes; throws when it is missing. */
export async function readCachedBirdnetBytes(relativePath: string): Promise<ArrayBuffer> {
  if (typeof caches === 'undefined') throw new Error('The BirdNET model cache is not available.')
  const cache = await caches.open(BIRDNET_CACHE_NAME)
  const hit = await verifiedBytes(cache, relativePath)
  if (!hit) throw new Error(`BirdNET model file ${relativePath} is missing from the cache.`)
  return hit
}
