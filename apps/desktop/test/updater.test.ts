import { beforeEach, describe, expect, it, vi } from 'vitest'

const updater = vi.hoisted(() => ({ check: vi.fn() }))
const processPlugin = vi.hoisted(() => ({ relaunch: vi.fn() }))
vi.mock('@tauri-apps/plugin-updater', () => updater)
vi.mock('@tauri-apps/plugin-process', () => processPlugin)

const { tauriDesktopUpdater } = await import('../src/updater.js')

beforeEach(() => {
  updater.check.mockReset()
  processPlugin.relaunch.mockReset().mockResolvedValue(undefined)
})

describe('desktop updater', () => {
  it('reports no update when the endpoint has none', async () => {
    updater.check.mockResolvedValue(null)
    await expect(tauriDesktopUpdater.check()).resolves.toBeNull()
  })

  it('offers the version and notes without installing anything on check', async () => {
    const downloadAndInstall = vi.fn().mockResolvedValue(undefined)
    updater.check.mockResolvedValue({ version: '0.2.1', body: 'Fixes.', downloadAndInstall })
    const update = await tauriDesktopUpdater.check()
    expect(update).toMatchObject({ version: '0.2.1', notes: 'Fixes.' })
    expect(updater.check).toHaveBeenCalledWith({ timeout: 15000 })
    expect(downloadAndInstall).not.toHaveBeenCalled()
    expect(processPlugin.relaunch).not.toHaveBeenCalled()
  })

  it('leaves out empty notes', async () => {
    updater.check.mockResolvedValue({ version: '0.2.1', body: '', downloadAndInstall: vi.fn() })
    const update = await tauriDesktopUpdater.check()
    expect(update).not.toHaveProperty('notes')
  })

  it('installs, then relaunches, in that order', async () => {
    const calls: string[] = []
    updater.check.mockResolvedValue({
      version: '0.2.1',
      downloadAndInstall: vi.fn(async () => {
        calls.push('install')
      }),
    })
    processPlugin.relaunch.mockImplementation(async () => {
      calls.push('relaunch')
    })
    const update = await tauriDesktopUpdater.check()
    await update!.install()
    expect(calls).toEqual(['install', 'relaunch'])
  })

  it('does not relaunch when the signed download or install fails', async () => {
    updater.check.mockResolvedValue({
      version: '0.2.1',
      downloadAndInstall: vi.fn().mockRejectedValue(new Error('signature mismatch')),
    })
    const update = await tauriDesktopUpdater.check()
    await expect(update!.install()).rejects.toThrow('signature mismatch')
    expect(processPlugin.relaunch).not.toHaveBeenCalled()
  })

  it('passes a failed check to the caller', async () => {
    updater.check.mockRejectedValue(new Error('offline'))
    await expect(tauriDesktopUpdater.check()).rejects.toThrow('offline')
  })
})
