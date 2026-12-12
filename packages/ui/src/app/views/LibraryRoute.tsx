import { memo } from 'react'
import { useStableCallback } from '../../components/useStableCallback.js'
import { useArchive } from '../ArchiveContext.js'
import { LibraryView } from '../lazyViews.js'

const LibraryPanel = memo(LibraryView)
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
    openFromView,
    exportItem,
    importSidecar,
    playItemInMiniPlayer,
  } = useArchive()
  const open = useStableCallback(openFromView)
  const create = useStableCallback(() => setCreateOpen(true))
  const importAudio = useStableCallback(() => setImportOpen(true))
  const read = useStableCallback(importSidecar)
  const download = useStableCallback(exportItem)
  const play = useStableCallback(playItemInMiniPlayer)
  return (
    <LibraryPanel
      libraryMode={localLibrary?.mode}
      items={items}
      selectedId={selectedId}
      projects={projects}
      activities={activities}
      users={effectiveUsers}
      locale={locale}
      mediaBaseUrl={demoMediaBaseUrl}
      resolveMediaSources={mediaResolver}
      onSelect={setSelectedId}
      onOpen={open}
      onNewItem={create}
      onImport={read}
      onImportAudio={localLibrary ? importAudio : undefined}
      onExport={download}
      onPlayInMiniPlayer={play}
    />
  )
}
