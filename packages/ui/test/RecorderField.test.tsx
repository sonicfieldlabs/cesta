import { StrictMode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RecorderField, type RecordedTake } from '../src/features/create/RecorderField.js'

class StubMediaRecorder {
  static instances: StubMediaRecorder[] = []
  static isTypeSupported(mimeType: string) {
    return mimeType === 'audio/webm;codecs=opus'
  }

  state: 'inactive' | 'recording' = 'inactive'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly mimeType: string

  constructor(_stream: MediaStream, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType ?? 'audio/webm'
    StubMediaRecorder.instances.push(this)
  }

  start() {
    this.state = 'recording'
  }

  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['fake-audio-bytes'], { type: 'audio/webm' }) })
    this.onstop?.()
  }
}

const stubTracks = [{ stop: vi.fn() }]

beforeEach(() => {
  StubMediaRecorder.instances = []
  vi.stubGlobal('MediaRecorder', StubMediaRecorder)
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({ getTracks: () => stubTracks }) as unknown as MediaStream),
    },
  })
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: () => 'blob:stub',
    revokeObjectURL: () => undefined,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('microphone recorder', () => {
  it('starts again after StrictMode effect rehearsal and a completed take', async () => {
    const user = userEvent.setup()
    const captured: RecordedTake[] = []
    render(
      <StrictMode>
        <RecorderField
          locale="en"
          onCapture={(take) => captured.push(take)}
          onDiscard={() => undefined}
        />
      </StrictMode>,
    )

    await user.click(screen.getByRole('button', { name: /record from microphone/i }))
    await waitFor(() => expect(StubMediaRecorder.instances).toHaveLength(1))
    await user.click(screen.getByRole('button', { name: /stop recording/i }))
    await waitFor(() => expect(captured).toHaveLength(1))
    await user.click(screen.getByRole('button', { name: /record from microphone/i }))
    await waitFor(() => expect(StubMediaRecorder.instances).toHaveLength(2))
    await user.click(screen.getByRole('button', { name: /stop recording/i }))
    await waitFor(() => expect(captured).toHaveLength(2))
  })

  it('reports unsupported recorder formats before requesting microphone access', async () => {
    vi.spyOn(StubMediaRecorder, 'isTypeSupported').mockReturnValue(false)
    const user = userEvent.setup()
    const getUserMedia = navigator.mediaDevices.getUserMedia
    render(<RecorderField locale="en" onCapture={() => undefined} onDiscard={() => undefined} />)
    await user.click(screen.getByRole('button', { name: /record from microphone/i }))
    expect(screen.getByRole('alert')).toHaveTextContent(/not available in this browser/i)
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('releases the microphone and restores the start action if recording cannot start', async () => {
    class FailingMediaRecorder extends StubMediaRecorder {
      override start() {
        throw new Error('device unavailable')
      }
    }
    vi.stubGlobal('MediaRecorder', FailingMediaRecorder)
    const user = userEvent.setup()
    render(<RecorderField locale="en" onCapture={() => undefined} onDiscard={() => undefined} />)
    await user.click(screen.getByRole('button', { name: /record from microphone/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/recording failed/i)
    expect(screen.getByRole('button', { name: /record from microphone/i })).toBeEnabled()
    expect(stubTracks[0]!.stop).toHaveBeenCalled()
  })

  it('captures a take with its start time and audio bytes', async () => {
    const user = userEvent.setup()
    const captured: RecordedTake[] = []
    render(
      <RecorderField
        locale="en"
        onCapture={(take) => captured.push(take)}
        onDiscard={() => undefined}
      />,
    )

    await user.click(screen.getByRole('button', { name: /record from microphone/i }))
    await waitFor(() => expect(StubMediaRecorder.instances).toHaveLength(1))
    expect(screen.getByRole('button', { name: /stop recording/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /stop recording/i }))

    await waitFor(() => expect(captured).toHaveLength(1))
    const take = captured[0]!
    expect(take.file.name).toMatch(/^cesta-recording-\d{8}-\d{6}\.webm$/)
    expect(take.file.size).toBeGreaterThan(0)
    expect(take.startedAt.getTime()).toBeLessThanOrEqual(Date.now())
    // The microphone stream must be released once the take is closed.
    expect(stubTracks[0]!.stop).toHaveBeenCalled()
  })

  it('reports a denied microphone instead of failing silently', async () => {
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => {
          throw new DOMException('denied', 'NotAllowedError')
        }),
      },
    })

    render(<RecorderField locale="en" onCapture={() => undefined} onDiscard={() => undefined} />)
    await user.click(screen.getByRole('button', { name: /record from microphone/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/permission was not granted/i)
  })

  it('releases the microphone when unmounted while the permission prompt is pending', async () => {
    const user = userEvent.setup()
    const trackStop = vi.fn()
    let resolveStream: ((stream: MediaStream) => void) | undefined
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(
          () =>
            new Promise<MediaStream>((resolve) => {
              resolveStream = resolve
            }),
        ),
      },
    })

    const { unmount } = render(
      <RecorderField locale="en" onCapture={() => undefined} onDiscard={() => undefined} />,
    )
    await user.click(screen.getByRole('button', { name: /record from microphone/i }))
    unmount()
    resolveStream!({ getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream)

    await waitFor(() => expect(trackStop).toHaveBeenCalled())
    expect(StubMediaRecorder.instances).toHaveLength(0)
  })

  it('offers the recorded take for review and lets it be discarded', async () => {
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const discard = vi.fn()
    const take: RecordedTake = {
      file: new File(['bytes'], 'cesta-recording-20260810-120000.webm', { type: 'audio/webm' }),
      startedAt: new Date('2026-08-10T12:00:00Z'),
      durationMs: 65_000,
      mimeType: 'audio/webm',
    }

    render(
      <RecorderField locale="en" take={take} onCapture={() => undefined} onDiscard={discard} />,
    )

    expect(screen.getByText(take.file.name)).toBeInTheDocument()
    expect(screen.getByText(/01:05/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /discard and record again/i }))
    expect(discard).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: /discard and record again/i }))
    expect(discard).toHaveBeenCalledOnce()
    confirm.mockRestore()
  })
})
