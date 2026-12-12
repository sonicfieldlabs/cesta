import 'fake-indexeddb/auto'
import { useEffect } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate } from '@cesta/i18n'
import { seedActivities, seedProjects } from '@cesta/testing'
import { useAppNavigation } from '../src/app/useAppNavigation.js'
import { FieldRecorderView } from '../src/features/recorder/FieldRecorderView.js'
import { FieldRecorderSession } from '../src/features/recorder/recorderEngine.js'
import {
  deleteStoredTake,
  listRecoverableTakes,
  listStoredTakes,
} from '../src/features/recorder/takeStore.js'

/**
 * The recorder flow in a DOM: the view, the real session and the real IndexedDB take store, with
 * only the microphone and the AudioWorklet replaced (the test plays the worklet's side).
 * Implemented and unit-tested; a phone run is still part of the release gate.
 */

const t = (key: Parameters<typeof translate>[1]) => translate('en', key)

class FakePort {
  onmessage: ((event: { data: unknown }) => void) | null = null
  posted: unknown[] = []
  postMessage(message: unknown) {
    this.posted.push(message)
  }
  emit(data: unknown) {
    this.onmessage?.({ data })
  }
}

let ports: FakePort[] = []

function pcm(frames: number, fill: number): ArrayBuffer {
  const chunk = new Int16Array(new ArrayBuffer(frames * 2))
  chunk.fill(fill)
  return chunk.buffer
}

beforeEach(() => {
  ports = []
  vi.spyOn(FieldRecorderSession.prototype, 'openMonitor').mockImplementation(async function (
    this: FieldRecorderSession,
  ) {
    const port = new FakePort()
    ports.push(port)
    const internals = this as unknown as {
      stream: unknown
      micLabel: string
      context: unknown
      workletNode: unknown
      handleWorkletMessage(data: unknown): void
    }
    internals.stream = { getTracks: () => [] }
    internals.micLabel = 'Synthetic mic'
    internals.context = { sampleRate: 8_000, close: async () => undefined }
    internals.workletNode = { port, disconnect: () => undefined }
    port.onmessage = ({ data }) => internals.handleWorkletMessage(data)
    return { micLabel: 'Synthetic mic', sampleRate: 8_000 }
  })
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  await vi.waitFor(async () => expect((await listStoredTakes()).some((t) => t.writer)).toBe(false))
  for (const take of await listRecoverableTakes()) await deleteStoredTake(take)
})

/** The recorder inside the app's navigation guard, with a way to try leaving it. */
function RecorderPage() {
  const navigation = useAppNavigation('en')
  const { setSection } = navigation
  useEffect(() => setSection('recorder'), [setSection])
  return (
    <>
      <button type="button" onClick={() => navigation.navigate('library')}>
        Go to Library
      </button>
      <output aria-label="Section">{navigation.section}</output>
      <FieldRecorderView
        projects={seedProjects}
        activities={seedActivities}
        locale="en"
        onSaveTake={vi.fn().mockResolvedValue(undefined)}
        onBusyChange={navigation.setRecorderBusy}
      />
    </>
  )
}

