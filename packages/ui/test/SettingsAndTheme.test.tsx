import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SettingsView } from '../src/features/settings/SettingsView.js'
import { readStoredTheme, storeTheme } from '../src/theme.js'

const originalStorageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage')

afterEach(() => {
  document.documentElement.removeAttribute('data-theme')
  if (originalStorageDescriptor) {
    Object.defineProperty(window, 'localStorage', originalStorageDescriptor)
  } else {
    Reflect.deleteProperty(window, 'localStorage')
  }
})

describe('theme persistence', () => {
  it('keeps the interface usable when localStorage access throws', () => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage access denied.', 'SecurityError')
      },
    })

    expect(readStoredTheme()).toBe('system')
    expect(() => storeTheme('dark')).not.toThrow()
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  })
})

describe('Settings maintenance controls', () => {
  it('requires explicit confirmation before discarding browser workspace edits', async () => {
    const user = userEvent.setup()
    const onReset = vi.fn(async () => undefined)
    render(<SettingsView locale="en" onToggleLocale={() => undefined} onReset={onReset} />)

    await user.click(screen.getByRole('button', { name: 'Reset local workspace' }))
    expect(onReset).not.toHaveBeenCalled()
    expect(screen.getByRole('group', { name: 'Confirm reset' })).toHaveTextContent(
      /Delete local recordings, attachments and edits/,
    )

    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(onReset).toHaveBeenCalledTimes(1))
  })
})
