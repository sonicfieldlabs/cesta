import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import {
  attachAudioAsset,
  createStableId,
  EQ_MAX_PEAKING_BANDS,
  type AudioAsset,
  type EditOperation,
  type EditRecipe,
  type FadeCurve,
  type Item,
} from '@cesta/domain'
import type { ObjectStore } from '@cesta/server'
import { downloadVerifiedSource, toolVersion } from './worker-io.js'

export interface EditRendererResult {
  item: Item
  asset: AudioAsset
  toolVersions: Record<string, string>
  /**
   * Applies the same result to a newer revision of the Item, for a save that lost a revision race.
   * Returns null when there is nothing left to apply.
   */
  reapply?: (current: Item) => Item | null
}

export interface HostedEditRenderer {
  render(item: Item, recipe: EditRecipe, signal?: AbortSignal): Promise<EditRendererResult>
}

interface ProcessResult {
  stdout: string
  stderr: string
}

interface AudioProbe {
  streams?: Array<{
    codec_type?: string
    codec_name?: string
    sample_rate?: string
    channels?: number
    bits_per_raw_sample?: string
    bits_per_sample?: number
  }>
  format?: { format_name?: string; duration?: string }
}

interface LoudnessMeasurement {
  input_i: string
  input_tp: string
  input_lra: string
  input_thresh: string
  target_offset: string
}

const codecByContainer: Record<EditRecipe['output']['container'], string> = {
  wav: 'pcm_s24le',
  flac: 'flac',
  mp3: 'libmp3lame',
  m4a: 'aac',
  ogg: 'libopus',
}

const mimeByContainer: Record<EditRecipe['output']['container'], string> = {
  wav: 'audio/wav',
  flac: 'audio/flac',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
}

const allowedCodecs: Record<EditRecipe['output']['container'], Set<string>> = {
  wav: new Set(['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le']),
  flac: new Set(['flac']),
  mp3: new Set(['libmp3lame']),
  m4a: new Set(['aac']),
  ogg: new Set(['libopus', 'libvorbis']),
}

// The curve name is interpolated into an ffmpeg filtergraph, so it must map
// through this allowlist. The domain enum's `linear` maps to ffmpeg's `tri`
// (ffmpeg has no `linear` curve).
const ffmpegFadeCurves: Record<FadeCurve, string> = { linear: 'tri', qsin: 'qsin', exp: 'exp' }

function ffmpegFadeCurve(curve: FadeCurve): string {
  const mapped = ffmpegFadeCurves[curve]
  if (!mapped) throw new Error(`Unsupported fade curve: ${curve}.`)
  return mapped
}

const MAX_PROCESS_OUTPUT_BYTES = 128 * 1024
const configuredTimeoutMs = Number(process.env.CESTA_RENDER_PROCESS_TIMEOUT_MS ?? 30 * 60 * 1_000)
const PROCESS_TIMEOUT_MS =
  Number.isSafeInteger(configuredTimeoutMs) &&
  configuredTimeoutMs >= 1_000 &&
  configuredTimeoutMs <= 60 * 60 * 1_000
    ? configuredTimeoutMs
    : 30 * 60 * 1_000

function processOutput(
  command: string,
  args: string[],
  signal?: AbortSignal,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], signal })
    let stdout = Buffer.alloc(0)
    let stderr = Buffer.alloc(0)
    const append = (current: Buffer, chunk: Buffer) =>
      Buffer.concat([current, chunk]).subarray(-MAX_PROCESS_OUTPUT_BYTES)
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = append(stdout, chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = append(stderr, chunk)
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
      const result = {
        stdout: stdout.toString('utf8'),
        stderr: stderr.toString('utf8'),
      }
      if (code === 0) resolve(result)
      else
        reject(
          new Error(
            `${command} ${timedOut ? `timed out after ${PROCESS_TIMEOUT_MS} ms` : `failed (${code ?? 'signal'})`}: ${result.stderr.slice(-4_000)}`,
          ),
        )
    })
  })
}

function seconds(milliseconds: number): string {
  return (milliseconds / 1000).toFixed(6)
}

