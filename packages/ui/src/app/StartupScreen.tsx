import { translate } from '@cesta/i18n'
import { RecordRecovery } from '../features/workstation/RecordRecovery.js'
import type { ArchiveController } from './useArchiveController.js'

/** Shown until the archive is open: loading, choosing a Library, or a failed start. */
export function StartupScreen({ archive }: { archive: ArchiveController }) {
  const {
    localLibrary,
    locale,
    loading,
    setLoading,
    needsLibrary,
    openingLibrary,
    setOpeningLibrary,
    setLoadAttempt,
    startupError,
    setStartupError,
    workstationState,
    refreshAfterLibraryChange,
  } = archive
  if (loading) {
    return (
      <div className="loading-screen">
        <span className="wordmark">Cesta</span>
        <p>{translate(locale, 'openingTheArchive')}</p>
      </div>
    )
  }

  if (needsLibrary && localLibrary) {
    return (
      <div className="loading-screen startup-error">
        <span className="wordmark">Cesta</span>
        <h1>{translate(locale, 'chooseALocalLibrary')}</h1>
        <p>{translate(locale, 'chooseOrCreateAFolderTo')}</p>
        {startupError && <p role="alert">{startupError}</p>}
        <button
          className="button button--primary"
          type="button"
          disabled={openingLibrary}
          onClick={() => {
            setOpeningLibrary(true)
            void localLibrary
              .chooseLibraryFolder()
              .then(async (status) => {
                if (status) await refreshAfterLibraryChange()
              })
              .catch((caught: unknown) =>
                setStartupError(caught instanceof Error ? caught.message : String(caught)),
              )
              .finally(() => setOpeningLibrary(false))
          }}
        >
          {openingLibrary ? translate(locale, 'opening') : translate(locale, 'chooseLibrary')}
        </button>
      </div>
    )
  }

  if (!workstationState) {
    return (
      <div className="loading-screen startup-error">
        <span className="wordmark">Cesta</span>
        <h1>{translate(locale, 'archiveUnavailable')}</h1>
        <p role="alert">{startupError}</p>
        {archive.localStateRepository && (
          <RecordRecovery
            repository={archive.repository}
            state={archive.localStateRepository}
            locale={locale}
          />
        )}
        <button
          className="button button--primary"
          type="button"
          onClick={() => {
            setLoading(true)
            setStartupError('')
            setLoadAttempt((attempt) => attempt + 1)
          }}
        >
          {translate(locale, 'retry')}
        </button>
      </div>
    )
  }
  return null
}
