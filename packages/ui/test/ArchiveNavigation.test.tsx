import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { InMemoryItemRepository } from '@cesta/client'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { CestaApp } from '../src/CestaApp.js'

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
})

function start(view = 'home', item?: string) {
  const url = new URL(window.location.href)
  url.searchParams.set('view', view)
  if (item) url.searchParams.set('item', item)
  window.history.replaceState(null, '', url)
  return render(
    <CestaApp
      repository={new InMemoryItemRepository(cloneSeedItems())}
      workspace={seedWorkspace}
      projects={seedProjects}
      activities={seedActivities}
      users={seedUsers}
    />,
  )
}

function section(name: string) {
  return within(document.querySelector<HTMLElement>('.side-navigation')!).getByRole('button', {
    name,
  })
}

function unloadWarning() {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

it.each([
  ['Library', 'Search sounds and listening records', 'Railway', '.inspector-primary-actions'],
  ['Sounds', 'Search sounds archive', 'Railway', 'tbody'],
  ['Listening', 'Search listening records', 'ventilation', 'tbody'],
])(
  'returns from the editor to the same %s result without adding a history entry',
  async (view, label, query, menu) => {
    start('projects')
    await screen.findByRole('heading', { name: 'Projects' })
    fireEvent.click(section(view))
    fireEvent.change(await screen.findByLabelText(label), { target: { value: query } })
    fireEvent.click(screen.getByLabelText('Include earlier listening revisions'))
    const table = document.querySelector('.item-table-wrap')!
    table.scrollTop = 130
    table.scrollLeft = 23
    const action = document.querySelector<HTMLButtonElement>(menu + ' [data-archive-open]')!
    expect(action).toBeInTheDocument()
    const id = action.dataset.archiveOpen
    fireEvent.click(action)
    const back = await screen.findByRole('button', { name: 'Back' })
    expect(location.href).not.toContain(query)
    expect(JSON.stringify(window.history.state)).not.toContain(query)
    const length = window.history.length
    fireEvent.click(back)
    expect(await screen.findByLabelText(label)).toHaveValue(query)
    expect(screen.getByLabelText('Include earlier listening revisions')).toBeChecked()
    expect(document.querySelector('.item-table-wrap')!.scrollTop).toBe(130)
    expect(document.querySelector('.item-table-wrap')!.scrollLeft).toBe(23)
    expect(document.activeElement).toHaveAttribute('data-archive-open', id)
    expect(window.history.length).toBe(length)
    window.history.forward()
    await screen.findByRole('button', { name: 'Back' })
    window.history.back()
    expect(await screen.findByLabelText(label)).toHaveValue(query)
    expect(document.activeElement).toHaveAttribute('data-archive-open', id)
    window.history.back()
    await screen.findByRole('heading', { name: 'Projects' })
  },
)

it('replaces direct Item links with their archive and keeps unrelated URL state', async () => {
  start('sounds', cloneSeedItems()[0]!.id)
  const back = await screen.findByRole('button', { name: 'Back' })
  const length = window.history.length
  fireEvent.click(back)
  await screen.findByLabelText('Search sounds archive')
  expect(location.search).not.toContain('item=')
  expect(window.history.length).toBe(length)
})

it('keeps canceled browser history changes reversible and restores focus when the match disappears', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  start('library')
  fireEvent.change(await screen.findByLabelText('Search sounds and listening records'), {
    target: { value: 'Railway crossing before' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Open item' }))
  const title = await screen.findByLabelText('Title')
  fireEvent.change(title, { target: { value: 'Changed title' } })
  const url = location.href
  window.history.back()
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(location.href).toBe(url))
  expect(title).toHaveValue('Changed title')
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(unloadWarning()).toBe(false))
  window.history.back()
  const search = await screen.findByLabelText('Search sounds and listening records')
  expect(search).toHaveValue('Railway crossing before')
  expect(search).toHaveFocus()
  expect(confirm).toHaveBeenCalledTimes(1)
})

it.each([
  ['Projects', 'New project', 'Project title · English', 'Create project'],
  ['Activities', 'New activity', 'Title', 'Create activity'],
  ['Attribution', '', 'Attribution name (optional)', 'Save attribution'],
])(
  'guards %s edits, restores focus, then clears the guard after save',
  async (view, open, field, save) => {
    start('library')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await screen.findByRole('heading', { name: 'Library' })
    fireEvent.click(section(view))
    if (open) fireEvent.click(await screen.findByRole('button', { name: open }))
    const input = await screen.findByLabelText(field)
    expect(unloadWarning()).toBe(false)
    act(() => input.focus())
    fireEvent.change(input, { target: { value: 'Título de prueba' } })
    expect(unloadWarning()).toBe(true)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(confirm).toHaveBeenCalledTimes(1)
    section('Library').focus()
    fireEvent.click(section('Library'))
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(input).toHaveFocus()
    expect(input).toHaveValue('Título de prueba')
    if (view === 'Projects')
      fireEvent.change(screen.getByLabelText('Título del proyecto · Español'), {
        target: { value: '音楽' },
      })
    fireEvent.click(screen.getByRole('button', { name: save }))
    expect(unloadWarning()).toBe(false)
    fireEvent.click(section('Library'))
    await screen.findByRole('heading', { name: 'Library' })
    expect(confirm).toHaveBeenCalledTimes(2)
  },
)

it('discards a prepared Project only on confirmation and stays clean after returning', async () => {
  start('library')
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  await screen.findByRole('heading', { name: 'Library' })
  fireEvent.click(section('Projects'))
  fireEvent.click(await screen.findByRole('button', { name: 'New project' }))
  fireEvent.change(screen.getByLabelText('Description · English'), {
    target: { value: 'First field' },
  })
  window.history.back()
  await screen.findByRole('heading', { name: 'Library' })
  window.history.forward()
  fireEvent.click(await screen.findByRole('button', { name: 'New project' }))
  expect(screen.getByLabelText('Description · English')).toHaveValue('')
  expect(unloadWarning()).toBe(false)
  expect(confirm).toHaveBeenCalledTimes(1)
})
