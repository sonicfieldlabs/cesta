// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createDefaultProjectTemplate, createStableId, type Project } from '@cesta/domain'
import { createProjectBundle, importProjectBundle } from '@cesta/export'
import { seedProjects } from '@cesta/testing'
import { newProjectSlug, projectForBundle } from '../src/features/projects/projectSlug.js'

it('creates stable, distinct slugs while preserving multilingual titles and links through both bundle modes', async () => {
  const projects: Project[] = []
  for (const name of [
    '音楽',
    'الموسيقى',
    'Canción del río',
    '!!!',
    '🎧',
    '音楽',
    'Canción del río',
  ]) {
    const id = createStableId()
    const title = { en: name, es: name }
    const slug = newProjectSlug(title, id, projects)
    expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
    expect(projects.map((entry) => entry.slug)).not.toContain(slug)
    const project = { ...seedProjects[0]!, id, title, slug }
    projects.push(project)
    expect(projectForBundle(project, projects)).toBe(project)
  }
  expect(projects[2]!.slug).toBe('cancion-del-rio')
  const legacy = { ...projects[0]!, slug: '' }
  const repaired = projectForBundle(legacy, [legacy])
  expect(legacy.slug).toBe('')
  expect(repaired).toEqual(projects[0])
  for (const project of [repaired, ...projects.slice(1)]) {
    const projectTemplate = createDefaultProjectTemplate(project.id, project.createdByUserId)
    for (const contentMode of ['metadata_only', 'complete'] as const) {
      const bundle = await createProjectBundle({
        project,
        projectTemplate,
        bundleId: createStableId(),
        contentMode,
        items: [],
        activities: [],
      })
      const commit = vi.fn(async () => undefined)
      const imported = await importProjectBundle(bundle.bytes, {
        findConflictingIds: async () => [],
        commit,
      })
      expect(commit).toHaveBeenCalledTimes(1)
      expect(imported.project).toEqual(project)
      expect(imported.projectTemplate.projectId).toBe(project.id)
    }
  }
})
