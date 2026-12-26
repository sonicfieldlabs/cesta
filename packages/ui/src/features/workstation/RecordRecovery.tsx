import { useState } from 'react'
import type { ItemRepository, LocalArchiveStateRepository } from '@cesta/client'
import type { Locale } from '@cesta/domain'
import { utf8 } from '@cesta/export'
import { translate } from '@cesta/i18n'
import { downloadBytes } from '../../cestaAppHelpers.js'
import { recoveryCopies } from './pendingArchive.js'

/** Read the stored records directly, without trying to repair, prune or replay them. */
export function RecordRecovery({
  repository,
  state,
  locale,
}: {
  repository: ItemRepository
  state: LocalArchiveStateRepository
  locale: Locale
}) {
  const [records, setRecords] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function review() {
    setBusy(true)
    setFailed(false)
    try {
      const scope = await state.scopeId()
      if (!scope) throw new Error()
      const document = await state.load(scope)
      const items = await repository.list()
      if (scope !== (await state.scopeId())) throw new Error()
      setRecords(
        JSON.stringify(
          {
            format: 'cesta-record-recovery@1',
            verified: false,
            omitted: ['media', 'preferences', 'recorderTakes'],
            document,
            items,
            quarantined: repository.quarantined ?? [],
            recoveryCopies: recoveryCopies(scope).map(({ key, raw }) => ({ key, raw })),
          },
          null,
          2,
        ),
      )
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="record-recovery">
      <p>{translate(locale, 'recordRecoveryScope')}</p>
      {records ? (
        <>
          <pre tabIndex={0}>{records}</pre>
          <button
            className="button button--quiet"
            type="button"
            onClick={() =>
              downloadBytes(utf8(records), 'private-cesta-records.json', 'application/json')
            }
          >
            {translate(locale, 'downloadRecoveryRecords')}
          </button>
        </>
      ) : (
        <button
          className="button button--quiet"
          type="button"
          disabled={busy}
          onClick={() => void review()}
        >
          {translate(locale, 'reviewRecoveryRecords')}
        </button>
      )}
      {failed && <p role="alert">{translate(locale, 'recordRecoveryFailed')}</p>}
    </section>
  )
}
