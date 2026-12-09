import {
  createStableId,
  isStableId,
  parseLocale,
  type UserProfile,
  type Workspace,
} from '@cesta/domain'

export const LOCAL_ATTRIBUTION_KEY = 'cesta.ui.attribution.v0.1'
const LEGACY_IDENTITY_KEY = 'cesta.ui.identity.v0.1'

/** Archival attribution, never an account or access-control identity. */
export function loadLocalAttribution(
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  _users: readonly UserProfile[],
  workspace: Workspace,
): UserProfile {
  const now = new Date().toISOString()
  const fallback: UserProfile = {
    id: createStableId(),
    actorId: createStableId(),
    workspaceId: workspace.id,
    displayName: 'Local contributor',
    locale: workspace.defaultLanguage,
    status: 'active',
    createdAt: now,
    updatedAt: now,
  }
  let candidate: unknown
  try {
    const raw = storage?.getItem(LOCAL_ATTRIBUTION_KEY)
    if (raw) candidate = JSON.parse(raw)
    else {
      const legacy = JSON.parse(storage?.getItem(LEGACY_IDENTITY_KEY) ?? 'null')
      // Preserve attribution IDs from the old selected profile, even logged out.
      candidate = (
        legacy?.accounts?.find(
          (entry: { profile?: UserProfile }) => entry.profile?.id === legacy.session?.userId,
        ) ?? legacy?.accounts?.[0]
      )?.profile
    }
  } catch {
    /* Unreadable legacy account data must not gate local access. */
  }
  const value = candidate as Partial<UserProfile> | undefined
  const profile: UserProfile =
    value && isStableId(value.id) && isStableId(value.actorId) && value.workspaceId === workspace.id
      ? {
          ...fallback,
          id: value.id,
          actorId: value.actorId,
          displayName:
            typeof value.displayName === 'string' && value.displayName.trim()
              ? value.displayName
              : fallback.displayName,
          locale: parseLocale(value.locale),
          createdAt: typeof value.createdAt === 'string' ? value.createdAt : fallback.createdAt,
        }
      : fallback
  try {
    storage?.setItem(LOCAL_ATTRIBUTION_KEY, JSON.stringify(profile))
  } catch {
    /* Session-only fallback. */
  }
  return profile
}

export function attributionForExport(profile: UserProfile) {
  return { userId: profile.id, actorId: profile.actorId, displayName: profile.displayName }
}
