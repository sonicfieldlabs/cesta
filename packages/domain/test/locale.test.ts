import { describe, expect, it } from 'vitest'
import { isLocale, parseLocale } from '../src/index.js'

describe('locale parsing', () => {
  it('accepts only the interface languages', () => {
    expect(isLocale('es')).toBe(true)
    expect(isLocale('en')).toBe(true)
    expect(isLocale('es-CO')).toBe(false)
    expect(isLocale(undefined)).toBe(false)
  })

  it('reads anything else as the fallback', () => {
    expect(parseLocale('es')).toBe('es')
    expect(parseLocale('fr')).toBe('en')
    expect(parseLocale(null, 'es')).toBe('es')
  })
})
