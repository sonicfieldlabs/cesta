import type { Item, ProjectRole, StableId } from '@cesta/domain'

const staffRoles = new Set<ProjectRole>([
  'administrator',
  'coordinator',
  'facilitator',
  'cataloger',
])

export function isStaffRole(role: ProjectRole): boolean {
  return staffRoles.has(role)
}

export function canCreateItems(role: ProjectRole): boolean {
  return role !== 'viewer'
}

export function canManageInvitations(role: ProjectRole): boolean {
  return role === 'administrator' || role === 'coordinator'
}

export function canReview(role: ProjectRole): boolean {
  return role === 'administrator' || role === 'coordinator' || role === 'facilitator'
}

export function canPublish(role: ProjectRole): boolean {
  return role === 'administrator' || role === 'coordinator'
}

export function canReadItem(
  role: ProjectRole,
  item: Pick<Item, 'ownerUserId' | 'visibility' | 'status'>,
  userId: StableId,
): boolean {
  if (isStaffRole(role) || item.ownerUserId === userId) return true
  if (item.status === 'published' && item.visibility === 'public') return true
  return item.visibility === 'project'
}

export function canReadSensitiveItem(
  role: ProjectRole,
  item: Pick<Item, 'ownerUserId'>,
  userId: StableId,
): boolean {
  return isStaffRole(role) || item.ownerUserId === userId
}

export function canEditItem(
  role: ProjectRole,
  item: Pick<Item, 'ownerUserId' | 'status'>,
  userId: StableId,
): boolean {
  if (role === 'administrator' || role === 'coordinator' || role === 'cataloger') return true
  if (role === 'facilitator') return item.status !== 'published'
  return role === 'contributor' && item.ownerUserId === userId && item.status === 'draft'
}

export function canReadOriginal(
  role: ProjectRole,
  item: Pick<Item, 'ownerUserId'>,
  userId: StableId,
): boolean {
  return canReadSensitiveItem(role, item, userId)
}

export function canWithdrawPoolItem(
  role: ProjectRole,
  item: Pick<Item, 'status' | 'ownerUserId' | 'projectId'>,
  userId: StableId,
  projectId: StableId,
) {
  return (
    item.projectId === projectId &&
    canEditItem(role, item, userId) &&
    (item.ownerUserId === userId || canPublish(role))
  )
}
