import { useArchive } from '../ArchiveContext.js'
import { FieldRecorderView } from '../lazyViews.js'

export function FieldRecorderRoute() {
  const { projects, activities, projectTemplates, locale, setRecorderBusy, saveFieldRecorderTake } =
    useArchive()
  return (
    <FieldRecorderView
      projects={projects}
      projectTemplates={projectTemplates}
      activities={activities}
      locale={locale}
      onSaveTake={saveFieldRecorderTake}
      onBusyChange={setRecorderBusy}
    />
  )
}
