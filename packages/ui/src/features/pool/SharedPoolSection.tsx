import { blockedConnection } from '../../connectionPolicy.js'
import {
  Check,
  Copy,
  KeyRound,
  Link2,
  LogOut,
  QrCode,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Wifi,
} from 'lucide-react'
import { useMemo, useState, useEffect, useRef } from 'react'
import {
  encodeWorkshopJoinUri,
  HttpPoolSyncTransport,
  parseWorkshopJoinUri,
  poolPayloadFor,
  PoolRequestError,
  resolvePoolConflict,
  syncItemsWithPool,
  type PoolConflict,
  type PoolConnectionConfig,
  type PoolField,
  type PoolJoinResult,
  type PoolSyncContext,
  type PoolSyncSummary,
  type PoolSyncTransport,
  type WorkshopCodeResult,
} from '@cesta/client'
import { transferSummary, updateItem, isPubliclyEligible } from '@cesta/domain'
import type { Item, Locale, Project, StableId } from '@cesta/domain'
import { getLocalizedText, translate, type MessageKey } from '@cesta/i18n'
import {
  isPoolSessionExpired,
  forgetPoolDevice,
  loadOrCreateDeviceKey,
  loadPoolConnection,
  loadPoolLedger,
  savePoolConnection,
  savePoolLedger,
  savePoolReceipt,
} from './poolStore.js'
import { encodeQrMatrix, renderQrSvgPath } from './qrSvg.js'

export interface SharedPoolSectionProps {
  locale: Locale
  items?: readonly Item[]
  /** Local Projects; the connection maps one of them to the pool Project. */
  projects?: readonly Pick<Project, 'id' | 'title'>[]
  defaultDisplayName?: string
  transport?: PoolSyncTransport
  /** Who owns Items pulled from the pool, locally. Without it, sync is unavailable. */
  libraryKey?: string
  syncContext?: Omit<PoolSyncContext, 'localProjectId'>
  /** Persist a local Item: create it when `expectedRevision` is null. */
  onSaveLocalItem?: (item: Item, expectedRevision: number | null) => Promise<Item>
  now?: () => Date
}

const COORDINATOR_ROLES = new Set(['administrator', 'coordinator'])

const FIELD_LABELS: Record<PoolField, MessageKey> = {
  title: 'title',
  summary: 'poolFieldSummary',
  visibility: 'visibility',
  language: 'language',
  tags: 'tags',
  rights: 'rights',
  locations: 'poolFieldLocations',
}

function fill(template: string, values: Record<string, number | string>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) =>
    key in values ? String(values[key]) : match,
  )
}

function errorText(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message : fallback
}

