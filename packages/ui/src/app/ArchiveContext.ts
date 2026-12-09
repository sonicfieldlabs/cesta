import { createContext, useContext } from 'react'
import type { WorkstationState } from '../features/workstation/index.js'
import type { ArchiveController } from './useArchiveController.js'

/** The controller once the archive is open, when the workstation state is known to exist. */
export type OpenArchive = ArchiveController & { workstationState: WorkstationState }

const ArchiveContext = createContext<OpenArchive | null>(null)

export const ArchiveProvider = ArchiveContext.Provider

export function useArchive(): OpenArchive {
  const archive = useContext(ArchiveContext)
  if (!archive) throw new Error('useArchive must be called inside the archive provider.')
  return archive
}
