import { attributionForExport } from '../../features/attribution/store.js'
import { useArchive } from '../ArchiveContext.js'
import { ComposerView } from '../lazyViews.js'

export function ComposerRoute() {
  const {
    demoMediaBaseUrl,
    mediaResolver,
    localContributor,
    items,
    projects,
    locale,
    workstationState,
    setOpenItemId,
    createWorkstationNote,
    updateScores,
    updateScoreRuntime,
  } = useArchive()
  return (
    <ComposerView
      items={items}
      projects={projects}
      locale={locale}
      mediaBaseUrl={demoMediaBaseUrl}
      resolveMediaSources={mediaResolver}
      onOpenItem={setOpenItemId}
      notes={workstationState.notes}
      scores={workstationState.scores}
      scoreRuntime={workstationState.scoreRuntime}
      onChangeScores={updateScores}
      onChangeScoreRuntime={updateScoreRuntime}
      onCreateNote={createWorkstationNote}
      createdByUserId={localContributor.id}
      exportAttribution={attributionForExport(localContributor)}
    />
  )
}
