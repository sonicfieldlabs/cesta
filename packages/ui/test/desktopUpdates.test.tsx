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
    await waitFor(() =>
      expect(
        screen.getByText('The update could not be installed. Nothing was changed.'),
      ).toBeInTheDocument(),
    )
    expect(screen.getByRole('button', { name: 'Install and restart' })).toBeEnabled()
  })
})
