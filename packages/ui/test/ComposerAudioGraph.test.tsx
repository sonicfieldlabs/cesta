import { render, screen, within } from '@testing-library/react'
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

// A browser lets an element be captured by createMediaElementSource once; a second capture
// throws. The fake keeps that rule and counts captures and disconnections.
const captures = new Map<HTMLMediaElement, number>()
let disconnects = 0

function fakeNode<Extra extends object>(extra: Extra) {
  return {
    ...extra,
    connect<Next>(next: Next) {
      return next
    },
    disconnect() {
      disconnects += 1
    },
  }
}

class FakeAudioContext {
  destination = {}
  createMediaElementSource(element: HTMLMediaElement) {
    const count = (captures.get(element) ?? 0) + 1
    captures.set(element, count)
    if (count > 1) throw new DOMException('Already captured.', 'InvalidStateError')
    return fakeNode({})
  }
  createGain() {
    return fakeNode({ gain: { value: 1 } })
  }
  createStereoPanner() {
    return fakeNode({ pan: { value: 0 } })
  }
  resume() {
    return Promise.resolve()
  }
  close() {
    return Promise.resolve()
  }
}

beforeEach(() => {
  captures.clear()
  disconnects = 0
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

it('keeps each cue audio element in one Web Audio graph across composer renders', async () => {
  const user = userEvent.setup()
  const { container } = render(
    <CestaApp
      repository={new InMemoryItemRepository(cloneSeedItems())}
      workspace={seedWorkspace}
      projects={seedProjects}
      activities={seedActivities}
      users={seedUsers}
      demoMediaBaseUrl="/demo"
    />,
  )
  const navigation = within(
    await screen.findByRole('complementary', { name: 'Primary navigation' }),
  )
  await user.click(navigation.getByRole('button', { name: 'Composer' }))
  await screen.findByLabelText('Composition title')
  const cueAudio = container.querySelectorAll('audio.composer-audio')
  expect(cueAudio.length).toBeGreaterThan(0)

  await user.click(screen.getByRole('button', { name: 'Play' }))
  // Further renders: transport state, a new coded silence.
  await user.click(screen.getByRole('button', { name: 'Coded silence' }))
  await user.click(screen.getByRole('button', { name: 'Pause' }))

  for (const element of cueAudio) expect(captures.get(element as HTMLMediaElement)).toBe(1)
  expect(disconnects).toBe(0)
})
