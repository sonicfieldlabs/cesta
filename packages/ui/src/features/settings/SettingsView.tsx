import appPackage from '../../../package.json' with { type: 'json' }
import {
  Archive,
  AudioLines,
  CircleCheck,
  Cloud,
  Database,
  FolderOpen,
  Globe2,
  HardDrive,
  Headphones,
  PackageCheck,
  RotateCcw,
  Server,
  SunMoon,
} from 'lucide-react'
import { useState } from 'react'
import type { BrowserStorageReport, PoolSyncContext, QuarantinedRecord } from '@cesta/client'
import { CESTA_SCHEMA_VERSION, type Item, type Locale, type Project } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { readStoredTheme, storeTheme, type ThemePreference } from '../../theme.js'
import { BirdnetSettingsSection } from '../bioacoustics/BirdnetSettingsSection.js'
import { SharedPoolSection } from '../pool/SharedPoolSection.js'
import type { AvailableDesktopUpdate, DesktopUpdater } from '../../types.js'
import { DesktopUpdateSection } from './DesktopUpdateSection.js'
import { PlaceSearchSection } from './PlaceSearchSection.js'
import { localeTag } from '../../utils.js'

export type SettingsRuntimeProfile =
  'browser-local' | 'desktop-preview' | 'desktop-local' | 'local-server' | 'hosted-server'
export type SettingsStorageStatus = 'checking' | 'pending' | 'ready' | 'unavailable'

export interface SettingsArchiveStats {
  itemCount: number
  soundItemCount: number
  audioAssetCount: number
  preservedOriginalBytes: number
  listeningRecordCount: number
  noteCount: number
  scoreCount: number
  projectCount: number
  pendingJobCount: number
}

export interface SettingsViewProps {
  libraryKey?: string
  recoveryPanel?: React.ReactNode
  locale: Locale
  onToggleLocale: () => void
  onReset: () => Promise<void>
  onSwitchLibraryFolder?: () => Promise<void>
  activeLibraryPath?: string
  nativeStorage?: boolean
  runtimeProfile?: SettingsRuntimeProfile
  appVersion?: string
  schemaVersion?: string
  storageStatus?: SettingsStorageStatus
  stats?: SettingsArchiveStats
  items?: readonly Item[]
  defaultDisplayName?: string
  /** Local Projects the Shared Pool connection can map to the pool Project. */
  projects?: readonly Pick<Project, 'id' | 'title'>[]
  poolSyncContext?: Omit<PoolSyncContext, 'localProjectId'>
  /** Persist an Item coming from the Shared Pool: create it when `expectedRevision` is null. */
  onSavePoolItem?: (item: Item, expectedRevision: number | null) => Promise<Item>
  /** Browser profile only: persistence state and usage, when the Storage API reports them. */
  browserStorage?: BrowserStorageReport
  /** Resolves to the browser's answer; `null` when it offers no persistence API. */
  onRequestPersistentStorage?: () => Promise<boolean | null>
  /** Stored records that failed validation and were set aside on load. */
  quarantined?: readonly QuarantinedRecord[]
  onDownloadQuarantined?: () => void
  /** Desktop only: signed update check and install. */
  desktopUpdater?: DesktopUpdater
  /** An update the startup check already found. */
  availableUpdate?: AvailableDesktopUpdate
}

