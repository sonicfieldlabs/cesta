import { describe, expect, it } from 'vitest'
import {
  getLocalizedText,
  localizedMessage,
  messages,
  otherLocale,
  translate,
  type MessageKey,
} from '../src/index.js'

describe('locale foundations', () => {
  it('keeps English and Spanish message keys synchronized', () => {
    expect(Object.keys(messages.es).sort()).toEqual(Object.keys(messages.en).sort())
  })

  it('uses the same placeholders in both languages', () => {
    const placeholders = (text: string) =>
      [...text.matchAll(/\{([A-Za-z0-9]+)\}/g)].map((m) => m[1]).sort()
    for (const key of Object.keys(messages.en) as MessageKey[]) {
      expect({ key, es: placeholders(messages.es[key]) }).toEqual({
        key,
        es: placeholders(messages.en[key]),
      })
    }
  })

  it('fills named placeholders and leaves unknown ones as written', () => {
    const key = (Object.keys(messages.en) as MessageKey[]).find((k) =>
      /\{[A-Za-z0-9]+\}/.test(messages.en[k]),
    )
    expect(key).toBeDefined()
    const name = /\{([A-Za-z0-9]+)\}/.exec(messages.en[key!])![1]!
    expect(translate('en', key!, { [name]: 7 })).not.toContain(`{${name}}`)
    expect(translate('en', key!, {})).toBe(messages.en[key!])
    expect(translate('en', key!)).toBe(messages.en[key!])
  })
})

describe('dictionary text', () => {
  it('has no empty messages, no stray whitespace and no malformed placeholders', () => {
    for (const locale of ['en', 'es'] as const) {
      for (const [key, text] of Object.entries(messages[locale])) {
        expect({ locale, key, empty: text.trim().length === 0 }).toEqual({
          locale,
          key,
          empty: false,
        })
        expect({ locale, key, padded: text !== text.trim() }).toEqual({
          locale,
          key,
          padded: false,
        })
        // Every brace opens a `{name}` placeholder.
        const braces = text.replace(/\{[A-Za-z0-9]+\}/g, '')
        expect({ locale, key, stray: /[{}]/.test(braces) }).toEqual({
          locale,
          key,
          stray: false,
        })
      }
    }
  })

  it('inserts values literally, including replacement patterns', () => {
    const key = (Object.keys(messages.en) as MessageKey[]).find((k) =>
      /\{[A-Za-z0-9]+\}/.test(messages.en[k]),
    )!
    const name = /\{([A-Za-z0-9]+)\}/.exec(messages.en[key])![1]!
    expect(translate('en', key, { [name]: '$& $1 $$' })).toContain('$& $1 $$')
  })
})

describe('locale helpers', () => {
  it('names the other interface language', () => {
    expect(otherLocale('en')).toBe('es')
    expect(otherLocale('es')).toBe('en')
  })

  it('stores only the language a record was created in', () => {
    expect(localizedMessage('es', 'recording')).toEqual({ es: 'Grabación' })
    expect(localizedMessage('en', 'recording')).toEqual({ en: 'Recording' })
  })

  it('reads a stored text in the asked language, then English, then Spanish', () => {
    expect(getLocalizedText({ en: 'Pond', es: 'Charca' }, 'es')).toBe('Charca')
    expect(getLocalizedText({ en: 'Pond' }, 'es')).toBe('Pond')
    expect(getLocalizedText({ es: 'Charca' }, 'en')).toBe('Charca')
    expect(getLocalizedText({}, 'en')).toBe('')
  })
})
