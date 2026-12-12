import { useArchive } from '../ArchiveContext.js'
import { TimelineView } from '../lazyViews.js'

export function TimelineRoute() {
  const { items, locale, openFromView } = useArchive()
  return <TimelineView items={items} locale={locale} onOpen={openFromView} />
}
