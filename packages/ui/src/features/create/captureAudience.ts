import type { Visibility } from '@cesta/domain'

export type CaptureVisibility = 'private' | 'project'

/** Older recovery copies and callers without explicit choices stay private. */
export interface CaptureAudience {
  visibility?: CaptureVisibility
  recordVisibility?: CaptureVisibility
}

export function reviewedVisibility(
  limit: Visibility,
  choice?: CaptureVisibility,
): CaptureVisibility {
  return limit === 'project' && choice === 'project' ? 'project' : 'private'
}
