import { useArchive } from '../ArchiveContext.js'
import { MapView } from '../lazyViews.js'

export function MapRoute() {
  const {
    repository,
    projectTemplates,
    mapProvider,
    items,
    mapIntent,
    localContributor,
    locale,
    openFromView,
    saveItem,
  } = useArchive()
  return (
    <MapView
      key={mapIntent?.token}
      repository={repository}
      archiveItems={items}
      intent={mapIntent}
      templates={projectTemplates}
      locale={locale}
      onOpen={openFromView}
      onSave={saveItem}
      provider={mapProvider}
      actorId={localContributor.actorId}
    />
  )
}
