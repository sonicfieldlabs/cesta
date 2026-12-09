import { lazy } from 'react'

// Each view is its own chunk, fetched the first time it is shown.
export const ComposerView = lazy(() =>
  import('../features/composer/ComposerView.js').then(({ ComposerView }) => ({
    default: ComposerView,
  })),
)
export const CreateItemDialog = lazy(() =>
  import('../features/create/CreateItemDialog.js').then(({ CreateItemDialog }) => ({
    default: CreateItemDialog,
  })),
)
export const ActivitiesView = lazy(() =>
  import('../features/activities/ActivitiesView.js').then(({ ActivitiesView }) => ({
    default: ActivitiesView,
  })),
)
export const HomeView = lazy(() =>
  import('../features/home/HomeView.js').then(({ HomeView }) => ({ default: HomeView })),
)
export const FieldRecorderView = lazy(() =>
  import('../features/recorder/FieldRecorderView.js').then(({ FieldRecorderView }) => ({
    default: FieldRecorderView,
  })),
)
export const InboxView = lazy(() =>
  import('../features/inbox/InboxView.js').then(({ InboxView }) => ({ default: InboxView })),
)
export const ImportAudioDrawer = lazy(() =>
  import('../features/import/ImportAudioDrawer.js').then(({ ImportAudioDrawer }) => ({
    default: ImportAudioDrawer,
  })),
)
export const SoundsArchiveView = lazy(() =>
  import('../features/library/SoundsArchiveView.js').then(({ SoundsArchiveView }) => ({
    default: SoundsArchiveView,
  })),
)
export const ListeningArchiveView = lazy(() =>
  import('../features/listening/ListeningArchiveView.js').then(({ ListeningArchiveView }) => ({
    default: ListeningArchiveView,
  })),
)
export const LibraryView = lazy(() =>
  import('../features/library/LibraryView.js').then(({ LibraryView }) => ({
    default: LibraryView,
  })),
)
export const ItemEditor = lazy(() =>
  import('../features/item/ItemEditor.js').then(({ ItemEditor }) => ({ default: ItemEditor })),
)
export const MapView = lazy(() =>
  import('../features/map/MapView.js').then(({ MapView }) => ({ default: MapView })),
)
export const NotesView = lazy(() =>
  import('../features/notes/NotesView.js').then(({ NotesView }) => ({ default: NotesView })),
)
export const ProjectsView = lazy(() =>
  import('../features/projects/ProjectsView.js').then(({ ProjectsView }) => ({
    default: ProjectsView,
  })),
)
export const AttributionView = lazy(() =>
  import('../features/attribution/AttributionView.js').then(({ AttributionView }) => ({
    default: AttributionView,
  })),
)
export const SettingsView = lazy(() =>
  import('../features/settings/SettingsView.js').then(({ SettingsView }) => ({
    default: SettingsView,
  })),
)
export const StudyView = lazy(() =>
  import('../features/study/StudyView.js').then(({ StudyView }) => ({ default: StudyView })),
)
export const TimelineView = lazy(() =>
  import('../features/timeline/TimelineView.js').then(({ TimelineView }) => ({
    default: TimelineView,
  })),
)
