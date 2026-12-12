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
    activities,
    projectTemplates,
    localLibrary,
    locale,
    workstationState,
    openFromView,
    createWorkstationNote,
    updateScores,
    updateScoreRuntime,
  } = useArchive()
  return (
    <ComposerView
      onPackage={async (score, runtime) => {
        const { scorePackage } = await import('../../features/composer/scorePackage.js')
        return scorePackage(
          score,
          runtime,
          items,
          workstationState.notes,
          { projects, activities, projectTemplates, attribution: localContributor },
          locale,
          localLibrary,
        )
      }}
      items={items}
      projects={projects}
      locale={locale}
      mediaBaseUrl={demoMediaBaseUrl}
      resolveMediaSources={mediaResolver}
      onOpenItem={openFromView}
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
