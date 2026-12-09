import { useArchive } from '../ArchiveContext.js'
import { NotesView } from '../lazyViews.js'

export function NotesRoute() {
  const {
    workspace,
    localContributor,
    projects,
    locale,
    workstationState,
    updateWorkstationNote,
    createWorkstationNote,
    deleteWorkstationNote,
  } = useArchive()
  return (
    <NotesView
      projects={projects}
      locale={locale}
      workspaceId={workspace.id}
      createdByUserId={localContributor.id}
      notes={workstationState.notes}
      onCreateNote={createWorkstationNote}
      onUpdateNote={updateWorkstationNote}
      onDeleteNote={deleteWorkstationNote}
    />
  )
}
