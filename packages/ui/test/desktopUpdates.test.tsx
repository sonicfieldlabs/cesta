import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesktopUpdateSection } from '../src/features/settings/DesktopUpdateSection.js'
import { SettingsView } from '../src/features/settings/SettingsView.js'
import type { DesktopUpdater } from '../src/types.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('desktop update prompt', () => {
  it('is absent where no updater is given (browser and hosted runtimes)', () => {
    render(<SettingsView locale="en" onToggleLocale={() => undefined} onReset={async () => {}} />)
    expect(screen.queryByTestId('desktop-updates')).toBeNull()
  })

  it('shows the version and notes and installs only after the user confirms', async () => {
    const user = userEvent.setup()
    const install = vi.fn(async () => undefined)
    const updater: DesktopUpdater = {
      check: vi.fn(async () => ({ version: '0.2.0', notes: 'Field recorder fixes.', install })),
    }
    render(<DesktopUpdateSection locale="en" updater={updater} />)

    await user.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText('Update available: v0.2.0')).toBeInTheDocument()
    expect(screen.getByText('Field recorder fixes.')).toBeInTheDocument()
    expect(install).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Install and restart' }))
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('shows a late result, preserves a manual check and locks the confirmed install', async () => {
    const user = userEvent.setup()
    let finish!: (update: { version: string; install: () => Promise<void> }) => void
    const updater: DesktopUpdater = {
      check: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    }
    const install = vi.fn(() => new Promise<void>(() => {}))
    const view = (version?: string) => (
      <DesktopUpdateSection
        locale="en"
        updater={updater}
        {...(version ? { availableUpdate: { version, install } } : {})}
      />
    )
    const { rerender } = render(view())
    rerender(view('1.0.0'))
    expect(screen.getByText(/v1.0.0/)).toBeInTheDocument()
    expect(screen.getByText(/unsaved changes/)).toBeInTheDocument()
    rerender(view())
    await user.click(screen.getByRole('button', { name: 'Check for updates' }))
    rerender(view('1.0.0'))
    expect(screen.queryByText(/v1.0.0/)).toBeNull()
    finish({ version: '2.0.0', install })
    await user.click(await screen.findByRole('button', { name: 'Install and restart' }))
    rerender(view('3.0.0'))
    expect(screen.getByText(/v2.0.0/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Install and restart' })).toBeDisabled()
    expect(install).toHaveBeenCalledOnce()
  })

  it('reports the latest version without offering an install', async () => {
    const user = userEvent.setup()
    render(<DesktopUpdateSection locale="es" updater={{ check: async () => null }} />)
    await user.click(screen.getByRole('button', { name: 'Buscar actualizaciones' }))
    expect(await screen.findByText('Esta es la versión más reciente.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Instalar y reiniciar' })).toBeNull()
  })

  it('treats an unreachable update server as a neutral offline note and logs it', async () => {
    const user = userEvent.setup()
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const updater: DesktopUpdater = {
      check: async () => {
        throw new Error('error sending request')
      },
    }
    render(<DesktopUpdateSection locale="en" updater={updater} />)
    await user.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(
      await screen.findByText(/The update server could not be reached\. Cesta works offline/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(info).toHaveBeenCalledWith('Cesta update check failed', expect.any(Error))
  })

  it('keeps the app as it was when an install fails', async () => {
    const user = userEvent.setup()
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const update = {
      version: '0.2.0',
      install: async () => {
        throw new Error('signature verification failed')
      },
    }
    render(
      <DesktopUpdateSection
        locale="en"
        updater={{ check: async () => update }}
        availableUpdate={update}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Install and restart' }))
    await waitFor(() => expect(screen.getByText(/Update or restart failed/)).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Install and restart' })).toBeEnabled()
  })
})
