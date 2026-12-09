import { useArchive } from '../ArchiveContext.js'
import { MapView } from '../lazyViews.js'

export function MapRoute() {
  const { repository, mapProvider, localContributor, locale, setOpenItemId, saveItem } =
    useArchive()
  return (
    <MapView
      repository={repository}
      locale={locale}
      onOpen={setOpenItemId}
      onSave={saveItem}
      provider={mapProvider}
      actorId={localContributor.actorId}
    />
  )
}
