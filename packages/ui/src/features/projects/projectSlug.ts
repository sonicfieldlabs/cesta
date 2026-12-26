import type { Project, StableId } from '@cesta/domain'
import { slugify } from '../../utils.js'

export function newProjectSlug(title: Project['title'], id: StableId, projects: Project[]) {
  const base = slugify(title.en ?? title.es ?? '')
  const taken = new Set(projects.map((project) => project.slug))
  if (base && !taken.has(base)) return base
  const fallback = (base || 'project') + '-' + id.slice('urn:uuid:'.length).toLowerCase()
  let candidate = fallback
  for (let i = 2; taken.has(candidate); i++) candidate = fallback + '-' + i
  return candidate
}

/** Correct old, invalid slugs in the user-confirmed export only. Preserve local IDs and revisions. */
export function projectForBundle(project: Project, projects: Project[]): Project {
  if (typeof project.slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(project.slug))
    return project
  return { ...project, slug: newProjectSlug({}, project.id, projects) }
}
