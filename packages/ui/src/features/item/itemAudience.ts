import {
  captureDefaults,
  isPubliclyEligible,
  type Activity,
  type Item,
  type Location,
  type Project,
  type ProjectTemplate,
  type StableId,
} from '@cesta/domain'
import { publicLocationFor } from '@cesta/geospatial'

/** A public place must pass both the release rules and the more restrictive of the two location policies. */
export function projectedItemPlace(item: Item, location: Location, template?: ProjectTemplate) {
  if (!isPubliclyEligible(item, template)) return undefined
  return publicLocationFor(location, item.rights.publicLocationPolicy)
}

export interface AudienceChoice {
  visibility: Item['visibility']
  inheritedFrom?: { id: StableId; field: 'project' | 'activity' }
}

export function audienceAfterMove(
  project: Project,
  activity: Activity | undefined,
  current: Item['visibility'],
  keepExplicit: () => boolean,
): AudienceChoice {
  const { visibility } = captureDefaults(project, activity)
  if (
    current === 'private' ||
    current === visibility ||
    (current === 'restricted' && visibility === 'project') ||
    keepExplicit()
  )
    return { visibility: current }
  const fromActivity = activity && activity.defaultVisibility === visibility
  return {
    visibility,
    inheritedFrom: fromActivity
      ? { id: activity.id, field: 'activity' }
      : { id: project.id, field: 'project' },
  }
}
