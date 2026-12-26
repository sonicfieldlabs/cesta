import { StrictMode } from 'react'
import { fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { seedProjects, seedUsers, seedWorkspace, cloneSeedItems } from '@cesta/testing'
import { NotesView } from '../src/features/notes/NotesView.js'
import { noteRecovery } from '../src/features/notes/noteRecovery.js'
import { DraftContext, type DraftGuard } from '../src/components/draftGuard.js'
import { seedWorkstationState } from '../src/features/workstation/store.js'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})
describe('Notes draft lifetime', () => {
  it('keeps a deleted Note draft downloadable across tabs without replacing another Note', () => {
    const state = seedWorkstationState({
      items: cloneSeedItems(),
      users: seedUsers,
      workspace: seedWorkspace,
    })
    const [removed, other] = state.notes
    const draft = { id: removed!.id, body: 'Texto local', title: 'Escucha', baseRevision: 1 }
    const copy = noteRecovery('library-a', 'first')
    expect(copy.store(draft)).toBe(true)
    expect(noteRecovery('library-b', 'first').load()).toBeUndefined()
    expect(noteRecovery('library-a', 'second').load()).toBeUndefined()
    const props = {
      projects: seedProjects,
      locale: 'es' as const,
      notes: [other!],
      recoveryScope: 'library-a',
    }
    const view = render(<NotesView {...props} recoveryWriter="first" />)
    expect(screen.getByRole('alert')).toHaveTextContent(draft.body)
    expect(screen.getByRole('textbox', { name: /contenido/i })).toHaveAttribute('readonly')
    view.unmount()
    render(<NotesView {...props} recoveryWriter="second" />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Borradores de otras pestañas'))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const createObjectURL = vi.fn(() => 'blob:synthetic')
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() })
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: 'Descargar mi borrador' }))
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
    expect(click).toHaveBeenCalledTimes(1)
    expect(copy.load()).toEqual(draft)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Descartar borrador' }))
    expect(copy.load()).toBeUndefined()
    expect(screen.getByRole('textbox', { name: /contenido/i })).toHaveValue(other!.body)
  })

  it('blocks navigation when recovery storage fails and nests preview headings under the edited Note', () => {
    const state = seedWorkstationState({
      items: cloneSeedItems(),
      users: seedUsers,
      workspace: seedWorkspace,
    })
    const guards = new Set<DraftGuard>()
    const fail = () => {
      throw new Error('unavailable')
    }
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(fail)
    render(
      <DraftContext.Provider value={guards}>
        <NotesView projects={seedProjects} locale="en" notes={state.notes} onUpdateNote={fail} />
      </DraftContext.Provider>,
    )
    const body = '### Heading\n# Main\n### Deeper'
    fireEvent.change(screen.getByLabelText('Note content'), { target: { value: body } })
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Heading' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 4, name: 'Deeper' })).toBeInTheDocument()
    act(() => {
      expect([...guards][0]?.confirmLeave?.()).toBe(false)
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Local draft storage is unavailable')
    expect(screen.getByLabelText('Note content')).toHaveValue(body)
    fireEvent.click(screen.getByRole('button', { name: 'Load saved note' }))
    expect([...guards][0]?.dirty).toBe(false)
  })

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
