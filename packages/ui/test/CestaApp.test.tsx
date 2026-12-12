import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  InMemoryItemRepository,
  type IngestRequest,
  type IngestProgress,
  type LocalLibraryController,
  type LocalProcessingJob,
} from '@cesta/client'
import { serializeItemSidecar } from '@cesta/export'
import { addListeningRecord, attachAudioAsset, createStableId } from '@cesta/domain'
import {
  cloneSeedItems,
  seedActivities,
  seedIds,
  seedProjectTemplates,
  seedProjects,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { CestaApp } from '../src/CestaApp.js'
import { LOCAL_ATTRIBUTION_KEY } from '../src/features/attribution/store.js'

beforeEach(() => {
  installMemoryStorage()
})

function renderApp() {
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: createMemoryStorage(),
  })
  return render(
    <CestaApp
      repository={new InMemoryItemRepository(cloneSeedItems())}
      workspace={seedWorkspace}
      projects={seedProjects}
      activities={seedActivities}
      users={seedUsers}
      demoMediaBaseUrl="/demo"
    />,
  )
}

function installMemoryStorage(): Storage {
  const storage = createMemoryStorage()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: storage,
  })
  return storage
}

function createMemoryStorage(): Storage {
  const values = new Map<string, string>()
  // Most archive workflow fixtures represent an existing local contributor.
  values.set(LOCAL_ATTRIBUTION_KEY, JSON.stringify({ ...seedUsers[0], locale: 'en' }))
  return {
    get length() {
      return values.size
    },
    clear() {
      values.clear()
    },
    getItem(key) {
      return values.get(key) ?? null
    },
    key(index) {
      return [...values.keys()][index] ?? null
    },
    removeItem(key) {
      values.delete(key)
    },
    setItem(key, value) {
      values.set(key, value)
    },
  }
}

function previewController(): LocalLibraryController {
  const item = cloneSeedItems()[0]!
  const status = {
    path: '/tmp/Cesta Library',
    manifest: {
      formatVersion: '0.1.0',
      libraryId: seedWorkspace.id,
      createdAt: '2026-08-09T00:00:00.000Z',
      updatedAt: '2026-08-09T00:00:00.000Z',
    },
    itemCount: 8,
    pendingJobCount: 0,
  }
  return {
    mode: 'preview',
    async getStatus() {
      return status
    },
    async chooseLibraryFolder() {
      return status
    },
    async chooseAudioFile() {
      return { path: '/demo/ANTIOQUIA_001_BWF.wav', name: 'ANTIOQUIA_001_BWF.wav', sizeBytes: 42 }
    },
    async chooseAudioFolder() {
      return [{ path: '/demo/ANTIOQUIA_001_BWF.wav', name: 'ANTIOQUIA_001_BWF.wav', sizeBytes: 42 }]
    },
    async listProcessingJobs() {
      return []
    },
    async importAudio(_request, onProgress) {
      const progress: IngestProgress = {
        jobId: 'urn:uuid:0198-0000-7000-8000-000000000010',
        stage: 'ready',
        completedSteps: 8,
        totalSteps: 8,
        percent: 100,
        message: 'Original, metadata, sidecar, preview, and visuals are ready.',
        warnings: ['MediaInfo unavailable in this controlled preview.'],
      }
      onProgress(progress)
      return {
        itemId: item.id,
        assetId: item.audioAssets[0]!.id,
        itemSidecar: serializeItemSidecar(item),
        sidecarPath: '/tmp/Cesta Library/sidecars/items/item.json',
        originalPath: '/tmp/Cesta Library/objects/original.wav',
        originalSha256: item.audioAssets[0]!.sha256,
        artifacts: [],
        job: { id: progress.jobId, state: 'complete', stage: 'ready', progressPercent: 100 },
        warnings: progress.warnings,
      }
    },
    async retryProcessingJob() {
      throw new Error('No failed preview job.')
    },
    async renderEditRecipe(renderItem, recipeId, onProgress) {
      const recipe = renderItem.editRecipes?.find((candidate) => candidate.id === recipeId)
      const source = renderItem.audioAssets.find(
        (candidate) => candidate.id === recipe?.sourceAssetId,
      )
      if (!recipe || !source) throw new Error('Missing Edit Recipe source.')
      onProgress({
        recipeId,
        stage: 'ready',
        percent: 100,
        message: 'Edited derivative is ready.',
      })
      const assetId = createStableId()
      const rendered = attachAudioAsset(renderItem, {
        ...source,
        id: assetId,
        role: 'edited_derivative',
        sourceAssetId: source.id,
        editRecipeId: recipe.id,
        originalFilename: 'listening-excerpt.wav',
        storageUri: '/demo/ANTIOQUIA_001_BWF.wav',
        sha256: 'c'.repeat(64),
        createdAt: new Date().toISOString(),
      })
      return {
        itemId: renderItem.id,
        recipeId,
        sourceAssetId: source.id,
        assetId,
        itemSidecar: serializeItemSidecar(rendered),
        outputPath: '/demo/ANTIOQUIA_001_BWF.wav',
        sourceSha256: source.sha256,
        outputSha256: 'c'.repeat(64),
        toolVersions: { renderer: 'test' },
      }
    },
    resolveMediaSources() {
      return {}
    },
  }
}

