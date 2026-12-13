import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { Readable } from 'node:stream'
import {
  attachAudioAsset,
  createStableId,
  type AudioAsset,
  type Item,
  type StableId,
} from '@cesta/domain'
import type { ObjectStore } from '@cesta/server'
import { downloadVerifiedSource, toolVersion } from './worker-io.js'

export interface MediaPipelineResult {
  item: Item
  outputArtifactIds: StableId[]
  toolVersions: Record<string, string>
  /**
   * Applies the same result to a newer revision of the Item, for a save that lost a revision race.
   * Returns null when there is nothing left to apply.
   */
  reapply?: (current: Item) => Item | null
}

export interface HostedMediaPipeline {
  extractMetadata(item: Item, assetId: StableId, signal?: AbortSignal): Promise<MediaPipelineResult>
  generatePreview(item: Item, assetId: StableId, signal?: AbortSignal): Promise<MediaPipelineResult>
  generateWaveformPeaks(
    item: Item,
    assetId: StableId,
    signal?: AbortSignal,
  ): Promise<MediaPipelineResult>
}

interface AudioProbe {
  streams?: Array<{
    codec_type?: string
    codec_name?: string
    sample_rate?: string
    channels?: number
    channel_layout?: string
    bits_per_raw_sample?: string
    bits_per_sample?: number
  }>
  format?: {
    format_name?: string
    duration?: string
    tags?: Record<string, string>
  }
}

const MAX_STDERR_BYTES = 128 * 1024
const DEFAULT_PEAK_BUCKETS = 240
const configuredTimeoutMs = Number(process.env.CESTA_RENDER_PROCESS_TIMEOUT_MS ?? 30 * 60 * 1_000)
const PROCESS_TIMEOUT_MS =
  Number.isSafeInteger(configuredTimeoutMs) &&
  configuredTimeoutMs >= 1_000 &&
  configuredTimeoutMs <= 60 * 60 * 1_000
    ? configuredTimeoutMs
    : 30 * 60 * 1_000

function runProcess(
  command: string,
  args: string[],
  signal?: AbortSignal,
  maxStdoutBytes = MAX_STDERR_BYTES,
): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], signal })
    const stdoutChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderr = Buffer.alloc(0)
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= maxStdoutBytes) return
      const slice =
        stdoutBytes + chunk.length > maxStdoutBytes
          ? chunk.subarray(0, maxStdoutBytes - stdoutBytes)
          : chunk
      stdoutChunks.push(slice)
      stdoutBytes += slice.length
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk]).subarray(-MAX_STDERR_BYTES)
    })
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, PROCESS_TIMEOUT_MS)
    child.once('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timeout)
      const stderrText = stderr.toString('utf8')
      if (code === 0) {
        resolve({ stdout: Buffer.concat(stdoutChunks), stderr: stderrText })
      } else {
        reject(
          new Error(
            `${command} ${timedOut ? `timed out after ${PROCESS_TIMEOUT_MS} ms` : `failed (${code ?? 'signal'})`}: ${stderrText.slice(-4_000)}`,
          ),
        )
      }
    })
  })
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export interface WaveformPeakResolution {
  points: number
  minimum: number[]
  maximum: number[]
}

const WAVEFORM_RESOLUTIONS = [256, 1_024, 4_096] as const

/**
 * Peak envelope of a 16-bit mono PCM stream of unknown length, in bounded memory. Samples go into
 * buckets of `samplesPerBucket`; when there are twice as many buckets as wanted, neighbours are
 * merged and the bucket size doubles. Tracks signed min/max so both normalized absolute `peaks`
 * and desktop-compatible multi-resolution signed `resolutions` can be emitted from one pass.
 */
export class PeakAccumulator {
  private mins: number[] = []
  private maxs: number[] = []
  private samplesPerBucket = 1
  private inBucket = 0
  private currentMin = 0
  private currentMax = 0
  private carry: number | undefined
  private totalSamples = 0
  private readonly maxBuckets: number

