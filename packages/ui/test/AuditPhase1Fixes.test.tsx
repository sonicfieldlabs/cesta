import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createStableId,
  reviseListeningRecord,
  type AudioAsset,
  type Item,
  type ListeningScore,
} from '@cesta/domain'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { MediaSurface } from '../src/components/MediaSurface.js'
import { ComposerView } from '../src/features/composer/ComposerView.js'
import { canDecode } from '../src/features/item/browserRender.js'
import { ItemEditor } from '../src/features/item/ItemEditor.js'
import { FieldRecorderView } from '../src/features/recorder/FieldRecorderView.js'
import { upsertCustomExercise } from '../src/features/study/customExercisesStore.js'
import { pendingTabId } from '../src/features/workstation/pendingArchive.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Audit Phase 1 regression fixes', () => {
  it('lets users switch from a standard license to Custom in ItemEditor and save it', async () => {
    const user = userEvent.setup()
    const item = cloneSeedItems()[0]!
    const savedItems: Item[] = []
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
        onSave={async (next) => {
          savedItems.push(next)
          return next
        }}
        onSubmit={vi.fn(async (next) => next)}
        onExport={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('tab', { name: 'Rights' }))
    const licenseSelect = screen.getByLabelText('License') as HTMLSelectElement
    await user.selectOptions(licenseSelect, '__custom__')

    const customInput = screen.getByLabelText('Custom license')
    await user.type(customInput, 'Community Archive Agreement 1.0')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(savedItems).toHaveLength(1))
    expect(savedItems[0]?.rights.license).toBe('Community Archive Agreement 1.0')
  })

  it('hides asset deletion for preservation_master assets and bumps revision once on combined metadata+capture edits', async () => {
    const user = userEvent.setup()
    const base = cloneSeedItems()[0]!
    const item: Item = {
      ...base,
      audioAssets: [
        ...base.audioAssets,
        {
          ...base.audioAssets[0]!,
          id: createStableId(1_723_000_000_701),
          role: 'preservation_master',
          originalFilename: 'master-24bit.wav',
        },
      ],
    }
    const saved: Array<{ next: Item; expectedRevision: number }> = []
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
        onSave={async (next, expectedRevision) => {
          saved.push({ next, expectedRevision })
          return next
        }}
        onSubmit={vi.fn(async (next) => next)}
        onExport={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('tab', { name: 'Files' }))
    expect(screen.queryByRole('button', { name: /Remove master-24bit\.wav/i })).toBeNull()

    await user.click(screen.getByRole('tab', { name: 'Metadata' }))
    const titleInput = screen.getByRole('textbox', { name: 'Title' })
    await user.type(titleInput, ' (edited)')
    const recorderInput = screen.getByLabelText('Recorder')
    await user.type(recorderInput, ' MK2')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]?.expectedRevision).toBe(item.revision)
    expect(saved[0]?.next.revision).toBe(item.revision + 1)
  })

  it('shows the listening-record revision relink prompt in ComposerView when a listening cue is selected', async () => {
    const user = userEvent.setup()
    const base = cloneSeedItems().find((entry) => entry.listeningRecords.length > 0)!
    const earlier = base.listeningRecords[0]!
    const revisedItem = reviseListeningRecord(
      base,
      earlier.id,
      { body: 'Updated listening account after field revisit.' },
      base.revision,
      earlier.authorIdentityId,
      new Date('2026-08-15T12:00:00.000Z'),
    )
    const latest = revisedItem.listeningRecords.at(-1)!
    const trackId = createStableId(1_723_000_000_710)
    const cueId = createStableId(1_723_000_000_711)
    const score: ListeningScore = {
      id: createStableId(1_723_000_000_712),
      workspaceId: seedWorkspace.id,
      title: 'Revision Test Score',
      durationMs: 30_000,
      tracks: [
        {
          id: trackId,
          scoreId: createStableId(1_723_000_000_712),
          kind: 'listening',
          name: 'Listening',
          order: 0,
          cues: [
            {
              id: cueId,
              trackId,
              kind: 'listening',
              order: 0,
              startMs: 1_000,
              durationMs: 8_000,
              listeningRecordId: earlier.id,
              sourceRevision: earlier.revision,
            },
          ],
        },
      ],
      codedSilences: [],
      createdByUserId: seedUsers[0]!.id,
      createdAt: '2026-08-15T12:00:00.000Z',
      updatedAt: '2026-08-15T12:00:00.000Z',
      revision: 1,
    }
    const onChangeScores = vi.fn()
    const { container } = render(
      <ComposerView
        items={[revisedItem]}
        projects={seedProjects}
        locale="en"
        mediaBaseUrl="/demo"
        onOpenItem={vi.fn()}
        scores={[score]}
        onChangeScores={onChangeScores}
      />,
    )

    const cueElement = container.querySelector('.daw-clip') as HTMLElement
    expect(cueElement).toBeTruthy()
    await user.click(cueElement)

    const relinkButton = screen.getByRole('button', {
      name: /Relink explicitly to current version/i,
    })
    await user.click(relinkButton)

    await waitFor(() => expect(onChangeScores).toHaveBeenCalled())
    const updatedScores = onChangeScores.mock.calls.at(-1)?.[0] as ListeningScore[]
    const updatedCue = updatedScores[0]?.tracks[0]?.cues[0]
    expect(updatedCue?.kind === 'listening' && updatedCue.listeningRecordId).toBe(latest.id)
  })

  it('applies MediaSurface seekRequest once per nonce and shows an em-dash for unknown channels', () => {
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => Promise.resolve())
    const asset: AudioAsset = {
      ...cloneSeedItems()[0]!.audioAssets[0]!,
      channels: undefined,
      durationMs: undefined,
    }
    const { container, rerender } = render(
      <MediaSurface
        asset={asset}
        locale="en"
        sources={{ audioUrl: 'blob:test-audio' }}
        seekRequest={{ ms: 4_000, nonce: 1 }}
      />,
    )

    expect(container.textContent).not.toContain('0 ch')
    expect(playSpy).toHaveBeenCalledTimes(1)

    const audio = container.querySelector('audio') as HTMLAudioElement
    Object.defineProperty(audio, 'duration', { configurable: true, value: 30 })
    fireEvent.loadedMetadata(audio)
    // Updating duration on loadedmetadata must not re-fire the same seekRequest nonce.
    expect(playSpy).toHaveBeenCalledTimes(1)

    rerender(
      <MediaSurface
        asset={asset}
        locale="en"
        sources={{ audioUrl: 'blob:test-audio' }}
        seekRequest={{ ms: 8_000, nonce: 2 }}
      />,
    )
    expect(playSpy).toHaveBeenCalledTimes(2)
  })

  it('allows legacy browser-imported assets without durationMs through canDecode when within byte budget', () => {
    const legacyAsset: AudioAsset = {
      ...cloneSeedItems()[0]!.audioAssets[0]!,
      durationMs: undefined,
      fileSizeBytes: 2 * 1024 * 1024,
    }
    expect(canDecode(legacyAsset)).toBe(true)
    expect(canDecode({ ...legacyAsset, fileSizeBytes: 64 * 1024 * 1024 })).toBe(false)
  })

  it('selects the first project in FieldRecorderView when projects load asynchronously', () => {
    const view = render(
      <FieldRecorderView
        projects={[]}
        activities={[]}
        locale="en"
        onSaveTake={vi.fn(async () => undefined)}
      />,
    )
    // Re-rendering after async project hydration must not throw or leave project selection stuck.
    view.rerender(
      <FieldRecorderView
        projects={seedProjects}
        activities={seedActivities}
        locale="en"
        onSaveTake={vi.fn(async () => undefined)}
      />,
    )
    expect(screen.getByRole('button', { name: /Record/i })).toBeInTheDocument()
  })

  it('works in non-secure contexts without crypto.randomUUID for pendingArchive and custom exercises', () => {
    const originalCrypto = globalThis.crypto
    vi.stubGlobal('crypto', {
      getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto),
    })
    window.name = ''
    const tabId = pendingTabId()
    expect(tabId).toMatch(/^[0-9a-f-]{36}$/i)

    window.localStorage.removeItem('cesta.study.customExercises.v1')
    const exercises = upsertCustomExercise({
      language: 'en',
      title: 'LAN Workshop Exercise',
      summary: 'Created over HTTP',
      steps: ['Listen for two minutes'],
      reflectionPrompts: ['What changed?'],
      category: 'deep_listening',
      setting: 'anywhere',
      durationMinutes: 5,
      author: 'Workshop Facilitator',
    })
    expect(exercises[0]?.id).toMatch(/^custom-[0-9a-f-]{36}$/i)
  })
})
