import { useArchive } from '../ArchiveContext.js'
import { SoundsArchiveView } from '../lazyViews.js'

export function SoundsArchiveRoute() {
  const {
    demoMediaBaseUrl,
    mediaResolver,
    items,
    projects,
    activities,
    locale,
    openFromView,
    playItemInMiniPlayer,
  } = useArchive()
  return (
    <SoundsArchiveView
      items={items}
      projects={projects}
      activities={activities}
      locale={locale}
      mediaBaseUrl={demoMediaBaseUrl}
      resolveMediaSources={mediaResolver}
      onOpenItem={openFromView}
      onPlayInMiniPlayer={playItemInMiniPlayer}
    />
  )
}
