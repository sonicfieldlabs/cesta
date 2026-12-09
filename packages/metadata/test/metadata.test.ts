import { describe, expect, it } from 'vitest'
import { preferredCandidate, type MetadataCandidate } from '../src/index.js'

type Source = MetadataCandidate<string>['source']

const candidate = (source: Source, confirmedByUser?: boolean): MetadataCandidate<string> => ({
  value: source,
  source,
  rawValue: source,
  ...(confirmedByUser === undefined ? {} : { confirmedByUser }),
})

describe('metadata precedence', () => {
  it('does not present a filesystem time as equal to a confirmed user date', () => {
    const selected = preferredCandidate([
      { value: 'filesystem', source: 'filesystem', rawValue: 'x' },
      { value: 'confirmed', source: 'user', rawValue: 'y', confirmedByUser: true },
    ])
    expect(selected?.value).toBe('confirmed')
  })

  it('orders sources from the user down to the ingest time', () => {
    const order: Source[] = [
      'user',
      'embedded_bwf',
      'embedded_generic',
      'filename',
      'filesystem',
      'inherited',
      'ingest',
    ]
    for (let i = 0; i < order.length - 1; i += 1) {
      const pool = order
        .slice(i)
        .reverse()
        .map((source) => candidate(source))
      expect(preferredCandidate(pool)?.source).toBe(order[i])
    }
  })

  it('treats the two embedded broadcast formats as equals and keeps the first given', () => {
    expect(
      preferredCandidate([candidate('embedded_ixml'), candidate('embedded_bwf')])?.source,
    ).toBe('embedded_ixml')
    expect(
      preferredCandidate([candidate('embedded_bwf'), candidate('embedded_ixml')])?.source,
    ).toBe('embedded_bwf')
  })

  it('lets a user confirmation outrank any source', () => {
    expect(
      preferredCandidate([
        candidate('user'),
        candidate('filename', true),
        candidate('embedded_bwf'),
      ])?.source,
    ).toBe('filename')
  })

  it('returns null for no candidates and leaves the input order alone', () => {
    expect(preferredCandidate([])).toBeNull()
    const input = [candidate('ingest'), candidate('user')]
    preferredCandidate(input)
    expect(input.map((entry) => entry.source)).toEqual(['ingest', 'user'])
  })
})
