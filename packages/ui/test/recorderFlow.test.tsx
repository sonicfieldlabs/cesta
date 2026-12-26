import 'fake-indexeddb/auto'
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate } from '@cesta/i18n'
import { seedActivities, seedProjects } from '@cesta/testing'
import { useAppNavigation } from '../src/app/useAppNavigation.js'
import { FieldRecorderView } from '../src/features/recorder/FieldRecorderView.js'
import { getMicCalibration, saveMicCalibration } from '../src/features/recorder/levels.js'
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
let inputGain = 1
const originalGeolocation = Object.getOwnPropertyDescriptor(navigator, 'geolocation')

function pcm(frames: number, fill: number): ArrayBuffer {
  const chunk = new Int16Array(new ArrayBuffer(frames * 2))
  chunk.fill(fill)
  return chunk.buffer
}

beforeEach(() => {
  ports = []
  inputGain = 1
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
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
    const track = {
      readyState: 'live',
      enabled: true,
      muted: false,
      getSettings: () => ({ volume: inputGain }),
    }
    internals.stream = { getTracks: () => [], getAudioTracks: () => [track] }
    internals.micLabel = 'Synthetic mic'
    internals.context = { state: 'running', sampleRate: 8_000, close: async () => undefined }
    internals.workletNode = { port, disconnect: () => undefined }
    port.onmessage = ({ data }) => internals.handleWorkletMessage(data)
    return { micLabel: 'Synthetic mic', sampleRate: 8_000 }
  })
})

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.removeItem('cesta.recorder.calibrations.v1')
  if (originalGeolocation) Object.defineProperty(navigator, 'geolocation', originalGeolocation)
  else Reflect.deleteProperty(navigator, 'geolocation')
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
    const item = screen.getByLabelText(t('captureItemVisibility'))
    const recordAudience = screen.getByLabelText(t('captureRecordVisibility'))
    expect(item).toHaveValue('private')
    expect(recordAudience).toHaveValue('private')
    await user.selectOptions(item, 'project')
    expect(recordAudience).toHaveValue('private')
    await user.selectOptions(recordAudience, 'project')
    await user.selectOptions(screen.getByLabelText(t('activity')), seedActivities[0]!.id)
    expect(item).toHaveValue('private')
    expect(recordAudience).toHaveValue('private')
    await user.selectOptions(item, 'project')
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
    expect(screen.getByLabelText(t('captureItemVisibility'))).toHaveValue('project')
    expect(screen.getByLabelText(t('captureRecordVisibility'))).toHaveValue('private')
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

function recorder(onSaveTake = vi.fn().mockResolvedValue(undefined)) {
  return render(
    <FieldRecorderView
      projects={seedProjects}
      activities={seedActivities}
      locale="en"
      onSaveTake={onSaveTake}
    />,
  )
}

const button = (key: Parameters<typeof translate>[1]) =>
  screen.getByRole('button', { name: t(key) })

async function recordAndStop() {
  fireEvent.click(button('recordFromMicrophone'))
  await screen.findByRole('button', { name: t('stopRecording') })
  const port = ports.at(-1)!
  act(() => port.emit({ type: 'chunk', data: pcm(8_000, 100), frames: 8_000 }))
  fireEvent.click(button('stopRecording'))
  await waitFor(() => expect(port.posted.at(-1)).toEqual({ type: 'stop' }))
  act(() => port.emit({ type: 'stopped', recordedFrames: 8_000 }))
  await screen.findByRole('heading', { name: t('reviewAndSaveTake') })
}

function gps() {
  const getCurrentPosition = vi.fn<Geolocation['getCurrentPosition']>()
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  })
  const timestamp = Date.parse('2026-01-02T03:04:05Z')
  return {
    fix(index: number) {
      act(() =>
        getCurrentPosition.mock.calls[index]![0]({
          timestamp,
          coords: { latitude: 1, longitude: -2, accuracy: 3 },
        } as GeolocationPosition),
      )
    },
    fail(index: number) {
      act(() => getCurrentPosition.mock.calls[index]![1]?.({ code: 1 } as GeolocationPositionError))
    },
  }
}