export function SettingsView({
  locale,
  onToggleLocale,
  onReset,
  recoveryPanel,
  libraryKey,
  onSwitchLibraryFolder,
  activeLibraryPath,
  nativeStorage = false,
  runtimeProfile,
  appVersion = appPackage.version,
  schemaVersion = CESTA_SCHEMA_VERSION,
  storageStatus = nativeStorage ? 'ready' : 'checking',
  stats,
  items,
  defaultDisplayName,
  projects,
  poolSyncContext,
  onSavePoolItem,
  browserStorage,
  onRequestPersistentStorage,
  quarantined = [],
  onDownloadQuarantined,
  desktopUpdater,
  availableUpdate,
}: SettingsViewProps) {
  const [theme, setTheme] = useState<ThemePreference>(readStoredTheme)
  const [requestingPersistence, setRequestingPersistence] = useState(false)
  const [persistenceAnswer, setPersistenceAnswer] = useState<boolean | null | undefined>(undefined)
  const [resetConfirmation, setResetConfirmation] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [resetError, setResetError] = useState('')
  const activeRuntime = runtimeProfile ?? (nativeStorage ? 'desktop-local' : 'browser-local')
  const runtime = runtimeDetails(activeRuntime, locale)
  const RuntimeIcon = runtime.icon
  const number = new Intl.NumberFormat(localeTag(locale))
  const unavailable = translate(locale, 'unavailable')
  const inventory = formatMetricSeries(
    [
      [stats?.itemCount, translate(locale, 'settingsItems')],
      [stats?.soundItemCount, translate(locale, 'soundItems')],
      [stats?.audioAssetCount, translate(locale, 'audioAssets')],
      [stats?.projectCount, translate(locale, 'projectsCount')],
    ],
    number,
    unavailable,
  )
  const listeningWork = formatMetricSeries(
    [
      [stats?.listeningRecordCount, translate(locale, 'settingsListeningRecords')],
      [stats?.noteCount, translate(locale, 'settingsNotes')],
      [stats?.scoreCount, translate(locale, 'settingsScores')],
    ],
    number,
    unavailable,
  )
  const originalStorage = formatBytes(stats?.preservedOriginalBytes, locale, number, unavailable)
  const pendingJobs = formatCount(stats?.pendingJobCount, number, unavailable)
  const storage = storageDetails(activeRuntime, nativeStorage, storageStatus, locale, unavailable)
  const displayedAppVersion = nonBlank(appVersion, unavailable)
  const displayedSchemaVersion = nonBlank(schemaVersion, unavailable)

  function chooseTheme(next: ThemePreference) {
    setTheme(next)
    storeTheme(next)
  }

  async function performReset() {
    setResetting(true)
    setResetError('')
    try {
      await onReset()
      setResetConfirmation(false)
    } catch (caught) {
      setResetError(
        caught instanceof Error
          ? caught.message
          : translate(locale, 'theOperationCouldNotBeCompleted'),
      )
    } finally {
      setResetting(false)
    }
  }

  const persisted = persistenceAnswer ?? browserStorage?.persisted
  const persistenceText =
    persisted === true
      ? translate(locale, 'browserStoragePersisted')
      : persisted === false
        ? translate(locale, 'browserStorageNotPersisted')
        : translate(locale, 'browserStorageUnknown')
  const usageText =
    browserStorage && browserStorage.usageBytes !== null
      ? `${translate(locale, 'browserStorageUsage')}: ${formatBytes(browserStorage.usageBytes, locale, number, unavailable)} / ${
          browserStorage.quotaBytes === null
            ? unavailable
            : formatBytes(browserStorage.quotaBytes, locale, number, unavailable)
        }`
      : ''

  async function requestPersistence() {
    if (!onRequestPersistentStorage) return
    setRequestingPersistence(true)
    try {
      setPersistenceAnswer(await onRequestPersistentStorage())
    } catch {
      setPersistenceAnswer(null)
    } finally {
      setRequestingPersistence(false)
    }
  }

  const themeLabels: Record<ThemePreference, string> = {
    light: translate(locale, 'themeLight'),
    dark: translate(locale, 'themeDark'),
    system: translate(locale, 'themeSystem'),
  }

  return (
    <section className="standard-page settings-page">
      <header className="page-heading">
        <div>
          <span className="eyebrow">{translate(locale, 'operationAndMaintenance')}</span>
          <h1>{translate(locale, 'settings')}</h1>
          <p>{translate(locale, 'runtimeProfileArchiveStateStorageBoundaries')}</p>
        </div>
      </header>

      <section aria-labelledby="settings-operation-heading">
        <header className="section-heading">
          <div>
            <h2 id="settings-operation-heading">{translate(locale, 'operationalOverview')}</h2>
            <span>{translate(locale, 'activeDistributionAndDeclaredVersionContracts')}</span>
          </div>
        </header>
        <div className="settings-list">
          <article>
            <RuntimeIcon aria-hidden="true" />
            <div>
              <h2>{runtime.label}</h2>
              <p>{runtime.description}</p>
              {activeRuntime === 'browser-local' && <p>{translate(locale, 'browserLimits')}</p>}
            </div>
            <span>{runtime.state}</span>
          </article>
          <article>
            <PackageCheck aria-hidden="true" />
            <div>
              <h2>{translate(locale, 'versionContract')}</h2>
              <p>
                {translate(locale, 'applicationDisplayedAppVersionSchemaDisplayedSchemaVersion', {
                  displayedAppVersion,
                  displayedSchemaVersion,
                })}
              </p>
            </div>
            <span>
              {displayedAppVersion === unavailable ? unavailable : `v${displayedAppVersion}`}
            </span>
          </article>
          {desktopUpdater && (
            <DesktopUpdateSection
              locale={locale}
              updater={desktopUpdater}
              availableUpdate={availableUpdate}
            />
          )}
        </div>
      </section>

      <section aria-labelledby="settings-archive-heading">
        <header className="section-heading">
          <div>
            <h2 id="settings-archive-heading">{translate(locale, 'archiveAndStorage')}</h2>
            <span>
              {stats
                ? translate(locale, 'countsSuppliedByTheActiveArchive')
                : translate(locale, 'theActiveArchiveDidNotSupply')}
            </span>
          </div>
        </header>
        <div className="settings-list">
          <article>
            <Archive aria-hidden="true" />
            <div>
              <h2>{translate(locale, 'libraryInventory')}</h2>
              <p>{inventory}</p>
            </div>
            <span>{formatCount(stats?.itemCount, number, unavailable)}</span>
          </article>
          <article>
            <Headphones aria-hidden="true" />
            <div>
              <h2>{translate(locale, 'listeningWork')}</h2>
              <p>{listeningWork}</p>
            </div>
            <span>
              {stats
                ? `${number.format(stats.noteCount)} + ${number.format(stats.scoreCount)}`
                : unavailable}
            </span>
          </article>
          <article>
            <HardDrive aria-hidden="true" />
            <div>
              <h2>{translate(locale, 'originalSourceStorage')}</h2>
              <p>{translate(locale, 'reportedSizeForPreservedOriginalsTotal')}</p>
            </div>
            <span>{originalStorage}</span>
          </article>
          <article>
            <AudioLines aria-hidden="true" />
            <div>
              <h2>{translate(locale, 'processingQueue')}</h2>
              <p>{translate(locale, 'pendingJobsReportedByTheActive')}</p>
            </div>
            <span>
              {pendingJobs === unavailable
                ? unavailable
                : `${pendingJobs} ${translate(locale, 'settingsPending')}`}
            </span>
          </article>
          <article>
            <Database aria-hidden="true" />
            <div>
              <h2>{translate(locale, 'storageBoundary')}</h2>
              <p>
                {activeLibraryPath
                  ? `${storage.description} (${activeLibraryPath})`
                  : storage.description}
              </p>
            </div>
            <span>{storage.state}</span>
          </article>
          {(activeRuntime === 'browser-local' || activeRuntime === 'desktop-preview') && (
            <article data-testid="browser-storage">
              <HardDrive aria-hidden="true" />
              <div>
                <h2>{translate(locale, 'browserStorage')}</h2>
                <p>{usageText ? `${persistenceText} ${usageText}` : persistenceText}</p>
                {persistenceAnswer === false && (
                  <p className="boundary-note">
                    {translate(locale, 'requestPersistentStorageDenied')}
                  </p>
                )}
              </div>
              {persisted === true || !onRequestPersistentStorage ? (
                <span>{persisted === true ? translate(locale, 'persistent') : unavailable}</span>
              ) : (
                <button
                  className="button button--quiet"
                  type="button"
                  disabled={requestingPersistence}
                  onClick={() => void requestPersistence()}
                >
                  {translate(locale, 'requestPersistentStorage')}
                </button>
              )}
            </article>
          )}
          {quarantined.length > 0 && (
            <article data-testid="quarantined-records">
              <Database aria-hidden="true" />
              <div>
                <h2>{translate(locale, 'quarantinedRecords')}</h2>
                <p>{translate(locale, 'quarantinedRecordsDescription')}</p>
              </div>
              <button
                className="button button--quiet"
                type="button"
                onClick={onDownloadQuarantined}
                disabled={!onDownloadQuarantined}
              >
                {translate(locale, 'downloadQuarantined')} ({number.format(quarantined.length)})
              </button>
            </article>
          )}
          {nativeStorage && onSwitchLibraryFolder && (
            <article>
              <FolderOpen aria-hidden="true" />
              <div>
                <h2>{translate(locale, 'libraryFolder')}</h2>
                <p>{translate(locale, 'switchToAnotherLocalCestaLibrary')}</p>
              </div>
              <button
                className="button button--quiet"
                type="button"
                onClick={() => void onSwitchLibraryFolder()}
              >
                {translate(locale, 'switchFolder')}
              </button>
            </article>
          )}
        </div>
      </section>

      {recoveryPanel}
      <section aria-labelledby="settings-capabilities-heading">
        <header className="section-heading">
          <div>
            <h2 id="settings-capabilities-heading">
              {translate(locale, 'capabilitiesAndIntegrations')}
            </h2>
            <span>{translate(locale, 'explicitAvailabilityNoServiceIsAssumed')}</span>
          </div>
        </header>
        <div className="settings-list">
          <article>
            <CircleCheck aria-hidden="true" />
            <div>
              <h2>{translate(locale, 'localArchive')}</h2>
              <p>{translate(locale, 'theLibraryListeningsNotesAndScores')}</p>
            </div>
            <span>
              {storageStatus === 'pending'
                ? translate(locale, 'savePending')
                : storageStatus === 'unavailable'
                  ? translate(locale, 'sessionOnly')
                  : translate(locale, 'ready')}
            </span>
          </article>
          <article>
            <Globe2 aria-hidden="true" />
            <div>
              <h2>{translate(locale, 'externalResearch')}</h2>
              <p>{translate(locale, 'sonicFieldLexiconVaultAndLibrary')}</p>
            </div>
            <span>{translate(locale, 'unconfigured')}</span>
          </article>
          <PlaceSearchSection locale={locale} />
          <article>
            <HardDrive aria-hidden="true" />
            <div>
              <h2>{translate(locale, 'localUseWithoutAccounts')}</h2>
              <p>{translate(locale, 'noEmailPasswordOrServerConnection')}</p>
            </div>
          </article>
        </div>
      </section>

      <BirdnetSettingsSection locale={locale} />

      <SharedPoolSection
        key={libraryKey ?? activeLibraryPath ?? poolSyncContext?.workspaceId}
        libraryKey={libraryKey ?? activeLibraryPath ?? poolSyncContext?.workspaceId}
        locale={locale}
        items={items}
        defaultDisplayName={defaultDisplayName}
        {...(projects ? { projects } : {})}
        {...(poolSyncContext ? { syncContext: poolSyncContext } : {})}
        {...(onSavePoolItem ? { onSaveLocalItem: onSavePoolItem } : {})}
      />

      <section aria-labelledby="settings-interface-heading">
        <header className="section-heading">
          <div>
            <h2 id="settings-interface-heading">{translate(locale, 'interfaceAndMaintenance')}</h2>
          </div>
        </header>
        <div className="settings-list">
          <article>
            <SunMoon aria-hidden="true" />
            <div>
              <h2>{translate(locale, 'appearance')}</h2>
              <p>{translate(locale, 'appearanceDescription')}</p>
            </div>
            <div
              className="theme-selector"
              role="group"
              aria-label={translate(locale, 'appearance')}
            >
              {(['light', 'dark', 'system'] as const).map((value) => (
                <button
                  key={value}
                  className="theme-choice"
                  type="button"
                  data-selected={theme === value}
                  aria-pressed={theme === value}
                  onClick={() => chooseTheme(value)}
                >
                  {themeLabels[value]}
                </button>
              ))}
            </div>
          </article>
          <article>
            <Globe2 aria-hidden="true" />
            <div>
              <h2>{translate(locale, 'language')}</h2>
              <p>{translate(locale, 'englishAndSpanishAreMaintainedAs')}</p>
            </div>
            <button className="button button--quiet" type="button" onClick={onToggleLocale}>
              {translate(locale, 'cambiarAEspanOl')}
            </button>
          </article>
          <article>
            <RotateCcw aria-hidden="true" />
            <div>
              <h2>
                {nativeStorage
                  ? translate(locale, 'reloadLocalLibrary')
                  : translate(locale, 'resetWorkspace')}
              </h2>
              <p>
                {nativeStorage
                  ? translate(locale, 'reloadValidatedSidecarsFromTheActive')
                  : translate(locale, 'resetDescription')}
              </p>
            </div>
            {nativeStorage || !resetConfirmation ? (
              <button
                className="button button--quiet"
                type="button"
                disabled={resetting}
                onClick={() => {
                  if (nativeStorage) void performReset()
                  else {
                    setResetError('')
                    setResetConfirmation(true)
                  }
                }}
              >
                {nativeStorage
                  ? translate(locale, 'reloadLibrary')
                  : translate(locale, 'resetWorkspace')}
              </button>
            ) : (
              <div
                className="settings-reset-confirmation"
                role="group"
                aria-label={translate(locale, 'confirmReset')}
              >
                <span>{translate(locale, 'discardLocalBrowserEdits')}</span>
                <button
                  className="button button--quiet"
                  type="button"
                  disabled={resetting}
                  onClick={() => {
                    setResetError('')
                    setResetConfirmation(false)
                  }}
                >
                  {translate(locale, 'cancel')}
                </button>
                <button
                  className="button button--danger"
                  type="button"
                  disabled={resetting}
                  onClick={() => void performReset()}
                >
                  {resetting ? translate(locale, 'resetting') : translate(locale, 'confirm')}
                </button>
              </div>
            )}
          </article>
          {resetError ? (
            <p className="settings-reset-error" role="alert">
              {resetError}
            </p>
          ) : null}
        </div>
      </section>
    </section>
  )
}

