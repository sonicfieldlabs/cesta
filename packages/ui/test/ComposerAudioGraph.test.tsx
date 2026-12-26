import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { InMemoryItemRepository } from '@cesta/client'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { CestaApp } from '../src/CestaApp.js'
import { LOCAL_ATTRIBUTION_KEY } from '../src/features/attribution/store.js'

const starts = vi.fn()
const stops = vi.fn()
const disconnect = vi.fn()
const resume = vi.fn().mockResolvedValue(undefined)
class FakeAudioContext extends EventTarget {
  state = 'running'
  currentTime = 1
  sampleRate = 48_000
  destination = {}
  resume = resume
  createBufferSource() {
    return { connect: vi.fn(), start: starts, stop: stops, disconnect }
  }
  close() {
    return Promise.resolve()
  }
}
class Offline {
  createBufferSource() {
    return { connect: (target: unknown) => target, start: vi.fn() }
  }
  createGain() {
    return { connect: (target: unknown) => target, gain: { setValueCurveAtTime: vi.fn() } }
  }
  createStereoPanner() {
    return { connect: (target: unknown) => target, pan: { setValueCurveAtTime: vi.fn() } }
  }
  async decodeAudioData() {
    return { duration: 165, length: 8000, numberOfChannels: 1 }
  }
  async startRendering() {
    return {
      duration: 180,
      sampleRate: 48_000,
      numberOfChannels: 2,
      getChannelData: () => new Float32Array(2),
    }
  }
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('OfflineAudioContext', Offline)
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }),
  )
  const values = new Map([
    [LOCAL_ATTRIBUTION_KEY, JSON.stringify({ ...seedUsers[0], locale: 'en' })],
  ])
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return values.size
      },
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => [...values.keys()][index] ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    } satisfies Storage,
  })
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('runs only one mix across composer renders, replaces it on edit and releases it on pause', async () => {
  const user = userEvent.setup()
  const { container } = render(
    <CestaApp
      repository={new InMemoryItemRepository(cloneSeedItems())}
      workspace={seedWorkspace}
      projects={seedProjects}
      activities={seedActivities}
      users={seedUsers}
      resolveMediaSources={() => ({ audioUrl: 'blob:test' })}
      demoMediaBaseUrl="/demo"
    />,
  )
  const navigation = within(
    await screen.findByRole('complementary', { name: 'Primary navigation' }),
  )
  await user.click(navigation.getByRole('button', { name: 'Composer' }))
  await screen.findByLabelText('Composition title')
  expect(container.querySelectorAll('audio.composer-audio')).toHaveLength(0)
  await user.click(screen.getByRole('button', { name: 'Play' }))
  await waitFor(() => expect(starts).toHaveBeenCalledOnce())
  await user.click(screen.getByRole('button', { name: 'Coded silence' }))
  await waitFor(() => expect(starts).toHaveBeenCalledTimes(2))
  expect(stops).toHaveBeenCalledOnce()
  await user.click(screen.getByRole('button', { name: 'Pause' }))
  expect(stops).toHaveBeenCalledTimes(2)
  expect(disconnect).toHaveBeenCalledTimes(2)
  resume.mockRejectedValueOnce(new Error())
  await user.click(screen.getByRole('button', { name: 'Play' }))
  await screen.findByRole('button', { name: 'Play' })
  expect(resume).toHaveBeenCalledTimes(3)
  expect(starts).toHaveBeenCalledTimes(2)
})
