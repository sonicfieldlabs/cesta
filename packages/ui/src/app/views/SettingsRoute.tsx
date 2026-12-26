import { CESTA_SCHEMA_VERSION } from '@cesta/domain'
import { archiveStats } from '../../cestaAppHelpers.js'
import { useArchive } from '../ArchiveContext.js'
import { RecoveryPanel } from '../../features/settings/RecoveryPanel.js'
import { SettingsView } from '../lazyViews.js'

export function SettingsRoute() {
  const {
    repository,
    workspace,
    localLibrary,
    archiveScope,
    runtimeProfile,
    appVersion,
    desktopUpdater,
    localContributor,
    items,
    projects,
    locale,
    workstationState,
    workstationStorageStatus,
    activeLibraryPath,
    browserStorageReport,
    availableUpdate,
    pendingJobCount,
    settingsStats,
    browserArchive,
    downloadQuarantinedRecords,
    toggleLocale,
    savePoolItem,
    resetWorkspace,
    switchLibraryFolder,
    requestBrowserPersistence,
  } = useArchive()
  return (
    <SettingsView
      locale={locale}
      libraryKey={[
        archiveScope ?? activeLibraryPath ?? workspace.id,
        localContributor.id,
        localContributor.actorId,
      ].join('|')}
      recoveryPanel={<RecoveryPanel />}
      nativeStorage={localLibrary?.mode === 'native'}
      activeLibraryPath={activeLibraryPath}
      onSwitchLibraryFolder={localLibrary?.mode === 'native' ? switchLibraryFolder : undefined}
      runtimeProfile={runtimeProfile}
      appVersion={appVersion}
      desktopUpdater={desktopUpdater}
      availableUpdate={availableUpdate}
      schemaVersion={CESTA_SCHEMA_VERSION}
      storageStatus={workstationStorageStatus}
      stats={
        settingsStats ??
        archiveStats(
          items,
          projects.length,
          pendingJobCount,
          workstationState.notes.length,
          workstationState.scores.length,
        )
      }
      items={items}
      defaultDisplayName={localContributor.displayName}
      projects={projects}
      poolSyncContext={{
        workspaceId: workspace.id,
        ownerUserId: localContributor.id,
        actorId: localContributor.actorId,
      }}
      onReadPoolItem={(id) => repository.get(id)}
      onSavePoolItem={savePoolItem}
      onToggleLocale={toggleLocale}
      onReset={resetWorkspace}
      browserStorage={browserStorageReport}
      onRequestPersistentStorage={browserArchive ? requestBrowserPersistence : undefined}
      quarantined={repository.quarantined}
      onDownloadQuarantined={downloadQuarantinedRecords}
    />
  )
}
