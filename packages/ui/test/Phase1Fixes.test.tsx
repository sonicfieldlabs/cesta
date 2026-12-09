import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { createItemDraft, createStableId, type Item, type WorkstationNote } from '@cesta/domain'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedProjectTemplates,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { safeSituatedDate } from '../src/cestaAppHelpers.js'
import { CreateItemDialog } from '../src/features/create/CreateItemDialog.js'
import { InboxView } from '../src/features/inbox/InboxView.js'
import { LibraryView } from '../src/features/library/LibraryView.js'
import { NotesView } from '../src/features/notes/NotesView.js'
import { ListeningRecords } from '../src/features/item/ListeningRecords.js'

describe('Phase 1 stability fixes', () => {
  it('safely returns undefined for empty or invalid datetime-local strings', () => {
    expect(safeSituatedDate('', 'UTC')).toBeUndefined()
    expect(safeSituatedDate('   ', 'UTC')).toBeUndefined()
    expect(safeSituatedDate('not-a-date', 'UTC')).toBeUndefined()
    expect(safeSituatedDate('2026-09-22T12:00', 'UTC')).toMatchObject({
      local: '2026-09-22T12:00',
      timeZone: 'UTC',
      source: 'user',
      confirmed: true,
    })
  })

  it('flushes pending note edits before updating the linked project to avoid revision conflicts', async () => {
    const user = userEvent.setup()
    const calls: Array<{ kind: string; projectId?: string; body?: string }> = []
    const note: WorkstationNote = {
      id: createStableId(),
      workspaceId: seedWorkspace.id,
      title: 'Field memo',
      body: 'Initial line',
      language: 'en',
      tags: [],
      createdByUserId: seedUsers[0]!.id,
      createdAt: '2026-09-22T12:00:00.000Z',
      updatedAt: '2026-09-22T12:00:00.000Z',
      revision: 1,
    }
    render(
      <NotesView
        projects={seedProjects}
        locale="en"
        notes={[note]}
        onUpdateNote={(_id, update) => {
          calls.push({
            kind: 'projectId' in update ? 'project' : 'draft',
            ...(update.projectId ? { projectId: update.projectId } : {}),
            ...(update.body !== undefined ? { body: update.body } : {}),
          })
          return true
        }}
      />,
    )
    const editor = screen.getByLabelText('Note content')
    await user.type(editor, ' updated')
    await user.selectOptions(screen.getByLabelText('Linked project'), seedProjects[0]!.id)
    // The pending body edit must flush BEFORE the project change so the
    // 350ms timer cannot collide with the bumped revision.
    expect(calls[0]?.kind).toBe('draft')
    expect(calls[0]?.body).toContain('updated')
    expect(calls[1]).toEqual({ kind: 'project', projectId: seedProjects[0]!.id })
  })

  it('offers inline project creation when opening CreateItemDialog with no projects', async () => {
    const user = userEvent.setup()
    const createdProject = seedProjects[0]!
    const onCreateProject = vi.fn().mockReturnValue(createdProject)
    render(
      <CreateItemDialog
        projects={[]}
        activities={[]}
        locale="en"
        onClose={vi.fn()}
        onCreate={vi.fn()}
        onCreateProject={onCreateProject}
      />,
    )
    await user.type(screen.getByLabelText('New project'), 'Morning Soundwalks')
    await user.click(screen.getByRole('button', { name: 'Create project' }))
    expect(onCreateProject).toHaveBeenCalledWith('Morning Soundwalks')
  })

  it('renders empty draft Items in LibraryView without undefined composition labels', () => {
    const emptyDraft: Item = createItemDraft({
      workspaceId: seedWorkspace.id,
      projectId: seedProjects[0]!.id,
      ownerUserId: seedUsers[0]!.id,
      createdByUserId: seedUsers[0]!.id,
      title: 'Empty field placeholder',
      summary: '',
      visibility: 'private',
      language: 'en',
      rights: {
        license: 'all-rights-reserved',
        consentStatus: 'unknown',
        sensitivity: 'normal',
        publicationAllowed: false,
        machineProcessingAllowed: false,
        publicLocationPolicy: 'hidden',
      },
    })
    render(
      <LibraryView
        items={[emptyDraft]}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
        locale="en"
        onSelect={vi.fn()}
        onOpen={vi.fn()}
        onNewItem={vi.fn()}
        onImport={vi.fn()}
        onExport={vi.fn()}
      />,
    )
    expect(screen.getAllByText('Empty field placeholder').length).toBeGreaterThan(0)
    expect(screen.getByRole('option', { name: 'Public' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Link' })).toBeInTheDocument()
  })

  it('prevents cross-project Activity bulk assignment in InboxView', async () => {
    const user = userEvent.setup()
    const projectA = seedProjects[0]!
    const projectB = seedProjects[1]!
    const itemA = createItemDraft({
      workspaceId: seedWorkspace.id,
      projectId: projectA.id,
      ownerUserId: seedUsers[0]!.id,
      createdByUserId: seedUsers[0]!.id,
      title: 'Draft in project A',
      visibility: 'private',
      language: 'en',
      rights: {
        license: 'all-rights-reserved',
        consentStatus: 'unknown',
        sensitivity: 'normal',
        publicationAllowed: false,
        machineProcessingAllowed: false,
        publicLocationPolicy: 'hidden',
      },
    })
    const itemB = createItemDraft({
      workspaceId: seedWorkspace.id,
      projectId: projectB.id,
      ownerUserId: seedUsers[0]!.id,
      createdByUserId: seedUsers[0]!.id,
      title: 'Draft in project B',
      visibility: 'private',
      language: 'en',
      rights: {
        license: 'all-rights-reserved',
        consentStatus: 'unknown',
        sensitivity: 'normal',
        publicationAllowed: false,
        machineProcessingAllowed: false,
        publicLocationPolicy: 'hidden',
      },
    })
    render(
      <InboxView
        items={[itemA, itemB]}
        projects={seedProjects}
        activities={seedActivities}
        templates={seedProjectTemplates}
        jobs={[]}
        locale="en"
        onOpen={vi.fn()}
        onBulkUpdate={vi.fn()}
        onRetryJob={vi.fn()}
        onCreateActivity={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Select all incomplete' }))
    const activitySelect = screen.getByLabelText('Assign activity / walk') as HTMLSelectElement
    expect(activitySelect.disabled).toBe(true)
  })

  it('invokes onSeekAnnotation when clicking a time-coded annotation in ListeningRecords', async () => {
    const user = userEvent.setup()
    const onSeekAnnotation = vi.fn()
    const item = cloneSeedItems()[0]!
    render(
      <ListeningRecords
        item={item}
        users={seedUsers}
        locale="en"
        onAdd={vi.fn()}
        onEdit={vi.fn()}
        onRemove={vi.fn()}
        onSeekAnnotation={onSeekAnnotation}
        currentUser={seedUsers[0]!}
      />,
    )
    const seekButton = screen.getByRole('button', { name: /Seek to/i })
    await user.click(seekButton)
    expect(onSeekAnnotation).toHaveBeenCalledWith(15_100)
  })
})
