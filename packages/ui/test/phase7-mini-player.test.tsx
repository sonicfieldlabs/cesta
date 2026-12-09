import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StableId } from '@cesta/domain'
import { MiniPlayer } from '../src/playback/MiniPlayer.js'
import { crossOriginFor, nextPlaybackRate, playbackStore } from '../src/playback/playbackStore.js'

const track = {
  itemId: 'urn:uuid:019c0000-0000-7000-8000-000000000d01' as StableId,
  assetId: 'urn:uuid:019c0000-0000-7000-8000-000000000d02' as StableId,
  title: 'Dawn chorus',
  audioUrl: 'blob:http://localhost:3000/dawn',
}

function element(): HTMLAudioElement {
  return (playbackStore as unknown as { audio: HTMLAudioElement }).audio
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
})

afterEach(() => {
  act(() => {
    playbackStore.stop()
    if (playbackStore.getSnapshot().muted) playbackStore.toggleMute()
    playbackStore.setVolume(1)
    playbackStore.setPlaybackRate(1)
  })
  cleanup()
  vi.restoreAllMocks()
})

describe('mini player', () => {
  it('keeps a muted player muted when the volume changes', () => {
    playbackStore.playTrack(track)
    playbackStore.toggleMute()
    expect(element().muted).toBe(true)
    playbackStore.setVolume(0.4)
    expect(playbackStore.getSnapshot()).toMatchObject({ muted: true, volume: 0.4 })
    expect(element().muted).toBe(true)
    expect(element().volume).toBeCloseTo(0.4)
    playbackStore.toggleMute()
    expect(element().muted).toBe(false)
    expect(element().volume).toBeCloseTo(0.4)
  })

  it('steps through speeds without losing a rate that is not on the list', () => {
    expect(nextPlaybackRate(1)).toBe(1.25)
    expect(nextPlaybackRate(2)).toBe(0.75)
    expect(nextPlaybackRate(1.1)).toBe(1.25)
    expect(nextPlaybackRate(0.5)).toBe(0.75)
    expect(nextPlaybackRate(3)).toBe(0.75)
  })

  it('asks for CORS only for sources on another origin', () => {
    expect(crossOriginFor('blob:http://localhost:3000/abc')).toBeNull()
    expect(crossOriginFor('data:audio/wav;base64,AAAA')).toBeNull()
    expect(crossOriginFor('/demo/take.wav')).toBeNull()
    expect(crossOriginFor('https://media.example.org/take.wav')).toBe('anonymous')
    playbackStore.playTrack(track)
    expect(element().crossOrigin).toBeNull()
  })

  it('does not offer seeking until the real duration is known', () => {
    act(() => playbackStore.playTrack(track))
    render(<MiniPlayer locale="en" onOpenItem={vi.fn()} />)
    const range = screen.getByRole('slider')
    expect(range).toBeDisabled()
    act(() => {
      Object.defineProperty(element(), 'duration', { value: 0.6, configurable: true })
      element().dispatchEvent(new Event('loadedmetadata'))
    })
    expect(range).not.toBeDisabled()
    expect(range).toHaveAttribute('max', '0.6')
  })
})
