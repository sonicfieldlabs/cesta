/** Plain text a person can paste into a bug report; kept apart from the boundary for fast refresh. */
export function buildDiagnostics(input: {
  error: Error
  componentStack: string
  context: string
  appVersion?: string
  now?: Date
  userAgent?: string
}): string {
  const when = (input.now ?? new Date()).toISOString()
  const agent =
    input.userAgent ?? (typeof navigator === 'undefined' ? 'unknown' : navigator.userAgent)
  return [
    `Cesta ${input.appVersion ?? 'unknown version'}`,
    `When: ${when}`,
    `Where: ${input.context}`,
    `Agent: ${agent}`,
    `Error: ${input.error.name}: ${input.error.message}`,
    input.error.stack ? `Stack:\n${input.error.stack}` : '',
    input.componentStack ? `Components:${input.componentStack}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * Keeps one failing view from taking the whole archive down. The rest of the
 * app stays usable; the person can copy diagnostics and reopen the view.
 */
