import { useSyncExternalStore } from 'react'
import type { StableId } from '@cesta/domain'
import { claimAudioFocus, type AudioFocusClaim } from './audioFocus.js'

/** Shown when the recorder holds the microphone and playback would be captured into the take. */
export const PLAYBACK_BLOCKED_BY_RECORDER = 'Playback is paused while the recorder is open.'

export interface QueueTrack {
  itemId: StableId
  assetId: StableId
  title: string
  subtitle?: string
  audioUrl: string
  durationMs?: number
  hasLocation?: boolean
}

export interface PlaybackSnapshot {
  currentTrack: QueueTrack | null
  queue: readonly QueueTrack[]
  queueIndex: number
  isPlaying: boolean
  isLoading: boolean
  currentTime: number
  duration: number
  volume: number
  muted: boolean
  playbackRate: number
  continuous: boolean
  error: string | null
}

const CONTINUOUS_STORAGE_KEY = 'cesta.playback.continuous.v1'

function loadContinuousPreference(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return true
    const stored = window.localStorage.getItem(CONTINUOUS_STORAGE_KEY)
    return stored === null ? true : stored === 'true'
  } catch {
    return true
  }
}

function saveContinuousPreference(value: boolean): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CONTINUOUS_STORAGE_KEY, String(value))
    }
  } catch {
    // Ignore restricted storage environments.
  }
}

/** Playback speeds the player steps through. */
export const SPEED_STEPS = [0.75, 1, 1.25, 1.5, 2] as const

/**
 * The next speed after `current`. A rate set elsewhere that is not a step keeps its place in the
 * order instead of jumping back to the first step.
 */
export function nextPlaybackRate(current: number): number {
  const steps = [...new Set([...SPEED_STEPS, current])].sort((a, b) => a - b)
  return steps.find((rate) => rate > current) ?? SPEED_STEPS[0]
}

/**
 * The `crossOrigin` setting for a source. Same-origin, `blob:` and `data:` sources need none;
 * other origins are requested with CORS so the Web Audio ramp can read them.
 */
export function crossOriginFor(url: string): 'anonymous' | null {
  if (/^(blob|data):/iu.test(url)) return null
  if (typeof window === 'undefined') return 'anonymous'
  try {
    return new URL(url, window.location.href).origin === window.location.origin ? null : 'anonymous'
  } catch {
    return null
  }
}

function isIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  return /iP(hone|ad|od)/u.test(ua) || (ua.includes('Macintosh') && 'ontouchend' in document)
}

class GlobalPlaybackStore {
  private audio: HTMLAudioElement | null = null
  private audioCtx: AudioContext | null = null
  private gainNode: GainNode | null = null
  private focus: AudioFocusClaim | null = null
  private listeners = new Set<() => void>()
  private snapshot: PlaybackSnapshot = {
    currentTrack: null,
    queue: [],
    queueIndex: -1,
    isPlaying: false,
    isLoading: false,
    currentTime: 0,
    duration: 0,
    volume: 1,
    muted: false,
    playbackRate: 1,
    continuous: loadContinuousPreference(),
    error: null,
  }

