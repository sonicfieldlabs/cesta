import { type ItemRepository } from '@cesta/client'
import {
  createStableId,
  type Item,
  type Locale,
  type StableId,
  type WorkstationNote,
} from '@cesta/domain'
import { serializeItemSidecar, type ImportedProjectBundle } from '@cesta/export'
import { translate } from '@cesta/i18n'
import {
  loadWorkstationState,
  saveWorkstationState,
  type WorkstationState,
  type WorkstationStorage,
} from '../features/workstation/index.js'
import type { CestaAppProps } from '../types.js'

export const MiB = 1024 * 1024
/**
 * Complete Project bundles carry audio, so the browser limits are higher than
 * the metadata-only defaults. A bundle is held in memory twice while it is
 * read, which is why they stay well below what a tab can address.
 */
export const PROJECT_BUNDLE_LIMITS = {
  maxArchiveBytes: 512 * MiB,
  maxUncompressedBytes: 1024 * MiB,
  maxFileBytes: 512 * MiB,
} as const
/** Edits coalesce for this long before the durable save; the pending copy is written at once. */
export const LOCAL_STATE_SAVE_DEBOUNCE_MS = 300

export function getWorkstationStorage(): WorkstationStorage | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

export function getLocalIdentityStorage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

export function persistWorkstationState(state: WorkstationState): boolean {
  const storage = getWorkstationStorage()
  if (!storage) return false
  try {
    saveWorkstationState(storage, state)
    return true
  } catch {
    // Keep unfinished local work editable; the last complete envelope remains persisted.
    return false
  }
}

export function createEphemeralWorkstationState(
  items: Item[],
  users: CestaAppProps['users'],
  workspace: CestaAppProps['workspace'],
): WorkstationState {
  const memory = new Map<string, string>()
  return loadWorkstationState(
    {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => memory.set(key, value),
    },
    { items, users, workspace },
  )
}

export function createWorkstationNoteDraft(
  workspaceId: StableId,
  createdByUserId: StableId | undefined,
  initialLocale: CestaAppProps['initialLocale'],
): WorkstationNote {
  const now = new Date().toISOString()
  const locale = initialLocale ?? 'en'
  return {
    id: createStableId(),
    workspaceId,
    title: translate(locale, 'untitledNote'),
    body: translate(locale, 'appListening'),
    language: locale,
    tags: [],
    createdByUserId: createdByUserId ?? createStableId(),
    createdAt: now,
    updatedAt: now,
    revision: 1,
  }
}

export function unsavedWorkMessage(kind: 'editor' | 'recorder', locale: Locale): string {
  if (kind === 'recorder') {
    return translate(locale, 'aRecordingIsInProgressOr')
  }
  return translate(locale, 'youHaveUnsavedChangesDiscardThem')
}

export async function importBundleItems(repository: ItemRepository, bundle: ImportedProjectBundle) {
  for (const item of bundle.items) await repository.importSidecar(serializeItemSidecar(item))
}
