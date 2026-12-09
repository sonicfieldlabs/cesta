import { useArchive } from '../ArchiveContext.js'
import { ActivitiesView } from '../lazyViews.js'

export function ActivitiesRoute() {
  const { items, projects, activities, locale, createActivity } = useArchive()
  return (
    <ActivitiesView
      activities={activities}
      projects={projects}
      items={items}
      locale={locale}
      onCreate={createActivity}
    />
  )
}