function batchPreviewController(requests: IngestRequest[]): LocalLibraryController {
  const items = cloneSeedItems().slice(0, 2)
  const base = previewController()
  let importIndex = 0
  return {
    ...base,
    async chooseAudioFolder() {
      return [
        { path: '/demo/RECORDER_001.wav', name: 'RECORDER_001.wav', sizeBytes: 42 },
        { path: '/demo/RECORDER_002.wav', name: 'RECORDER_002.wav', sizeBytes: 84 },
      ]
    },
    async importAudio(request, onProgress) {
      requests.push(structuredClone(request))
      const item = items[importIndex++]!
      const progress: IngestProgress = {
        jobId: `urn:uuid:019c0000-0000-7000-8000-${String(importIndex).padStart(12, '0')}`,
        stage: 'ready',
        completedSteps: 8,
        totalSteps: 8,
        percent: 100,
        message: 'Preserved and ready.',
        warnings: [],
      }
      onProgress(progress)
      return {
        itemId: item.id,
        assetId: item.audioAssets[0]!.id,
        itemSidecar: serializeItemSidecar(item),
        sidecarPath: `/tmp/Cesta Library/sidecars/items/${importIndex}.json`,
        originalPath: `/tmp/Cesta Library/objects/${importIndex}.wav`,
        originalSha256: item.audioAssets[0]!.sha256,
        artifacts: [],
        job: { id: progress.jobId, state: 'complete', stage: 'ready', progressPercent: 100 },
        warnings: [],
      }
    },
  }
}

