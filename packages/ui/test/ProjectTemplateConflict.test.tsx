import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { seedProjects, seedProjectTemplates } from '@cesta/testing'
import { ProjectsView } from '../src/features/projects/ProjectsView.js'

it('shows archive import progress and can cancel before the commit stage', async () => {
  const user = userEvent.setup()
  const project = seedProjects[0]!
  let importSignal: AbortSignal | undefined
  const onImport = vi.fn(
    async (_file: File, signal: AbortSignal, onProgress: (stage: 'extracting') => void) => {
      importSignal = signal
      onProgress('extracting')
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      )
    },
  )
  const view = render(
    <ProjectsView
      projects={[project]}
      templates={seedProjectTemplates.filter((template) => template.projectId === project.id)}
      items={[]}
      locale="en"
      onCreate={vi.fn()}
      onSave={vi.fn()}
      onExport={vi.fn(async () => undefined)}
      onImport={onImport}
    />,
  )
  await user.upload(
    view.container.querySelector('input[type="file"]')!,
    new File(['bundle'], 'project.cesta.zip', { type: 'application/zip' }),
  )
  expect(screen.getByRole('status')).toHaveTextContent('Extracting bundle')
  await user.click(screen.getByRole('button', { name: 'Cancel import' }))
  expect(importSignal?.aborted).toBe(true)
  await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
})

it('keeps a local template draft visible when a second tab changes the Project', async () => {
  const project = seedProjects[0]!
  const template = seedProjectTemplates.find((candidate) => candidate.projectId === project.id)!
  const props = {
    templates: [template],
    items: [],
    locale: 'en' as const,
    onCreate: vi.fn(),
    onSave: vi.fn(),
    onExport: vi.fn(async () => undefined),
    onImport: vi.fn(async () => undefined),
  }
  const user = userEvent.setup()
  const view = render(<ProjectsView projects={[project]} {...props} />)
  await user.click(screen.getByRole('button', { name: 'Configure template' }))
  const title = screen.getByRole('textbox', { name: 'Project title in English' })
  await user.clear(title)
  await user.type(title, 'Unsaved project title')
  view.rerender(
    <ProjectsView
      projects={[
        {
          ...project,
          title: { ...project.title, en: 'Remote project title' },
          revision: project.revision + 1,
        },
      ]}
      {...props}
    />,
  )
  expect(screen.getByRole('alert')).toHaveTextContent('changed in another tab')
  expect(title).toHaveValue('Unsaved project title')
  expect(screen.getByRole('button', { name: 'Save configuration' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Load saved version' }))
  expect(title).toHaveValue('Remote project title')
  expect(props.onSave).not.toHaveBeenCalled()
})
