import { useArchive } from '../ArchiveContext.js'
import { ProjectsView } from '../lazyViews.js'

export function ProjectsRoute() {
  const {
    localLibrary,
    items,
    projects,
    projectTemplates,
    locale,
    browserArchive,
    exportProject,
    exportManifest,
    importProject,
    createProject,
    saveProjectConfiguration,
  } = useArchive()
  return (
    <ProjectsView
      projects={projects}
      templates={projectTemplates}
      items={items}
      locale={locale}
      onCreate={createProject}
      onSave={saveProjectConfiguration}
      onExport={exportProject}
      onManifest={exportManifest}
      onImport={importProject}
      completeExportAvailable={browserArchive || Boolean(localLibrary?.readStoredMedia)}
    />
  )
}