function runtimeDetails(profile: SettingsRuntimeProfile, locale: Locale) {
  switch (profile) {
    case 'desktop-preview':
      return {
        icon: Database,
        label: translate(locale, 'browserDesignPreview'),
        description: translate(locale, 'previewLimits'),
        state: translate(locale, 'localNoAccount'),
      }
    case 'browser-local':
      return {
        icon: Database,
        label: translate(locale, 'browserLocal'),
        description: translate(locale, 'theInterfaceAndMetadataLiveIn'),
        state: translate(locale, 'localNoAccount'),
      }
    case 'desktop-local':
      return {
        icon: HardDrive,
        label: translate(locale, 'desktopLocal'),
        description: translate(locale, 'theApplicationUsesADeviceLocal'),
        state: translate(locale, 'localNoAccount'),
      }
    case 'local-server':
      return {
        icon: Server,
        label: translate(locale, 'localServer'),
        description: translate(locale, 'theInterfaceConnectsToAServer'),
        state: translate(locale, 'localServer'),
      }
    case 'hosted-server':
      return {
        icon: Cloud,
        label: translate(locale, 'hostedServer'),
        description: translate(locale, 'theApplicationUsesAHostedDistribution'),
        state: translate(locale, 'hostedAdapterPending'),
      }
  }
}

