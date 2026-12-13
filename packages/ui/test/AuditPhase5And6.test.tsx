import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocalProcessingJob } from '@cesta/client'
import { createStableId, reviseListeningRecord, type Item } from '@cesta/domain'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedProjectTemplates,
  seedUsers,
} from '@cesta/testing'
import { useModalFocusTrap } from '../src/components/useModalFocusTrap.js'
import { InboxView } from '../src/features/inbox/InboxView.js'
import type { BatchRow } from '../src/features/inbox/batch.js'
import { ItemEditor } from '../src/features/item/ItemEditor.js'
import { LibraryView } from '../src/features/library/LibraryView.js'
import { createLiveMeterBus } from '../src/features/recorder/liveMeterBus.js'
import { RecorderLiveMeter } from '../src/features/recorder/RecorderLiveMeter.js'
import { CANONICAL_EXERCISES } from '../src/features/study/canonicalExercises.js'
import { ExerciseRunner } from '../src/features/study/ExerciseRunner.js'
import { actorKindLabel, slugify } from '../src/utils.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Audit Phases 5 & 6 regression coverage', () => {
  it('filters superseded listening annotations from ItemEditor waveform, hides empty attachment strip, and updates Rights warning dynamically', async () => {
    const user = userEvent.setup()
    const base = cloneSeedItems()[0]!
    const originalRecord = base.listeningRecords[0]!
    const originalAsset = base.audioAssets[0]!
    const withAnnotation: Item = {
      ...base,
      attachments: [],
      rights: { ...base.rights, consentStatus: 'granted' },
      listeningRecords: [
        {
          ...originalRecord,
          annotations: [
            {
              id: createStableId(1_723_000_005_001),
              listeningRecordId: originalRecord.id,
              targetAssetId: originalAsset.id,
              startMs: 500,
              endMs: 1500,
              body: 'Superseded annotation marker',
              motivation: 'describing',
              epistemicStatus: 'heard',
              tags: [],
              createdAt: '2026-04-01T12:00:00.000Z',
              updatedAt: '2026-04-01T12:00:00.000Z',
            },
          ],
        },
      ],
    }
    const revised = reviseListeningRecord(
      withAnnotation,
      originalRecord.id,
      {
        title: 'Revised listening',
        body: 'Revised body',
        annotations: [
          {
            id: createStableId(1_723_000_005_002),
            listeningRecordId: originalRecord.id,
            targetAssetId: originalAsset.id,
            startMs: 2000,
            endMs: 3000,
            body: 'Current annotation marker',
            motivation: 'describing',
            epistemicStatus: 'heard',
            tags: [],
            createdAt: '2026-04-02T12:00:00.000Z',
            updatedAt: '2026-04-02T12:00:00.000Z',
          },
        ],
      },
      withAnnotation.revision,
      originalRecord.authorIdentityId,
      new Date('2026-04-02T12:00:00.000Z'),
    )

    const { container } = render(
      <ItemEditor
        item={revised}
        projects={seedProjects}
        activities={seedActivities}
        users={seedUsers}
        currentUser={seedUsers[0]!}
        locale="en"
        mediaBaseUrl="/demo"
        onBack={vi.fn()}
        onSave={async (next) => next}
        onSubmit={async (next) => next}
        onExport={vi.fn()}
      />,
    )

    // Only the current revision's annotation should be plotted on MediaSurface and listed
    expect(container.querySelectorAll('.annotation-region')).toHaveLength(1)
    expect(screen.queryByText(/Superseded annotation marker/i)).toBeNull()
    expect(screen.getByText(/Current annotation marker/i)).toBeInTheDocument()

    // No empty attachment strip when there are no resolved image attachments
    expect(container.querySelector('.attachment-strip')).toBeNull()

    // Rights context field starts non-warning for granted consent, switches to warning for pending
    const railFields = [...container.querySelectorAll('.context-rail .context-field')]
    const rightsContextField = railFields.find((el) => el.textContent?.includes('Rights'))!
    expect(rightsContextField.getAttribute('data-warning')).toBe('false')

    const railRightsSelect = rightsContextField.querySelector('select') as HTMLSelectElement
    await user.selectOptions(railRightsSelect, 'pending')
    expect(rightsContextField.getAttribute('data-warning')).toBe('true')
  })

  it('scopes LibraryView Activity filter by selected Project and styles consent status accurately', async () => {
    const user = userEvent.setup()
    const items = cloneSeedItems()
    const grantedItem: Item = {
      ...items[0]!,
      rights: { ...items[0]!.rights, consentStatus: 'granted' },
    }
    const withdrawnItem: Item = {
      ...items[1]!,
      rights: { ...items[1]!.rights, consentStatus: 'withdrawn' },
    }
    const commonProps = {
      items: [grantedItem, withdrawnItem],
      projects: seedProjects,
      activities: seedActivities,
      users: seedUsers,
      locale: 'en' as const,
      onSelect: vi.fn(),
      onOpen: vi.fn(),
      onNewItem: vi.fn(),
      onImport: vi.fn(async () => undefined),
      onExport: vi.fn(),
    }

    const { container, rerender } = render(
      <LibraryView {...commonProps} selectedId={grantedItem.id} />,
    )

    // Inspector shows Granted without warning-text class for grantedItem
    expect(container.querySelector('.library-inspector .warning-text')).toBeNull()
    expect(screen.getByText('Granted')).toBeInTheDocument()

    // Selecting withdrawnItem shows Withdrawn with warning-text class
    rerender(<LibraryView {...commonProps} selectedId={withdrawnItem.id} />)
    const warningEl = container.querySelector('.library-inspector .warning-text')
    expect(warningEl).not.toBeNull()
    expect(warningEl?.textContent).toBe('Withdrawn')

    // Filtering by a specific project scopes the Activity dropdown to that project's activities
    const projectSelect = screen.getByLabelText('Project') as HTMLSelectElement
    const activitySelect = screen.getByLabelText('Activity') as HTMLSelectElement
    const secondProject = seedProjects[1]!
    await user.selectOptions(projectSelect, secondProject.id)
    const allowedIds = new Set(
      seedActivities.filter((a) => a.projectId === secondProject.id).map((a) => a.id),
    )
    const optionValues = [...activitySelect.options]
      .map((option) => option.value)
      .filter((value) => value !== 'all')
    expect(
      optionValues.every((id) => allowedIds.has(id as (typeof seedActivities)[number]['id'])),
    ).toBe(true)
  })

  it('prunes stale selections, offers standard license choices, and surfaces retry errors in InboxView', async () => {
    const user = userEvent.setup()
    const items = cloneSeedItems().map((item) => ({
      ...item,
      status: 'draft' as const,
    }))
    const failedJob: LocalProcessingJob = {
      id: createStableId(1_723_000_006_001),
      state: 'failed',
      stage: 'inspecting',
      progressPercent: 0,
      attemptCount: 1,
      errorMessage: 'Decoder timeout',
      warnings: [],
      createdAt: '2026-04-01T00:00:00.000Z',
      sourceName: 'walk-01.wav',
    }
    const onBulkUpdate = vi.fn<(rows: BatchRow[]) => Promise<BatchRow[]>>(async () => [])
    const onRetryJob = vi.fn(async () => {
      throw new Error('Queue server offline')
    })

    const { rerender } = render(
      <InboxView
        items={items}
        projects={seedProjects}
        activities={seedActivities}
        templates={seedProjectTemplates}
        jobs={[failedJob]}
        locale="en"
        onOpen={vi.fn()}
        onBulkUpdate={onBulkUpdate}
        onRetryJob={onRetryJob}
        onCreateActivity={vi.fn()}
      />,
    )

    // Select first two pending items
    const checkboxes = screen.getAllByRole('checkbox')
    await user.click(checkboxes[0]!)
    await user.click(checkboxes[1]!)
    expect(screen.getByText(/2 selected/i)).toBeInTheDocument()

    // Remove the first item from pending -> active selection prunes to 1
    rerender(
      <InboxView
        items={[items[1]!]}
        projects={seedProjects}
        activities={seedActivities}
        templates={seedProjectTemplates}
        jobs={[failedJob]}
        locale="en"
        onOpen={vi.fn()}
        onBulkUpdate={onBulkUpdate}
        onRetryJob={onRetryJob}
        onCreateActivity={vi.fn()}
      />,
    )
    expect(screen.getByText(/1 selected/i)).toBeInTheDocument()

    // Retry failed job surfaces error alert instead of swallowing rejection
    await user.click(screen.getByRole('button', { name: /Retry/i }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Queue server offline'))

    // License control is a standard select with LICENSE_IDS + custom option
    const licenseSelect = screen.getByLabelText('License') as HTMLSelectElement
    expect(licenseSelect.tagName).toBe('SELECT')
    await user.selectOptions(licenseSelect, 'CC-BY-4.0')
    await user.click(screen.getByRole('button', { name: /Apply metadata/i }))
    await waitFor(() => expect(onBulkUpdate).toHaveBeenCalledTimes(1))
    expect(onBulkUpdate.mock.calls[0]?.[0]?.map((row) => row.id)).toEqual([items[1]!.id])
  })

  it('guards Cancel in ExerciseRunner when the participant typed draft text', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(
      <ExerciseRunner
        exercise={CANONICAL_EXERCISES[0]!}
        projects={seedProjects}
        items={[]}
        locale="en"
        lexiconIndex={new Map()}
        onClose={onClose}
      />,
    )

    const textarea = document.querySelector('textarea')
    expect(textarea).not.toBeNull()
    await user.type(textarea!, 'Draft listening observation')

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Keep writing' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('skips hidden elements inside useModalFocusTrap when cycling Tab', () => {
    function TestDialog() {
      const ref = useModalFocusTrap<HTMLDivElement>(true, vi.fn())
      return (
        <div ref={ref} role="dialog" tabIndex={-1}>
          <button type="button">Visible first</button>
          <div style={{ display: 'none' }}>
            <button type="button">Hidden display none</button>
          </div>
          <div hidden>
            <button type="button">Hidden attr</button>
          </div>
          <button type="button">Visible last</button>
        </div>
      )
    }

    render(<TestDialog />)
    const first = screen.getByRole('button', { name: 'Visible first' })
    const last = screen.getByRole('button', { name: 'Visible last' })
    last.focus()
    expect(document.activeElement).toBe(last)

    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })

  it('isolates live recorder metering updates inside RecorderLiveMeter without re-rendering parent', () => {
    const bus = createLiveMeterBus()
    let parentRenders = 0

    function ParentWrapper() {
      parentRenders += 1
      return (
        <RecorderLiveMeter
          locale="en"
          phase="monitoring"
          format="wav"
          channels={1}
          sampleRate={48_000}
          limit={undefined}
          space={undefined}
          calibration={null}
          meterBus={bus}
          getSession={() => null}
        />
      )
    }

    render(<ParentWrapper />)
    expect(parentRenders).toBe(1)

    act(() => {
      bus.emit({
        rmsDbfs: [-18.5],
        peakDbfs: [-6.2],
        rmsADbfs: -20.1,
        clip: [false],
        recordedFrames: 4096,
      })
    })

    expect(screen.getByText(/[−-]6\.2 dBFS/)).toBeInTheDocument()
    expect(parentRenders).toBe(1)
  })

  it('exports canonical slugify and actorKindLabel from utils', () => {
    expect(slugify('Río Atrato · 01: Dawn!')).toBe('rio-atrato-01-dawn')
    expect(actorKindLabel('agent', 'en')).toBe('Machine / agent')
    expect(actorKindLabel('hybrid', 'es')).toBe('Híbrido')
  })
})
