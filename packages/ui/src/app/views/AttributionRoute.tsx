import { useArchive } from '../ArchiveContext.js'
import { AttributionView } from '../lazyViews.js'

export function AttributionRoute() {
  const { localContributor, locale, saveAttribution } = useArchive()
  return <AttributionView profile={localContributor} locale={locale} onSave={saveAttribution} />
}
