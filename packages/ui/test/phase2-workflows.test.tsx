import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Item, MediaAttachment } from '@cesta/domain'
import { seedActivities, seedItems, seedProjects, seedUsers } from '@cesta/testing'
import { AttachmentsPanel } from '../src/features/item/AttachmentsPanel.js'
import { AudioRecipeEditor } from '../src/features/item/AudioRecipeEditor.js'
import { computeEqCurveDb, EQ_PRESETS, isEqActive } from '../src/features/item/audioEq.js'
import { ItemEditor } from '../src/features/item/ItemEditor.js'
import { formatItemCredit } from '../src/features/item/itemCredit.js'
import { MiniPlayer } from '../src/playback/MiniPlayer.js'
import { playbackStore } from '../src/playback/playbackStore.js'

afterEach(() => {
  playbackStore.stop()
  cleanup()
})

describe('Phase 2 UI workflows', () => {
  it('renders AttachmentsPanel gallery, lightbox, reordering, and cover selection', async () => {
    const user = userEvent.setup()
    const item = seedItems[0]!
    const attachments: MediaAttachment[] = [
      {
        id: 'urn:uuid:019c0000-0000-7000-8000-000000000701',
        itemId: item.id,
        kind: 'image',
        originalFilename: 'valley.jpg',
        storageUri: 'browser-idb://urn:uuid:019c0000-0000-7000-8000-000000000701',
        mimeType: 'image/jpeg',
        fileSizeBytes: 51_200,
        sha256: 'a'.repeat(64),
        width: 1200,
        height: 800,
        caption: 'Early fog',
        altText: 'Mist in the trees',
        isCover: true,
        order: 0,
        visibility: 'public',
        createdAt: '2026-08-09T14:00:00.000Z',
      },
      {
        id: 'urn:uuid:019c0000-0000-7000-8000-000000000702',
        itemId: item.id,
        kind: 'sketch',
        originalFilename: 'soundmap.png',
        storageUri: 'browser-idb://urn:uuid:019c0000-0000-7000-8000-000000000702',
        mimeType: 'image/png',
        fileSizeBytes: 24_000,
        sha256: 'b'.repeat(64),
        order: 1,
        visibility: 'project',
        createdAt: '2026-08-09T14:05:00.000Z',
      },
    ]
    const onUpdate = vi.fn().mockResolvedValue(undefined)
    const onReorder = vi.fn().mockResolvedValue(undefined)
    const onRemove = vi.fn().mockResolvedValue(undefined)
    const onAddFiles = vi.fn().mockResolvedValue(undefined)

    render(
      <AttachmentsPanel
        attachments={attachments}
        locale="en"
        resolveUrl={(att) => `https://example.test/${att.originalFilename}`}
        onAddFiles={onAddFiles}
        onUpdate={onUpdate}
        onRemove={onRemove}
        onReorder={onReorder}
      />,
    )

    expect(screen.getByText('valley.jpg')).toBeInTheDocument()
    expect(screen.getByText('soundmap.png')).toBeInTheDocument()

    // Promote second image to cover
    await user.click(screen.getByRole('button', { name: /Set as cover/i }))
    expect(onUpdate).toHaveBeenCalledWith(attachments[1]!.id, { isCover: true })

    // Reorder first attachment right
    const moveRightButtons = screen.getAllByRole('button', { name: 'Move right' })
    await user.click(moveRightButtons[0]!)
    expect(onReorder).toHaveBeenCalledWith([attachments[1]!.id, attachments[0]!.id])

    // Open Lightbox on first image and close via Escape
    await user.click(screen.getByRole('button', { name: /View full size: valley\.jpg/i }))
    expect(screen.getByRole('dialog', { name: 'Early fog' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('edits tags, companion metadata, full rights, and copies archival credit in ItemEditor', async () => {
    const user = userEvent.setup()
    const item = structuredClone(seedItems[0]!)
    let savedItem: Item | undefined
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    render(
      <ItemEditor
        item={item}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
        currentUser={seedUsers[0]!}
        locale="en"
        onBack={() => undefined}
        onSave={async (next) => {
          savedItem = next
          return next
        }}
        onSubmit={async (next) => next}
        onExport={() => undefined}
      />,
    )

    // Copy credit from header
    await user.click(screen.getByRole('button', { name: /Copy credit/i }))
    expect(writeText).toHaveBeenCalledWith(formatItemCredit(item, seedProjects, seedUsers, 'en'))

    // Edit companion metadata + tags
    await user.click(screen.getByRole('tab', { name: 'Metadata' }))
    await user.selectOptions(screen.getByLabelText('Recording category'), 'bioacoustics')
    await user.selectOptions(screen.getByLabelText('Acoustic environment'), 'natural')
    const tagInput = screen.getByPlaceholderText('Add tag and press Enter')
    await user.type(tagInput, 'dawn-chorus{Enter}')
    expect(screen.getByText('dawn-chorus')).toBeInTheDocument()

    // Edit rights tab
    await user.click(screen.getByRole('tab', { name: 'Rights' }))
    const holderInput = screen.getByLabelText('Rights holder')
    await user.clear(holderInput)
    await user.type(holderInput, 'Cauca Sound Collective')
    await user.selectOptions(screen.getByLabelText('Download policy'), 'preview_only')

    // Save changes
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(savedItem).toBeDefined())
    expect(savedItem?.recordingCategory).toBe('bioacoustics')
    expect(savedItem?.acousticEnvironment).toBe('natural')
    expect(savedItem?.tags).toContain('dawn-chorus')
    expect(savedItem?.rights.rightsHolder).toBe('Cauca Sound Collective')
    expect(savedItem?.rights.downloadPolicy).toBe('preview_only')
  })

  it('configures 5-stage parametric EQ presets in AudioRecipeEditor and computes accurate curve', async () => {
    const user = userEvent.setup()
    const item = structuredClone(seedItems[0]!)
    const original = item.audioAssets[0]!
    let savedItem: Item | undefined

    // Verify deterministic EQ curve math directly
    const voiceEq = EQ_PRESETS.voice()
    expect(isEqActive(voiceEq)).toBe(true)
    const freqs = new Float32Array([30, 2800, 18_000])
    const curve = computeEqCurveDb(voiceEq, freqs, 48_000)
    expect(curve[0]!).toBeLessThan(-10) // High-pass attenuates 30 Hz
    expect(curve[1]!).toBeGreaterThan(2) // +3 dB peaking boost near 2.8 kHz
    expect(curve[2]!).toBeLessThan(-5) // Low-pass attenuates 18 kHz

    render(
      <AudioRecipeEditor
        item={item}
        original={original}
        userId={seedUsers[0]!.id}
        locale="en"
        onSave={async (next) => {
          savedItem = next
          return next
        }}
      />,
    )

    await user.click(screen.getByRole('button', { name: /5-band EQ/i }))
    expect(screen.getByRole('dialog', { name: 'Parametric EQ' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Wind cut' }))
    await user.click(screen.getByRole('button', { name: 'Close' }))

    expect(screen.getByText('EQ active')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Save recipe/i }))
    await waitFor(() => expect(savedItem).toBeDefined())
    const savedRecipe = savedItem?.editRecipes?.at(-1)
    expect(savedRecipe?.operations.some((op) => op.type === 'eq')).toBe(true)
  })

  it('manages global playback queue and MiniPlayer navigation across views', async () => {
    const user = userEvent.setup()
    const onOpenItem = vi.fn()
    const onShowOnMap = vi.fn()

    const first = {
      itemId: seedItems[0]!.id,
      assetId: seedItems[0]!.audioAssets[0]!.id,
      title: 'Dawn chorus in Jericó',
      subtitle: 'Project A',
      audioUrl: 'https://example.test/one.wav',
      durationMs: 12_000,
      hasLocation: true,
    }
    const second = {
      itemId: seedItems[1]!.id,
      assetId: seedItems[0]!.audioAssets[0]!.id,
      title: 'Evening rain on tin roof',
      subtitle: 'Project A',
      audioUrl: 'https://example.test/two.wav',
      durationMs: 24_000,
      hasLocation: false,
    }

    render(<MiniPlayer locale="en" onOpenItem={onOpenItem} onShowOnMap={onShowOnMap} />)
    expect(screen.queryByLabelText('Now playing')).not.toBeInTheDocument()

    playbackStore.playTrack(first, [first, second])
    expect(await screen.findByText('Dawn chorus in Jericó')).toBeInTheDocument()
    expect(screen.getByText(/1\/2 in queue/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Open item/i }))
    expect(onOpenItem).toHaveBeenCalledWith(first.itemId)

    await user.click(screen.getByRole('button', { name: /Show on map/i }))
    expect(onShowOnMap).toHaveBeenCalledWith(first.itemId)

    await user.click(screen.getByRole('button', { name: 'Next track' }))
    expect(await screen.findByText('Evening rain on tin roof')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Show on map/i })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Close player' }))
    expect(screen.queryByLabelText('Now playing')).not.toBeInTheDocument()
  })
})
