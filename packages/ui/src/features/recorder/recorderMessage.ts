import { translate } from '@cesta/i18n'
import type { Locale } from '@cesta/domain'
export function recorderMessage(locale: Locale, error: unknown) {
  const name = (error as { name?: string } | undefined)?.name
  const key =
    name === 'NotAllowedError'
      ? 'microphoneDenied'
      : name === 'NotFoundError' || name === 'OverconstrainedError'
        ? 'recorderMissing'
        : name === 'NotReadableError' || name === 'AbortError'
          ? 'recorderOccupied'
          : name === 'SecurityError'
            ? 'recorderInsecure'
            : name === 'NotSupportedError'
              ? 'recorderCodec'
              : name === 'QuotaExceededError'
                ? 'recorderLowSpace'
                : 'recorderFailed'
  return translate(locale, key) + ' ' + translate(locale, 'recorderRetryHelp')
}
