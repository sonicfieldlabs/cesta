import type {
  AudioAsset,
  CodedSilence,
  ListeningScore,
  SoundTrackCue,
  StableId,
} from '@cesta/domain'
import type { SoundCueRuntime } from '../workstation/store.js'
import { evaluateSoundTrackMix } from './automation.js'
import { cueIsAudible, soundCueVolume, trackIsAudible } from './playback.js'

const BUDGET = 256 * 1024 * 1024
export class ScoreCapacityError extends Error {}
export class ScoreSourceError extends Error {
  constructor(readonly cueId: StableId) {
    super(cueId)
  }
}
type Source = { asset: AudioAsset; read: () => Promise<ArrayBuffer> }

/** Render all cue windows against one sample clock, then play or loop one immutable mix.
 * No DOM clock, timer or main-thread callback controls a cue boundary. */
export async function mixScore(
  score: ListeningScore,
  resolve: (id: StableId) => Source | undefined,
  runtimeFor: (id: StableId) => SoundCueRuntime,
  signal: AbortSignal,
  sampleRate = 48_000,
) {
  const frames = Math.ceil((score.durationMs * sampleRate) / 1000)
  let bytes = frames * 8
  const tracks = score.tracks.filter((track) => track.kind === 'sound')
  const solo = tracks.some((track) => track.mixer.solo && !track.mixer.muted)
  const sources = new Map<StableId, { source: Source; cue: SoundTrackCue }>()
  for (const track of tracks) {
    if (!trackIsAudible(track, solo)) continue
    for (const cue of track.cues) {
      if (!cueIsAudible(runtimeFor(cue.id))) continue
      bytes += Math.ceil(cue.durationMs / 2 + 2) * 8
      if (sources.has(cue.audioAssetId)) continue
      const source = resolve(cue.audioAssetId)
      if (!source) throw new ScoreSourceError(cue.id)
      const { asset } = source
      if (asset.durationMs !== undefined) {
        if (asset.durationMs <= 0) throw new ScoreCapacityError()
        bytes +=
          asset.fileSizeBytes +
          Math.ceil((asset.durationMs * sampleRate) / 1000) * (asset.channels ?? 2) * 4
      } else {
        if (asset.fileSizeBytes <= 0 || asset.fileSizeBytes * 9 > BUDGET) {
          throw new ScoreCapacityError()
        }
        bytes += asset.fileSizeBytes
      }
      sources.set(cue.audioAssetId, { source, cue })
    }
  }
  if (!Number.isSafeInteger(bytes) || frames <= 0 || bytes > BUDGET) throw new ScoreCapacityError()
  const offline = new OfflineAudioContext(2, frames, sampleRate)
  const buffers = new Map<StableId, AudioBuffer>()
  let actual = frames * 8
  for (const [id, { source, cue }] of sources) {
    signal.throwIfAborted()
    try {
      const data = await source.read()
      signal.throwIfAborted()
      if (actual + data.byteLength > BUDGET) throw new ScoreCapacityError()
      const buffer = await offline.decodeAudioData(data)
      actual += buffer.length * buffer.numberOfChannels * 4
      if (actual > BUDGET) throw new ScoreCapacityError()
      buffers.set(id, buffer)
    } catch (error) {
      if (error instanceof ScoreCapacityError) throw error
      throw new ScoreSourceError(cue.id)
    }
  }
  signal.throwIfAborted()
  for (const track of tracks) {
    if (!trackIsAudible(track, solo)) continue
    for (const cue of track.cues) {
      const runtime = runtimeFor(cue.id)
      if (!cueIsAudible(runtime)) continue
      const buffer = buffers.get(cue.audioAssetId)
      if (!buffer || cue.sourceStartMs >= buffer.duration * 1000) throw new ScoreSourceError(cue.id)
      const source = offline.createBufferSource()
      source.buffer = buffer
      const level = offline.createGain()
      const pan = offline.createStereoPanner()
      const count = Math.ceil(cue.durationMs / 2) + 1
      const gainCurve = new Float32Array(count)
      const panCurve = new Float32Array(count)
      for (let i = 0; i < count; i++) {
        const local = (cue.durationMs * i) / (count - 1)
        const mix = evaluateSoundTrackMix(track, cue.startMs + local)
        gainCurve[i] = soundCueVolume(cue, runtime, local, mix.gainDb)
        panCurve[i] = mix.pan
      }
      const start = cue.startMs / 1000,
        duration = cue.durationMs / 1000
      level.gain.setValueCurveAtTime(gainCurve, start, duration)
      pan.pan.setValueCurveAtTime(panCurve, start, duration)
      source.connect(level).connect(pan).connect(offline.destination)
      source.start(start, cue.sourceStartMs / 1000, duration)
    }
  }
  const mix = await offline.startRendering()
  signal.throwIfAborted()
  applyCodedSilence(mix, score.codedSilences)
  return mix
}