describe('recorder flow', () => {
  it('records, holds the leave guard, stops into review and announces each phase', async () => {
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const first = render(<RecorderPage />)

    const record = screen.getByRole('button', { name: t('recordFromMicrophone') })
    record.focus()
    await user.keyboard('{Enter}')
    await screen.findByRole('button', { name: t('stopRecording') })
    expect(screen.getByText(t('recorderStatusRecording'))).toHaveAttribute('role', 'status')
    // Keyboard focus follows the transport instead of falling back to the page.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: t('stopRecording') })),
    )

    const port = ports.at(-1)!
    act(() => {
      port.emit({ type: 'chunk', data: pcm(4_000, 120), frames: 4_000 })
      port.emit({ type: 'chunk', data: pcm(4_000, -120), frames: 4_000 })
    })

    // Leaving while recording asks first; refusing keeps the recorder open.
    await user.click(screen.getByRole('button', { name: 'Go to Library' }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(screen.getByLabelText('Section')).toHaveTextContent('recorder')

    await user.type(screen.getByRole('textbox', { name: t('recorderMarkerNote') }), 'owl{Enter}')
    expect(screen.getByText(/^owl at \d\d:\d\d/)).toHaveAttribute('role', 'status')

    await user.click(screen.getByRole('button', { name: t('stopRecording') }))
    await waitFor(() => expect(port.posted.at(-1)).toEqual({ type: 'stop' }))
    act(() => port.emit({ type: 'stopped', recordedFrames: 8_000 }))

    const heading = await screen.findByRole('heading', { name: t('reviewAndSaveTake') })
    expect(screen.getByText(t('recorderStatusReview'))).toBeInTheDocument()
    expect(document.activeElement).toBe(heading)

    // A stopped take that is not saved still holds the guard.
    confirm.mockClear()
    await user.click(screen.getByRole('button', { name: 'Go to Library' }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(screen.getByLabelText('Section')).toHaveTextContent('recorder')
    const title = screen.getByRole('textbox', { name: t('title') })
    await user.clear(title)
    await user.type(title, 'Wetlands')
    await user.type(screen.getByRole('textbox', { name: t('listeningNote') }), 'private notes')
    const marker = screen.getByDisplayValue('owl')
    await user.type(marker, ' call')
    await user.click(screen.getByRole('button', { name: /discard/i }))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('unsaved'))
    expect(screen.getByDisplayValue('Wetlands')).toBeInTheDocument()
    first.unmount()
    await vi.waitFor(async () =>
      expect((await listRecoverableTakes())[0]?.review?.title).toBe('Wetlands'),
    )
    render(<RecorderPage />)
    await user.click(await screen.findByRole('button', { name: t('recover') }))
    expect(await screen.findByDisplayValue('owl call')).toBeInTheDocument()
    expect(screen.getByDisplayValue('private notes')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Wetlands')).toBeInTheDocument()
  })

  it('stays idle on denial and allows a clean retry', async () => {
    vi.mocked(FieldRecorderSession.prototype.openMonitor).mockRejectedValueOnce(
      new DOMException('denied', 'NotAllowedError'),
    )
    const start = vi.spyOn(FieldRecorderSession.prototype, 'startRecording')
    const user = userEvent.setup()
    render(<RecorderPage />)
    const button = screen.getByRole('button', { name: t('recordFromMicrophone') })
    await user.click(button)
    expect(await screen.findByText(/Microphone permission/)).toBeInTheDocument()
    expect(start).not.toHaveBeenCalled()
    await user.click(button)
    expect(await screen.findByRole('button', { name: t('stopRecording') })).toBeInTheDocument()
  })

  it('offers an interrupted take again after a reload and rebuilds it from the stored chunks', async () => {
    const user = userEvent.setup()
    const first = render(<RecorderPage />)
    await user.click(screen.getByRole('button', { name: t('recordFromMicrophone') }))
    await screen.findByRole('button', { name: t('stopRecording') })
    const port = ports.at(-1)!
    act(() => port.emit({ type: 'chunk', data: pcm(8_000, 64), frames: 8_000 }))
    await waitFor(async () =>
      expect((await listStoredTakes()).find((t) => t.status === 'recording')).toMatchObject({
        status: 'recording',
        totalFrames: 8_000,
      }),
    )

    // The tab goes away mid-take: no stop reaches the worklet.
    expect((await listRecoverableTakes()).filter((t) => t.status === 'recording')).toHaveLength(0)
    first.unmount()
    await waitFor(async () =>
      expect((await listRecoverableTakes()).some((t) => t.status === 'recording')).toBe(true),
    )
    render(<RecorderPage />)

    await screen.findByRole('heading', { name: t('unsavedTakes') })
    expect(screen.getByText(/Synthetic mic/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: t('recover') }))

    await screen.findByRole('heading', { name: t('reviewAndSaveTake') })
    expect(screen.getByText(t('takeRecoveredFromItsLocalCopy'))).toBeInTheDocument()
    expect(screen.getByText('00:01')).toBeInTheDocument()
  })
})