describe('recorder GPS review', () => {
  it('saves only the fix whose position, time, and accuracy are displayed', async () => {
    const source = gps()
    const save = vi.fn().mockResolvedValue(undefined)
    recorder(save)
    await recordAndStop()
    fireEvent.click(button('useCurrentLocation'))
    expect(button('recorderSaveToLibrary')).toBeDisabled()
    source.fix(0)
    expect(screen.getByText(/1\.00000, -2\.00000/)).toHaveTextContent(/±3 m.*2026/)
    fireEvent.click(button('recorderSaveToLibrary'))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          coordinates: { lat: 1, lng: -2, accuracyM: 3, capturedAt: '2026-01-02T03:04:05.000Z' },
        }),
      ),
    )
  })

  it('excludes the previous fix after a denied retry and supports explicit removal', async () => {
    const source = gps()
    const save = vi.fn().mockResolvedValue(undefined)
    recorder(save)
    await recordAndStop()
    fireEvent.click(button('useCurrentLocation'))
    source.fix(0)
    fireEvent.click(button('recorderRemoveLocation'))
    expect(screen.queryByText(/1\.00000/)).toBeNull()
    fireEvent.click(button('useCurrentLocation'))
    source.fix(1)
    fireEvent.click(button('useCurrentLocation'))
    expect(screen.getByText(/Previous location/)).toHaveTextContent(/excluded from save/)
    source.fail(2)
    expect(screen.getByRole('alert')).toHaveTextContent(t('recorderLocationFailed'))
    fireEvent.click(button('recorderSaveToLibrary'))
    expect(save.mock.calls[0]![0].coordinates).toBeUndefined()
  })

  it('ignores late callbacks after intentional omission, removal and a new take', async () => {
    const source = gps()
    const save = vi.fn().mockResolvedValue(undefined)
    recorder(save)
    await recordAndStop()
    fireEvent.click(button('useCurrentLocation'))
    fireEvent.click(button('recorderSaveWithoutLocation'))
    expect(save.mock.calls[0]![0].coordinates).toBeUndefined()
    await screen.findByRole('button', { name: t('recordFromMicrophone') })
    await recordAndStop()
    fireEvent.click(button('useCurrentLocation'))
    source.fix(0)
    expect(button('recorderSaveToLibrary')).toBeDisabled()
    fireEvent.click(button('recorderRemoveLocation'))
    source.fix(1)
    expect(screen.queryByText(/1\.00000/)).toBeNull()
    fireEvent.click(button('recorderSaveToLibrary'))
    expect(save.mock.calls[1]![0].coordinates).toBeUndefined()
  })
})

const knownCalibration = {
  micLabel: 'Synthetic mic',
  offsetDb: 105,
  referenceSplDb: 94,
  calibratedAt: '2026-01-02T00:00:00Z',
}

async function monitor() {
  saveMicCalibration(knownCalibration)
  const view = recorder()
  fireEvent.click(button('monitorMic'))
  await screen.findByRole('button', { name: t('startRecording') })
  fireEvent.click(button('splCalibration'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  return view
}

function sampleWindow(sample: (i: number) => number = () => 0.1) {
  act(() => {
    for (let i = 0; i < 90; i++) ports.at(-1)!.emit({ type: 'level', rmsA: sample(i) })
  })
}

describe('recorder calibration lifecycle', () => {
  it('keeps the last offset through empty, silent and unstable windows, then accepts a steady source', async () => {
    await monitor()
    const reference = screen.getByLabelText(t('referenceDbSpl'))
    fireEvent.change(reference, { target: { value: '' } })
    fireEvent.click(button('setOffset'))
    expect(screen.getByRole('alert')).toHaveTextContent(/between 1 and 160/)
    expect(button('setOffset')).toBeEnabled()
    fireEvent.change(reference, { target: { value: '94' } })
    for (const sample of [() => 0, (i: number) => (i % 2 ? 0.1 : 0.5)]) {
      fireEvent.click(button('setOffset'))
      sampleWindow(sample)
      act(() => vi.advanceTimersByTime(3000))
      expect(getMicCalibration('Synthetic mic')).toEqual(knownCalibration)
    }
    fireEvent.click(button('setOffset'))
    sampleWindow()
    act(() => vi.advanceTimersByTime(3000))
    expect(getMicCalibration('Synthetic mic')).toMatchObject({ offsetDb: 114, referenceSplDb: 94 })
  })

  it('discards the entire window on an input change, reference edit, hide, cancel, close or unmount', async () => {
    const view = await monitor()
    for (const interrupt of [
      () => {
        inputGain++
      },
      () =>
        fireEvent.change(screen.getByLabelText(t('referenceDbSpl')), { target: { value: '90' } }),
      () => document.dispatchEvent(new Event('visibilitychange')),
      () => fireEvent.click(button('cancel')),
    ]) {
      fireEvent.click(button('setOffset'))
      sampleWindow()
      act(() => {
        interrupt()
        vi.advanceTimersByTime(3000)
      })
      expect(getMicCalibration('Synthetic mic')).toEqual(knownCalibration)
      expect(button('setOffset')).toBeEnabled()
    }
    fireEvent.click(button('setOffset'))
    sampleWindow()
    await act(async () => {
      fireEvent.click(button('closeMic'))
    })
    act(() => vi.advanceTimersByTime(3000))
    expect(getMicCalibration('Synthetic mic')).toEqual(knownCalibration)
    await act(async () => {
      fireEvent.click(button('monitorMic'))
    })
    fireEvent.click(button('setOffset'))
    sampleWindow()
    view.unmount()
    act(() => vi.advanceTimersByTime(3000))
    expect(getMicCalibration('Synthetic mic')).toEqual(knownCalibration)
  })

  it('cannot let a stale timer consume a new window when raw input is switched and restarted', async () => {
    await monitor()
    fireEvent.click(button('setOffset'))
    sampleWindow()
    act(() => vi.advanceTimersByTime(1500))
    await act(async () => {
      fireEvent.click(screen.getByLabelText(t('rawSignalNoAgcNoiseSuppression')))
    })
    expect(ports).toHaveLength(2)
    fireEvent.click(button('setOffset'))
    sampleWindow(() => 0.01)
    act(() => vi.advanceTimersByTime(1500))
    expect(getMicCalibration('Synthetic mic')).toEqual(knownCalibration)
    act(() => vi.advanceTimersByTime(1500))
    expect(getMicCalibration('Synthetic mic')).toMatchObject({ offsetDb: 134 })
  })
})