/** A frame belongs to [start, end) iff its timestamp does. Round both edges up. */
export function applyCodedSilence(
  mix: Pick<AudioBuffer, 'sampleRate' | 'length' | 'numberOfChannels' | 'getChannelData'>,
  silences: ReadonlyArray<Pick<CodedSilence, 'startMs' | 'durationMs'>>,
) {
  const frame = (ms: number) =>
    Math.max(0, Math.min(mix.length, Math.ceil((ms * mix.sampleRate) / 1000)))
  const ranges: { start: number; end: number }[] = []
  for (const { startMs, durationMs } of [...silences].sort((a, b) => a.startMs - b.startMs)) {
    const start = frame(startMs)
    const end = frame(startMs + durationMs)
    if (end <= start) continue
    const previous = ranges.at(-1)
    if (previous && start <= previous.end) previous.end = Math.max(previous.end, end)
    else ranges.push({ start, end })
  }

  // A short gap shares one envelope. Each frame takes the gain of the nearer
  // silent edge exactly once, even when the 3 ms shoulders would overlap.
  const ramp = Math.round(0.003 * mix.sampleRate)
  const gain = (distance: number) => 0.5 * (1 - Math.cos((Math.PI * distance) / (ramp + 1)))
  for (const [index, { start, end }] of ranges.entries()) {
    const previous = ranges[index - 1]
    const next = ranges[index + 1]
    const before = Math.min(ramp, previous ? Math.floor((start - previous.end) / 2) : start)
    const after = Math.min(ramp, next ? Math.ceil((next.start - end) / 2) : mix.length - end)
    for (let ch = 0; ch < mix.numberOfChannels; ch++) {
      const data = mix.getChannelData(ch)
      for (let i = 1; i <= before; i++) data[start - i] = data[start - i]! * gain(i)
      data.fill(0, start, end)
      for (let i = 0; i < after; i++) data[end + i] = data[end + i]! * gain(i + 1)
    }
  }
}

export function playMix(
  context: AudioContext,
  buffer: AudioBuffer,
  offsetMs: number,
  loop: boolean,
  onEnd: () => void,
) {
  const source = context.createBufferSource()
  source.buffer = buffer
  source.loop = loop
  source.connect(context.destination)
  source.onended = onEnd
  // A fractional launch time (25 ms is 1102.5 frames at 44.1 kHz) makes
  // Web Audio interpolate across the silence even when both rates match.
  const rate = context.sampleRate
  const start = (Math.round(context.currentTime * rate) + Math.ceil(rate * 0.025)) / rate
  const offset = Math.ceil((offsetMs * buffer.sampleRate) / 1000) / buffer.sampleRate
  source.start(start, offset)
  return {
    position() {
      const ms = (offset + Math.max(0, context.currentTime - start)) * 1000
      return loop ? ms % (buffer.duration * 1000) : Math.min(buffer.duration * 1000, ms)
    },
    stop() {
      source.onended = null
      source.stop()
      source.disconnect()
    },
  }
}

/** The display follows the audio clock. Animation frames never schedule sound. */
export function followPlayhead(
  position: () => number,
  update: (ms: number) => void,
  clock: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'> = window,
) {
  let last = -Infinity
  let stopped = false
  function tick(time: number) {
    if (stopped) return
    if (time - last >= 1000 / 30) {
      last = time
      update(position())
    }
    if (!stopped) frame = clock.requestAnimationFrame(tick)
  }
  let frame = clock.requestAnimationFrame(tick)
  return () => {
    stopped = true
    clock.cancelAnimationFrame(frame)
  }
}
