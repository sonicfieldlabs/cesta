import type { CestaAppProps } from '../types.js'
import { useArchiveCore } from './useArchiveCore.js'
import { useBundleActions } from './useBundleActions.js'
import { useCaptureActions } from './useCaptureActions.js'
import { useItemActions } from './useItemActions.js'
import { useLibraryActions } from './useLibraryActions.js'
import { useLocalArchivePersistence } from './useLocalArchivePersistence.js'
import { useProjectActions } from './useProjectActions.js'
import { useSettingsActions } from './useSettingsActions.js'
import { useWorkstationActions } from './useWorkstationActions.js'

/**
 * Everything the archive application holds: state, local persistence and the actions the views
 * call. Each group is its own hook; later groups receive what the earlier ones return.
 */
export function useArchiveController(props: CestaAppProps) {
  const core = useArchiveCore(props)
  const withPersistence = { ...core, ...useLocalArchivePersistence(core) }
  const withSettings = { ...withPersistence, ...useSettingsActions(withPersistence) }
  const withBundles = { ...withSettings, ...useBundleActions(withSettings) }
  const withItems = { ...withBundles, ...useItemActions(withBundles) }
  const withCapture = { ...withItems, ...useCaptureActions(withItems) }
  const withLibrary = { ...withCapture, ...useLibraryActions(withCapture) }
  const withProjects = { ...withLibrary, ...useProjectActions(withLibrary) }
  return { ...withProjects, ...useWorkstationActions(withProjects) }
}

export type ArchiveController = ReturnType<typeof useArchiveController>