export function SharedPoolSection({
  locale,
  items = [],
  projects = [],
  defaultDisplayName = '',
  transport,
  syncContext,
  onSaveLocalItem,
  libraryKey,
  now = () => new Date(),
}: SharedPoolSectionProps) {
  const t = (key: MessageKey) => translate(locale, key)
  const activeTransport = useMemo(() => transport ?? new HttpPoolSyncTransport(), [transport])
  const syncController = useRef<AbortController | null>(null)
  const [storageWarning, setStorageWarning] = useState(false)
  useEffect(
    () => () => {
      syncController.current?.abort()
      activeTransport.cancelPending?.()
    },
    [activeTransport],
  )
  const initialInvite = useMemo(
    () => (typeof window !== 'undefined' ? parseWorkshopJoinUri(window.location.href) : null),
    [],
  )
  useEffect(() => {
    if (!initialInvite || typeof window === 'undefined') return
    try {
      const cleaned = new URL(window.location.href)
      if (!cleaned.searchParams.has('cestaCode') && !cleaned.searchParams.has('cestaPool')) return
      cleaned.searchParams.delete('cestaCode')
      cleaned.searchParams.delete('cestaPool')
      window.history.replaceState(null, '', cleaned.pathname + cleaned.search + cleaned.hash)
    } catch {
      // ignore non-standard location environments
    }
  }, [initialInvite])

  const [connection, setConnection] = useState<PoolConnectionConfig | null>(() =>
    loadPoolConnection(now(), libraryKey),
  )
  const [serverUrl, setServerUrl] = useState(
    () => initialInvite?.serverUrl ?? connection?.serverUrl ?? 'https://cesta.local',
  )
  const [joinCode, setJoinCode] = useState(() => initialInvite?.code ?? '')
  const [displayName, setDisplayName] = useState(
    () => connection?.displayName ?? defaultDisplayName,
  )
  const [mode, setMode] = useState<'code' | 'invitation'>('code')
  const [invitationToken, setInvitationToken] = useState('')
  const [busy, setBusy] = useState<
    'health' | 'join' | 'renew' | 'sync' | 'code' | 'disconnect' | 'resolve' | null
  >(null)
  const [statusMessage, setStatusMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [lastSummary, setLastSummary] = useState<PoolSyncSummary | null>(null)
  const [conflicts, setConflicts] = useState<PoolConflict[]>([])
  const [workshopCode, setWorkshopCode] = useState<WorkshopCodeResult | null>(null)
  const [workshopJoinUrl, setWorkshopJoinUrl] = useState('')
  const [copiedLink, setCopiedLink] = useState(false)
  const [ledgerVersion, setLedgerVersion] = useState(0)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [openPreviewIds, setOpenPreviewIds] = useState<ReadonlySet<StableId>>(() => new Set())

  const signedIn = Boolean(connection?.sessionToken)
  const sessionExpired = Boolean(connection && !connection.sessionToken)
  const isCoordinator = Boolean(connection && COORDINATOR_ROLES.has(connection.role))
  const localProjectId: StableId | undefined = projects.find(
    (p) => p.id === connection?.localProjectId,
  )?.id
  const mappedItems = useMemo(
    () => items.filter((item) => item.projectId === localProjectId),
    [items, localProjectId],
  )
  const ledgerForConnection = useMemo(
    () => (connection ? loadPoolLedger(connection) : {}),
    // ledgerVersion intentionally triggers reload after local ledger mutations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [connection, ledgerVersion],
  )
  const eligible = useMemo(
    () => mappedItems.filter((item) => item.visibility !== 'private'),
    [mappedItems],
  )
  const syncAvailable = Boolean(syncContext && onSaveLocalItem && localProjectId)

  const qrSvg = useMemo(() => {
    if (!workshopJoinUrl) return null
    try {
      return renderQrSvgPath(encodeQrMatrix(workshopJoinUrl), 4)
    } catch {
      return null
    }
  }, [workshopJoinUrl])

  function persist(next: PoolConnectionConfig | null) {
    if (!savePoolConnection(next, libraryKey)) setStorageWarning(true)
    setConnection(next)
  }

  function expireSession() {
    if (!connection) return
    persist({ ...connection, sessionToken: '' })
    setWorkshopCode(null)
    setWorkshopJoinUrl('')
    setErrorMessage(t('poolSessionExpired'))
  }

  function handleRequestError(caught: unknown, fallback: string) {
    if (caught instanceof PoolRequestError && caught.code === 'wrong_destination') {
      setErrorMessage(t('poolWrongEndpoint'))
      return
    }
    if (caught instanceof PoolRequestError && caught.status === 0) {
      setErrorMessage(
        t(
          caught.code === 'timeout'
            ? 'poolTimedOut'
            : caught.code === 'cancelled'
              ? 'poolCancelled'
              : 'poolUnavailable',
        ),
      )
      return
    }
    if (caught instanceof PoolRequestError && caught.status === 401 && connection) {
      expireSession()
      return
    }
    setErrorMessage(errorText(caught, fallback))
  }

  async function testConnection() {
    if (blockedConnection(serverUrl, locale)) return
    setBusy('health')
    setErrorMessage('')
    setStatusMessage('')
    try {
      const result = await activeTransport.checkHealth(serverUrl)
      if (result.ok) {
        setStatusMessage(
          translate(locale, 'localPoolServerReachableNumber', {
            number: result.service ?? 'cesta-api',
          }),
        )
      } else {
        setErrorMessage(result.error ?? translate(locale, 'couldNotReachThePoolServer'))
      }
    } finally {
      setBusy(null)
    }
  }

  function connectionFrom(joined: PoolJoinResult): PoolConnectionConfig {
    const sameParticipant =
      connection?.serverUrl === joined.serverUrl &&
      connection.projectId === joined.projectId &&
      !!joined.userId &&
      connection.userId === joined.userId &&
      !!localProjectId
    return {
      id: `pool-${now().getTime()}`,
      label: joined.serverUrl,
      ...(libraryKey ? { libraryKey } : {}),
      serverUrl: joined.serverUrl,
      projectId: joined.projectId,
      sessionToken: joined.sessionToken,
      displayName: joined.displayName,
      role: joined.role,
      connectedAt: now().toISOString(),
      expiresAt: joined.expiresAt,
      ...(joined.userId ? { userId: joined.userId } : {}),
      ...(sameParticipant && localProjectId
        ? { localProjectId }
        : projects.length === 1
          ? { localProjectId: projects[0]!.id }
          : {}),
      ...(sameParticipant && connection?.shareExactLocations ? { shareExactLocations: true } : {}),
      ...(sameParticipant && connection?.lastSyncedAt
        ? { lastSyncedAt: connection.lastSyncedAt }
        : {}),
      ...(joined.renewable ? { renewable: true } : {}),
    }
  }

  async function handleJoin(event: React.FormEvent) {
    event.preventDefault()
    if (blockedConnection(serverUrl, locale)) return
    setBusy('join')
    setErrorMessage('')
    setStatusMessage('')
    try {
      const deviceKey = loadOrCreateDeviceKey(libraryKey, serverUrl)
      if (!deviceKey) setStorageWarning(true)
      const joined =
        mode === 'code'
          ? await activeTransport.joinWithCode({
              serverUrl,
              joinCode,
              displayName,
              locale,
              ...(deviceKey ? { deviceKey } : {}),
            })
          : await activeTransport.signInWithInvitation({
              serverUrl,
              token: invitationToken,
              displayName,
              locale,
              ...(deviceKey ? { deviceKey } : {}),
            })
      setConflicts([])
      setLastSummary(null)
      persist(connectionFrom(joined))
      setJoinCode('')
      setInvitationToken('')
      setStatusMessage(
        joined.rejoined
          ? t('poolRejoined')
          : translate(locale, 'connectedToSharedPoolAsDisplayName', {
              displayName: joined.displayName,
              role: joined.role,
            }),
      )
    } catch (caught) {
      handleRequestError(caught, translate(locale, 'unableToJoinTheSharedPool'))
    } finally {
      setBusy(null)
    }
  }

  async function handleSyncNow() {
    if (!connection || !syncContext || !onSaveLocalItem || !localProjectId) return
    if (isPoolSessionExpired(connection, now())) {
      expireSession()
      return
    }
    setBusy('sync')
    setErrorMessage('')
    setStatusMessage('')
    try {
      const controller = new AbortController()
      syncController.current = controller
      const summary = await syncItemsWithPool({
        signal: controller.signal,
        onReceipt: (id, entry) => {
          if (!savePoolReceipt(connection, id, entry)) throw new Error(t('poolStorageUnavailable'))
        },
        transport: activeTransport,
        config: connection,
        localItems: items,
        ledger: loadPoolLedger(connection),
        context: { ...syncContext, localProjectId },
        saveLocalItem: onSaveLocalItem,
        now,
      })
      if (!savePoolLedger(connection, summary.ledger)) throw new Error(t('poolStorageUnavailable'))
      setLedgerVersion((v) => v + 1)
      persist({ ...connection, localProjectId, lastSyncedAt: summary.syncedAt })
      setLastSummary(summary)
      setConflicts(summary.conflicts)
      if (summary.errors.length > 0) setErrorMessage(summary.errors[0]!)
      setStatusMessage(
        [
          fill(t('poolSyncComplete'), {
            pushed: summary.pushed,
            pulled: summary.pulled,
            unchanged: summary.unchanged,
            keptLocal: summary.keptLocal,
            skippedPrivate: summary.skippedPrivate,
          }),
          summary.missingInPool + summary.removedLocally > 0
            ? fill(t('poolSyncRemoved'), {
                missingInPool: summary.missingInPool,
                removedLocally: summary.removedLocally,
              })
            : '',
        ]
          .filter(Boolean)
          .join(' '),
      )
    } catch (caught) {
      handleRequestError(caught, translate(locale, 'poolSynchronizationFailed'))
    } finally {
      setBusy(null)
    }
  }

  async function handleResolve(conflict: PoolConflict, choice: 'local' | 'pool') {
    if (!connection || !syncContext || !onSaveLocalItem || !localProjectId) return
    const local = items.find((item) => item.id === conflict.itemId)
    setBusy('resolve')
    setErrorMessage('')
    try {
      if (local) {
        const ledger = loadPoolLedger(connection)
        const resolved = resolvePoolConflict({
          conflict,
          local,
          entry: ledger[conflict.itemId],
          choice,
          context: { ...syncContext, localProjectId },
          config: connection,
          now: now(),
        })
        if (resolved.item) await onSaveLocalItem(resolved.item, local.revision)
        if (!savePoolLedger(connection, { ...ledger, [conflict.itemId]: resolved.entry }))
          throw new Error(t('poolStorageUnavailable'))
        setLedgerVersion((v) => v + 1)
      }
      setConflicts((current) => current.filter((entry) => entry.itemId !== conflict.itemId))
    } catch (caught) {
      setErrorMessage(errorText(caught, 'Could not resolve the conflict.'))
    } finally {
      setBusy(null)
    }
  }

  async function handleGenerateWorkshopCode() {
    if (!connection || !isCoordinator) return
    setBusy('code')
    setErrorMessage('')
    try {
      const created = await activeTransport.createWorkshopCode({
        serverUrl: connection.serverUrl,
        sessionToken: connection.sessionToken,
        projectId: connection.projectId,
        expiresInHours: 8,
        maxUses: 40,
      })
      setWorkshopCode(created)
      // The join link points at the app address the pool host configured, never at this
      // window's origin (a desktop app or a coordinator's localhost is not reachable by phones).
      const info = await activeTransport.getPoolInfo(connection.serverUrl).catch(() => null)
      setWorkshopJoinUrl(
        info?.appOrigin
          ? encodeWorkshopJoinUri({
              appOrigin: info.appOrigin,
              serverUrl: connection.serverUrl,
              code: created.code,
            })
          : '',
      )
    } catch (caught) {
      handleRequestError(caught, translate(locale, 'onlyCoordinatorsCanIssueWorkshopJoin'))
    } finally {
      setBusy(null)
    }
  }

  async function handleRevokeWorkshopCode() {
    if (!connection || !workshopCode) return
    setBusy('code')
    try {
      await activeTransport.revokeWorkshopCode({
        serverUrl: connection.serverUrl,
        sessionToken: connection.sessionToken,
        projectId: connection.projectId,
        code: workshopCode.code,
      })
      setWorkshopCode(null)
      setWorkshopJoinUrl('')
      setStatusMessage(translate(locale, 'workshopJoinCodeRevoked'))
    } catch (caught) {
      handleRequestError(caught, 'Could not revoke the workshop code.')
    } finally {
      setBusy(null)
    }
  }

  async function handleRenew() {
    if (!connection || !activeTransport.renewSession) return
    const deviceKey = loadOrCreateDeviceKey(libraryKey, connection.serverUrl)
    if (!deviceKey) {
      setStorageWarning(true)
      return
    }
    setBusy('renew')
    setErrorMessage('')
    setStatusMessage('')
    try {
      const renewed = await activeTransport.renewSession({
        serverUrl: connection.serverUrl,
        projectId: connection.projectId,
        deviceKey,
      })
      setConflicts([])
      setLastSummary(null)
      if (
        renewed.projectId !== connection.projectId ||
        (connection.userId && connection.userId !== renewed.userId)
      )
        throw new Error(t('poolRenewRefused'))
      persist(connectionFrom(renewed))
      setStatusMessage(t('poolRenewed'))
    } catch (caught) {
      if (caught instanceof PoolRequestError && caught.status === 401) {
        // The key lapsed, was revoked, or the membership ended: only an invitation helps now.
        persist({ ...connection, renewable: false })
        setErrorMessage(t('poolRenewRefused'))
      } else {
        handleRequestError(caught, t('poolRenewFailed'))
      }
    } finally {
      setBusy(null)
    }
  }

  const flagged = items.filter(
    (item) =>
      transferSummary(item) !== item.summary ||
      (item.visibility !== 'private' &&
        item.listeningRecords.some((r) => r.visibility === 'private') &&
        item.provenance['/visibility']?.source === 'inherited') ||
      (item.status === 'published' && !isPubliclyEligible(item)),
  )
  async function repair(item: Item) {
    if (!syncContext || !onSaveLocalItem || !window.confirm(t('privacyRepair'))) return
    setBusy('resolve')
    try {
      const next = updateItem(
        item,
        {
          ...(item.listeningRecords.some((record) => record.body.trim() === item.summary.trim()) &&
          !transferSummary(item)
            ? { summary: '' }
            : {}),
          visibility: 'private',
          rights: { ...item.rights, publicationAllowed: false },
        },
        item.revision,
        now(),
        syncContext.actorId,
      )
      if (next.status === 'published') {
        next.status = 'draft'
        delete next.publishedAt
      }
      await onSaveLocalItem(next, item.revision)
    } catch (error) {
      setErrorMessage(errorText(error, t('privacyRepair')))
    } finally {
      setBusy(null)
    }
  }
  async function withdraw(id: StableId) {
    if (!connection || !activeTransport.withdrawItem || !window.confirm(t('poolWithdrawHint')))
      return
    setBusy('sync')
    setErrorMessage('')
    try {
      const knownRevision = ledgerForConnection[id]?.remoteRevision
      let receipt: { revision: number; withdrawnAt: string } | undefined
      if (knownRevision !== undefined) {
        try {
          receipt = await activeTransport.withdrawItem(connection, id, knownRevision)
        } catch (caught) {
          if (!(caught instanceof PoolRequestError && caught.status === 409)) throw caught
        }
      }
      if (!receipt) {
        const remote = (await activeTransport.listRemoteItems(connection)).find(
          (r) => r.id === id && r.projectId === connection.projectId,
        )
        if (!remote) throw new Error(t('poolSynchronizationFailed'))
        receipt = await activeTransport.withdrawItem(connection, id, remote.revision)
      }
      setLedgerVersion((v) => v + 1)
      setStatusMessage(
        translate(locale, 'poolReceipt', {
          id,
          revision: receipt.revision,
          time: receipt.withdrawnAt,
        }),
      )
      setConflicts((current) => current.filter((entry) => entry.itemId !== id))
    } catch (error) {
      handleRequestError(error, t('poolSynchronizationFailed'))
    } finally {
      setBusy(null)
    }
  }

  function clearIdentity() {
    setWorkshopCode(null)
    setWorkshopJoinUrl('')
    setLastSummary(null)
    setConflicts([])
    setInvitationToken('')
    setJoinCode('')
    setDisplayName('')
    setServerUrl('https://cesta.local')
    setErrorMessage('')
  }
  function forget() {
    if (!window.confirm(t('poolForgetDetails'))) return
    clearIdentity()
    setConnection(null)
    const removed = forgetPoolDevice(libraryKey)
    setStorageWarning(!removed)
    setStatusMessage(removed ? t('poolForgot') : '')
  }

  async function handleDisconnect() {
    if (!connection) return
    setBusy('disconnect')
    let confirmed = false
    try {
      if (connection.sessionToken) {
        await activeTransport.disconnect(
          connection,
          loadOrCreateDeviceKey(libraryKey, connection.serverUrl),
        )
        confirmed = true
      }
    } catch {
      confirmed = false
    } finally {
      persist(null)
      clearIdentity()
      setStatusMessage(
        confirmed ? t('disconnectedYourLibraryRemainsIntactIn') : t('poolLocalDisconnect'),
      )
      setBusy(null)
    }
  }

  async function copyJoinLink() {
    if (!workshopJoinUrl) return
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(workshopJoinUrl)
      }
      setCopiedLink(true)
      window.setTimeout(() => setCopiedLink(false), 2000)
    } catch {
      // Ignore clipboard restrictions.
    }
  }

  function updateConnection(changes: Partial<PoolConnectionConfig>) {
    if (!connection) return
    if (changes.localProjectId && changes.localProjectId !== localProjectId) {
      setLastSummary(null)
      setConflicts([])
      const changed = { ...connection, ...changes, shareExactLocations: false }
      delete changed.lastSyncedAt
      persist(changed)
    } else persist({ ...connection, ...changes })
  }

  const joinForm = (
    <form className="pool-join-form" onSubmit={handleJoin}>
      {sessionExpired && (
        <p className="pool-note" role="status">
          {t('poolSessionExpired')}
        </p>
      )}
      {sessionExpired && connection?.renewable && activeTransport.renewSession && (
        <div className="pool-actions" role="group">
          <button
            className="button button--primary"
            type="button"
            disabled={busy !== null}
            onClick={() => void handleRenew()}
          >
            <KeyRound aria-hidden="true" />
            {busy === 'renew' ? t('poolSigningIn') : t('poolRenewSession')}
          </button>
          <span className="pool-note">{t('poolRenewNote')}</span>
        </div>
      )}
      <p className="pool-note">
        <ShieldCheck aria-hidden="true" />
        {translate(locale, 'zeroCloudVendorLockInFor')}
      </p>

      <div className="pool-actions" role="group">
        <button
          className={`button ${mode === 'code' ? 'button--primary' : 'button--quiet'}`}
          type="button"
          aria-pressed={mode === 'code'}
          onClick={() => setMode('code')}
        >
          <Link2 aria-hidden="true" />
          {t('poolJoinWithCode')}
        </button>
        <button
          className={`button ${mode === 'invitation' ? 'button--primary' : 'button--quiet'}`}
          type="button"
          aria-pressed={mode === 'invitation'}
          onClick={() => setMode('invitation')}
        >
          <KeyRound aria-hidden="true" />
          {t('poolSignInCoordinator')}
        </button>
      </div>
      {mode === 'invitation' && <p className="pool-note">{t('poolCoordinatorNote')}</p>}

      <div className="pool-field-grid">
        <label className="pool-field">
          <span>{translate(locale, 'poolServerUrl')}</span>
          <input
            type="url"
            value={serverUrl}
            onChange={(event) => setServerUrl(event.target.value)}
            placeholder="https://cesta.local:8443"
            required
          />
        </label>
        {mode === 'code' ? (
          <label className="pool-field">
            <span>{translate(locale, 'workshopJoinCode')}</span>
            <input
              type="text"
              value={joinCode}
              onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
              placeholder="CESTA-7K4M9P"
              required
            />
          </label>
        ) : (
          <label className="pool-field">
            <span>{t('poolInvitationToken')}</span>
            <input
              type="password"
              autoComplete="off"
              value={invitationToken}
              onChange={(event) => setInvitationToken(event.target.value)}
              required
            />
          </label>
        )}
        <label className="pool-field">
          <span>{translate(locale, 'yourDisplayName')}</span>
          <input
            type="text"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            placeholder={translate(locale, 'eGAlexM')}
            required
          />
        </label>
      </div>

      <div className="pool-actions">
        <button
          className="button button--quiet"
          type="button"
          disabled={!serverUrl.trim() || busy !== null}
          onClick={() => void testConnection()}
        >
          <Server aria-hidden="true" />
          {busy === 'health' ? translate(locale, 'testing') : translate(locale, 'testConnection')}
        </button>
        <button
          className="button button--primary"
          type="submit"
          disabled={
            !serverUrl.trim() ||
            !(mode === 'code' ? joinCode.trim() : invitationToken.trim()) ||
            !displayName.trim() ||
            busy !== null
          }
        >
          {mode === 'code' ? <Link2 aria-hidden="true" /> : <KeyRound aria-hidden="true" />}
          {mode === 'code'
            ? busy === 'join'
              ? translate(locale, 'joining')
              : sessionExpired
                ? t('poolJoinAgain')
                : translate(locale, 'joinSharedPool')
            : busy === 'join'
              ? t('poolSigningIn')
              : t('poolSignIn')}
        </button>
        {sessionExpired && (
          <button
            className="button button--quiet"
            type="button"
            disabled={busy !== null}
            onClick={() => void handleDisconnect()}
          >
            <LogOut aria-hidden="true" />
            {translate(locale, 'disconnectAndStayLocal')}
          </button>
        )}
      </div>
    </form>
  )

  return (
    <section
      className="settings-section pool-section"
      aria-labelledby="settings-shared-pool-heading"
    >
      <header className="section-heading">
        <div>
          <h2 id="settings-shared-pool-heading">
            {translate(locale, 'sharedPoolLocalNetworkSelfHosted')}
          </h2>
          <span>{translate(locale, 'localFirstByDefaultWithZero')}</span>
        </div>
        <span className={`pool-status-pill ${signedIn ? 'is-connected' : ''}`}>
          <Wifi aria-hidden="true" />
          {signedIn
            ? translate(locale, 'poolConnected')
            : translate(locale, 'localOnlyOfflineDefault')}
        </span>
      </header>

      <p className="archive-warning">{t('poolPrivacyWarning')}</p>
      {flagged.length > 0 && onSaveLocalItem && syncContext && (
        <details>
          <summary>
            {t('privacyReview')} · {flagged.length}
          </summary>
          {flagged.map((item) => (
            <button
              className="button button--quiet"
              type="button"
              key={item.id}
              disabled={!!busy}
              onClick={() => void repair(item)}
            >
              {t('private')} · {item.id}
            </button>
          ))}
        </details>
      )}
      <div className="pool-card">
        {!connection || !signedIn ? (
          joinForm
        ) : (
          <div className="pool-connected">
            <dl className="pool-facts">
              <div>
                <dt>{translate(locale, 'server')}</dt>
                <dd>{connection.serverUrl}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'participant')}</dt>
                <dd>
                  {connection.displayName} ({connection.role})
                </dd>
              </div>
              <div>
                <dt>{translate(locale, 'lastSynced')}</dt>
                <dd>
                  {connection.lastSyncedAt
                    ? connection.lastSyncedAt.replace('T', ' ').slice(0, 19)
                    : translate(locale, 'never')}
                </dd>
              </div>
            </dl>

            <div className="pool-field-grid">
              {projects.length > 0 && (
                <label className="pool-field">
                  <span>{t('poolLocalProject')}</span>
                  <select
                    disabled={busy !== null}
                    value={localProjectId ?? ''}
                    onChange={(event) =>
                      updateConnection({ localProjectId: event.target.value as StableId })
                    }
                  >
                    <option disabled value="">
                      {t('poolChooseProject')}
                    </option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {getLocalizedText(project.title, locale)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="pool-field pool-field--check">
                <input
                  type="checkbox"
                  disabled={!localProjectId || !connection.userId || busy !== null}
                  checked={connection.shareExactLocations === true}
                  onChange={(event) =>
                    updateConnection({ shareExactLocations: event.target.checked })
                  }
                />
                <span>{t('poolShareExact')}</span>
              </label>
              <p className="pool-note">{t('poolShareExactHint')}</p>
              {localProjectId && (
                <details onToggle={(event) => setPreviewOpen(event.currentTarget.open)}>
                  <summary>
                    {translate(locale, 'poolPreview', {
                      count: eligible.length,
                      project: projects.find((candidate) => candidate.id === localProjectId)
                        ? getLocalizedText(
                            projects.find((candidate) => candidate.id === localProjectId)!.title,
                            locale,
                          )
                        : connection.label,
                    })}
                  </summary>
                  {previewOpen &&
                    eligible.map((item) => {
                      const itemOpen = openPreviewIds.has(item.id)
                      return (
                        <details
                          key={item.id}
                          onToggle={(event) => {
                            const isOpen = event.currentTarget.open
                            setOpenPreviewIds((current) => {
                              if (isOpen === current.has(item.id)) return current
                              const next = new Set(current)
                              if (isOpen) next.add(item.id)
                              else next.delete(item.id)
                              return next
                            })
                          }}
                        >
                          <summary>{item.title}</summary>
                          {itemOpen && (
                            <>
                              {ledgerForConnection[item.id]?.remoteRevision !== undefined && (
                                <small>
                                  {translate(locale, 'poolRevisionSeen', {
                                    revision: ledgerForConnection[item.id]!.remoteRevision!,
                                    time: ledgerForConnection[item.id]!.syncedAt,
                                  })}
                                </small>
                              )}
                              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                                {JSON.stringify(
                                  poolPayloadFor(item, {
                                    shareExactLocations: !!connection.shareExactLocations,
                                  }),
                                  null,
                                  2,
                                )}
                              </pre>
                            </>
                          )}
                        </details>
                      )
                    })}
                </details>
              )}
              <small>
                {translate(locale, 'poolDisconnectScope', {
                  count: Object.keys(ledgerForConnection).length,
                })}
              </small>
              {activeTransport.withdrawItem &&
                mappedItems
                  .filter((item) => ledgerForConnection[item.id])
                  .map((item) => (
                    <button
                      type="button"
                      className="button button--quiet"
                      key={item.id}
                      disabled={!!busy}
                      onClick={() => void withdraw(item.id)}
                    >
                      {t('poolWithdraw')} · {item.title}
                    </button>
                  ))}
            </div>

            <div className="pool-actions">
              <button
                className="button button--primary"
                type="button"
                disabled={busy !== null || !syncAvailable}
                onClick={() => void handleSyncNow()}
              >
                <RefreshCw aria-hidden="true" />
                {busy === 'sync' ? translate(locale, 'syncing') : translate(locale, 'syncNow')}
              </button>
              {isCoordinator && (
                <button
                  className="button button--quiet"
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleGenerateWorkshopCode()}
                >
                  <QrCode aria-hidden="true" />
                  {translate(locale, 'generateJoinCodeAndQr')}
                </button>
              )}
              <button
                className="button button--quiet"
                type="button"
                disabled={busy !== null}
                onClick={() => void handleDisconnect()}
              >
                <LogOut aria-hidden="true" />
                {translate(locale, 'disconnectAndStayLocal')}
              </button>
            </div>

            {lastSummary && (
              <p className="pool-sync-metrics">
                {translate(locale, 'pushedPushedPulledPulledUnchangedUnchanged', {
                  pushed: lastSummary.pushed,
                  pulled: lastSummary.pulled,
                  unchanged: lastSummary.unchanged,
                })}
              </p>
            )}

            {conflicts.length > 0 && (
              <div className="pool-conflicts" data-testid="pool-conflicts">
                <h3>{t('poolConflictsTitle')}</h3>
                <p className="pool-note">{t('poolConflictsDescription')}</p>
                <ul>
                  {conflicts.map((conflict) => (
                    <li key={conflict.itemId}>
                      <strong>{conflict.title}</strong>
                      <span>
                        {' · '}
                        {conflict.fields.map((field) => t(FIELD_LABELS[field])).join(', ')}
                      </span>
                      <div className="pool-actions">
                        <button
                          className="button button--quiet"
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void handleResolve(conflict, 'local')}
                        >
                          {t('poolKeepMine')}
                        </button>
                        <button
                          className="button button--quiet"
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void handleResolve(conflict, 'pool')}
                        >
                          {t('poolUsePool')}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {workshopCode && (
              <div className="pool-qr-panel">
                {qrSvg && (
                  <svg
                    className="pool-qr-svg"
                    viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
                    role="img"
                    aria-label={translate(locale, 'qrCodeToJoinWorkshopCode', {
                      code: workshopCode.code,
                    })}
                  >
                    <rect width={qrSvg.viewBoxSize} height={qrSvg.viewBoxSize} fill="#ffffff" />
                    <path d={qrSvg.pathData} fill="#111111" />
                  </svg>
                )}
                <div className="pool-qr-details">
                  <span className="eyebrow">{translate(locale, 'activeWorkshopJoinCode')}</span>
                  <strong className="pool-qr-code">{workshopCode.code}</strong>
                  <p>
                    {translate(locale, 'expiresReplaceUtcUpToMaxUses', {
                      replace: workshopCode.expiresAt.slice(0, 16).replace('T', ' '),
                      maxUses: workshopCode.maxUses,
                    })}
                  </p>
                  {!workshopJoinUrl && <p className="pool-note">{t('poolNoAppOrigin')}</p>}
                  <div className="pool-actions">
                    {workshopJoinUrl && (
                      <button
                        className="button button--quiet"
                        type="button"
                        onClick={() => void copyJoinLink()}
                      >
                        {copiedLink ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                        {copiedLink
                          ? translate(locale, 'linkCopied')
                          : translate(locale, 'copyJoinLink')}
                      </button>
                    )}
                    <button
                      className="button button--quiet"
                      type="button"
                      disabled={!!busy}
                      onClick={() => void handleRevokeWorkshopCode()}
                    >
                      <Trash2 aria-hidden="true" />
                      {translate(locale, 'revokeCode')}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {blockedConnection(signedIn && connection ? connection.serverUrl : serverUrl, locale) && (
          <p role="alert">
            {blockedConnection(signedIn && connection ? connection.serverUrl : serverUrl, locale)}
          </p>
        )}
        {busy && busy !== 'resolve' && activeTransport.cancelPending && (
          <button
            type="button"
            className="button button--quiet"
            onClick={() => {
              syncController.current?.abort()
              activeTransport.cancelPending?.()
            }}
          >
            {t('poolStopRequest')}
          </button>
        )}
        {!busy && (
          <button type="button" className="button button--quiet" onClick={forget}>
            {t('poolForget')}
          </button>
        )}
        {storageWarning && <p role="alert">{t('poolStorageUnavailable')}</p>}
        {statusMessage && (
          <p className="pool-status-message" role="status">
            {statusMessage}
          </p>
        )}
        {errorMessage && (
          <p className="pool-error-message" role="alert">
            {errorMessage}
          </p>
        )}
      </div>
    </section>
  )
}
