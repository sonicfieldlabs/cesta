import { useArchive } from '../ArchiveContext.js'
import { NotesView } from '../lazyViews.js'

export function NotesRoute() {
  const {
    workspace,
    archiveScope,
    pendingWriter,
    localLibrary,
    attachNativeFileToItem,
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
      key={archiveScope ?? workspace.id}
      recoveryScope={archiveScope ?? workspace.id}
      recoveryWriter={pendingWriter}
      projects={projects}
      attachFile={
        localLibrary?.mode === 'native'
          ? (note, file) =>
              attachNativeFileToItem(
                { id: note.id, visibility: 'private', attachments: note.attachments },
                file,
              )
          : undefined
      }
      resolveAttachment={(attachment) =>
        localLibrary?.resolveAttachmentUrl?.({ id: attachment.itemId }, attachment)
      }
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
