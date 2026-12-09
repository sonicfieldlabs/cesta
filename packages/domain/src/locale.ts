import type { Locale } from './types.js'

export const LOCALES: readonly Locale[] = ['en', 'es']

export function isLocale(value: unknown): value is Locale {
  return LOCALES.includes(value as Locale)
}

/** A stored or configured language read as a Locale; anything else becomes `fallback`. */
export function parseLocale(value: unknown, fallback: Locale = 'en'): Locale {
  return isLocale(value) ? value : fallback
}
