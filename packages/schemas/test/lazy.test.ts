import { describe, expect, it } from 'vitest'
import itemExample from '../../../schemas/examples/item-listening.valid.json'
import {
  preloadSchemaValidators,
  schemas,
  validateById,
  validateItemSidecar,
} from '../src/index.js'

describe('schema validators loaded on first use', () => {
  it('validates after an explicit preload, by id and by name', async () => {
    await preloadSchemaValidators()
    expect(await validateById(schemas.item.$id, itemExample)).toEqual({ valid: true, issues: [] })
    expect(await validateItemSidecar(itemExample)).toEqual({ valid: true, issues: [] })
  })

  it('rejects an unknown schema id', async () => {
    await expect(validateById('https://example.invalid/none', {})).rejects.toThrow(
      'Unknown Cesta schema',
    )
  })
})