export function compileFilters(
  recipe: EditRecipe,
  source: AudioAsset,
): {
  filters: string[]
  normalization?: Extract<EditOperation, { type: 'peak_normalize' | 'loudness_normalize' }>
} {
  const filters: string[] = []
  let durationMs = source.durationMs
  let currentChannels = source.channels && source.channels > 0 ? source.channels : undefined
  let normalization:
    Extract<EditOperation, { type: 'peak_normalize' | 'loudness_normalize' }> | undefined
  for (const operation of recipe.operations) {
    switch (operation.type) {
      case 'trim':
        if (
          !Number.isFinite(operation.startMs) ||
          !Number.isFinite(operation.endMs) ||
          operation.startMs < 0 ||
          operation.endMs <= operation.startMs
        ) {
          throw new Error('Trim bounds must be finite with endMs > startMs >= 0.')
        }
        filters.push(`atrim=start=${seconds(operation.startMs)}:end=${seconds(operation.endMs)}`)
        filters.push('asetpts=PTS-STARTPTS')
        durationMs = operation.endMs - operation.startMs
        break
      case 'fade_in':
        if (!Number.isFinite(operation.durationMs) || operation.durationMs <= 0) {
          throw new Error('Fade-in duration must be finite and positive.')
        }
        filters.push(
          `afade=t=in:st=0:d=${seconds(operation.durationMs)}:curve=${ffmpegFadeCurve(operation.curve)}`,
        )
        break
      case 'fade_out':
        if (!Number.isFinite(operation.durationMs) || operation.durationMs <= 0) {
          throw new Error('Fade-out duration must be finite and positive.')
        }
        if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs <= 0) {
          throw new Error('Fade-out requires a known source duration.')
        }
        filters.push(
          `afade=t=out:st=${seconds(Math.max(0, durationMs - operation.durationMs))}:d=${seconds(operation.durationMs)}:curve=${ffmpegFadeCurve(operation.curve)}`,
        )
        break
      case 'eq': {
        const checkFreq = (hz: number) => {
          if (!Number.isFinite(hz) || hz < 20 || hz > 20_000) {
            throw new Error(`Invalid EQ frequency: ${hz} Hz.`)
          }
          return hz.toFixed(2)
        }
        if (operation.bands.length > EQ_MAX_PEAKING_BANDS) {
          throw new Error(`EQ operation supports at most ${EQ_MAX_PEAKING_BANDS} peaking bands.`)
        }
        if (operation.highpass.enabled) {
          filters.push(`highpass=f=${checkFreq(operation.highpass.frequencyHz)}`)
        }
        for (const band of operation.bands) {
          if (!band.enabled) continue
          const freq = checkFreq(band.frequencyHz)
          if (!Number.isFinite(band.gainDb) || band.gainDb < -18 || band.gainDb > 18) {
            throw new Error(`Invalid EQ band gain: ${band.gainDb} dB.`)
          }
          if (!Number.isFinite(band.q) || band.q < 0.2 || band.q > 12) {
            throw new Error(`Invalid EQ band Q: ${band.q}.`)
          }
          if (Math.abs(band.gainDb) > 1e-4) {
            filters.push(
              `equalizer=f=${freq}:t=q:w=${band.q.toFixed(4)}:g=${band.gainDb.toFixed(4)}`,
            )
          }
        }
        if (operation.lowpass.enabled) {
          filters.push(`lowpass=f=${checkFreq(operation.lowpass.frequencyHz)}`)
        }
        break
      }
      case 'gain':
        if (!Number.isFinite(operation.db) || operation.db < -96 || operation.db > 48) {
          throw new Error(`Invalid gain value: ${operation.db} dB.`)
        }
        filters.push(`volume=${operation.db.toFixed(4)}dB`)
        break
      case 'channel_select':
        if (
          operation.channels.length === 0 ||
          operation.channels.some((channel) => !Number.isSafeInteger(channel) || channel < 1)
        ) {
          throw new Error('Channel selection must include positive integer channel numbers.')
        }
        if (
          currentChannels !== undefined &&
          operation.channels.some((channel) => channel > currentChannels!)
        ) {
          throw new Error(
            `Cannot select channel above available channel count (${currentChannels}).`,
          )
        }
        filters.push(
          `pan=${operation.channels.length}c|${operation.channels
            .map((channel, index) => `c${index}=c${channel - 1}`)
            .join('|')}`,
        )
        currentChannels = operation.channels.length
        break
      case 'mono_downmix':
        if (operation.strategy === 'right' && currentChannels === 1) {
          throw new Error('Right-channel mono downmix requires at least 2 channels.')
        }
        filters.push(
          operation.strategy === 'left'
            ? 'pan=mono|c0=c0'
            : operation.strategy === 'right'
              ? 'pan=mono|c0=c1'
              : 'aformat=channel_layouts=mono',
        )
        currentChannels = 1
        break
      case 'peak_normalize':
        if (
          !Number.isFinite(operation.targetDbfs) ||
          operation.targetDbfs < -60 ||
          operation.targetDbfs > 0
        ) {
          throw new Error(`Invalid peak normalization target: ${operation.targetDbfs} dBFS.`)
        }
        normalization = operation
        break
      case 'loudness_normalize':
        if (
          !Number.isFinite(operation.integratedLufs) ||
          operation.integratedLufs < -70 ||
          operation.integratedLufs > -5
        ) {
          throw new Error(`Invalid integrated loudness target: ${operation.integratedLufs} LUFS.`)
        }
        if (
          !Number.isFinite(operation.truePeakDbtp) ||
          operation.truePeakDbtp < -9 ||
          operation.truePeakDbtp > 0
        ) {
          throw new Error(`Invalid true peak ceiling: ${operation.truePeakDbtp} dBTP.`)
        }
        normalization = operation
        break
    }
  }
  // The channel policy joins the chain before normalisation, so a mono or stereo output is
  // measured as it will be written (the `-ac` output option alone would downmix afterwards).
  if (recipe.output.channelPolicy === 'mono') filters.push('aformat=channel_layouts=mono')
  if (recipe.output.channelPolicy === 'stereo') filters.push('aformat=channel_layouts=stereo')
  return { filters, ...(normalization ? { normalization } : {}) }
}

