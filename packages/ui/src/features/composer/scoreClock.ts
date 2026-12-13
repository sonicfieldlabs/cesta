import type { AudioAsset, ListeningScore, SoundTrackCue, StableId } from '@cesta/domain'
import type { SoundCueRuntime } from '../workstation/store.js'
import { evaluateSoundTrackMix } from './automation.js'
import { cueIsAudible, soundCueVolume, trackIsAudible } from './playback.js'

const RATE = 48000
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
) {
  const frames = Math.round((score.durationMs * RATE) / 1000)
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
          Math.ceil((asset.durationMs * RATE) / 1000) * (asset.channels ?? 2) * 4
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
  const offline = new OfflineAudioContext(2, frames, RATE)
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
  const silenceRampSamples = Math.round(0.003 * RATE)
  for (const { startMs, durationMs } of score.codedSilences) {
    const start = Math.max(0, Math.min(mix.length, Math.round((startMs * RATE) / 1000)))
    const end = Math.max(
      start,
      Math.min(mix.length, Math.round(((startMs + durationMs) * RATE) / 1000)),
    )
    const span = end - start
    if (span <= 0) continue
    // 3 ms half-cosine fade-out and fade-in prevent discontinuity clicks at coded-silence edges.
    const ramp = Math.min(silenceRampSamples, Math.floor(span / 2))
    for (let ch = 0; ch < mix.numberOfChannels; ch++) {
      const data = mix.getChannelData(ch)
      for (let i = 0; i < ramp; i += 1) {
        data[start + i] =
          data[start + i]! * (0.5 * (1 + Math.cos((Math.PI * (i + 1)) / (ramp + 1))))
      }
      if (start + ramp < end - ramp) {
        data.fill(0, start + ramp, end - ramp)
      }
      for (let i = 0; i < ramp; i += 1) {
        data[end - ramp + i] =
          data[end - ramp + i]! * (0.5 * (1 - Math.cos((Math.PI * (i + 1)) / (ramp + 1))))
      }
    }
  }
  return mix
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
  const start = context.currentTime + 0.025
  source.start(start, offsetMs / 1000)
  return {
    position() {
      const ms = offsetMs + Math.max(0, context.currentTime - start) * 1000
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
