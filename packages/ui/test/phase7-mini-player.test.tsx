import { FocusedAudio } from '../src/playback/FocusedAudio.js'
import { audioFocusOwner, claimAudioFocus } from '../src/playback/audioFocus.js'
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cloneSeedItems } from '@cesta/testing'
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
  it('hands focus to each inline player and refuses playback during capture', () => {
    playbackStore.playTrack(track)
    const { container, unmount } = render(
      <>
        <FocusedAudio />
        <FocusedAudio />
      </>,
    )
    const [one, two] = container.querySelectorAll('audio')
    const pause = vi.spyOn(one!, 'pause')
    fireEvent.play(one!)
    expect(audioFocusOwner()).toBe('media')
    fireEvent.play(two!)
    expect(pause).toHaveBeenCalled()
    unmount()
    expect(audioFocusOwner()).toBeNull()
    const lock = claimAudioFocus('recorder', vi.fn(), { lock: true })
    playbackStore.play()
    expect(audioFocusOwner()).toBe('recorder')
    expect(playbackStore.getSnapshot().error).toContain('recorder')
    lock?.release()
  })
  it('loads only two cold sources, advances, evicts and cancels late results', async () => {
    let finish!: (value: Blob) => void
    const cold = new Promise<Blob>((resolve) => {
      finish = resolve
    })
    const queue = [0, 1, 2].map((i) => ({
      ...track,
      itemId: String(i) as StableId,
      assetId: String(i) as StableId,
      audioUrl: undefined,
      resolveSource: vi.fn(async () => (i === 2 ? cold : new Blob(['test']))),
    }))
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:queue')
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    playbackStore.playTrack(queue[0]!, queue)
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2))
    expect(queue[2]!.resolveSource).not.toHaveBeenCalled()
    playbackStore.next()
    await vi.waitFor(() => expect(queue[2]!.resolveSource).toHaveBeenCalledOnce())
    expect(queue[1]!.resolveSource).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledOnce()
    playbackStore.next()
    playbackStore.stop()
    finish(new Blob())
    await cold
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(create).toHaveBeenCalledTimes(2)
    expect(revoke).toHaveBeenCalledTimes(2)
    expect(element().hasAttribute('src')).toBe(false)
  })
  it('reports missing media, evicts a removed middle Item and advances to its successor', async () => {
    const items = cloneSeedItems()
      .filter((i) => i.audioAssets.length > 0)
      .slice(0, 3)
    const queue = items.map((item, i) => ({
      ...track,
      itemId: item.id,
      assetId: item.audioAssets[0]!.id,
      audioUrl: undefined,
      resolveSource: vi.fn(async () => (i === 1 ? undefined : 'blob:track' + i)),
    }))
    playbackStore.playTrack(queue[0]!, queue)
    await vi.waitFor(() =>
      expect(playbackStore.getSnapshot().availability.get(queue[1]!)).toBe('missing'),
    )
    playbackStore.reconcile([items[0]!, items[2]!])
    expect(playbackStore.getSnapshot().queue).toEqual([queue[0], queue[2]])
    playbackStore.next()
    await vi.waitFor(() => expect(element().src).toBe('blob:track2'))
  })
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
    const range = screen.getByRole('slider', { name: /seek/i })
    expect(range).toBeDisabled()
    act(() => {
      Object.defineProperty(element(), 'duration', { value: 0.6, configurable: true })
      element().dispatchEvent(new Event('loadedmetadata'))
    })
    expect(range).not.toBeDisabled()
    expect(range).toHaveAttribute('max', '0.6')
  })

  it('exposes a volume slider synchronized with the mute button', () => {
    act(() => playbackStore.playTrack(track))
    render(<MiniPlayer locale="en" onOpenItem={vi.fn()} />)
    const volumeSlider = screen.getByRole('slider', { name: /volume/i })
    expect(volumeSlider).toHaveValue('1')
    act(() => {
      playbackStore.setVolume(0.35)
    })
    expect(volumeSlider).toHaveValue('0.35')
    act(() => {
      playbackStore.toggleMute()
    })
    expect(volumeSlider).toHaveValue('0')
  })
})
