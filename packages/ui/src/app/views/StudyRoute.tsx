import { useArchive } from '../ArchiveContext.js'
import { StudyView } from '../lazyViews.js'

export function StudyRoute() {
  const { items, projects, locale, openFromView, navigate, saveExerciseResponse } = useArchive()
  return (
    <StudyView
      items={items}
      projects={projects}
      locale={locale}
      onOpenItem={openFromView}
      onNavigate={navigate}
      onSaveExerciseResponse={saveExerciseResponse}
    />
  )
}