  constructor(private readonly buckets = DEFAULT_PEAK_BUCKETS) {
    this.maxBuckets = Math.max(buckets, 4_096)
  }

  get samples(): number {
    return this.totalSamples
  }

  push(chunk: Buffer): void {
    let offset = 0
    if (this.carry !== undefined && chunk.length > 0) {
      this.addSample(Buffer.from([this.carry, chunk[0]!]).readInt16LE(0))
      this.carry = undefined
      offset = 1
    }
    for (; offset + 1 < chunk.length; offset += 2) this.addSample(chunk.readInt16LE(offset))
    if (offset < chunk.length) this.carry = chunk[offset]
  }

  private addSample(sample: number): void {
    const value = Math.max(-1, Math.min(1, sample / 32768))
    if (this.inBucket === 0) {
      this.currentMin = value
      this.currentMax = value
    } else {
      if (value < this.currentMin) this.currentMin = value
      if (value > this.currentMax) this.currentMax = value
    }
    this.inBucket += 1
    this.totalSamples += 1
    if (this.inBucket < this.samplesPerBucket) return
    this.mins.push(this.currentMin)
    this.maxs.push(this.currentMax)
    this.currentMin = 0
    this.currentMax = 0
    this.inBucket = 0
    if (this.mins.length >= this.maxBuckets * 2) {
      const mergedMins: number[] = []
      const mergedMaxs: number[] = []
      for (let index = 0; index < this.mins.length; index += 2) {
        const hasNext = index + 1 < this.mins.length
        mergedMins.push(
          hasNext ? Math.min(this.mins[index]!, this.mins[index + 1]!) : this.mins[index]!,
        )
        mergedMaxs.push(
          hasNext ? Math.max(this.maxs[index]!, this.maxs[index + 1]!) : this.maxs[index]!,
        )
      }
      this.mins = mergedMins
      this.maxs = mergedMaxs
      this.samplesPerBucket *= 2
    }
  }

  private rawBuckets(): { mins: number[]; maxs: number[] } {
    return this.inBucket > 0
      ? { mins: [...this.mins, this.currentMin], maxs: [...this.maxs, this.currentMax] }
      : { mins: [...this.mins], maxs: [...this.maxs] }
  }

  /** Normalised peaks (largest = 1), at most `buckets` long. */
  finish(): number[] {
    const { mins, maxs } = this.rawBuckets()
    if (mins.length === 0) return []
    const count = Math.min(this.buckets, mins.length)
    const peaks: number[] = []
    for (let index = 0; index < count; index += 1) {
      const start = Math.floor((index * mins.length) / count)
      const end = Math.max(start + 1, Math.floor(((index + 1) * mins.length) / count))
      let peak = 0
      for (let cursor = start; cursor < end; cursor += 1) {
        const mag = Math.max(Math.abs(mins[cursor]!), Math.abs(maxs[cursor]!))
        if (mag > peak) peak = mag
      }
      peaks.push(peak)
    }
    const globalMax = Math.max(...peaks)
    const scale = globalMax > 0 ? 1 / globalMax : 1
    return peaks.map((value) => Number(Math.min(1, value * scale).toFixed(3)))
  }

  /** Signed min/max waveform envelope at the requested point count, matching Desktop Rust. */
  finishResolution(points: number): WaveformPeakResolution {
    const { mins, maxs } = this.rawBuckets()
    if (mins.length === 0) {
      return {
        points,
        minimum: new Array<number>(points).fill(0),
        maximum: new Array<number>(points).fill(0),
      }
    }
    const minimum: number[] = []
    const maximum: number[] = []
    for (let index = 0; index < points; index += 1) {
      const start = Math.floor((index * mins.length) / points)
      const end = Math.min(
        mins.length,
        Math.max(start + 1, Math.floor(((index + 1) * mins.length) / points)),
      )
      let lo = 0
      let hi = 0
      for (let cursor = start; cursor < end; cursor += 1) {
        if (mins[cursor]! < lo) lo = mins[cursor]!
        if (maxs[cursor]! > hi) hi = maxs[cursor]!
      }
      minimum.push(Number(lo.toFixed(4)))
      maximum.push(Number(hi.toFixed(4)))
    }
    return { points, minimum, maximum }
  }
}

