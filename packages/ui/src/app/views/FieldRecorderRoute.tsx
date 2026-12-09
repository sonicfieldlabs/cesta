import { useArchive } from '../ArchiveContext.js'
import { FieldRecorderView } from '../lazyViews.js'

export function FieldRecorderRoute() {
  const { projects, activities, locale, setRecorderBusy, saveFieldRecorderTake } = useArchive()
  return (
    <FieldRecorderView
      projects={projects}
      activities={activities}
      locale={locale}
      onSaveTake={saveFieldRecorderTake}
      onBusyChange={setRecorderBusy}
    />
  )
}
