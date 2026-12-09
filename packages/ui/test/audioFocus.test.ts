// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  audioFocusOwner,
  claimAudioFocus,
  resetAudioFocusForTests,
} from '../src/playback/audioFocus.js'

afterEach(() => resetAudioFocusForTests())

describe('audio focus', () => {
  it('stops the previous source when another starts', () => {
    const pausePlayer = vi.fn()
    claimAudioFocus('mini-player', pausePlayer)
    const audition = claimAudioFocus('editor-audition', vi.fn())
    expect(pausePlayer).toHaveBeenCalledTimes(1)
    expect(audioFocusOwner()).toBe('editor-audition')
    audition?.release()
    expect(audioFocusOwner()).toBeNull()
  })

  it('does not stop a source that claims again (next track, resume)', () => {
    const pausePlayer = vi.fn()
    claimAudioFocus('mini-player', pausePlayer)
    claimAudioFocus('mini-player', pausePlayer)
    expect(pausePlayer).not.toHaveBeenCalled()
  })

  it('lets the open recorder refuse every other source until it closes', () => {
    const pausePlayer = vi.fn()
    claimAudioFocus('mini-player', pausePlayer)
    const recorder = claimAudioFocus('recorder', () => undefined, { lock: true })
    expect(pausePlayer).toHaveBeenCalledTimes(1)
    expect(claimAudioFocus('mini-player', vi.fn())).toBeNull()
    expect(claimAudioFocus('composer', vi.fn())).toBeNull()
    recorder?.release()
    expect(claimAudioFocus('composer', vi.fn())).not.toBeNull()
  })

  it('ignores a stale release after focus moved on', () => {
    const first = claimAudioFocus('composer', vi.fn())
    claimAudioFocus('mini-player', vi.fn())
    first?.release()
    expect(audioFocusOwner()).toBe('mini-player')
  })
})