export function parseLoudnormJson(stderr: string): LoudnessMeasurement | undefined {
  let searchFrom = stderr.length
  while (searchFrom > 0) {
    const start = stderr.lastIndexOf('{', searchFrom - 1)
    if (start < 0) break
    const end = stderr.indexOf('}', start)
    if (end > start) {
      const candidate = stderr.slice(start, end + 1)
      if (candidate.includes('"input_i"')) {
        try {
          const parsed = JSON.parse(candidate) as Partial<LoudnessMeasurement>
          if (
            typeof parsed.input_i === 'string' &&
            typeof parsed.input_tp === 'string' &&
            typeof parsed.input_lra === 'string' &&
            typeof parsed.input_thresh === 'string' &&
            typeof parsed.target_offset === 'string'
          ) {
            return parsed as LoudnessMeasurement
          }
        } catch {
          // Keep scanning earlier `{ ... }` blocks.
        }
      }
    }
    searchFrom = start
  }
  return undefined
}

async function normalizationFilter(
  inputPath: string,
  filters: string[],
  operation: Extract<EditOperation, { type: 'peak_normalize' | 'loudness_normalize' }>,
  ffmpeg: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (operation.type === 'peak_normalize') {
    const chain = [...filters, 'volumedetect'].join(',')
    const result = await processOutput(
      ffmpeg,
      ['-hide_banner', '-nostdin', '-v', 'info', '-i', inputPath, '-af', chain, '-f', 'null', '-'],
      signal,
    )
    const match = result.stderr.match(/max_volume:\s*(-?(?:inf|\d+(?:\.\d+)?))\s*dB/iu)
    if (!match) throw new Error('FFmpeg did not report a measurable peak.')
    const measured = Number(match[1])
    if (!Number.isFinite(measured) || measured <= -120) return undefined
    const gainDb = operation.targetDbfs - measured
    if (!Number.isFinite(gainDb) || Math.abs(gainDb) <= 1e-4) return undefined
    return `volume=${gainDb.toFixed(4)}dB`
  }
  const loudnorm = `loudnorm=I=${operation.integratedLufs.toFixed(4)}:TP=${operation.truePeakDbtp.toFixed(4)}:LRA=11:print_format=json`
  const result = await processOutput(
    ffmpeg,
    [
      '-hide_banner',
      '-nostdin',
      '-v',
      'info',
      '-i',
      inputPath,
      '-af',
      [...filters, loudnorm].join(','),
      '-f',
      'null',
      '-',
    ],
    signal,
  )
  const measured = parseLoudnormJson(result.stderr)
  if (!measured) throw new Error('FFmpeg loudness analysis did not return JSON.')
  if (measured.input_i.trim().toLowerCase() === '-inf') return undefined
  const numeric = {
    input_i: Number(measured.input_i),
    input_tp: Number(measured.input_tp),
    input_lra: Number(measured.input_lra),
    input_thresh: Number(measured.input_thresh),
    target_offset: Number(measured.target_offset),
  }
  for (const [key, value] of Object.entries(numeric)) {
    if (!Number.isFinite(value)) throw new Error(`Invalid loudness measurement ${key}.`)
  }
  return `loudnorm=I=${operation.integratedLufs.toFixed(4)}:TP=${operation.truePeakDbtp.toFixed(4)}:LRA=11:measured_I=${numeric.input_i.toFixed(4)}:measured_TP=${numeric.input_tp.toFixed(4)}:measured_LRA=${numeric.input_lra.toFixed(4)}:measured_thresh=${numeric.input_thresh.toFixed(4)}:offset=${numeric.target_offset.toFixed(4)}:linear=true:print_format=summary`
}