describe('Cesta library prototype', () => {
  it('opens without credentials and retains optional attribution after reload', async () => {
    const user = userEvent.setup()
    const storage = installMemoryStorage()
    storage.removeItem(LOCAL_ATTRIBUTION_KEY)
    const props = {
      repository: new InMemoryItemRepository(cloneSeedItems()),
      workspace: seedWorkspace,
      projects: seedProjects,
      activities: seedActivities,
      users: seedUsers,
    }
    const view = render(<CestaApp {...props} />)
    expect(await screen.findByRole('heading', { name: 'Library' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Sign in' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Log out' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Attribution' }))
    const name = await screen.findByLabelText('Attribution name (optional)')
    await user.clear(name)
    await user.type(name, 'Field listener')
    expect(document.querySelector('input[type=email], input[type=password]')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save attribution' }))
    expect(await screen.findByText('Attribution saved.')).toBeInTheDocument()
    const saved = JSON.parse(storage.getItem(LOCAL_ATTRIBUTION_KEY)!)
    expect(saved.displayName).toBe('Field listener')
    expect(saved).not.toHaveProperty('email')
    expect(saved).not.toHaveProperty('session')
    view.unmount()
    render(<CestaApp {...props} />)
    expect(await screen.findByRole('heading', { name: 'Attribution' })).toBeInTheDocument()
    expect(screen.getByText('Field listener')).toBeInTheDocument()
  })

  it('durably flushes a cleared note on pagehide without repeated revisions', async () => {
    const user = userEvent.setup()
    const storage = installMemoryStorage()
    const props = {
      repository: new InMemoryItemRepository(cloneSeedItems()),
      workspace: seedWorkspace,
      projects: seedProjects,
      activities: seedActivities,
      users: seedUsers,
    }
    const view = render(<CestaApp {...props} />)
    await user.click((await screen.findAllByRole('button', { name: 'Notes' }))[0]!)
    fireEvent.change(await screen.findByLabelText('Note content'), { target: { value: '' } })
    fireEvent(window, new Event('pagehide'))
    const read = () => JSON.parse(storage.getItem('cesta.ui.workstation.state.v0.3')!)
    const saved = read().notes[0]
    expect(saved.body).toBe('')
    fireEvent(window, new Event('pagehide'))
    expect(read().notes[0].revision).toBe(saved.revision)
    view.unmount()
    render(<CestaApp {...props} />)
    await user.click((await screen.findAllByRole('button', { name: 'Notes' }))[0]!)
    expect(await screen.findByLabelText('Note content')).toHaveValue('')
  })

  it('surfaces repository startup failures and can retry without hanging on the loader', async () => {
    const user = userEvent.setup()
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    })
    class RecoveringRepository extends InMemoryItemRepository {
      private attempts = 0

      override async list() {
        this.attempts += 1
        if (this.attempts === 1) throw new Error('Archive index is temporarily unavailable.')
        return super.list()
      }
    }
    render(
      <CestaApp
        repository={new RecoveringRepository(cloneSeedItems())}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
      />,
    )

    expect(await screen.findByRole('heading', { name: 'Archive unavailable' })).toBeInTheDocument()
    expect(screen.getByText('Archive index is temporarily unavailable.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('heading', { name: 'Library' })).toBeInTheDocument()
  })

  it('provides a skip link and traps then restores focus for the capture dialog', async () => {
    const user = userEvent.setup()
    renderApp()
    const newItem = await screen.findByRole('button', { name: 'New item' })
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute(
      'href',
      '#cesta-main-content',
    )

    await user.click(newItem)
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await waitFor(() => expect(title).toHaveFocus())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(newItem).toHaveFocus()
  })

  it('browses and filters the shared seed archive', async () => {
    const user = userEvent.setup()
    renderApp()

    expect(await screen.findByRole('heading', { name: 'Library' })).toBeInTheDocument()
    expect(screen.getByText('8 items')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cesta' })).not.toBeInTheDocument()
    expect(screen.queryByText('Local workspace')).not.toBeInTheDocument()

    const kindFilter = screen.getByLabelText('Composition')
    await user.click(within(kindFilter).getByRole('button', { name: 'Listening' }))

    expect(screen.getByText('2 items')).toBeInTheDocument()
    expect(screen.getByText('Under the ceiba after rain')).toBeInTheDocument()
    expect(screen.queryByText('Morning bells from the plaza')).not.toBeInTheDocument()
  })

  it('opens the selected aggregate in the editor without flattening its listening records', async () => {
    const user = userEvent.setup()
    renderApp()

    await user.click(await screen.findByRole('button', { name: 'Open item' }))

    expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveValue(
      'Water channel beside the market',
    )
    expect(screen.getByRole('tab', { name: 'Listen' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Notes' })).toBeInTheDocument()
  })

  it('restores section navigation through browser Back', async () => {
    const user = userEvent.setup()
    renderApp()
    await screen.findByRole('heading', { name: 'Library' })
    await user.click(screen.getByRole('button', { name: 'Notes' }))
    expect(await screen.findByRole('heading', { name: 'Notes' })).toBeInTheDocument()
    expect(new URL(window.location.href).searchParams.get('view')).toBe('notes')
    window.history.back()
    expect(await screen.findByRole('heading', { name: 'Library' })).toBeInTheDocument()
  })

  it('keeps an unsaved Item draft when section navigation is cancelled', async () => {
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      renderApp()
      await user.click(await screen.findByRole('button', { name: 'Open item' }))
      const title = screen.getByRole('textbox', { name: 'Title' })
      await user.clear(title)
      await user.type(title, 'Uncommitted title')
      await user.click(screen.getByRole('button', { name: 'Projects' }))
      expect(title).toHaveValue('Uncommitted title')
      expect(confirm).toHaveBeenCalled()
      confirm.mockReturnValue(true)
      await user.click(screen.getByRole('button', { name: 'Projects' }))
      expect(await screen.findByRole('heading', { name: 'Projects' })).toBeInTheDocument()
    } finally {
      confirm.mockRestore()
    }
  })

  it('saves, compares, renders, and bypasses versioned non-destructive edits', async () => {
    const user = userEvent.setup()
    const sourceItems = cloneSeedItems()
    const repository = new InMemoryItemRepository(sourceItems)
    render(
      <CestaApp
        repository={repository}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        projectTemplates={seedProjectTemplates}
        users={seedUsers}
        localLibrary={previewController()}
        demoMediaBaseUrl="/demo"
      />,
    )

    await user.click(await screen.findByRole('button', { name: 'Open item' }))
    await user.click(await screen.findByRole('tab', { name: 'Edit' }))
    expect(
      await screen.findByRole('heading', { name: 'Edit recipe' }, { timeout: 3_000 }),
    ).toBeInTheDocument()

    const gain = screen.getByLabelText('Gain (dB)')
    fireEvent.change(gain, { target: { value: '-3' } })
    await user.click(screen.getByRole('button', { name: 'Save recipe' }))
    await waitFor(() =>
      expect((screen.getByLabelText('Active version') as HTMLSelectElement).value).toContain(
        'urn:uuid:',
      ),
    )

    fireEvent.change(screen.getByLabelText('Gain (dB)'), { target: { value: '-6' } })
    await user.click(screen.getByRole('button', { name: 'Save new version' }))
    expect(await screen.findByRole('heading', { name: 'Compare versions' })).toBeInTheDocument()
    const comparison = screen.getByLabelText('Compare active draft with')
    await user.selectOptions(comparison, within(comparison).getAllByRole('option')[1]!)
    expect(await screen.findByText('Gain -3 dB')).toBeInTheDocument()
    expect(screen.getAllByText('Gain -6 dB').length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Render derivative' }))
    expect(await screen.findByText(/Edited derivative is ready/)).toBeInTheDocument()
    expect(await screen.findByText('Derivative rendered and validated.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const bypass = screen.getByRole('checkbox', { name: /Bypass edit/ })
    await user.click(bypass)
    expect(bypass).toBeChecked()

    const saved = (await repository.list()).find((item) => item.editRecipes?.length)
    const sourceItem = sourceItems.find((item) => item.id === saved?.id)!
    const originalChecksum = sourceItem.audioAssets[0]!.sha256
    expect(saved?.editRecipes?.map((recipe) => recipe.version)).toEqual([1, 2])
    expect(saved?.audioAssets.at(-1)).toMatchObject({
      role: 'edited_derivative',
      sourceAssetId: sourceItem.audioAssets[0]!.id,
      editRecipeId: saved?.editRecipes?.[1]?.id,
    })
    expect(saved?.audioAssets[0]?.sha256).toBe(originalChecksum)
  })

  it('compares separate listening records without merging their accounts', async () => {
    const user = userEvent.setup()
    renderApp()

    await user.click(await screen.findByRole('button', { name: 'Open item' }))
    await user.click(screen.getByRole('button', { name: 'Compare records' }))

    const comparison = screen.getByRole('region', { name: 'Compare records' })
    expect(
      within(comparison).getByRole('heading', { name: 'Listening constellation' }),
    ).toBeInTheDocument()
    expect(within(comparison).getByRole('columnheader', { name: 'Ana Torres' })).toBeInTheDocument()
    expect(within(comparison).getByRole('columnheader', { name: 'Luis Mejía' })).toBeInTheDocument()
    expect(within(comparison).getByRole('rowheader', { name: 'Time ranges' })).toBeInTheDocument()
    expect(within(comparison).getByText('00:15.100–00:23.200')).toBeInTheDocument()
  })

  it('adds a third attributed listening with a time-coded annotation', async () => {
    const user = userEvent.setup()
    const repository = new InMemoryItemRepository(cloneSeedItems())
    render(
      <CestaApp
        repository={repository}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
        demoMediaBaseUrl="/demo"
      />,
    )

    await user.click(await screen.findByRole('button', { name: 'Open item' }))
    await user.click(screen.getByRole('button', { name: 'Add listening' }))

    const dialog = screen.getByRole('dialog', { name: 'Add listening' })
    await user.selectOptions(within(dialog).getByLabelText('Author profile'), seedUsers[2]!.actorId)
    await user.type(
      within(dialog).getByLabelText('Listening note'),
      'The market voices gather briefly around one metallic strike.',
    )
    await user.clear(within(dialog).getByLabelText('Listening place'))
    await user.type(within(dialog).getByLabelText('Listening place'), 'Studio A')
    await user.click(within(dialog).getByRole('checkbox', { name: 'Heard' }))
    await user.click(within(dialog).getByRole('button', { name: 'Add annotation' }))
    await user.clear(within(dialog).getByLabelText('Annotation 1 Start time'))
    await user.type(within(dialog).getByLabelText('Annotation 1 Start time'), '00:32.400')
    await user.type(within(dialog).getByLabelText('Annotation 1 End time'), '00:35.950')
    await user.type(
      within(dialog).getByLabelText('Annotation note'),
      'Voices cross the foreground.',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Add listening' }))

    expect(
      await screen.findByText('The market voices gather briefly around one metallic strike.'),
    ).toBeInTheDocument()
    expect(screen.getByText('00:32.400–00:35.950')).toBeInTheDocument()
    const saved = await repository.get(cloneSeedItems()[0]!.id)
    expect(saved?.listeningRecords).toHaveLength(3)
    expect(saved?.listeningRecords[2]?.authorIdentityId).toBe(seedUsers[2]?.actorId)
    expect(saved?.listeningRecords[2]?.annotations[0]).toMatchObject({
      startMs: 32_400,
      endMs: 35_950,
      epistemicStatus: 'heard',
    })
  })

  it('edits a locally owned human account as a linked additive revision', async () => {
    const user = userEvent.setup()
    const source = cloneSeedItems()
    const item = source[0]!
    const original = item.listeningRecords.find(
      (record) => record.authorIdentityId === item.ownerUserId,
    )!
    original.title = 'Ejercicio de escucha · Aube'
    original.listenedAt = {
      local: '2026-05-08T09:35:39',
      timeZone: 'Asia/Tokyo',
      utc: '2026-05-08T00:35:39.000Z',
      confirmed: true,
      source: 'user',
    }
    const repository = new InMemoryItemRepository(source)
    render(
      <CestaApp
        repository={repository}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
        demoMediaBaseUrl="/demo"
      />,
    )

    await user.click(await screen.findByRole('button', { name: 'Open item' }))
    await user.click(screen.getByRole('button', { name: 'Edit Ana Torres' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit listening record' })
    const note = within(dialog).getByLabelText('Listening note')
    await user.clear(note)
    await user.type(note, 'A later local account that keeps the earlier version intact.')
    await user.click(within(dialog).getByRole('button', { name: 'Save listening record' }))

    expect(
      await screen.findByText('A later local account that keeps the earlier version intact.'),
    ).toBeInTheDocument()
    const saved = await repository.get(item.id)
    expect(saved?.listeningRecords.find((record) => record.id === original.id)?.body).toBe(
      original.body,
    )
    expect(saved?.listeningRecords.at(-1)).toMatchObject({
      title: original.title,
      listenedAt: original.listenedAt,
      target: original.target,
      revisesRecordId: original.id,
      authorship: 'human',
      revision: original.revision + 1,
    })
  })

  it('keeps machine accounts immutable in the list and prevents false heard selection', async () => {
    const user = userEvent.setup()
    const items = cloneSeedItems()
    const base = items[0]!
    const machine = {
      ...base.listeningRecords[0]!,
      id: createStableId(Date.parse('2026-08-11T12:00:00.000Z')),
      authorIdentityId: seedUsers[0]!.id,
      actorKind: 'agent' as const,
      authorship: 'machine' as const,
      body: 'A machine-measured event that remains immutable.',
      epistemicSummary: ['measured' as const],
      agentProvenance: {
        model: 'fixture-listener',
        modelVersion: '1.0.0',
        providerOrRuntime: 'local-test',
        harness: 'Cesta UI test',
        executedAt: '2026-08-11T12:00:00.000Z',
      },
      statements: [],
      annotations: [],
      createdAt: '2026-08-11T12:00:00.000Z',
      updatedAt: '2026-08-11T12:00:00.000Z',
      revision: 1,
    }
    items[0] = addListeningRecord(base, machine)
    render(
      <CestaApp
        repository={new InMemoryItemRepository(items)}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
        demoMediaBaseUrl="/demo"
      />,
    )

    await user.click(await screen.findByRole('button', { name: 'Open item' }))
    const machineRow = screen
      .getByText('A machine-measured event that remains immutable.')
      .closest('article')!
    expect(within(machineRow).getByText('machine record')).toBeInTheDocument()
    expect(within(machineRow).queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument()
    expect(
      within(machineRow).queryByRole('button', { name: 'Remove listening' }),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Add listening' }))
    const dialog = screen.getByRole('dialog', { name: 'Add listening' })
    await user.selectOptions(within(dialog).getByLabelText('Actor kind'), 'agent')
    expect(within(dialog).queryByRole('checkbox', { name: 'Heard' })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Add annotation' }))
    const annotationStatus = within(dialog).getAllByLabelText('Epistemic status').at(-1)!
    expect(annotationStatus).toHaveValue('inferred')
    expect(
      within(annotationStatus).queryByRole('option', { name: 'Heard' }),
    ).not.toBeInTheDocument()
  })

  it('keeps a listening-only Item functional without an audio placeholder', async () => {
    const user = userEvent.setup()
    renderApp()

    await user.click(
      await screen.findByRole('button', { name: 'Select Under the ceiba after rain' }),
    )
    await user.click(screen.getByRole('button', { name: 'Open item' }))

    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Under the ceiba after rain')
    expect(screen.queryByRole('button', { name: 'Seek audio waveform' })).not.toBeInTheDocument()
    expect(document.querySelector('audio')).toBeNull()
    expect(screen.getByText('A listening record can stand on its own.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Add listening' }))
    const dialog = screen.getByRole('dialog', { name: 'Add listening' })
    expect(within(dialog).getByRole('button', { name: 'Add annotation' })).toBeDisabled()
    expect(
      within(dialog).getByText('This listening-only Item has no audio timeline to annotate.'),
    ).toBeInTheDocument()
  })

  it('starts without an Activity and shows the effective Private audience', async () => {
    const user = userEvent.setup()
    renderApp()
    await user.click((await screen.findAllByRole('button', { name: 'New item' }))[0]!)
    const form = within(screen.getByRole('dialog'))
    const visibility = form.getByRole('combobox', { name: 'Visibility' })
    const activity = form.getByRole('combobox', { name: 'Activity' })
    expect(activity).toHaveValue('')
    await user.selectOptions(activity, 'Market walk 01')
    await user.selectOptions(visibility, 'private')
    expect(visibility).toHaveAccessibleDescription(/keeps your Private choice/)
    await user.selectOptions(activity, '')
    expect(visibility).not.toHaveAccessibleDescription(/keeps your Private choice/)
    expect(visibility).toHaveAccessibleDescription(/Item summary/)
    await user.selectOptions(visibility, 'project')
    expect(visibility).not.toHaveAccessibleDescription()
  })

  it('opens the independent listening capture flow', async () => {
    const user = userEvent.setup()
    renderApp()

    const newItemButtons = await screen.findAllByRole('button', { name: 'New item' })
    await user.click(newItemButtons[0]!)

    expect(screen.getByRole('dialog', { name: 'New listening note' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Listening note' })).toHaveAttribute(
      'data-selected',
      'true',
    )
  })

  it('runs the bounded local import interaction through a controller', async () => {
    const user = userEvent.setup()
    render(
      <CestaApp
        repository={new InMemoryItemRepository(cloneSeedItems())}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
        localLibrary={previewController()}
      />,
    )

    await user.click(await screen.findByRole('button', { name: 'Import audio' }))
    expect(await screen.findByRole('heading', { name: 'Import audio' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Choose WAV/ }))
    expect(screen.getByText('ANTIOQUIA_001_BWF.wav')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Preserve and import' }))

    expect(await screen.findByText('100%')).toBeInTheDocument()
    expect(
      screen.getByText('MediaInfo unavailable in this controlled preview.'),
    ).toBeInTheDocument()
    const drawer = screen.getByRole('dialog', { name: 'Import audio' })
    expect(within(drawer).getByRole('button', { name: 'Open item' })).toBeEnabled()
  })

  it('imports a recorder folder under one walk while retaining per-file title exceptions', async () => {
    const user = userEvent.setup()
    const requests: IngestRequest[] = []
    render(
      <CestaApp
        repository={new InMemoryItemRepository(cloneSeedItems())}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        projectTemplates={seedProjectTemplates}
        users={seedUsers}
        localLibrary={batchPreviewController(requests)}
      />,
    )

    await user.click(await screen.findByRole('button', { name: 'Import audio' }))
    await user.click(screen.getByRole('button', { name: /Choose recorder folder/ }))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Activity / walk'), seedIds.activityMarket)
    await user.clear(screen.getByLabelText('Title for RECORDER_002.wav'))
    await user.type(screen.getByLabelText('Title for RECORDER_002.wav'), 'Courtyard exception')
    await user.click(screen.getByRole('button', { name: 'Preserve and import 2 files' }))

    expect(await screen.findByRole('heading', { name: '2 imported' })).toBeInTheDocument()
    expect(requests).toHaveLength(2)
    expect(requests.every((request) => request.activityId === seedIds.activityMarket)).toBe(true)
    expect(requests[1]?.title).toBe('Courtyard exception')
    // A fully successful batch offers a plain close; Review exceptions only
    // appears when something failed.
    expect(screen.queryByRole('button', { name: 'Review exceptions' })).not.toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!)
    await user.click(screen.getAllByRole('button', { name: 'Inbox' })[0]!)
    expect(await screen.findByRole('heading', { name: 'Inbox' })).toBeInTheDocument()
  })

  it('bulk edits incomplete records without replacing untouched metadata', async () => {
    const user = userEvent.setup()
    const repository = new InMemoryItemRepository(cloneSeedItems())
    render(
      <CestaApp
        repository={repository}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        projectTemplates={seedProjectTemplates}
        users={seedUsers}
      />,
    )

    const inboxButtons = await screen.findAllByRole('button', { name: 'Inbox' })
    await user.click(inboxButtons[0]!)
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'Select Railway crossing before noon for bulk editing',
      }),
    )
    await user.type(screen.getByLabelText('Add tags'), 'milestone-six')
    await user.selectOptions(screen.getByLabelText('Consent'), 'granted')
    await user.click(screen.getByRole('button', { name: 'Apply metadata' }))

    await waitFor(async () => {
      const saved = await repository.get(seedIds.itemRail)
      expect(saved?.tags).toContain('milestone-six')
      expect(saved?.rights.consentStatus).toBe('granted')
      expect(saved?.title).toBe('Railway crossing before noon')
    })
  })

  it('configures bilingual project labels and submission requirements', async () => {
    const user = userEvent.setup()
    render(
      <CestaApp
        repository={new InMemoryItemRepository(cloneSeedItems())}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        projectTemplates={seedProjectTemplates}
        users={seedUsers}
      />,
    )

    const projectButtons = await screen.findAllByRole('button', { name: 'Projects' })
    await user.click(projectButtons[0]!)
    await user.click((await screen.findAllByRole('button', { name: 'Configure template' }))[0]!)
    const drawer = screen.getByRole('dialog', { name: 'Project template configuration' })
    const title = within(drawer).getByLabelText('Title · English')
    await user.clear(title)
    await user.type(title, 'Waters and communities')
    await user.selectOptions(within(drawer).getByLabelText('Activity requirement'), 'submission')
    await user.click(within(drawer).getByRole('button', { name: 'Save configuration' }))

    expect(
      await screen.findByRole('heading', { name: 'Waters and communities' }),
    ).toBeInTheDocument()
  })

  it('creates custom Project Template fields and offers Activities in both surfaces', async () => {
    const user = userEvent.setup()
    renderApp()

    // Activities is a navigable surface (listening-workstation.md) AND stays
    // embedded in the Inbox workflow. The former not-in-document guard only
    // ever passed vacuously during the async loading screen.
    const navigation = within(
      await screen.findByRole('complementary', { name: 'Primary navigation' }),
    )
    expect(navigation.getByRole('button', { name: 'Activities' })).toBeInTheDocument()
    await user.click(navigation.getByRole('button', { name: 'Inbox' }))
    expect(await screen.findByRole('heading', { name: 'Activities' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New activity' })).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: 'Projects' })[0]!)
    await user.click((await screen.findAllByRole('button', { name: 'Configure template' }))[0]!)
    const drawer = screen.getByRole('dialog', { name: 'Project template configuration' })
    await user.type(within(drawer).getByLabelText('New field · English'), 'Weather conditions')
    await user.type(
      within(drawer).getByLabelText('Nuevo campo · Español'),
      'Condiciones climáticas',
    )
    await user.click(within(drawer).getByRole('button', { name: 'Add field' }))
    expect(within(drawer).getByText('custom:weather-conditions')).toBeInTheDocument()
    await user.click(within(drawer).getByRole('button', { name: 'Save configuration' }))
  })

  it('opens the workstation, archive, study, and settings destinations from the sidebar', async () => {
    const user = userEvent.setup()
    renderApp()

    const navigation = within(
      await screen.findByRole('complementary', { name: 'Primary navigation' }),
    )

    await user.click(navigation.getByRole('button', { name: 'Home' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Compose listening situations' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Digital Listening Workstation')).toBeInTheDocument()

    await user.click(navigation.getByRole('button', { name: 'Sounds' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Sounds' })).toBeInTheDocument()
    expect(screen.getByLabelText('Search sounds archive')).toBeInTheDocument()

    await user.click(navigation.getByRole('button', { name: 'Listening' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Listening records' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Listening filters' })).toBeInTheDocument()

    await user.click(navigation.getByRole('button', { name: 'Study' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Study' })).toBeInTheDocument()
    expect(screen.getByLabelText('Search for study')).toBeInTheDocument()

    await user.click(navigation.getByRole('button', { name: 'Settings' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 2, name: 'Operational overview' }),
    ).toBeInTheDocument()
  })

  it('composes text, listening, sound, and coded silence and shares Composer notes with Notes', async () => {
    const user = userEvent.setup()
    renderApp()

    const navigation = within(
      await screen.findByRole('complementary', { name: 'Primary navigation' }),
    )
    await user.click(navigation.getByRole('button', { name: 'Composer' }))
    expect(await screen.findByLabelText('Composition title')).toHaveValue(
      'Recorrido de aguas y alturas',
    )

    expect(screen.getByLabelText('Text timeline')).toBeInTheDocument()
    expect(screen.getByLabelText('Listening timeline')).toBeInTheDocument()
    expect(screen.getByLabelText('Sound timeline')).toBeInTheDocument()
    expect(screen.getByText('3 tracks')).toBeInTheDocument()
    expect(screen.getByText(/1 coded silences/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Coded silence' }))
    expect(screen.getByText(/2 coded silences/)).toBeInTheDocument()

    const archiveTypes = screen.getByRole('tablist', { name: 'Archive types' })
    await user.click(within(archiveTypes).getByRole('tab', { name: 'Notes' }))
    await user.type(screen.getByLabelText('New note title'), 'Threshold memory')
    await user.type(
      screen.getByLabelText('New note text'),
      'A memory of pressure dropping at the threshold.',
    )
    await user.click(screen.getByRole('button', { name: 'Create & add' }))
    expect(screen.getByRole('button', { name: /^Threshold memory 00:00 ·/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Showcase' }))
    expect(screen.getByText('A memory of pressure dropping at the threshold.')).toBeInTheDocument()
    expect(
      screen.getByText('A composed interval for attending to the absence of sound.'),
    ).toBeInTheDocument()
    expect(screen.getByText('0 audible sources')).toBeInTheDocument()
    expect(screen.getByText('0 open channels')).toBeInTheDocument()

    await user.click(navigation.getByRole('button', { name: 'Notes' }))
    const notesArchive = await screen.findByRole('complementary', { name: 'Notes' })
    await user.click(within(notesArchive).getByRole('button', { name: /Threshold memory/ }))
    expect(screen.getByLabelText('Note title')).toHaveValue('Threshold memory')
    expect(screen.getByLabelText('Note content')).toHaveValue(
      'A memory of pressure dropping at the threshold.',
    )
  })

  it('builds layered Composer sequences and opens persistent Markdown Notes', async () => {
    const user = userEvent.setup()
    renderApp()

    await user.click((await screen.findAllByRole('button', { name: 'Composer' }))[0]!)
    expect(await screen.findByLabelText('Composition title')).toHaveValue(
      'Recorrido de aguas y alturas',
    )
    expect(screen.getByLabelText('Composer mode')).toBeInTheDocument()
    expect(screen.getByLabelText('Horizontal zoom')).toBeInTheDocument()
    expect(screen.getByLabelText('Snap grid')).toHaveValue('0.5')

    const channelMute = screen.getByRole('button', { name: 'Mute Sound' })
    expect(channelMute).toHaveAttribute('aria-pressed', 'false')
    await user.click(channelMute)
    expect(channelMute).toHaveAttribute('aria-pressed', 'true')
    await user.click(channelMute)

    const channelVolume = screen.getByLabelText('Volume Sound')
    fireEvent.change(channelVolume, { target: { value: '-4' } })
    expect(channelVolume).toHaveValue('-4')
    const channelPan = screen.getByLabelText('Pan Sound')
    fireEvent.change(channelPan, { target: { value: '0.35' } })
    expect(channelPan).toHaveValue('0.35')

    await user.click(screen.getByRole('button', { name: '+ Vol · Add volume point to Sound' }))
    expect(screen.getByRole('button', { name: /Volume automation, 00:00/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Sound track' }))
    expect(screen.getByLabelText('Sound 2 timeline')).toBeInTheDocument()
    expect(screen.getByLabelText('Volume Sound 2')).toBeInTheDocument()
    expect(screen.getByText('4 tracks')).toBeInTheDocument()

    const waterClip = screen.getByRole('button', {
      name: /Water channel beside the market 00:00 ·/,
    })
    await user.click(waterClip)
    const waterGain = screen.getByLabelText('Gain Water channel beside the market')
    fireEvent.change(waterGain, { target: { value: '-6' } })
    expect(waterGain).toHaveValue(-6)
    fireEvent.pointerDown(waterClip, { button: 0, pointerId: 7, clientX: 100 })
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 130 })
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 130 })
    expect(
      screen.getByRole('button', {
        name: /Water channel beside the market 00:02 ·/,
      }),
    ).toBeInTheDocument()

    const spectrogramButton = screen.getByRole('button', { name: 'Show spectrograms' })
    await user.click(spectrogramButton)
    expect(spectrogramButton).toHaveAttribute('data-selected', 'true')

    await user.click(screen.getByRole('button', { name: 'Showcase' }))
    expect(
      screen.getByText(/plays the sources together and exports their cues/i),
    ).toBeInTheDocument()
    expect(screen.getAllByText('Water channel beside the market').length).toBeGreaterThan(0)

    await user.click(screen.getAllByRole('button', { name: 'Notes' })[0]!)
    expect(((await screen.findByLabelText('Note content')) as HTMLTextAreaElement).value).toContain(
      '# Field notes',
    )
    await user.click(screen.getByRole('button', { name: 'Bold' }))
    expect((screen.getByLabelText('Note content') as HTMLTextAreaElement).value).toContain(
      '**bold text**',
    )
    expect(screen.getByLabelText('Linked project')).toBeInTheDocument()
  })

  it('keeps unsaved workstation edits when the profile is saved', async () => {
    const user = userEvent.setup()
    const storage = installMemoryStorage()
    // Block workstation persistence so any regression that reloads the
    // workstation from storage on identity edits deterministically loses the
    // in-memory edit instead of hiding behind the debounced save.
    const originalSetItem = storage.setItem.bind(storage)
    storage.setItem = (key: string, value: string) => {
      if (key.startsWith('cesta.ui.workstation.state')) {
        throw new DOMException('Storage quota reached.', 'QuotaExceededError')
      }
      originalSetItem(key, value)
    }
    render(
      <CestaApp
        repository={new InMemoryItemRepository(cloneSeedItems())}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
        demoMediaBaseUrl="/demo"
      />,
    )

    await user.click((await screen.findAllByRole('button', { name: 'Notes' }))[0]!)
    const content = (await screen.findByLabelText('Note content')) as HTMLTextAreaElement
    fireEvent.change(content, { target: { value: '# Field notes — still here' } })
    expect(content.value).toBe('# Field notes — still here')

    await user.click(screen.getAllByRole('button', { name: 'Attribution' })[0]!)
    const displayName = await screen.findByLabelText('Attribution name (optional)')
    await user.clear(displayName)
    await user.type(displayName, 'Renamed Admin')
    await user.click(screen.getByRole('button', { name: 'Save attribution' }))
    expect(await screen.findByText('Attribution saved.')).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: 'Notes' })[0]!)
    expect(((await screen.findByLabelText('Note content')) as HTMLTextAreaElement).value).toBe(
      '# Field notes — still here',
    )
  })

  it('surfaces a retained processing failure and removes it after retry succeeds', async () => {
    const user = userEvent.setup()
    const base = previewController()
    let retried = false
    const failedJob: LocalProcessingJob = {
      id: 'urn:uuid:019c0000-0000-7000-8000-000000000099',
      state: 'failed',
      stage: 'inspecting',
      progressPercent: 45,
      attemptCount: 1,
      errorCode: 'tool_unavailable',
      errorMessage: 'The required extractor was unavailable.',
      warnings: [],
      createdAt: '2026-08-10T14:00:00.000Z',
      completedAt: '2026-08-10T14:01:00.000Z',
      sourceName: 'RECORDER_FAILED.wav',
    }
    const controller: LocalLibraryController = {
      ...base,
      async listProcessingJobs() {
        return retried ? [] : [failedJob]
      },
      async retryProcessingJob(_jobId, onProgress) {
        retried = true
        const item = cloneSeedItems()[0]!
        return base.importAudio(
          {
            sourcePath: '/demo/RECORDER_FAILED.wav',
            workspaceId: seedWorkspace.id,
            projectId: item.projectId,
            ownerUserId: item.ownerUserId,
            createdByUserId: item.createdByUserId,
            recordistActorId: seedUsers[0]!.actorId,
            title: item.title,
            language: item.language,
            visibility: item.visibility,
            rights: item.rights,
          },
          onProgress,
        )
      },
    }
    render(
      <CestaApp
        repository={new InMemoryItemRepository(cloneSeedItems())}
        workspace={seedWorkspace}
        projects={seedProjects}
        activities={seedActivities}
        projectTemplates={seedProjectTemplates}
        users={seedUsers}
        localLibrary={controller}
      />,
    )

    const inboxButtons = await screen.findAllByRole('button', { name: 'Inbox' })
    await user.click(inboxButtons[0]!)
    expect(await screen.findByText('RECORDER_FAILED.wav')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(retried).toBe(true)
      expect(screen.queryByText('RECORDER_FAILED.wav')).not.toBeInTheDocument()
    })
  })
})
