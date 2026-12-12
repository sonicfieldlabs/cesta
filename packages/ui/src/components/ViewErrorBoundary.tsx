import { Component, type ErrorInfo, type ReactNode } from 'react'
import type { Locale } from '@cesta/domain'
import { buildDiagnostics } from './viewDiagnostics.js'
import { translate } from '@cesta/i18n'

export interface ViewErrorBoundaryProps {
  locale: Locale
  /** Where the failure happened, for the diagnostics text (section or item id). */
  context: string
  appVersion?: string
  onReset?: () => void
  children: ReactNode
}

interface ViewErrorBoundaryState {
  error: Error | null
  componentStack: string
  copied: boolean
}

export class ViewErrorBoundary extends Component<ViewErrorBoundaryProps, ViewErrorBoundaryState> {
  override state: ViewErrorBoundaryState = { error: null, componentStack: '', copied: false }

  static getDerivedStateFromError(error: Error): Partial<ViewErrorBoundaryState> {
    return { error, copied: false }
  }

  override componentDidCatch(_error: Error, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? '' })
  }

  override componentDidUpdate(previous: ViewErrorBoundaryProps): void {
    if (previous.context !== this.props.context && this.state.error) {
      this.setState({ error: null, componentStack: '', copied: false })
    }
  }

  private diagnostics(): string {
    if (!this.state.error) return ''
    return buildDiagnostics({
      error: this.state.error,
      componentStack: this.state.componentStack,
      context: this.props.context,
      appVersion: this.props.appVersion,
    })
  }

  private copy = async () => {
    const text = this.diagnostics()
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        this.setState({ copied: true })
      }
    } catch {
      // Clipboard access can be denied; the text stays visible below.
    }
  }

  private reset = () => {
    this.setState({ error: null, componentStack: '', copied: false })
    this.props.onReset?.()
  }

  override render(): ReactNode {
    const { error, copied } = this.state
    if (!error) return this.props.children
    return (
      <section className="view-error" role="alert" aria-labelledby="view-error-heading">
        <h2 id="view-error-heading">{translate(this.props.locale, 'thisViewStoppedWorking')}</h2>
        <p>{translate(this.props.locale, 'theRestOfCestaIsStill')}</p>
        <p className="view-error__message">
          <code>{`${error.name}: ${error.message}`}</code>
        </p>
        {/dynamically imported|importing a module|loading chunk|module script/i.test(
          error.message,
        ) && (
          <p>
            {translate(this.props.locale, 'toolReload')}{' '}
            <button className="button" type="button" onClick={() => window.location.reload()}>
              {translate(this.props.locale, 'reloadCesta')}
            </button>
          </p>
        )}
        <div className="view-error__actions">
          <button className="button button--primary" type="button" onClick={this.reset}>
            {translate(this.props.locale, 'reopenView')}
          </button>
          <button className="button button--quiet" type="button" onClick={() => void this.copy()}>
            {copied
              ? translate(this.props.locale, 'diagnosticsCopied')
              : translate(this.props.locale, 'copyDiagnostics')}
          </button>
        </div>
        <details>
          <summary>{translate(this.props.locale, 'diagnostics')}</summary>
          <pre>{this.diagnostics()}</pre>
        </details>
      </section>
    )
  }
}
