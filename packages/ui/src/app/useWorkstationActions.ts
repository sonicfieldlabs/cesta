import { useCallback } from 'react'
import {
  createStableId,
  type StableId,
  type ListeningScore,
  type WorkstationNote,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { type ListeningScoreRuntime } from '../features/workstation/index.js'
import {
  getWorkstationStorage,
  persistWorkstationState,
  createWorkstationNoteDraft,
} from './archiveHelpers.js'
import type { ArchiveCore } from './useArchiveCore.js'
import type { LocalArchivePersistence } from './useLocalArchivePersistence.js'
import type { SettingsActions } from './useSettingsActions.js'
import type { BundleActions } from './useBundleActions.js'
import type { ItemActions } from './useItemActions.js'
import type { CaptureActions } from './useCaptureActions.js'
import type { LibraryActions } from './useLibraryActions.js'
import type { ProjectActions } from './useProjectActions.js'

/** Workstation notes and listening scores. */
export function useWorkstationActions(
  context: ArchiveCore &
    LocalArchivePersistence &
    SettingsActions &
    BundleActions &
    ItemActions &
    CaptureActions &
    LibraryActions &
    ProjectActions,
) {
  const {
    localStateRepository,
    workspace,
    localContributor,
    locale,
    setWorkstationState,
    setWorkstationStorageStatus,
    workstationSourcesRef,
    reportError,
    workstationStateRef,
    stageWorkstation,
  } = context
  function createWorkstationNote(input?: {
    title?: string
    body?: string
    projectId?: StableId
  }): WorkstationNote {
    const owner = localContributor
    const now = new Date().toISOString()
    const note: WorkstationNote = {
      id: createStableId(),
      workspaceId: workspace.id,
      ...(input?.projectId ? { projectId: input.projectId } : {}),
      title: input?.title ?? translate(locale, 'untitledNote'),
      body: input?.body ?? translate(locale, 'appListening'),
      language: locale,
      tags: [],
      createdByUserId: owner?.id ?? createStableId(),
      createdAt: now,
      updatedAt: now,
      revision: 1,
    }
    const current = workstationStateRef.current
    if (current) {
      const next = { ...current, notes: [note, ...current.notes] }
      workstationStateRef.current = next
      setWorkstationState(next)
      stageWorkstation(next)
    }
    return note
  }

  const updateWorkstationNote = useCallback(
    (id: StableId, update: Partial<WorkstationNote>, expectedRevision?: number) => {
      const current = workstationStateRef.current
      if (!current) return
      const note = current.notes.find((candidate) => candidate.id === id)
      if (!note) {
        if (expectedRevision !== undefined)
          throw new Error(
            'This Note was removed in another tab. Download your draft before leaving it.',
          )
        return
      }
      if (expectedRevision !== undefined && note.revision !== expectedRevision) {
        throw new Error(
          'This Note changed in another tab. Download your draft or load the saved note.',
        )
      }
      const nextNote = {
        ...note,
        ...update,
        id: note.id,
        workspaceId: note.workspaceId,
        createdByUserId: note.createdByUserId,
        createdAt: note.createdAt,
      }
      if (!nextNote.title?.trim()) delete nextNote.title
      if (JSON.stringify(nextNote) === JSON.stringify(note)) return
      nextNote.revision = note.revision + 1
      nextNote.updatedAt = new Date().toISOString()
      const next = {
        ...current,
        notes: current.notes.map((candidate) => (candidate.id === id ? nextNote : candidate)),
      }
      workstationStateRef.current = next
      setWorkstationState(next)
      stageWorkstation(next)
      if (localStateRepository) return
      const persisted = persistWorkstationState(next)
      setWorkstationStorageStatus(persisted ? 'ready' : 'unavailable')
      if (!persisted && getWorkstationStorage())
        reportError(
          new Error(translate(workstationSourcesRef.current.locale, 'workstationPersistFailed')),
        )
    },
    [
      localStateRepository,
      reportError,
      setWorkstationState,
      setWorkstationStorageStatus,
      stageWorkstation,
      workstationSourcesRef,
      workstationStateRef,
    ],
  )

  function deleteWorkstationNote(id: StableId) {
    const current = workstationStateRef.current
    if (!current) return
    const affected = current.scores
      .flatMap((score) => score.tracks)
      .reduce(
        (count, track) =>
          count + (track.kind === 'text' ? track.cues.filter((c) => c.noteId === id).length : 0),
        0,
      )
    const titles = current.scores
      .filter((s) => s.tracks.some((t) => t.kind === 'text' && t.cues.some((c) => c.noteId === id)))
      .map((s) => s.title)
    if (
      affected &&
      !window.confirm(
        [translate(locale, 'noteCueRemoval', { count: affected }), ...titles].join('\n'),
      )
    )
      return
    const remaining = current.notes.filter((note) => note.id !== id)
    const notes = remaining.length
      ? remaining
      : [createWorkstationNoteDraft(workspace.id, localContributor.id, locale)]
    const next = {
      ...current,
      notes,
      scores: current.scores.map((score) => {
        const referencesNote = score.tracks.some(
          (track) => track.kind === 'text' && track.cues.some((cue) => cue.noteId === id),
        )
        if (!referencesNote) return score
        return {
          ...score,
          tracks: score.tracks.map((track) =>
            track.kind === 'text'
              ? {
                  ...track,
                  cues: track.cues
                    .filter((cue) => cue.noteId !== id)
                    .map((cue, order) => ({ ...cue, order })),
                }
              : track,
          ),
          updatedAt: new Date().toISOString(),
          revision: score.revision + 1,
        }
      }),
    }
    workstationStateRef.current = next
    setWorkstationState(next)
    stageWorkstation(next)
  }

  function updateScores(scores: ListeningScore[]) {
    const current = workstationStateRef.current
    if (!current) return
    const next = { ...current, scores }
    workstationStateRef.current = next
    setWorkstationState(next)
    stageWorkstation(next)
  }

  function updateScoreRuntime(scoreRuntime: ListeningScoreRuntime[]) {
    const current = workstationStateRef.current
    if (!current) return
    const next = { ...current, scoreRuntime }
    workstationStateRef.current = next
    setWorkstationState(next)
    stageWorkstation(next)
  }
  return {
    updateWorkstationNote,
    createWorkstationNote,
    deleteWorkstationNote,
    updateScores,
    updateScoreRuntime,
  }
}

export type WorkstationActions = ReturnType<typeof useWorkstationActions>
