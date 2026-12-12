import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import {
  InMemoryItemRepository,
  libraryAttachmentUri,
  type LocalArchiveState,
  type LocalArchiveStateRepository,
  type RevisionedLocalArchiveState,
  type LocalLibraryController,
} from '@cesta/client'
import { createStableId, type WorkstationNote } from '@cesta/domain'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedProjectTemplates,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { CestaApp } from '../src/CestaApp.js'
import {
  serializeWorkstationState,
  WORKSTATION_STATE_STORAGE_KEY,
} from '../src/features/workstation/store.js'

class MemoryArchive implements LocalArchiveStateRepository {
  document: RevisionedLocalArchiveState | null = null
  scope: string | null = 'library-a'
  async scopeId() {
    return this.scope
  }
  async load() {
    return this.document ? structuredClone(this.document) : null
  }
  async save(value: LocalArchiveState, expectedRevision: number) {
    const actual = this.document?.revision ?? 0
    if (expectedRevision !== actual)
      throw new Error(`Revision conflict: ${expectedRevision} / ${actual}`)
    this.document = structuredClone({
      format: 'cesta-local-archive@1' as const,
      revision: actual + 1,
      value,
    })
    return structuredClone(this.document)
  }
}

it('requires a native Library before editing and saves Note files inside that Library', async () => {
  const storage = memoryStorage()
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })
  const archive = new MemoryArchive()
  archive.scope = null
  const status = {
    path: '/tmp/cesta-phase2-test-library',
    manifest: {
      formatVersion: '0.1.0',
      libraryId: 'library-a',
      createdAt: '2026-09-22T00:00:00.000Z',
      updatedAt: '2026-09-22T00:00:00.000Z',
    },
    itemCount: 0,
    pendingJobCount: 0,
  }
  const digest = 'a'.repeat(64)
  const storageUri = 'objects/sha256/aa/aa/' + digest + '.txt'
  const controller: LocalLibraryController = {
    saveAttachment: async (blob, name) => ({
      storageUri,
      originalFilename: name,
      sha256: digest,
      fileSizeBytes: blob.size,
    }),
    resolveAttachmentUrl: libraryAttachmentUri,
    mode: 'native',
    getStatus: async () => (archive.scope ? status : null),
    chooseLibraryFolder: async () => {
      archive.scope = 'library-a'
      return status
    },
    chooseAudioFile: async () => null,
    chooseAudioFolder: async () => null,
    listProcessingJobs: async () => [],
    importAudio: async () => {
      throw new Error('unused')
    },
    retryProcessingJob: async () => {
      throw new Error('unused')
    },
    renderEditRecipe: async () => {
      throw new Error('unused')
    },
    resolveMediaSources: () => ({}),
  }
  render(
    <CestaApp
      repository={new InMemoryItemRepository(cloneSeedItems())}
      localStateRepository={archive}
      localLibrary={controller}
      workspace={seedWorkspace}
      projects={seedProjects}
      activities={seedActivities}
      projectTemplates={seedProjectTemplates}
      users={seedUsers}
    />,
  )
  expect(await screen.findByRole('heading', { name: 'Choose a local Library' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'New item' })).not.toBeInTheDocument()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Choose Library' }))
  expect(await screen.findByRole('heading', { name: 'Library' })).toBeInTheDocument()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Projects' }))
  expect(screen.queryByRole('heading', { name: 'Rivers and communities' })).not.toBeInTheDocument()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Notes' }))
  await user.click(await screen.findByRole('button', { name: 'New note' }))
  const file = new File(['sketch'], 'field.txt', { type: 'text/plain' })
  await user.upload(
    document.querySelector<HTMLInputElement>('.notes-page input[type=file][multiple]')!,
    file,
  )
  await waitFor(() => expect(archive.document?.value.workstation).toContain(storageUri))
  const { notes } = JSON.parse(archive.document!.value.workstation) as { notes: WorkstationNote[] }
  const note = notes.find((entry) => entry.attachments?.length)!
  expect(note.attachments![0]).toMatchObject({
    itemId: note.id,
    visibility: 'private',
    storageUri,
    sha256: digest,
    originalFilename: file.name,
    fileSizeBytes: file.size,
  })
  expect(libraryAttachmentUri(note, note.attachments![0]!)).toBe(storageUri)
})

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key)
    },
    setItem: (key, value) => {
      values.set(key, value)
    },
  }
}

it('migrates legacy Notes on a copy and retains Projects, templates, and attribution across remounts', async () => {
  const storage = memoryStorage()
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })
  Object.defineProperty(window, 'sessionStorage', { configurable: true, value: memoryStorage() })
  const now = '2026-09-22T00:00:00.000Z'
  const note: WorkstationNote = {
    id: createStableId(),
    workspaceId: seedWorkspace.id,
    projectId: seedProjects[0]!.id,
    title: 'Migrated note',
    body: '# Legacy listening',
    language: 'en',
    tags: [],
    createdByUserId: seedUsers[0]!.id,
    createdAt: now,
    updatedAt: now,
    revision: 1,
  }
  storage.setItem(
    WORKSTATION_STATE_STORAGE_KEY,
    serializeWorkstationState({ notes: [note], scores: [], scoreRuntime: [] }),
  )
  const archive = new MemoryArchive()
  const repository = new InMemoryItemRepository(cloneSeedItems())
  const app = () => (
    <CestaApp
      repository={repository}
      localStateRepository={archive}
      workspace={seedWorkspace}
      projects={seedProjects}
      activities={seedActivities}
      projectTemplates={seedProjectTemplates}
      users={seedUsers}
    />
  )
  const user = userEvent.setup()
  const first = render(app())
  await screen.findByRole('heading', { name: 'Library' })
  await waitFor(() => expect(archive.document?.value.workstation).toContain(note.id))
  await user.click(screen.getByRole('button', { name: 'Projects' }))
  await user.click(await screen.findByRole('button', { name: 'New project' }))
  await user.type(
    screen.getByRole('textbox', { name: 'Project title · English' }),
    'Durable project',
  )
  await user.type(
    screen.getByRole('textbox', { name: 'Título del proyecto · Español' }),
    'Proyecto durable',
  )
  await user.click(screen.getByRole('button', { name: 'Create project' }))
  await waitFor(() =>
    expect(
      archive.document?.value.projects.some((project) => project.title.en === 'Durable project'),
    ).toBe(true),
  )
  const projectId = archive.document!.value.projects.find(
    (project) => project.title.en === 'Durable project',
  )!.id
  expect(
    archive.document!.value.projectTemplates.some((template) => template.projectId === projectId),
  ).toBe(true)
  first.unmount()
  render(app())
  await screen.findByRole('heading', { name: 'Projects' })
  expect(await screen.findByRole('heading', { name: 'Durable project' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Notes' }))
  expect(await screen.findByRole('textbox', { name: 'Note content' })).toHaveValue(
    '# Legacy listening',
  )
  expect(storage.getItem(WORKSTATION_STATE_STORAGE_KEY)).toContain(note.id)
})
