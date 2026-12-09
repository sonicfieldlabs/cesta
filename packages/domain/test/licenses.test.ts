import { describe, expect, it } from 'vitest'
import { DEFAULT_LICENSE, LICENSE_IDS, licenseLabel, normalizeLicense } from '../src/index.js'

describe('licence vocabulary', () => {
  it('normalises legacy display spellings to identifiers', () => {
    expect(normalizeLicense('All rights reserved')).toBe('all-rights-reserved')
    expect(normalizeLicense(' CC BY 4.0 ')).toBe('CC-BY-4.0')
    expect(normalizeLicense('CC BY-NC 4.0')).toBe('CC-BY-NC-4.0')
    expect(normalizeLicense('CC BY-SA 4.0')).toBe('CC-BY-SA-4.0')
    expect(normalizeLicense('CC0 1.0')).toBe('CC0-1.0')
    expect(normalizeLicense('cc-by-4.0')).toBe('CC-BY-4.0')
  })

  it('keeps identifiers and custom licences as stored', () => {
    for (const id of LICENSE_IDS) expect(normalizeLicense(id)).toBe(id)
    expect(normalizeLicense('Licencia comunitaria')).toBe('Licencia comunitaria')
    expect(normalizeLicense('   ')).toBe('')
    expect(normalizeLicense(undefined)).toBe('')
  })

  it('shows localized labels for presets and custom values verbatim', () => {
    expect(licenseLabel(DEFAULT_LICENSE, 'en')).toBe('All rights reserved')
    expect(licenseLabel('All rights reserved', 'es')).toBe('Todos los derechos reservados')
    expect(licenseLabel('CC-BY-4.0', 'es')).toBe('CC BY 4.0')
    expect(licenseLabel('Custom terms', 'en')).toBe('Custom terms')
  })
})
