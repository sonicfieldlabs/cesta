import { StrictMode } from 'react'
import { fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { seedProjects, seedUsers, seedWorkspace, cloneSeedItems } from '@cesta/testing'
import { NotesView } from '../src/features/notes/NotesView.js'
import { seedWorkstationState } from '../src/features/workstation/store.js'

afterEach(() => vi.useRealTimers())
describe('Notes draft lifetime', () => {
  it('holds a stale draft for review instead of overwriting a remote Note revision', () => {
    const state = seedWorkstationState({
      items: cloneSeedItems(),
      users: seedUsers,
      workspace: seedWorkspace,
    })
    let saved = state.notes[0]!
    const onUpdateNote = vi.fn((_id: string, _update: unknown, expectedRevision?: number) => {
      if (expectedRevision !== saved.revision) throw new Error('This Note changed in another tab.')
    })
    const props = { projects: seedProjects, locale: 'en' as const, onUpdateNote }
    const view = render(<NotesView {...props} notes={[saved]} />)
    fireEvent.change(screen.getByLabelText('Note content'), {
      target: { value: 'My unsaved draft' },
    })
    saved = { ...saved, body: 'Remote edit', revision: saved.revision + 1 }
    view.rerender(<NotesView {...props} notes={[saved]} />)
    fireEvent(window, new Event('pagehide'))
    expect(screen.getByRole('alert')).toHaveTextContent('changed in another tab')
    expect(screen.getByRole('button', { name: 'Download my draft' })).toBeInTheDocument()
    expect(screen.getByLabelText('Note content')).toHaveValue('My unsaved draft')
    fireEvent.click(screen.getByRole('button', { name: 'Load saved note' }))
    expect(screen.getByLabelText('Note content')).toHaveValue('Remote edit')
  })

  it('commits once across callback changes, and flushes the last keystroke on pagehide', () => {
    vi.useFakeTimers()
    const state = seedWorkstationState({
      items: cloneSeedItems(),
      users: seedUsers,
      workspace: seedWorkspace,
    })
    const first = vi.fn()
    const latest = vi.fn()
    const props = { projects: seedProjects, locale: 'en' as const, notes: state.notes }
    const view = render(
      <StrictMode>
        <NotesView {...props} onUpdateNote={first} />
      </StrictMode>,
    )
    fireEvent.change(screen.getByLabelText('Note content'), { target: { value: 'One edit' } })
    view.rerender(
      <StrictMode>
        <NotesView {...props} onUpdateNote={latest} />
      </StrictMode>,
    )
    act(() => vi.advanceTimersByTime(400))
    expect(first).not.toHaveBeenCalled()
    expect(latest).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(1000))
    expect(latest).toHaveBeenCalledTimes(1)
    fireEvent.change(screen.getByLabelText('Note content'), { target: { value: '' } })
    fireEvent(window, new Event('pagehide'))
    expect(latest).toHaveBeenLastCalledWith(
      state.notes[0]!.id,
      expect.objectContaining({ body: '' }),
      state.notes[0]!.revision,
    )
    view.unmount()
    expect(latest).toHaveBeenCalledTimes(2)
  })
})
