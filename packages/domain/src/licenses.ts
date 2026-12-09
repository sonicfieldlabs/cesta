/**
 * Licence vocabulary for `Item.rights.license`.
 *
 * Stored values are stable identifiers (SPDX where one exists, a slug otherwise);
 * the UI shows the localized label. `rights.license` stays a free string so custom
 * licences remain possible, but presets are always stored by identifier.
 */

export const LICENSE_IDS = [
  'CC-BY-4.0',
  'CC-BY-NC-4.0',
  'CC-BY-SA-4.0',
  'CC0-1.0',
  'all-rights-reserved',
] as const

export type LicenseId = (typeof LICENSE_IDS)[number]

export const DEFAULT_LICENSE: LicenseId = 'all-rights-reserved'

export const LICENSE_LABELS: Readonly<Record<LicenseId, { en: string; es: string }>> = {
  'CC-BY-4.0': { en: 'CC BY 4.0', es: 'CC BY 4.0' },
  'CC-BY-NC-4.0': { en: 'CC BY-NC 4.0', es: 'CC BY-NC 4.0' },
  'CC-BY-SA-4.0': { en: 'CC BY-SA 4.0', es: 'CC BY-SA 4.0' },
  'CC0-1.0': { en: 'CC0 1.0', es: 'CC0 1.0' },
  'all-rights-reserved': { en: 'All rights reserved', es: 'Todos los derechos reservados' },
}

/** Legacy display spellings that earlier versions stored instead of the identifier. */
const LEGACY_SPELLINGS: Readonly<Record<string, LicenseId>> = {
  'all rights reserved': 'all-rights-reserved',
  'cc by 4.0': 'CC-BY-4.0',
  'cc by-nc 4.0': 'CC-BY-NC-4.0',
  'cc by-sa 4.0': 'CC-BY-SA-4.0',
  'cc0 1.0': 'CC0-1.0',
}

export function isLicenseId(value: string): value is LicenseId {
  return (LICENSE_IDS as readonly string[]).includes(value)
}

/**
 * Maps a stored licence to its identifier when it is a known preset (in any
 * spelling Cesta has stored); returns other values trimmed and otherwise unchanged.
 * Used on read and on save; existing records are never rewritten in bulk.
 */
export function normalizeLicense(value: string | undefined | null): string {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return ''
  if (isLicenseId(trimmed)) return trimmed
  const lower = trimmed.toLowerCase()
  const byId = LICENSE_IDS.find((id) => id.toLowerCase() === lower)
  return byId ?? LEGACY_SPELLINGS[lower] ?? trimmed
}

/** Display label for a stored licence; custom values are shown as stored. */
export function licenseLabel(value: string | undefined | null, locale: 'en' | 'es'): string {
  const normalized = normalizeLicense(value)
  return isLicenseId(normalized) ? LICENSE_LABELS[normalized][locale] : normalized
}
