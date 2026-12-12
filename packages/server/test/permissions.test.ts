import { it, expect } from 'vitest'
import { createStableId } from '@cesta/domain'
import { canWithdrawPoolItem } from '../src/permissions.js'

it('requires the same project, edit authority and ownership or publication authority', () => {
  const owner = createStableId(),
    other = createStableId(),
    projectId = createStableId()
  const item = { ownerUserId: owner, projectId, status: 'draft' as const }
  expect(canWithdrawPoolItem('administrator', item, other, createStableId())).toBe(false)
  expect(canWithdrawPoolItem('coordinator', item, other, projectId)).toBe(true)
  expect(canWithdrawPoolItem('cataloger', item, other, projectId)).toBe(false)
  expect(canWithdrawPoolItem('contributor', item, owner, projectId)).toBe(true)
  expect(canWithdrawPoolItem('viewer', item, owner, projectId)).toBe(false)
  expect(
    canWithdrawPoolItem('contributor', { ...item, status: 'published' }, owner, projectId),
  ).toBe(false)
})
