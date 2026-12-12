/**
 * One sound source at a time. Each source that starts making sound claims focus; the previous
 * holder is told to stop. A locked claim (the field recorder while its microphone is open) refuses
 * every other claim until it is released, so playback can never be captured into a take.
 */
export type AudioFocusOwner = 'mini-player' | 'recorder' | 'editor-audition' | 'composer' | 'media'

interface Holder {
  owner: AudioFocusOwner
  source?: object
  token: symbol
  onLose: () => void
  locked: boolean
}

let holder: Holder | null = null
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

export interface AudioFocusClaim {
  /** Gives focus back. Does nothing once another claim took it. */
  release(): void
}

/**
 * Claims focus for `owner`. Returns null when a locked holder refuses it; otherwise the previous
 * holder's `onLose` runs before this returns.
 */
export function claimAudioFocus(
  owner: AudioFocusOwner,
  onLose: () => void,
  options: { lock?: boolean; source?: object } = {},
): AudioFocusClaim | null {
  if (holder?.locked) return null
  const previous = holder
  const token = Symbol(owner)
  holder = { owner, source: options.source, token, onLose, locked: Boolean(options.lock) }
  // The same source claiming again (next track, resume) is not told to stop.
  if (previous && (previous.owner !== owner || previous.source !== options.source)) {
    try {
      previous.onLose()
    } catch {
      // A failing stop must not block the new source.
    }
  }
  notify()
  return {
    release() {
      if (holder?.token !== token) return
      holder = null
      notify()
    },
  }
}

export function audioFocusOwner(): AudioFocusOwner | null {
  return holder?.owner ?? null
}

export function isAudioFocusLocked(): boolean {
  return Boolean(holder?.locked)
}

export function subscribeAudioFocus(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Test helper: forget the current holder without calling it. */
export function resetAudioFocusForTests(): void {
  holder = null
}
