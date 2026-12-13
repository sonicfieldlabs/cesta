import { useMemo } from 'react'
import { AppRoutes } from './app/AppRoutes.js'
import { ArchiveProvider, ArchiveStatusProvider } from './app/ArchiveContext.js'
import { StartupScreen } from './app/StartupScreen.js'
import { useArchiveController } from './app/useArchiveController.js'
import type { CestaAppProps } from './types.js'

export function CestaApp(props: CestaAppProps) {
  const archive = useArchiveController(props)
  const { workstationState } = archive
  const statusValue = useMemo(
    () => ({
      toast: archive.toast,
      error: archive.error,
      localStateConflict: archive.localStateConflict,
      workstationStorageStatus: archive.workstationStorageStatus,
    }),
    [
      archive.toast,
      archive.error,
      archive.localStateConflict,
      archive.workstationStorageStatus,
    ],
  )
  const openArchive = useMemo(
    () => (workstationState ? { ...archive, workstationState } : null),
    [archive, workstationState],
  )
  if (archive.loading || (archive.needsLibrary && props.localLibrary) || !openArchive)
    return <StartupScreen archive={archive} />
  return (
    <ArchiveProvider value={openArchive}>
      <ArchiveStatusProvider value={statusValue}>
        <AppRoutes />
      </ArchiveStatusProvider>
    </ArchiveProvider>
  )
}