/**
 * ffmpeg arguments for the final render. `sourceSampleRateHz` is the probed rate of the input:
 * with the `preserve` policy it is written out explicitly, because `loudnorm` resamples to
 * 192 kHz internally and would otherwise leave the derivative at that rate.
 */
export function renderArguments(
  recipe: EditRecipe,
  inputPath: string,
  outputPath: string,
  filters: string[],
  sourceSampleRateHz?: number,
): string[] {
  const codec = recipe.output.codec ?? codecByContainer[recipe.output.container]
  if (!allowedCodecs[recipe.output.container].has(codec)) {
    throw new Error(`Codec ${codec} is not allowed for ${recipe.output.container}.`)
  }
  const args = [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-i',
    inputPath,
    '-map_metadata',
    '-1',
  ]
  if (filters.length) args.push('-af', filters.join(','))
  args.push('-c:a', codec)
  if (recipe.output.sampleRatePolicy !== 'preserve') {
    args.push('-ar', recipe.output.sampleRatePolicy)
  } else if (sourceSampleRateHz !== undefined) {
    args.push('-ar', String(sourceSampleRateHz))
  }
  if (recipe.output.channelPolicy === 'mono') args.push('-ac', '1')
  if (recipe.output.channelPolicy === 'stereo') args.push('-ac', '2')
  args.push(outputPath)
  return args
}

function slug(value: string): string {
  return (
    value
      .normalize('NFKD')
      .replace(/[^a-zA-Z0-9]+/gu, '-')
      .replace(/^-|-$/gu, '')
      .toLocaleLowerCase('en-US')
      .slice(0, 80) || 'cesta-edit'
  )
}