  private emit(patch: Partial<PlaybackSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  private ensureAudio(): HTMLAudioElement | null {
    if (typeof Audio === 'undefined') return null
    if (this.audio) return this.audio

    const element = new Audio()
    element.preload = 'metadata'

    element.addEventListener('play', () => {
      this.emit({ isPlaying: true, isLoading: false, error: null })
      this.updateMediaSessionState('playing')
    })
    element.addEventListener('pause', () => {
      this.emit({ isPlaying: false })
      this.updateMediaSessionState('paused')
    })
    element.addEventListener('waiting', () => {
      this.emit({ isLoading: true })
    })
    element.addEventListener('canplay', () => {
      this.emit({
        isLoading: false,
        duration: Number.isFinite(element.duration) ? element.duration : this.snapshot.duration,
      })
    })
    element.addEventListener('loadedmetadata', () => {
      this.emit({
        duration: Number.isFinite(element.duration) ? element.duration : this.snapshot.duration,
      })
    })
    element.addEventListener('timeupdate', () => {
      this.emit({
        currentTime: element.currentTime || 0,
        duration: Number.isFinite(element.duration) ? element.duration : this.snapshot.duration,
      })
    })
    element.addEventListener('ended', () => {
      this.emit({ isPlaying: false })
      if (this.snapshot.continuous && this.snapshot.queueIndex + 1 < this.snapshot.queue.length) {
        this.next()
      }
    })
    element.addEventListener('error', () => {
      this.emit({
        isPlaying: false,
        isLoading: false,
        error: 'Unable to play this audio track.',
      })
    })

    this.audio = element
    this.setupMediaSessionHandlers()
    return element
  }

  private ensureDeclickRamp(element: HTMLAudioElement) {
    if (isIosSafari() || typeof AudioContext === 'undefined') return
    if (this.gainNode && this.audioCtx) return
    try {
      const ctx = new AudioContext()
      const source = ctx.createMediaElementSource(element)
      const gain = ctx.createGain()
      gain.gain.value = 1
      source.connect(gain)
      gain.connect(ctx.destination)
      this.audioCtx = ctx
      this.gainNode = gain
    } catch {
      // Fall back to direct HTMLAudioElement output when MediaElementSource is unavailable (e.g. jsdom).
    }
  }

  /** The level the listener asked for: zero while muted. */
  private targetLevel(): number {
    return this.snapshot.muted ? 0 : this.snapshot.volume
  }

  /**
   * Applies volume and mute. With the Web Audio path the gain node carries them (browsers differ
   * on whether element volume reaches a MediaElementSource) and the element stays at full level;
   * without it the element does.
   */
  private applyLevel() {
    const element = this.audio
    if (this.audioCtx && this.gainNode) {
      if (element) {
        element.volume = 1
        element.muted = false
      }
      const now = this.audioCtx.currentTime
      this.gainNode.gain.cancelScheduledValues(now)
      this.gainNode.gain.setTargetAtTime(this.targetLevel(), now, 0.01)
      return
    }
    if (element) {
      element.volume = this.snapshot.volume
      element.muted = this.snapshot.muted
    }
  }

  private rampIn() {
    if (!this.audioCtx || !this.gainNode) return
    if (this.audioCtx.state === 'suspended') void this.audioCtx.resume().catch(() => undefined)
    const now = this.audioCtx.currentTime
    this.gainNode.gain.cancelScheduledValues(now)
    this.gainNode.gain.setValueAtTime(0.0001, now)
    this.gainNode.gain.linearRampToValueAtTime(Math.max(0.0001, this.targetLevel()), now + 0.012)
  }

  private setupMediaSessionHandlers() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    const bind = (action: MediaSessionAction, handler: MediaSessionActionHandler) => {
      try {
        ms.setActionHandler(action, handler)
      } catch {
        // Unsupported action on this platform.
      }
    }
    bind('play', () => this.play())
    bind('pause', () => this.pause())
    bind('previoustrack', () => this.previous())
    bind('nexttrack', () => this.next())
    bind('seekto', (details) => {
      if (details.seekTime !== undefined) this.seek(details.seekTime)
    })
  }

