import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MediaAttachment, StableId } from '@cesta/domain'
import { cloneSeedItems, seedActivities, seedProjects, seedUsers } from '@cesta/testing'
import { ItemEditor } from '../src/features/item/ItemEditor.js'
import * as helpers from '../src/cestaAppHelpers.js'
import { AttachmentsPanel } from '../src/features/item/AttachmentsPanel.js'

afterEach(cleanup)

const documentAttachment: MediaAttachment = {
  id: 'urn:uuid:019c0000-0000-7000-8000-000000000c01' as StableId,
  itemId: 'urn:uuid:019c0000-0000-7000-8000-000000000c00' as StableId,
  kind: 'document',
  originalFilename: 'field-notes.pdf',
  storageUri: 'browser-idb://attachments/field-notes.pdf',
  mimeType: 'application/pdf',
  fileSizeBytes: 2048,
  sha256: 'a'.repeat(64),
  order: 0,
  visibility: 'project',
  createdAt: '2026-12-08T00:00:00.000Z',
}

function renderPanel(onUpdate = vi.fn(async () => undefined)) {
  render(
    <AttachmentsPanel
      attachments={[documentAttachment]}
      locale="en"
      resolveUrl={() => 'blob:https://cesta.test/field-notes'}
      onAddFiles={vi.fn(async () => undefined)}
      onUpdate={onUpdate}
      onRemove={vi.fn(async () => undefined)}
      onReorder={vi.fn(async () => undefined)}
    />,
  )
  return onUpdate
}

describe('attachments', () => {
  it('offers open and download for a document', () => {
    renderPanel()
    const open = screen.getByRole('link', { name: 'Open' })
    expect(open).toHaveAttribute('href', 'blob:https://cesta.test/field-notes')
    expect(open).toHaveAttribute('target', '_blank')
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute(
      'download',
      'field-notes.pdf',
    )
  })

  it('asks before making an attachment public, and applies other visibilities at once', () => {
    const onUpdate = renderPanel()
    const visibility = screen.getByRole('combobox', { name: 'Visibility' })
    fireEvent.change(visibility, { target: { value: 'public' } })
    expect(onUpdate).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Make this file public?')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onUpdate).not.toHaveBeenCalled()

    fireEvent.change(visibility, { target: { value: 'public' } })
    fireEvent.click(screen.getByRole('button', { name: 'Make public' }))
    expect(onUpdate).toHaveBeenCalledWith(documentAttachment.id, { visibility: 'public' })

    fireEvent.change(visibility, { target: { value: 'private' } })
    expect(onUpdate).toHaveBeenLastCalledWith(documentAttachment.id, { visibility: 'private' })
  })

  it('refuses an attachment over the size limit in the browser before storing it', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn(async (next) => next)
    const { container } = render(
      <ItemEditor
        item={cloneSeedItems()[0]!}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
        currentUser={seedUsers[0]!}
        locale="en"
        mediaBaseUrl="/demo"
        onBack={vi.fn()}
        onSave={onSave}
        onSubmit={vi.fn(async (next) => next)}
        onExport={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('tab', { name: 'Files' }))
    const big = new File(['x'], 'huge-scan.pdf', { type: 'application/pdf' })
    Object.defineProperty(big, 'size', { value: 257 * 1024 * 1024 })
    const input = container.querySelector<HTMLInputElement>('input[type="file"][multiple]')!
    fireEvent.change(input, { target: { files: [big] } })
    expect(await screen.findByText(/256 MiB attachment limit/)).toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
  })
})

it('retains uncommitted attachment text when another tab detaches the file', () => {
  const item = cloneSeedItems()[0]!
  const file = { ...documentAttachment, itemId: item.id }
  item.attachments = [file]
  const props = {
    projects: seedProjects,
    activities: seedActivities,
    users: seedUsers,
    currentUser: seedUsers[0]!,
    locale: 'en' as const,
    onBack: vi.fn(),
    onSave: vi.fn(async () => item),
    onSubmit: vi.fn(async () => item),
    onExport: vi.fn(),
  }
  const download = vi.spyOn(helpers, 'downloadBytes').mockImplementation(() => undefined)
  try {
    const view = render(<ItemEditor {...props} item={item} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Files' }))
    const caption = screen.getByLabelText('Caption')
    fireEvent.change(caption, { target: { value: 'new private caption' } })
    view.rerender(
      <ItemEditor {...props} item={{ ...item, revision: item.revision + 1, attachments: [] }} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Download private draft' }))
    const [bytes] = download.mock.calls[0]!
    expect(JSON.parse(new TextDecoder().decode(bytes)).attachmentDrafts).toEqual([
      { id: file.id, caption: 'new private caption' },
    ])
    expect(props.onSave).not.toHaveBeenCalled()
    expect(caption).toHaveValue('new private caption')
    const unload = new Event('beforeunload', { cancelable: true })
    fireEvent(window, unload)
    expect(unload.defaultPrevented).toBe(true)
  } finally {
    download.mockRestore()
  }
})
