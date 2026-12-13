import { useSyncExternalStore } from 'react'
import type { Item, StableId } from '@cesta/domain'
import { claimAudioFocus, type AudioFocusClaim } from './audioFocus.js'

/** Shown when the recorder holds the microphone and playback would be captured into the take. */
export const PLAYBACK_BLOCKED_BY_RECORDER = 'Playback is paused while the recorder is open.'

export interface QueueTrack {
  itemId: StableId
  assetId: StableId
  title: string
  subtitle?: string
  audioUrl?: string
  resolveSource?: () => Promise<Blob | string | undefined>
  durationMs?: number
  hasLocation?: boolean
}

export interface PlaybackSnapshot {
  currentTrack: QueueTrack | null
  queue: readonly QueueTrack[]
  availability: ReadonlyMap<QueueTrack, 'pending' | 'missing'>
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
  private generation = 0
  private sources = new Map<
    QueueTrack,
    { pending: Promise<string | undefined>; ownedUrl?: string }
  >()
  private listeners = new Set<() => void>()
  private snapshot: PlaybackSnapshot = {
    currentTrack: null,
    queue: [],
    availability: new Map(),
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
      this.releaseFocus()
      this.emit({ isPlaying: false })
      if (this.snapshot.continuous && this.snapshot.queueIndex + 1 < this.snapshot.queue.length) {
        this.next()
      } else {
        this.suspendAudioContext()
      }
    })
    element.addEventListener('error', () => {
      if (!element.hasAttribute('src')) return
      this.releaseFocus()
      this.suspendAudioContext()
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

  private suspendAudioContext() {
    if (this.audioCtx?.state === 'running' && typeof this.audioCtx.suspend === 'function') {
      void this.audioCtx.suspend().catch(() => undefined)
    }
  }

  private rampIn() {
    if (!this.audioCtx || !this.gainNode) return
    if (this.audioCtx.state === 'suspended') void this.audioCtx.resume().catch(() => undefined)
    const now = this.audioCtx.currentTime
    const target = this.targetLevel()
    this.gainNode.gain.cancelScheduledValues(now)
    if (target <= 0) {
      this.gainNode.gain.setValueAtTime(0, now)
      return
    }
    this.gainNode.gain.setValueAtTime(0.0001, now)
    this.gainNode.gain.linearRampToValueAtTime(target, now + 0.012)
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
    resolvedQueue[resolvedIndex] = track
    const generation = ++this.generation
    this.audio?.pause()
    this.audio?.removeAttribute('src')
    this.releaseFocus()
    this.evict(resolvedQueue.slice(resolvedIndex, resolvedIndex + 2))

    const element = this.ensureAudio()
    this.emit({
      isPlaying: false,
      currentTrack: track,
      queue: resolvedQueue,
      availability: new Map(
        [...this.snapshot.availability].filter(([row]) => resolvedQueue.includes(row)),
      ),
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
    const start = (url: string | undefined) => {
      if (this.generation !== generation) return
      if (!url) {
        this.fail(generation)
        return
      }
      element.crossOrigin = crossOriginFor(url)
      element.src = url
      element.playbackRate = this.snapshot.playbackRate
      this.applyLevel()
      this.run(element, generation)
    }
    if (track.audioUrl) start(track.audioUrl)
    else
      void this.resolve(track)
        .then(start)
        .catch(() => this.fail(generation))
    const next = resolvedQueue[resolvedIndex + 1]
    if (next) void this.resolve(next)
  }

  private mark(track: QueueTrack, status?: 'pending' | 'missing') {
    if (!this.snapshot.queue.includes(track)) return
    const availability = new Map(this.snapshot.availability)
    if (status) availability.set(track, status)
    else availability.delete(track)
    this.emit({ availability })
  }

  private resolve(track: QueueTrack): Promise<string | undefined> {
    const cached = this.sources.get(track)
    if (cached) return cached.pending
    this.mark(track, 'pending')
    const slot: { pending: Promise<string | undefined>; ownedUrl?: string } = {
      pending: Promise.resolve()
        .then(() => track.audioUrl ?? track.resolveSource?.())
        .then((value) => {
          if (this.sources.get(track) !== slot) return
          this.mark(track, value ? undefined : 'missing')
          if (!value) {
            this.sources.delete(track)
            return
          }
          if (typeof value === 'string') return value
          slot.ownedUrl = URL.createObjectURL(value)
          return slot.ownedUrl
        })
        .catch(() => {
          if (this.sources.get(track) === slot) {
            this.sources.delete(track)
            this.mark(track, 'missing')
          }
          return undefined
        }),
    }
    this.sources.set(track, slot)
    return slot.pending
  }

  private evict(keep: readonly QueueTrack[]) {
    for (const [track, slot] of this.sources) {
      if (keep.includes(track)) continue
      this.sources.delete(track)
      if (slot.ownedUrl) URL.revokeObjectURL(slot.ownedUrl)
      if (this.snapshot.availability.get(track) === 'pending') this.mark(track)
    }
  }

  reconcile(items: readonly Item[]) {
    const { currentTrack, queue } = this.snapshot
    if (!currentTrack) return
    const available = new Map(items.map((item) => [item.id, item.audioAssets]))
    const retained = queue.filter((t) => available.get(t.itemId)?.some((a) => a.id === t.assetId))
    if (retained.length === queue.length) return
    const index = retained.indexOf(currentTrack)
    if (index < 0) {
      const next = queue.slice(this.snapshot.queueIndex + 1).find((row) => retained.includes(row))
      if (next && (this.snapshot.isPlaying || this.snapshot.isLoading) && this.snapshot.continuous)
        this.playTrack(next, retained)
      else this.stop()
      return
    }
    this.evict(retained.slice(index, index + 2))
    const next = retained[index + 1]
    if (next) void this.resolve(next)
    this.emit({
      queue: retained,
      queueIndex: index,
      availability: new Map(
        [...this.snapshot.availability].filter(([row]) => retained.includes(row)),
      ),
    })
  }

  private fail(generation: number) {
    if (generation !== this.generation) return
    this.releaseFocus()
    this.emit({ isPlaying: false, isLoading: false, error: 'Unavailable' })
  }
  private run(element: HTMLAudioElement, generation: number) {
    this.rampIn()
    void element.play().catch(() => this.fail(generation))
  }
  play(): void {
    const element = this.ensureAudio()
    const { currentTrack, queue } = this.snapshot
    if (!element || !currentTrack) return
    if (!element.hasAttribute('src') || this.snapshot.error) {
      this.playTrack(currentTrack, [...queue])
      return
    }
    if (!this.claimFocus()) return
    this.run(element, ++this.generation)
  }
  pause(): void {
    ++this.generation
    this.audio?.pause()
    this.releaseFocus()
    this.suspendAudioContext()
    this.emit({ isPlaying: false, isLoading: false })
  }

  togglePlayPause(): void {
    if (this.snapshot.isPlaying || this.snapshot.isLoading) this.pause()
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
    ++this.generation
    this.releaseFocus()
    this.suspendAudioContext()
    this.evict([])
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
      availability: new Map(),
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
