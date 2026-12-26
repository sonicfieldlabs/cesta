import { DraftContext } from '../components/draftGuard.js'
import { Suspense, useMemo, useState } from 'react'
import { ArchiveListContext, archiveLists } from '../components/archiveListState.js'
import { translate } from '@cesta/i18n'
import { AppShell } from '../components/AppShell.js'
import { ViewErrorBoundary } from '../components/ViewErrorBoundary.js'
import { MiniPlayer } from '../playback/MiniPlayer.js'
import { downloadBytes } from '../cestaAppHelpers.js'
import { useArchive } from './ArchiveContext.js'
import { CreateItemDialog, ImportAudioDrawer } from './lazyViews.js'
import { ItemEditorRoute } from './views/ItemEditorRoute.js'
import { HomeRoute } from './views/HomeRoute.js'
import { FieldRecorderRoute } from './views/FieldRecorderRoute.js'
import { LibraryRoute } from './views/LibraryRoute.js'
import { SoundsArchiveRoute } from './views/SoundsArchiveRoute.js'
import { ListeningArchiveRoute } from './views/ListeningArchiveRoute.js'
import { MapRoute } from './views/MapRoute.js'
import { TimelineRoute } from './views/TimelineRoute.js'
import { ComposerRoute } from './views/ComposerRoute.js'
import { NotesRoute } from './views/NotesRoute.js'
import { StudyRoute } from './views/StudyRoute.js'
import { ActivitiesRoute } from './views/ActivitiesRoute.js'
import { ProjectsRoute } from './views/ProjectsRoute.js'
import { InboxRoute } from './views/InboxRoute.js'
import { SettingsRoute } from './views/SettingsRoute.js'
import { AttributionRoute } from './views/AttributionRoute.js'

