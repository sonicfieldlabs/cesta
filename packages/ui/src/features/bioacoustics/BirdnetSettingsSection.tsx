import { blockedConnection } from '../../connectionPolicy.js'
import { Bird, CheckCircle2, Download, FolderInput, Trash2, XCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Locale } from '@cesta/domain'
import { formatBytes } from '../../utils.js'
import {
  loadBirdnetConfig,
  saveBirdnetConfig,
  type BirdnetConfig,
  type BirdnetSourceMode,
} from './birdnetConfig.js'
import {
  birdnetAnalysisAvailable,
  BIRDNET_MANIFEST,
  BIRDNET_TOTAL_BYTES,
} from './birdnetManifest.js'
import {
  downloadBirdnetModel,
  getBirdnetInstallStatus,
  importBirdnetFromFiles,
  removeBirdnetModel,
  type BirdnetDownloadProgress,
  type BirdnetInstallStatus,
} from './birdnetStorage.js'
import { translate } from '@cesta/i18n'

export interface BirdnetSettingsSectionProps {
  locale: Locale
}

export function BirdnetSettingsSection({ locale }: BirdnetSettingsSectionProps) {
  const [config, setConfig] = useState<BirdnetConfig>(loadBirdnetConfig)
  const [status, setStatus] = useState<BirdnetInstallStatus | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [progress, setProgress] = useState<BirdnetDownloadProgress | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let active = true
    void getBirdnetInstallStatus()
      .then((next) => {
        if (active) setStatus(next)
      })
      .catch(() => undefined)
    return () => {
      active = false
      abortRef.current?.abort()
    }
  }, [])

  function updateConfig(patch: Partial<BirdnetConfig>) {
    setConfig((current) => {
      const next = { ...current, ...patch }
      saveBirdnetConfig(next)
      return next
    })
  }

  async function startDownload() {
    if (config.sourceMode === 'custom_url') {
      const blocked = blockedConnection(config.customMirrorUrl, locale)
      if (blocked) {
        setError(blocked)
        return
      }
    }
    setDownloading(true)
    setError('')
    setNotice('')
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const nextStatus = await downloadBirdnetModel(config, setProgress, {
        signal: controller.signal,
      })
      setStatus(nextStatus)
      setNotice(translate(locale, 'birdnet24InstalledAndSha'))
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') {
        setNotice(translate(locale, 'downloadCanceled'))
      } else {
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    } finally {
      abortRef.current = null
      setDownloading(false)
      setProgress(null)
    }
  }

  async function handleLocalFolder(files: FileList | null) {
    if (!files || files.length === 0) return
    setDownloading(true)
    setError('')
    setNotice('')
    try {
      const nextStatus = await importBirdnetFromFiles(files, setProgress)
      setStatus(nextStatus)
      setNotice(translate(locale, 'birdnet24ImportedFromLocal'))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setDownloading(false)
      setProgress(null)
    }
  }

  async function removeModel() {
    setError('')
    setNotice('')
    await removeBirdnetModel()
    setStatus(await getBirdnetInstallStatus())
    setNotice(translate(locale, 'localBirdnet24CacheRemoved'))
  }

  return (
    <section aria-labelledby="settings-birdnet-heading" className="birdnet-settings">
      <header className="section-heading">
        <div>
          <h2 id="settings-birdnet-heading">{translate(locale, 'birdnet24ModelWeights')}</h2>
          <span>{translate(locale, 'downloadsAndVerifiesSha256The')}</span>
        </div>
      </header>

      <div className="settings-list">
        <article>
          <Bird aria-hidden="true" />
          <div>
            <h2>
              {BIRDNET_MANIFEST.model} v{BIRDNET_MANIFEST.modelVersion}
            </h2>
            <p>
              {translate(locale, 'pinnedCommitSliceFormatBytesLicenseLicense', {
                slice: BIRDNET_MANIFEST.commit.slice(0, 8),
                formatBytes: formatBytes(BIRDNET_TOTAL_BYTES, locale),
                license: BIRDNET_MANIFEST.license,
              })}
            </p>
          </div>
          <span className="birdnet-status-pill" data-installed={Boolean(status?.installed)}>
            {status?.installed ? (
              <>
                <CheckCircle2 aria-hidden="true" size={14} /> {translate(locale, 'installed')}
              </>
            ) : (
              translate(locale, 'notInstalled')
            )}
          </span>
        </article>
      </div>

      <div className="birdnet-settings__controls">
        <label className="field">
          <span>{translate(locale, 'modelSource')}</span>
          <select
            value={config.sourceMode}
            onChange={(event) =>
              updateConfig({ sourceMode: event.target.value as BirdnetSourceMode })
            }
          >
            <option value="official">
              {translate(locale, 'officialPinnedBirdnetTeamRealTime', {
                slice: BIRDNET_MANIFEST.commit.slice(0, 8),
              })}
            </option>
            <option value="custom_url">{translate(locale, 'customMirrorUrl')}</option>
            <option value="local_folder">{translate(locale, 'localFolderOffline')}</option>
          </select>
        </label>

        {config.sourceMode === 'custom_url' && (
          <label className="field">
            <span>{translate(locale, 'customMirrorBaseUrl')}</span>
            <input
              type="url"
              value={config.customMirrorUrl}
              placeholder="https://mirror.example.org/birdnet/2.4"
              onChange={(event) => updateConfig({ customMirrorUrl: event.target.value })}
            />
          </label>
        )}

        {birdnetAnalysisAvailable() && (
          <>
            <label className="field">
              <span>{translate(locale, 'minimumConfidence')}</span>
              <select
                value={String(config.minConfidence)}
                onChange={(event) => updateConfig({ minConfidence: Number(event.target.value) })}
              >
                <option value="0.25">{translate(locale, 'low25')}</option>
                <option value="0.5">{translate(locale, 'medium50')}</option>
                <option value="0.75">{translate(locale, 'high75')}</option>
              </select>
            </label>

            <label className="rights-toggle">
              <input
                type="checkbox"
                checked={config.useGeoFilter}
                onChange={(event) => updateConfig({ useGeoFilter: event.target.checked })}
              />
              <span>{translate(locale, 'applyGeographicAndSeasonalSpeciesFilter')}</span>
            </label>
          </>
        )}
      </div>

      <div className="birdnet-settings__actions">
        {config.sourceMode === 'local_folder' ? (
          <>
            <input
              ref={folderInputRef}
              className="sr-only"
              type="file"
              multiple
              // @ts-expect-error webkitdirectory is supported in Chromium/WebKit/Tauri
              webkitdirectory=""
              onChange={(event) => {
                void handleLocalFolder(event.target.files)
                event.target.value = ''
              }}
            />
            <button
              type="button"
              className="button button--primary"
              disabled={downloading}
              onClick={() => folderInputRef.current?.click()}
            >
              <FolderInput aria-hidden="true" />
              {translate(locale, 'importBirdnet24FolderAnd')}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="button button--primary"
            disabled={downloading || status?.installed}
            onClick={() => void startDownload()}
          >
            <Download aria-hidden="true" />
            {downloading
              ? translate(locale, 'downloadingAndVerifying')
              : translate(locale, 'downloadBirdnet2458Mb')}
          </button>
        )}

        {downloading && (
          <button
            type="button"
            className="button button--quiet"
            onClick={() => abortRef.current?.abort()}
          >
            <XCircle aria-hidden="true" /> {translate(locale, 'cancel')}
          </button>
        )}

        {status && status.cachedFiles > 0 && !downloading && (
          <button type="button" className="button button--quiet" onClick={() => void removeModel()}>
            <Trash2 aria-hidden="true" /> {translate(locale, 'removeLocalCache')}
          </button>
        )}
      </div>

      {progress && (
        <div className="birdnet-progress" role="status">
          <div className="birdnet-progress__bar">
            <span style={{ width: `${progress.percent}%` }} />
          </div>
          <small>
            {progress.file} · {progress.completedFiles}/{progress.totalFiles} ({progress.percent}%)
          </small>
        </div>
      )}

      {notice && (
        <p className="birdnet-notice" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
