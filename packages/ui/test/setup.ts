import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// A few storage tests run under `@vitest-environment node`, where there is no window.
const dom = typeof window !== 'undefined'

afterEach(() => {
  if (!dom) return
  cleanup()
  const url = new URL(window.location.href)
  url.searchParams.delete('view')
  url.searchParams.delete('item')
  window.history.replaceState(window.history.state, '', url)
})

if (dom) {
  Object.defineProperty(window.HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: async () => undefined,
  })

  Object.defineProperty(window.HTMLMediaElement.prototype, 'pause', {
    configurable: true,
    value: () => undefined,
  })
}
