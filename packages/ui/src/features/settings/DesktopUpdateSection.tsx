import { Download } from 'lucide-react'
import { useState } from 'react'
import type { Locale } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { useDraftGuard } from '../../components/draftGuard.js'
import type { AvailableDesktopUpdate, DesktopUpdater } from '../../types.js'

type UpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'current' }
  | { kind: 'unreachable' }
  | { kind: 'available'; update: AvailableDesktopUpdate }
  | { kind: 'installing'; update: AvailableDesktopUpdate }
  | { kind: 'install-failed'; update: AvailableDesktopUpdate }

export interface DesktopUpdateSectionProps {
  locale: Locale
  updater: DesktopUpdater
  /** An update the startup check already found. */
  availableUpdate?: AvailableDesktopUpdate
}

/**
 * Settings row for signed desktop updates. Checking never installs: the user confirms with the
 * install button. An unreachable update server is reported as a neutral note, not an error,
 * because Cesta is meant to work offline.
 */
export function DesktopUpdateSection({
  locale,
  updater,
  availableUpdate,
}: DesktopUpdateSectionProps) {
  // A startup result can arrive after Settings opens. A manual operation owns the
  // row from then on, including an in-flight install and its retry target.
  const [state, setState] = useState<UpdateState>({ kind: 'idle' })
  useDraftGuard(false, undefined, state.kind === 'installing')

  async function check() {
    setState({ kind: 'checking' })
    try {
      const update = await updater.check()
      setState(update ? { kind: 'available', update } : { kind: 'current' })
    } catch (caught) {
      console.info('Cesta update check failed', caught)
      setState({ kind: 'unreachable' })
    }
  }

  async function install(update: AvailableDesktopUpdate) {
    setState({ kind: 'installing', update })
    try {
      await update.install()
    } catch (caught) {
      console.info('Cesta update install failed', caught)
      setState({ kind: 'install-failed', update })
    }
  }

  const update =
    state.kind === 'available' || state.kind === 'installing' || state.kind === 'install-failed'
      ? state.update
      : state.kind === 'idle'
        ? availableUpdate
        : undefined

  return (
    <article data-testid="desktop-updates">
      <Download aria-hidden="true" />
      <div>
        <h2>{translate(locale, 'desktopUpdates')}</h2>
        <p>{translate(locale, 'desktopUpdatesDescription')}</p>
        {update && (
          <>
            <p>
              <strong>
                {translate(locale, 'desktopUpdateAvailable')}: v{update.version}
              </strong>
            </p>
            <p>{translate(locale, 'desktopUpdateSource')}</p>
            <p role="note">{translate(locale, 'desktopUpdateRestartWarning')}</p>
            {update.notes && <p className="desktop-update-notes">{update.notes}</p>}
          </>
        )}
        <p className="boundary-note" role="status">
          {state.kind === 'current' && translate(locale, 'desktopUpdateCurrent')}
          {state.kind === 'unreachable' && translate(locale, 'desktopUpdateUnreachable')}
          {state.kind === 'installing' && translate(locale, 'desktopUpdateInstalling')}
          {state.kind === 'install-failed' && translate(locale, 'desktopUpdateInstallFailed')}
        </p>
      </div>
      {update ? (
        <button
          className="button button--quiet"
          type="button"
          disabled={state.kind === 'installing'}
          onClick={() => void install(update)}
        >
          {translate(locale, 'desktopUpdateInstall')}
        </button>
      ) : (
        <button
          className="button button--quiet"
          type="button"
          disabled={state.kind === 'checking'}
          onClick={() => void check()}
        >
          {state.kind === 'checking'
            ? translate(locale, 'desktopUpdateChecking')
            : translate(locale, 'desktopUpdateCheck')}
        </button>
      )}
    </article>
  )
}
