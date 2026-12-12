import { translate } from '@cesta/i18n'
import type { Locale } from '@cesta/domain'

/** The bundled Caddy profile emits this list from the same values as connect-src. */
export function blockedConnection(raw: string, locale: Locale): string | null {
  if (typeof document === 'undefined') return null
  const declared = document.querySelector<HTMLMetaElement>('meta[name="cesta-connect"]')?.content
  if (declared === undefined) return null
  let target: URL
  try {
    target = new URL(raw)
  } catch {
    return null
  }
  if (
    target.origin === location.origin ||
    declared
      .trim()
      .split(/\s+/u)
      .some((value) => {
        try {
          return new URL(value).origin === target.origin
        } catch {
          return false
        }
      })
  )
    return null
  return translate(locale, 'blockedConnectionOrigin', { origin: target.origin })
}
