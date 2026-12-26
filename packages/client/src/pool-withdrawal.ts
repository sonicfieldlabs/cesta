import type { StableId } from '@cesta/domain'
import type { PoolLedgerEntry, PoolWithdrawal } from './pool-sync.js'
import {
  canWriteToPool,
  PoolRequestError,
  type PoolConnectionConfig,
  type PoolRemoteRecord,
  type PoolSyncTransport,
} from './pool-transport.js'

function isWithdrawn(record: PoolRemoteRecord) {
  return (
    record.status === 'draft' &&
    record.visibility === 'private' &&
    !record.rights.publicationAllowed
  )
}

/** A lost response can be reconciled from an authorized read, without another write. */
export function reconcilePoolWithdrawal(
  entry: PoolLedgerEntry,
  record: PoolRemoteRecord,
  syncedAt: string,
): PoolLedgerEntry {
  const withdrawal = entry.withdrawal
  if (!withdrawal || record.revision < (entry.remoteRevision ?? 0)) return entry
  const confirmed = isWithdrawn(record) && record.revision >= withdrawal.appliedRevision
  return {
    ...entry,
    syncedAt,
    remoteRevision: record.revision,
    withdrawal: {
      ...withdrawal,
      needsReview: !confirmed,
      ...(confirmed && !withdrawal.receipt
        ? { receipt: { revision: record.revision, withdrawnAt: record.updatedAt } }
        : {}),
    },
  }
}

/** Journal intent before sending so an interrupted request never turns into an upload. */
export async function withdrawPoolCopy(options: {
  config: PoolConnectionConfig
  id: StableId
  entry: PoolLedgerEntry
  transport: PoolSyncTransport
  saveReceipt: (entry: PoolLedgerEntry) => void
  now?: () => Date
}): Promise<PoolLedgerEntry> {
  const { config, id, entry, transport, saveReceipt, now = () => new Date() } = options
  if (
    !transport.withdrawItem ||
    !canWriteToPool(config) ||
    entry.form !== 'full' ||
    entry.canWithdraw === false
  )
    throw new PoolRequestError('Withdrawal unavailable.', 403)
  if (entry.withdrawal?.receipt && !entry.withdrawal.needsReview) return entry

  async function read() {
    const record = (await transport.listRemoteItems(config)).find(
      (item) => item.id === id && item.projectId === config.projectId,
    )
    if (!record) throw new PoolRequestError('Pool copy unavailable.', 404)
    return record
  }
  const revision = entry.remoteRevision ?? (await read()).revision
  const intent: PoolWithdrawal = {
    requestedRevision: entry.withdrawal?.receipt
      ? revision
      : (entry.withdrawal?.requestedRevision ?? revision),
    appliedRevision: revision,
  }
  const pending = (): PoolLedgerEntry => ({
    ...entry,
    syncedAt: now().toISOString(),
    remoteRevision: intent.appliedRevision,
    withdrawal: { ...intent },
  })
  for (let attempt = 0; ; attempt++) {
    saveReceipt(pending())
    let result
    try {
      result = await transport.withdrawItem(config, id, intent.appliedRevision)
    } catch (error) {
      const stale = error instanceof PoolRequestError && error.status === 409
      if (
        error instanceof PoolRequestError &&
        !stale &&
        (error.status !== 0 || error.code === 'cancelled')
      )
        throw error
      const latest = await read()
      if (isWithdrawn(latest)) {
        const reconciled = reconcilePoolWithdrawal(pending(), latest, now().toISOString())
        saveReceipt(reconciled)
        return reconciled
      }
      if (!stale || attempt > 0) throw error
      intent.appliedRevision = latest.revision
      continue
    }
    if (
      result.id !== id ||
      !Number.isSafeInteger(result.revision) ||
      result.revision < intent.appliedRevision ||
      !Number.isFinite(Date.parse(result.withdrawnAt))
    )
      throw new PoolRequestError('Invalid withdrawal receipt.', 502)
    const confirmed = {
      ...pending(),
      remoteRevision: result.revision,
      withdrawal: {
        ...intent,
        receipt: { revision: result.revision, withdrawnAt: result.withdrawnAt },
      },
    }
    saveReceipt(confirmed)
    return confirmed
  }
}
