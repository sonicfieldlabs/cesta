import type { DesktopUpdater } from '@cesta/ui'
import { check } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'

/**
 * Signed updates through the Tauri updater plugin. The plugin verifies the update against the
 * public key in `tauri.conf.json` before installing; checking alone never installs anything.
 */
export const tauriDesktopUpdater: DesktopUpdater = {
  async check() {
    const update = await check({ timeout: 15000 })
    if (!update) return null
    return {
      version: update.version,
      ...(update.body ? { notes: update.body } : {}),
      install: async () => {
        await update.downloadAndInstall(undefined, { timeout: 300000 })
        await relaunch()
      },
    }
  },
}
