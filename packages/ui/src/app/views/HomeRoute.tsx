import { useArchive } from '../ArchiveContext.js'
import { HomeView } from '../lazyViews.js'

export function HomeRoute() {
  const { items, projects, locale, workstationState, openFromView, navigate } = useArchive()
  return (
    <HomeView
      items={items}
      projects={projects}
      notesCount={workstationState.notes.length}
      compositionsCount={workstationState.scores.length}
      locale={locale}
      onNavigate={navigate}
      onOpenItem={openFromView}
    />
  )
}