  private updateMediaSessionMetadata(track: QueueTrack | null) {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    if (!track) {
      navigator.mediaSession.metadata = null
      return
    }
    if (typeof MediaMetadata !== 'undefined') {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.subtitle ?? 'Cesta',
        album: 'Cesta Archive',
      })
    }
  }

  private updateMediaSessionState(state: MediaSessionPlaybackState) {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    navigator.mediaSession.playbackState = state
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): PlaybackSnapshot => this.snapshot

  /** Takes audio focus before making sound; another source starting pauses this player. */
  private claimFocus(): boolean {
    const claim = claimAudioFocus('mini-player', () => this.pause())
    if (!claim) {
      this.emit({ isPlaying: false, isLoading: false, error: PLAYBACK_BLOCKED_BY_RECORDER })
      return false
    }
    this.focus = claim
    return true
  }

  private releaseFocus() {
    this.focus?.release()
    this.focus = null
  }

  playTrack(track: QueueTrack, queue?: QueueTrack[]): void {
    const nextQueue = queue && queue.length > 0 ? [...queue] : [track]
    const index = nextQueue.findIndex(
      (entry) => entry.itemId === track.itemId && entry.assetId === track.assetId,
    )
    const resolvedQueue = index >= 0 ? nextQueue : [track, ...nextQueue]
    const resolvedIndex = index >= 0 ? index : 0

    const element = this.ensureAudio()
    this.emit({
      currentTrack: track,
      queue: resolvedQueue,
      queueIndex: resolvedIndex,
      currentTime: 0,
      duration: track.durationMs ? track.durationMs / 1000 : 0,
      isLoading: Boolean(element),
      error: null,
    })
    this.updateMediaSessionMetadata(track)

    if (!element) return
    if (!this.claimFocus()) return
    this.ensureDeclickRamp(element)
    // Set before the source: the CORS mode is fixed when loading starts.
    element.crossOrigin = crossOriginFor(track.audioUrl)
    element.src = track.audioUrl
    element.playbackRate = this.snapshot.playbackRate
    this.applyLevel()
    this.rampIn()
    void element.play().catch(() => {
      this.emit({ isPlaying: false, isLoading: false })
    })
  }

  play(): void {
    const element = this.ensureAudio()
    if (!element || !this.snapshot.currentTrack) return
    if (!this.claimFocus()) return
    this.rampIn()
    void element.play().catch(() => {
      this.emit({ isPlaying: false })
    })
  }

  pause(): void {
    this.audio?.pause()
    this.releaseFocus()
    this.emit({ isPlaying: false })
  }

  togglePlayPause(): void {
    if (this.snapshot.isPlaying) this.pause()
    else this.play()
  }

  seek(seconds: number): void {
    const clamped = Math.max(0, Math.min(this.snapshot.duration || seconds, seconds))
    if (this.audio) this.audio.currentTime = clamped
    this.emit({ currentTime: clamped })
  }

  /** Changes the level; a muted player stays muted until it is unmuted. */
  setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume))
    this.emit({ volume: clamped })
    this.applyLevel()
  }

  toggleMute(): void {
    this.emit({ muted: !this.snapshot.muted })
    this.applyLevel()
  }

  setPlaybackRate(rate: number): void {
    if (this.audio) this.audio.playbackRate = rate
    this.emit({ playbackRate: rate })
  }

  setContinuous(continuous: boolean): void {
    saveContinuousPreference(continuous)
    this.emit({ continuous })
  }

  next(): void {
    const nextIndex = this.snapshot.queueIndex + 1
    if (nextIndex >= this.snapshot.queue.length) return
    const nextTrack = this.snapshot.queue[nextIndex]
    if (nextTrack) this.playTrack(nextTrack, [...this.snapshot.queue])
  }

  previous(): void {
    if (this.snapshot.currentTime > 3) {
      this.seek(0)
      return
    }
    const prevIndex = this.snapshot.queueIndex - 1
    if (prevIndex < 0) return
    const prevTrack = this.snapshot.queue[prevIndex]
    if (prevTrack) this.playTrack(prevTrack, [...this.snapshot.queue])
  }

  stop(): void {
    this.releaseFocus()
    if (this.audio) {
      this.audio.pause()
      this.audio.removeAttribute('src')
      this.audio.load?.()
    }
    this.updateMediaSessionMetadata(null)
    this.updateMediaSessionState('none')
    this.emit({
      currentTrack: null,
      queue: [],
      queueIndex: -1,
      isPlaying: false,
      isLoading: false,
      currentTime: 0,
      duration: 0,
      error: null,
    })
  }
}

export const playbackStore = new GlobalPlaybackStore()

export function usePlaybackState(): PlaybackSnapshot {
  return useSyncExternalStore(playbackStore.subscribe, playbackStore.getSnapshot)
}
