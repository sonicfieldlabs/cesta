import { AppRoutes } from './app/AppRoutes.js'
import { ArchiveProvider } from './app/ArchiveContext.js'
import { StartupScreen } from './app/StartupScreen.js'
import { useArchiveController } from './app/useArchiveController.js'
import type { CestaAppProps } from './types.js'

export function CestaApp(props: CestaAppProps) {
  const archive = useArchiveController(props)
  const { workstationState } = archive
  if (archive.loading || (archive.needsLibrary && props.localLibrary) || !workstationState)
    return <StartupScreen archive={archive} />
  return (
    <ArchiveProvider value={{ ...archive, workstationState }}>
      <AppRoutes />
    </ArchiveProvider>
  )
}
