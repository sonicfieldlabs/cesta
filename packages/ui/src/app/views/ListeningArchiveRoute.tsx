import { useArchive } from '../ArchiveContext.js'
import { ListeningArchiveView } from '../lazyViews.js'

export function ListeningArchiveRoute() {
  const { items, projects, locale, effectiveUsers, setOpenItemId } = useArchive()
  return (
    <ListeningArchiveView
      items={items}
      projects={projects}
      users={effectiveUsers}
      locale={locale}
      onOpenItem={setOpenItemId}
    />
  )
}
