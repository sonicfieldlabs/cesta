import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { updateItem, createStableId } from '@cesta/domain'
import { cloneSeedItems, seedActivities, seedProjects, seedUsers } from '@cesta/testing'
import { ItemEditor } from '../src/features/item/ItemEditor.js'

it('keeps a stale form from rebasing its fields over an edit from another tab', async () => {
  const item = cloneSeedItems()[0]!
  const save = vi.fn(async () => item)
  const props = {
    projects: seedProjects,
    activities: seedActivities,
    users: seedUsers,
    currentUser: seedUsers[0]!,
    locale: 'en' as const,
    mediaBaseUrl: '/demo',
    onBack: vi.fn(),
    onSave: save,
    onSubmit: vi.fn(async () => item),
    onExport: vi.fn(),
  }
  const user = userEvent.setup()
  const view = render(<ItemEditor item={item} {...props} />)
  const title = screen.getByRole('textbox', { name: 'Title' })
  await user.clear(title)
  await user.type(title, 'My unsaved version')
  const remote = updateItem(
    item,
    { title: 'Saved in another tab' },
    item.revision,
    new Date(),
    createStableId(),
  )
  view.rerender(<ItemEditor item={remote} {...props} />)
  expect(screen.getByRole('alert')).toHaveTextContent('saved elsewhere')
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  expect(title).toHaveValue('My unsaved version')
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await user.click(screen.getByRole('button', { name: 'Load saved version' }))
  expect(title).toHaveValue('My unsaved version')
  confirm.mockReturnValue(true)
  await user.click(screen.getByRole('button', { name: 'Load saved version' }))
  confirm.mockRestore()
  expect(title).toHaveValue('Saved in another tab')
  expect(save).not.toHaveBeenCalled()
})

it('guards leaving an unsaved metadata draft and warns on reload', async () => {
  const item = cloneSeedItems()[0]!
  const onBack = vi.fn()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const user = userEvent.setup()
  render(
    <ItemEditor
      item={item}
      projects={seedProjects}
      activities={seedActivities}
      users={seedUsers}
      currentUser={seedUsers[0]!}
      locale="en"
      mediaBaseUrl="/demo"
      onBack={onBack}
      onSave={vi.fn(async (next) => next)}
      onSubmit={vi.fn(async (next) => next)}
      onExport={vi.fn()}
    />,
  )
  await user.clear(screen.getByRole('textbox', { name: 'Title' }))
  await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Unsaved title')
  const unload = new Event('beforeunload', { cancelable: true })
  fireEvent(window, unload)
  expect(unload.defaultPrevented).toBe(true)
  await user.click(screen.getByRole('button', { name: 'Back' }))
  expect(confirm).toHaveBeenCalled()
  expect(onBack).not.toHaveBeenCalled()
  confirm.mockReturnValue(true)
  await user.click(screen.getByRole('button', { name: 'Back' }))
  expect(onBack).toHaveBeenCalledOnce()
  confirm.mockRestore()
})

it('saves the visible metadata before marking an Item ready for local review', async () => {
  const item = cloneSeedItems()[2]!
  const onSave = vi.fn(async (next) => next)
  const onSubmit = vi.fn(async (next) => next)
  const user = userEvent.setup()
  render(
    <ItemEditor
      item={item}
      projects={seedProjects}
      activities={seedActivities}
      users={seedUsers}
      currentUser={seedUsers[0]!}
      locale="en"
      mediaBaseUrl="/demo"
      onBack={vi.fn()}
      onSave={onSave}
      onSubmit={onSubmit}
      onExport={vi.fn()}
    />,
  )
  await user.clear(screen.getByRole('textbox', { name: 'Title' }))
  await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Visible revised title')
  await user.click(screen.getByRole('button', { name: 'Ready for review' }))
  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce())
  expect(onSave.mock.calls[0]?.[0].title).toBe('Visible revised title')
  expect(onSubmit.mock.calls[0]?.[0].title).toBe('Visible revised title')
})
