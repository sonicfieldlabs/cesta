import { readBrowserStorageReport, requestPersistentStorage } from '@cesta/client'
import { otherLocale, translate } from '@cesta/i18n'
import { downloadBytes } from '../cestaAppHelpers.js'
import { LOCAL_ATTRIBUTION_KEY } from '../features/attribution/store.js'
import type { ArchiveCore } from './useArchiveCore.js'
import type { LocalArchivePersistence } from './useLocalArchivePersistence.js'

/** Attribution, interface language and browser storage actions used by Settings and the profile. */
export function useSettingsActions(context: ArchiveCore & LocalArchivePersistence) {
  const {
    repository,
    localStateRepository,
    localContributor,
    setLocalContributor,
    locale,
    setLocale,
    setBrowserStorageReport,
    identityStorage,
    notify,
    reportError,
    stageLocalArchive,
  } = context
  async function requestBrowserPersistence(): Promise<boolean | null> {
    const granted = await requestPersistentStorage({ fresh: true })
    setBrowserStorageReport(await readBrowserStorageReport())
    return granted
  }

  function downloadQuarantinedRecords() {
    downloadBytes(
      new TextEncoder().encode(JSON.stringify(repository.quarantined ?? [], null, 2)),
      'cesta-set-aside-records.json',
      'application/json',
    )
  }

  function saveAttribution(displayName: string): void {
    const next = { ...localContributor, displayName, locale, updatedAt: new Date().toISOString() }
    if (!localStateRepository && identityStorage)
      identityStorage.setItem(LOCAL_ATTRIBUTION_KEY, JSON.stringify(next))
    setLocalContributor(next)
    stageLocalArchive({ attribution: next })
    notify(translate(locale, 'attributionSaved'))
  }

  function toggleLocale() {
    const nextLocale = otherLocale(locale)
    const next = { ...localContributor, locale: nextLocale }
    try {
      if (!localStateRepository && identityStorage)
        identityStorage.setItem(LOCAL_ATTRIBUTION_KEY, JSON.stringify(next))
      setLocalContributor(next)
      setLocale(nextLocale)
      stageLocalArchive({ attribution: next })
    } catch (caught) {
      reportError(caught)
    }
  }
  return {
    requestBrowserPersistence,
    downloadQuarantinedRecords,
    saveAttribution,
    toggleLocale,
  }
}

export type SettingsActions = ReturnType<typeof useSettingsActions>