/** The archive once it is open: the shell, the current view or Item, the dialogs and the player. */
export function AppRoutes() {
  const {
    workspace,
    archiveScope,
    localLibrary,
    appVersion,
    localContributor,
    projects,
    projectTemplates,
    activities,
    locale,
    setSelectedId,
    guards,
    openFromView,
    showOnMap,
    items,
    createOpen,
    setCreateOpen,
    importOpen,
    setImportOpen,
    toast,
    error,
    localStateConflict,
    workstationStorageStatus,
    retryArchiveSave,
    localStateRepository,
    openItem,
    openItemId,
    section,
    setSection,
    setEditorDirty,
    setOpenItemId,
    confirmLeavingWork,
    navigate,
    localStateValueRef,
    loadSavedArchiveAfterConflict,
    acceptNativeImport,
    acceptNativeImportBatch,
    refreshAfterLibraryChange,
    createItem,
    createQuickProject,
  } = useArchive()
  const lists = useMemo(
    () => archiveLists(archiveScope ?? workspace.id),
    [archiveScope, workspace.id],
  )
  // A subscription can remove the live row while the editor still owns unsaved text.
  // Keep that editor mounted until the user actually navigates away from its Item.
  const [last, setLast] = useState({ scope: lists.scope, item: openItem })
  const editorItem =
    openItem ?? (last.scope === lists.scope && last.item?.id === openItemId ? last.item : undefined)
  if (editorItem !== last.item || last.scope !== lists.scope)
    setLast({ scope: lists.scope, item: editorItem })
  return (
    <DraftContext.Provider value={guards}>
      <AppShell
        section={section}
        locale={locale}
        onNavigate={navigate}
        onNewItem={() => {
          if (!confirmLeavingWork({ section }, true)) return
          setEditorDirty(false)
          setOpenItemId(undefined)
          if (section === 'recorder') setSection('library')
          setCreateOpen(true)
        }}
        contributorName={localContributor.displayName}
      >
        {!localStateConflict &&
          workstationStorageStatus === 'unavailable' &&
          localStateRepository && (
            <div role="alert" className="local-archive-conflict">
              {translate(locale, 'saveFailed')}
              <button type="button" className="button button--quiet" onClick={retryArchiveSave}>
                {translate(locale, 'retrySave')}
              </button>
              <button
                type="button"
                className="button button--quiet"
                onClick={() => {
                  if (!localStateValueRef.current) return
                  downloadBytes(
                    new TextEncoder().encode(JSON.stringify(localStateValueRef.current)),
                    'private-cesta-recovery.json',
                    'application/json',
                  )
                }}
              >
                {translate(locale, 'downloadMyCopy')}
              </button>
            </div>
          )}
        {localStateConflict && (
          <div className="local-archive-conflict" role="alert">
            <p>{translate(locale, 'anotherTabChangedThisArchiveYour')}</p>
            <button
              className="button button--quiet"
              type="button"
              onClick={() => {
                if (!localStateValueRef.current) return
                downloadBytes(
                  new TextEncoder().encode(JSON.stringify(localStateValueRef.current, null, 2)),
                  'cesta-local-archive-conflict.json',
                  'application/json',
                )
              }}
            >
              {translate(locale, 'downloadMyCopy')}
            </button>
            <button
              className="button button--quiet"
              type="button"
              onClick={() => {
                void loadSavedArchiveAfterConflict()
              }}
            >
              {translate(locale, 'loadSavedVersion')}
            </button>
          </div>
        )}
        <Suspense
          fallback={
            <div className="section-loading" role="status">
              {translate(locale, 'openingTool')}
            </div>
          }
        >
          <ViewErrorBoundary
            locale={locale}
            appVersion={appVersion}
            context={editorItem ? `item ${editorItem.id}` : `section ${section}`}
            onReset={() => {
              setEditorDirty(false)
              setOpenItemId(undefined)
            }}
          >
            {editorItem ? (
              <ItemEditorRoute
                key={`${lists.scope}:${editorItem.id}`}
                openItem={editorItem}
                missing={!openItem}
              />
            ) : (
              <>
                {section === 'home' && <HomeRoute />}
                {section === 'recorder' && <FieldRecorderRoute />}
                {(section === 'library' || section === 'sounds' || section === 'listening') && (
                  <ArchiveListContext.Provider key={lists.scope} value={lists[section]}>
                    {section === 'library' && <LibraryRoute />}
                    {section === 'sounds' && <SoundsArchiveRoute />}
                    {section === 'listening' && <ListeningArchiveRoute />}
                  </ArchiveListContext.Provider>
                )}
                {section === 'map' && <MapRoute />}
                {section === 'timeline' && <TimelineRoute />}
                {section === 'composer' && <ComposerRoute />}
                {section === 'notes' && <NotesRoute />}
                {section === 'study' && <StudyRoute />}
                {section === 'activities' && <ActivitiesRoute />}
                {section === 'projects' && <ProjectsRoute />}
                {section === 'inbox' && <InboxRoute />}
                {section === 'settings' && <SettingsRoute />}
                {section === 'profile' && <AttributionRoute />}
              </>
            )}
          </ViewErrorBoundary>
        </Suspense>

        <Suspense
          fallback={
            createOpen || importOpen ? (
              <div className="dialog-backdrop dialog-loading" role="status">
                {translate(locale, 'openingCapture')}
              </div>
            ) : null
          }
        >
          {createOpen && (
            <CreateItemDialog
              archiveItems={items}
              projects={projects}
              templates={projectTemplates}
              activities={activities}
              locale={locale}
              onClose={() => setCreateOpen(false)}
              onCreate={createItem}
              onCreateProject={createQuickProject}
            />
          )}

          {importOpen && localLibrary && (
            <ImportAudioDrawer
              controller={localLibrary}
              workspace={workspace}
              projects={projects}
              templates={projectTemplates}
              activities={activities}
              currentUser={localContributor}
              locale={locale}
              onClose={() => setImportOpen(false)}
              onImported={acceptNativeImport}
              onImportedBatch={acceptNativeImportBatch}
              onLibraryChanged={refreshAfterLibraryChange}
              onOpenItem={(id) => {
                setOpenItemId(id)
                setImportOpen(false)
              }}
              onReviewInbox={() => {
                setImportOpen(false)
                setOpenItemId(undefined)
                setSection('inbox')
              }}
            />
          )}
        </Suspense>

        <MiniPlayer
          locale={locale}
          onOpenItem={(id) => {
            if (openFromView(id)) setSelectedId(id)
          }}
          onShowOnMap={(id) => {
            if (showOnMap(id)) setSelectedId(id)
          }}
        />

        {/* Live regions stay mounted so screen readers reliably announce
          content inserted into them; an empty region renders nothing. */}
        <div className="toast" aria-live="polite">
          {toast}
        </div>
        <div className="toast toast--error" aria-live="assertive">
          {error}
        </div>
      </AppShell>
    </DraftContext.Provider>
  )
}
