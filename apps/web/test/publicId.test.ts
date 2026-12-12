import { expect, it } from 'vitest'
import { seedIds } from '@cesta/testing'
import { parsePublicId } from '../src/publicId.js'
it('decodes a single project segment exactly once', () => {
  const path = '/public/projects/'
  const id = seedIds.projectRivers
  const encoded = encodeURIComponent(id)
  expect(parsePublicId(path + id)).toBe(id)
  expect(parsePublicId(path + encoded + '/')).toBe(id)
  for (const invalid of [
    '%',
    encodeURIComponent(encoded),
    encoded + '/extra',
    encoded + '%2Fextra',
    '',
  ])
    expect(parsePublicId(path + invalid)).toBeUndefined()
})