function storageDetails(
  profile: SettingsRuntimeProfile,
  nativeStorage: boolean,
  storageStatus: SettingsStorageStatus,
  locale: Locale,
  unavailable: string,
): { description: string; state: string } {
  if (nativeStorage) {
    return {
      description: translate(locale, 'theActiveCestaLibraryKeepsSqlite'),
      state: translate(locale, 'nativeStorageSummary'),
    }
  }
  if (profile === 'browser-local' || profile === 'desktop-preview') {
    if (storageStatus === 'unavailable') {
      return {
        description: translate(locale, 'browserStorageIsBlockedOrFull'),
        state: translate(locale, 'saveUnconfirmed'),
      }
    }
    if (storageStatus === 'checking') {
      return {
        description: translate(locale, 'cestaIsCheckingWhetherBrowserMetadata'),
        state: translate(locale, 'checking'),
      }
    }
    return {
      description: translate(locale, 'storageBoundaryDescription'),
      state: translate(locale, 'indexeddbMetadataAndAudio'),
    }
  }
  if (profile === 'desktop-local') {
    return {
      description: translate(locale, 'thisClientWasNotSuppliedWith'),
      state: unavailable,
    }
  }
  return {
    description: translate(locale, 'settingsThisClientWasNotSuppliedWith'),
    state: unavailable,
  }
}

function formatMetricSeries(
  values: Array<[number | undefined, string]>,
  number: Intl.NumberFormat,
  unavailable: string,
): string {
  if (values.every(([value]) => value === undefined)) return unavailable
  return values
    .map(([value, label]) => `${formatCount(value, number, unavailable)} ${label}`)
    .join(' · ')
}

function formatCount(
  value: number | undefined,
  number: Intl.NumberFormat,
  unavailable: string,
): string {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0
    ? number.format(value)
    : unavailable
}

function formatBytes(
  value: number | undefined,
  locale: Locale,
  number: Intl.NumberFormat,
  unavailable: string,
): string {
  if (value === undefined || !Number.isSafeInteger(value) || value < 0) return unavailable
  if (value === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  const amount = value / 1024 ** index
  const readable = new Intl.NumberFormat(localeTag(locale), {
    maximumFractionDigits: index === 0 ? 0 : 1,
  }).format(amount)
  return `${readable} ${units[index]} · ${number.format(value)} B`
}

function nonBlank(value: string, unavailable: string): string {
  return value.trim() || unavailable
}
