import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { updateItem, createStableId } from '@cesta/domain'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { InMemoryItemRepository } from '@cesta/client'
import { CestaApp } from '../src/CestaApp.js'
import * as helpers from '../src/cestaAppHelpers.js'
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

it('keeps a subscribed editor and its private draft through deletion and same-ID restoration', async () => {
  const item = cloneSeedItems()[0]!
  const repository = new InMemoryItemRepository([item])
  let broadcast = () => {}
  const observable = Object.assign(repository, {
    subscribe(listener: () => void) {
      broadcast = listener
      return () => {
        broadcast = () => {}
      }
    },
  })
  const download = vi.spyOn(helpers, 'downloadBytes').mockImplementation(() => undefined)
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  window.history.replaceState(null, '', '/?view=library&item=' + item.id)
  try {
    render(
      <CestaApp
        repository={observable}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
      />,
    )
    const title = await screen.findByRole('textbox', { name: 'Title' })
    fireEvent.change(title, { target: { value: '   Preserve input   ' } })
    await act(async () => {
      await repository.remove(item.id, item.revision)
      broadcast()
    })
    expect(await screen.findByText(/removed in another tab/)).toBeVisible()
    expect(title).toHaveValue('   Preserve input   ')
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    expect(document.querySelector('.item-tools .danger-button:enabled')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Download private draft' }))
    expect(download).toHaveBeenCalledTimes(1)
    const [bytes, filename] = download.mock.calls[0]!
    expect(filename).toBe('private-cesta-item-draft.json')
    expect(JSON.parse(new TextDecoder().decode(bytes))).toMatchObject({
      title: '   Preserve input   ',
      itemId: item.id,
      baseRevision: item.revision,
      capture: { captureId: item.captureEvents[0]!.id },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Close draft' }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(title).toBeInTheDocument()
    await act(async () => {
      await repository.reset()
      broadcast()
    })
    expect(await screen.findByRole('button', { name: 'Load saved version' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Load saved version' }))
    expect(title).toHaveValue(item.title)
    fireEvent.change(title, { target: { value: 'New edit' } })
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled()
  } finally {
    confirm.mockRestore()
    download.mockRestore()
  }
})