function streamPcmPeaks(
  command: string,
  args: string[],
  signal?: AbortSignal,
): Promise<{ peaks: number[]; resolutions: WaveformPeakResolution[]; samples: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], signal })
    const accumulator = new PeakAccumulator()
    let stderr = Buffer.alloc(0)
    child.stdout.on('data', (chunk: Buffer) => accumulator.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk]).subarray(-MAX_STDERR_BYTES)
    })
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, PROCESS_TIMEOUT_MS)
    child.once('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timeout)
      if (code === 0) {
        resolve({
          peaks: accumulator.finish(),
          resolutions: WAVEFORM_RESOLUTIONS.map((points) => accumulator.finishResolution(points)),
          samples: accumulator.samples,
        })
      } else {
        reject(
          new Error(
            `${command} ${timedOut ? `timed out after ${PROCESS_TIMEOUT_MS} ms` : `failed (${code ?? 'signal'})`}: ${stderr.toString('utf8').slice(-4_000)}`,
          ),
        )
      }
    })
  })
}

export class FfmpegHostedMediaPipeline implements HostedMediaPipeline {
  constructor(
    private readonly objectStore: ObjectStore,
    private readonly ffmpeg = 'ffmpeg',
    private readonly ffprobe = 'ffprobe',
  ) {}

  private async downloadVerifiedSource(
    item: Item,
    assetId: StableId,
  ): Promise<{ source: AudioAsset; temporary: string; inputPath: string }> {
    const source = item.audioAssets.find((asset) => asset.id === assetId)
    if (!source) throw new Error(`Audio Asset ${assetId} is unavailable on Item ${item.id}.`)
    return { source, ...(await downloadVerifiedSource(this.objectStore, source, 'cesta-media-')) }
  }

  private async probe(
    inputPath: string,
    signal?: AbortSignal,
  ): Promise<{
    probe: AudioProbe
    ffprobeVersion: string
  }> {
    const [probeOut, ffprobeVersion] = await Promise.all([
      runProcess(
        this.ffprobe,
        ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', inputPath],
        signal,
        2 * 1024 * 1024,
      ),
      toolVersion(this.ffprobe),
    ])
    return {
      probe: JSON.parse(probeOut.stdout.toString('utf8')) as AudioProbe,
      ffprobeVersion,
    }
  }

