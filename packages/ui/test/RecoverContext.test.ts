import { describe, expect, it } from 'vitest'
import { cloneSeedItems, seedWorkspace } from '@cesta/testing'
import { recoverReferencedContext } from '../src/features/workstation/recoverContext.js'

describe('legacy context recovery', () => {
  it('preserves Item reference IDs and creates reviewable placeholders on an isolated copy', () => {
    const items = cloneSeedItems()
    const source = structuredClone(items)
    const recovered = recoverReferencedContext(items, [], [], [], [], seedWorkspace)
    const projectIds = new Set(recovered.projects.map((project) => project.id))
    const activityIds = new Set(recovered.activities.map((activity) => activity.id))
    for (const item of items) {
      expect(projectIds.has(item.projectId)).toBe(true)
      if (item.activityId) expect(activityIds.has(item.activityId)).toBe(true)
    }
    expect(items).toEqual(source)
    expect(recovered.projects.every((project) => project.defaultVisibility === 'private')).toBe(
      true,
    )
    expect(recovered.projects.every((project) => project.defaultLocationPrivacy === 'hidden')).toBe(
      true,
    )
    expect(
      recoverReferencedContext(
        items,
        [],
        [],
        recovered.projects,
        recovered.activities,
        seedWorkspace,
      ).recoveredCount,
    ).toBe(0)
  })
})
