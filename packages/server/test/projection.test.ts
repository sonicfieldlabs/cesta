import { describe, expect, it } from 'vitest'
import { seedItems } from '@cesta/testing'
import { createItemProjection } from '../src/projection.js'

describe('hosted Item projections', () => {
  it('keeps project-only listening records out of the public-safe projection', () => {
    const source = seedItems.find((item) => item.listeningRecords.length > 0)
    expect(source).toBeDefined()

    const projection = createItemProjection(source!)

    expect(source!.listeningRecords.some((record) => record.visibility === 'project')).toBe(true)
    expect(projection.listeningRecords).toEqual([])
  })
})