  async extractMetadata(
    item: Item,
    assetId: StableId,
    signal?: AbortSignal,
  ): Promise<MediaPipelineResult> {
    const { source, temporary, inputPath } = await this.downloadVerifiedSource(item, assetId)
    try {
      const { probe, ffprobeVersion } = await this.probe(inputPath, signal)
      const audio = probe.streams?.find((stream) => stream.codec_type === 'audio')
      if (!audio) throw new Error('Source file has no audio stream.')
      const duration = Number(probe.format?.duration)
      const sampleRate = Number(audio.sample_rate)
      const bitDepth = Number(audio.bits_per_raw_sample ?? audio.bits_per_sample)
      const container = probe.format?.format_name?.split(',')[0]
      const probed: Partial<AudioAsset> = {
        ...(container ? { container } : {}),
        ...(audio.codec_name ? { codec: audio.codec_name } : {}),
        ...(Number.isFinite(duration) && duration >= 0
          ? { durationMs: Math.round(duration * 1000) }
          : {}),
        ...(Number.isSafeInteger(sampleRate) && sampleRate > 0 ? { sampleRateHz: sampleRate } : {}),
        ...(Number.isSafeInteger(bitDepth) && bitDepth > 0 ? { bitDepth } : {}),
        ...(audio.channels ? { channels: audio.channels } : {}),
        ...(audio.channel_layout ? { channelLayout: audio.channel_layout } : {}),
        extractorName: 'ffprobe',
        extractorVersion: ffprobeVersion,
      }
      const apply = (current: Item): Item => {
        const target = current.audioAssets.find((asset) => asset.id === source.id)
        if (target?.sha256 !== source.sha256) {
          throw new Error('The source Asset changed while its metadata was extracted.')
        }
        return {
          ...current,
          audioAssets: current.audioAssets.map((asset) =>
            asset.id === source.id
              ? {
                  ...asset,
                  ...probed,
                  embeddedMetadata: { ...asset.embeddedMetadata, ...(probe.format?.tags ?? {}) },
                  rawExtraction: { ...asset.rawExtraction, ffprobe: probe },
                }
              : asset,
          ),
          revision: current.revision + 1,
          updatedAt: new Date().toISOString(),
        }
      }
      return {
        item: apply(item),
        outputArtifactIds: [source.id],
        toolVersions: { ffprobe: ffprobeVersion },
        reapply: apply,
      }
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }

  async generatePreview(
    item: Item,
    assetId: StableId,
    signal?: AbortSignal,
  ): Promise<MediaPipelineResult> {
    const existing = item.audioAssets.find(
      (asset) => asset.role === 'web_preview' && asset.sourceAssetId === assetId,
    )
    if (existing) {
      return {
        item,
        outputArtifactIds: [existing.id],
        toolVersions: { ffmpeg: 'existing' },
      }
    }
    const { source, temporary, inputPath } = await this.downloadVerifiedSource(item, assetId)
    const outputPath = join(temporary, 'preview.mp3')
    try {
      await runProcess(
        this.ffmpeg,
        [
          '-hide_banner',
          '-nostdin',
          '-v',
          'error',
          '-y',
          '-i',
          inputPath,
          '-map',
          '0:a:0',
          '-map_metadata',
          '-1',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '192k',
          outputPath,
        ],
        signal,
      )
      const outputSha256 = await sha256File(outputPath)
      const objectKey = `objects/sha256/${outputSha256.slice(0, 2)}/${outputSha256}`
      const receipt = await this.objectStore.put(objectKey, createReadStream(outputPath))
      if (receipt.sha256 !== outputSha256) {
        throw new Error('Stored web preview checksum mismatch.')
      }
      const [{ probe, ffprobeVersion }, ffmpegVersion] = await Promise.all([
        this.probe(outputPath, signal),
        toolVersion(this.ffmpeg),
      ])
      const audio = probe.streams?.find((stream) => stream.codec_type === 'audio')
      const duration = Number(probe.format?.duration)
      const sampleRate = Number(audio?.sample_rate)
      const now = new Date()
      const previewId = createStableId(now.getTime())
      const baseStem = source.originalFilename.replace(/\.[^.]+$/u, '') || 'recording'
      const previewAsset: AudioAsset = {
        id: previewId,
        itemId: item.id,
        role: 'web_preview',
        sourceAssetId: source.id,
        originalFilename: `${baseStem}-preview.mp3`,
        storageUri: receipt.key,
        mimeType: 'audio/mpeg',
        container: 'mp3',
        codec: audio?.codec_name ?? 'mp3',
        fileSizeBytes: receipt.sizeBytes,
        sha256: receipt.sha256,
        ...(Number.isFinite(duration) ? { durationMs: Math.round(duration * 1000) } : {}),
        ...(Number.isSafeInteger(sampleRate) && sampleRate > 0 ? { sampleRateHz: sampleRate } : {}),
        ...(audio?.channels ? { channels: audio.channels } : {}),
        embeddedMetadata: {},
        rawExtraction: {
          preview: {
            sourceAssetId: source.id,
            sourceSha256: source.sha256,
            ffprobe: probe,
          },
        },
        extractorName: 'ffmpeg/ffprobe',
        extractorVersion: ffprobeVersion,
        ingestStatus: 'ready',
        createdAt: now.toISOString(),
      }
      const next = attachAudioAsset(item, previewAsset, now)
      return {
        item: next,
        outputArtifactIds: [previewId],
        toolVersions: { ffmpeg: ffmpegVersion, ffprobe: ffprobeVersion },
        reapply: (current) => {
          if (
            current.audioAssets.some(
              (asset) =>
                asset.id === previewId ||
                (asset.role === 'web_preview' && asset.sourceAssetId === source.id),
            )
          ) {
            return null
          }
          if (!current.audioAssets.some((asset) => asset.id === source.id)) {
            throw new Error('The source Asset was removed while its preview was rendered.')
          }
          return attachAudioAsset(current, previewAsset, new Date())
        },
      }
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }

  async generateWaveformPeaks(
    item: Item,
    assetId: StableId,
    signal?: AbortSignal,
  ): Promise<MediaPipelineResult> {
    const { source, temporary, inputPath } = await this.downloadVerifiedSource(item, assetId)
    try {
      const [{ peaks, resolutions, samples }, ffmpegVersion] = await Promise.all([
        streamPcmPeaks(
          this.ffmpeg,
          [
            '-hide_banner',
            '-nostdin',
            '-v',
            'error',
            '-i',
            inputPath,
            '-map',
            '0:a:0',
            '-ac',
            '1',
            '-ar',
            '8000',
            '-f',
            's16le',
            'pipe:1',
          ],
          signal,
        ),
        toolVersion(this.ffmpeg),
      ])
      const payload = Buffer.from(
        JSON.stringify({
          version: 1,
          source_sha256: source.sha256,
          sample_rate_hz: 8_000,
          sample_count: samples,
          channels: 1,
          buckets: peaks.length,
          sourceAssetId: source.id,
          sourceSha256: source.sha256,
          peaks,
          resolutions,
        }),
        'utf8',
      )
      const digest = createHash('sha256').update(payload).digest('hex')
      const peaksKey = 'objects/sha256/' + digest.slice(0, 2) + '/' + digest
      const receipt = await this.objectStore.put(peaksKey, Readable.from(payload))
      if (receipt.sha256 !== digest) throw new Error('Stored waveform checksum mismatch.')
      const apply = (current: Item): Item => {
        const existingDerivatives =
          typeof current.customFields['cesta:derivatives'] === 'object' &&
          current.customFields['cesta:derivatives'] !== null &&
          !Array.isArray(current.customFields['cesta:derivatives'])
            ? (current.customFields['cesta:derivatives'] as Record<string, unknown>)
            : {}
        const existingByAsset =
          typeof existingDerivatives.byAsset === 'object' &&
          existingDerivatives.byAsset !== null &&
          !Array.isArray(existingDerivatives.byAsset)
            ? (existingDerivatives.byAsset as Record<string, unknown>)
            : {}
        const existingForAsset =
          typeof existingByAsset[source.id] === 'object' &&
          existingByAsset[source.id] !== null &&
          !Array.isArray(existingByAsset[source.id])
            ? (existingByAsset[source.id] as Record<string, unknown>)
            : {}
        return {
          ...current,
          customFields: {
            ...current.customFields,
            'cesta:derivatives': {
              ...existingDerivatives,
              waveform_peaks: peaksKey,
              byAsset: {
                ...existingByAsset,
                [source.id]: {
                  ...existingForAsset,
                  waveform_peaks: peaksKey,
                },
              },
            },
          },
          revision: current.revision + 1,
          updatedAt: new Date().toISOString(),
        }
      }
      return {
        item: apply(item),
        outputArtifactIds: [source.id],
        toolVersions: { ffmpeg: ffmpegVersion },
        reapply: apply,
      }
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }
}
