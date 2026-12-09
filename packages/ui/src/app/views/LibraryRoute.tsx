import { useArchive } from '../ArchiveContext.js'
import { LibraryView } from '../lazyViews.js'

export function LibraryRoute() {
  const {
    demoMediaBaseUrl,
    localLibrary,
    mediaResolver,
    items,
    projects,
    activities,
    locale,
    selectedId,
    setSelectedId,
    setCreateOpen,
    setImportOpen,
    effectiveUsers,
    setOpenItemId,
    exportItem,
    importSidecar,
    playItemInMiniPlayer,
  } = useArchive()
  return (
    <LibraryView
      items={items}
      selectedId={selectedId}
      projects={projects}
      activities={activities}
      users={effectiveUsers}
      locale={locale}
      mediaBaseUrl={demoMediaBaseUrl}
      resolveMediaSources={mediaResolver}
      onSelect={setSelectedId}
      onOpen={setOpenItemId}
      onNewItem={() => setCreateOpen(true)}
      onImport={importSidecar}
      onImportAudio={localLibrary ? () => setImportOpen(true) : undefined}
      onExport={exportItem}
      onPlayInMiniPlayer={playItemInMiniPlayer}
    />
  )
}