function probedSampleRate(probe: AudioProbe): number | undefined {
  const audio = probe.streams?.find((stream) => stream.codec_type === 'audio')
  const rate = Number(audio?.sample_rate)
  return Number.isSafeInteger(rate) && rate > 0 ? rate : undefined
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export class FfmpegEditRenderer implements HostedEditRenderer {
  constructor(
    private readonly objectStore: ObjectStore,
    private readonly ffmpeg = 'ffmpeg',
    private readonly ffprobe = 'ffprobe',
  ) {}

  async render(item: Item, recipe: EditRecipe, signal?: AbortSignal): Promise<EditRendererResult> {
    const source = item.audioAssets.find((asset) => asset.id === recipe.sourceAssetId)
    if (!source) throw new Error('The Edit Recipe source Asset is unavailable.')
    const { temporary, inputPath } = await downloadVerifiedSource(
      this.objectStore,
      source,
      'cesta-edit-',
    )
    const outputPath = join(temporary, `render.${recipe.output.container}`)
    try {
      const sourceSampleRateHz =
        recipe.output.sampleRatePolicy === 'preserve'
          ? probedSampleRate(
              JSON.parse(
                (
                  await processOutput(
                    this.ffprobe,
                    ['-v', 'error', '-show_streams', '-of', 'json', inputPath],
                    signal,
                  )
                ).stdout,
              ) as AudioProbe,
            )
          : undefined
      const compiled = compileFilters(recipe, source)
      if (compiled.normalization) {
        const filter = await normalizationFilter(
          inputPath,
          compiled.filters,
          compiled.normalization,
          this.ffmpeg,
          signal,
        )
        if (filter) compiled.filters.push(filter)
      }
      await processOutput(
        this.ffmpeg,
        renderArguments(recipe, inputPath, outputPath, compiled.filters, sourceSampleRateHz),
        signal,
      )
      const outputSha256 = await sha256File(outputPath)
      const objectKey = `objects/sha256/${outputSha256.slice(0, 2)}/${outputSha256}`
      const receipt = await this.objectStore.put(objectKey, createReadStream(outputPath))
      if (receipt.sha256 !== outputSha256) {
        throw new Error('Stored derivative checksum does not match the rendered output.')
      }
      const probeResult = await processOutput(
        this.ffprobe,
        ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', outputPath],
        signal,
      )
      const probe = JSON.parse(probeResult.stdout) as AudioProbe
      const audio = probe.streams?.find((stream) => stream.codec_type === 'audio')
      if (!audio) throw new Error('Rendered output has no audio stream.')
      const [ffmpegVersion, ffprobeVersion] = await Promise.all([
        toolVersion(this.ffmpeg),
        toolVersion(this.ffprobe),
      ])
      const now = new Date()
      const assetId = createStableId(now.getTime())
      const duration = Number(probe.format?.duration)
      const sampleRate = Number(audio.sample_rate)
      const bitDepth = Number(audio.bits_per_raw_sample ?? audio.bits_per_sample)
      const asset: AudioAsset = {
        id: assetId,
        itemId: item.id,
        role: 'edited_derivative',
        sourceAssetId: source.id,
        editRecipeId: recipe.id,
        originalFilename: `${slug(recipe.name)}-v${recipe.version}.${recipe.output.container}`,
        storageUri: receipt.key,
        mimeType: mimeByContainer[recipe.output.container],
        container: recipe.output.container,
        ...(audio.codec_name ? { codec: audio.codec_name } : {}),
        fileSizeBytes: receipt.sizeBytes,
        sha256: receipt.sha256,
        ...(Number.isFinite(duration) ? { durationMs: Math.round(duration * 1000) } : {}),
        ...(Number.isSafeInteger(sampleRate) && sampleRate > 0 ? { sampleRateHz: sampleRate } : {}),
        ...(Number.isSafeInteger(bitDepth) && bitDepth > 0 ? { bitDepth } : {}),
        ...(audio.channels ? { channels: audio.channels } : {}),
        embeddedMetadata: {},
        rawExtraction: {
          renderer: {
            recipeId: recipe.id,
            sourceAssetId: source.id,
            sourceSha256: source.sha256,
            recipe,
            ffprobe: probe,
          },
        },
        extractorName: 'ffmpeg/ffprobe',
        extractorVersion: ffprobeVersion,
        ingestStatus: 'ready',
        createdAt: now.toISOString(),
      }
      const next = attachAudioAsset(item, asset, now)
      const sourceAfter = await this.objectStore.head(source.storageUri)
      if (!sourceAfter || sourceAfter.sha256 !== source.sha256) {
        throw new Error('The source checksum changed during rendering.')
      }
      return {
        item: next,
        asset,
        toolVersions: { ffmpeg: ffmpegVersion, ffprobe: ffprobeVersion },
        reapply: (current) => {
          if (current.audioAssets.some((existing) => existing.id === asset.id)) return null
          const currentSource = current.audioAssets.find((candidate) => candidate.id === source.id)
          if (currentSource?.sha256 !== source.sha256) {
            throw new Error('The Edit Recipe source Asset changed while rendering.')
          }
          if (!current.editRecipes?.some((candidate) => candidate.id === recipe.id)) {
            throw new Error('The Edit Recipe was removed while rendering.')
          }
          return attachAudioAsset(current, asset, new Date())
        },
      }
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }
}
