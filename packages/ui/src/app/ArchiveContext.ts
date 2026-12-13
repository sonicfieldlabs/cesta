import { createContext, useContext } from 'react'
import type { WorkstationState } from '../features/workstation/index.js'
import type { ArchiveController } from './useArchiveController.js'

/** The controller once the archive is open, when the workstation state is known to exist. */
export type OpenArchive = ArchiveController & { workstationState: WorkstationState }

/** Transient UI notifications and storage status separated from the archive tree. */
export interface ArchiveStatus {
  toast: string
  error: string
  localStateConflict: boolean
  workstationStorageStatus: ArchiveController['workstationStorageStatus']
}

const ArchiveContext = createContext<OpenArchive | null>(null)
const ArchiveStatusContext = createContext<ArchiveStatus | null>(null)

export const ArchiveProvider = ArchiveContext.Provider
export const ArchiveStatusProvider = ArchiveStatusContext.Provider

export function useArchive(): OpenArchive {
  const archive = useContext(ArchiveContext)
  if (!archive) throw new Error('useArchive must be called inside the archive provider.')
  return archive
}

export function useArchiveStatus(): ArchiveStatus {
  const status = useContext(ArchiveStatusContext)
  if (!status) throw new Error('useArchiveStatus must be called inside the archive provider.')
  return status
}
