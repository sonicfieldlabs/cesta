import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createStableId,
  type AudioAsset,
  type ListeningScore,
  type ParametricEqOperation,
} from '@cesta/domain'
import { cloneSeedItems, seedProjects, seedUsers, seedWorkspace } from '@cesta/testing'
import { birdnetWeek, createMonoResampler } from '../src/features/bioacoustics/birdnetLogic.js'
import { translate } from '@cesta/i18n'
import { createEmptyScore } from '../src/features/composer/composerHelpers.js'
import { ComposerView } from '../src/features/composer/ComposerView.js'
import { mixScore } from '../src/features/composer/scoreClock.js'
import { createDefaultEq, createEqAudioChain } from '../src/features/item/audioEq.js'
import { AudioRecipeEditor } from '../src/features/item/AudioRecipeEditor.js'
import { fadeGain, integratedLoudness } from '../src/features/item/browserRenderCore.js'
import { EqModal } from '../src/features/item/EqModal.js'
import { readPcmWav, readWavLayout } from '../src/features/item/wavReader.js'
import { CAPTURE_WORKLET_SOURCE } from '../src/features/recorder/captureWorkletSource.js'
import {
  FieldRecorderSession,
  selectCompressedRecorderMimeType,
} from '../src/features/recorder/recorderEngine.js'
import { playbackStore } from '../src/playback/playbackStore.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  playbackStore.stop()
})

describe('Phase 2 audio, DSP, recorder, and composer refinements', () => {
  it('uses unity peaking bypass with positive Q and preserves all 6 EQ peaking bands on update', () => {
    const createdNodes: Array<{
      type: BiquadFilterType
      frequency: { value: number }
      gain: { value: number }
      Q: { value: number }
      connect: ReturnType<typeof vi.fn>
      disconnect: ReturnType<typeof vi.fn>
    }> = []
    const fakeContext = {
      sampleRate: 48_000,
      createBiquadFilter: () => {
        const node = {
          type: 'lowpass' as BiquadFilterType,
          frequency: { value: 350 },
          gain: { value: 0 },
          Q: { value: 1 },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }
        createdNodes.push(node)
        return node as unknown as BiquadFilterNode
      },
    } as unknown as BaseAudioContext

    const initial = createDefaultEq()
    const chain = createEqAudioChain(fakeContext, initial, false)
    // 1 HPF + 6 peaking bands + 1 LPF = 8 nodes
    expect(createdNodes).toHaveLength(8)
    // Disabled HPF and LPF use true unity peaking (gain 0, Q 1), never allpass with negative Q.
    expect(createdNodes[0]?.type).toBe('peaking')
    expect(createdNodes[0]?.gain.value).toBe(0)
    expect(createdNodes[0]?.Q.value).toBe(1)
    expect(createdNodes[7]?.type).toBe('peaking')
    expect(createdNodes[7]?.Q.value).toBe(1)

    // Enable HPF/LPF then bypass: Q must return to positive 1 (not stay -3.0103).
    const sixBand: ParametricEqOperation = {
      type: 'eq',
      highpass: { enabled: true, frequencyHz: 120 },
      bands: [
        { enabled: true, frequencyHz: 120, gainDb: -3, q: 1.1 },
        { enabled: true, frequencyHz: 400, gainDb: 2, q: 1.2 },
        { enabled: true, frequencyHz: 1_000, gainDb: -1.5, q: 1.3 },
        { enabled: true, frequencyHz: 2_500, gainDb: 3.5, q: 1.4 },
        { enabled: true, frequencyHz: 6_000, gainDb: 4, q: 1.5 },
        { enabled: true, frequencyHz: 12_000, gainDb: -2, q: 1.6 },
      ],
      lowpass: { enabled: true, frequencyHz: 14_000 },
    }
    chain.update(sixBand, false)
    expect(createdNodes[0]?.type).toBe('highpass')
    expect(createdNodes[0]?.Q.value).toBeLessThan(0)
    // Bands 4, 5, 6 (indices 4, 5, 6 in createdNodes) must all be applied.
    expect(createdNodes[4]?.gain.value).toBe(3.5)
    expect(createdNodes[5]?.gain.value).toBe(4)
    expect(createdNodes[6]?.gain.value).toBe(-2)

    chain.update(sixBand, true)
    expect(createdNodes[0]?.type).toBe('peaking')
    expect(createdNodes[0]?.Q.value).toBe(1)
    expect(createdNodes[0]?.gain.value).toBe(0)
    expect(createdNodes[7]?.type).toBe('peaking')
    expect(createdNodes[7]?.Q.value).toBe(1)
    expect(createdNodes[5]?.gain.value).toBe(0)
    chain.dispose()
  })

  it('keeps EqModal rAF loop running across slider changes without restarting', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 42)
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      arc: vi.fn(),
      fillText: vi.fn(),
    } as unknown as never)

    const analyser = {
      binCount: 128,
      sampleRate: 48_000,
      readPowerDb: vi.fn(),
      dispose: vi.fn(),
    }
    const eq = createDefaultEq()
    const { rerender, unmount } = render(
      <EqModal
        eq={eq}
        bypassed={false}
        locale="en"
        analyser={analyser}
        isPlaying={true}
        onChange={vi.fn()}
        onToggleBypass={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    const initialRafCalls = rafSpy.mock.calls.length
    expect(initialRafCalls).toBeGreaterThanOrEqual(1)
    expect(cancelSpy).toHaveBeenCalledTimes(0)

    rerender(
      <EqModal
        eq={{
          ...eq,
          bands: eq.bands.map((b, i) => (i === 0 ? { ...b, gainDb: 4.5 } : b)),
        }}
        bypassed={false}
        locale="en"
        analyser={analyser}
        isPlaying={true}
        onChange={vi.fn()}
        onToggleBypass={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    // Slider drag must NOT cancel or restart the live rAF loop.
    expect(cancelSpy).toHaveBeenCalledTimes(0)
    expect(rafSpy).toHaveBeenCalledTimes(initialRafCalls)
    unmount()
    expect(cancelSpy).toHaveBeenCalledTimes(initialRafCalls)
  })

  it('cross-clamps overlapping fade-in and fade-out durations in AudioRecipeEditor', async () => {
    const item = cloneSeedItems()[0]!
    const shortOriginal: AudioAsset = { ...item.audioAssets[0]!, durationMs: 1_000 }
    const shortItem = { ...item, audioAssets: [shortOriginal] }
    render(
      <AudioRecipeEditor
        item={shortItem}
        original={shortOriginal}
        userId={seedUsers[0]!.id}
        locale="en"
        mediaBaseUrl="/demo"
        onSave={vi.fn(async (next) => next)}
      />,
    )

    const fadeIn = screen.getByLabelText('Fade in (ms)') as HTMLInputElement
    const fadeOut = screen.getByLabelText('Fade out (ms)') as HTMLInputElement
    fireEvent.change(fadeIn, { target: { value: '700' } })
    fireEvent.change(fadeOut, { target: { value: '600' } })
    expect(Number(fadeIn.value)).toBe(700)
    expect(Number(fadeOut.value)).toBe(300)
  })

  it('matches FFmpeg exp fade curve and computes streaming BS.1770-4 loudness at odd sample rates & 5.1', () => {
    expect(fadeGain(0, 'exp')).toBe(0)
    expect(fadeGain(0.5, 'exp')).toBeCloseTo(Math.pow(0.1, 2.5), 6)
    expect(fadeGain(1, 'exp')).toBe(1)

    // Odd sample rate (11025 Hz where blockLength = 4410 != 4 * step = 4412)
    const rate = 11_025
    const sine = new Float32Array(rate * 3)
    for (let i = 0; i < sine.length; i += 1) {
      sine[i] = Math.sin((2 * Math.PI * 1_000 * i) / rate)
    }
    const loudness = integratedLoudness({ sampleRate: rate, channels: [sine] })
    expect(loudness).not.toBeNull()
    expect(loudness!).toBeCloseTo(-3.01, 0)

    // 5.1 channel weights: LFE (channel index 3) must contribute zero energy.
    const lfeOnly = Array.from({ length: 6 }, (_, ch) =>
      ch === 3 ? sine : new Float32Array(sine.length),
    )
    expect(integratedLoudness({ sampleRate: rate, channels: lfeOnly })).toBeNull()
  })

  it('reads RF64 WAV headers with ds64 64-bit dataSize', async () => {
    const frames = 100
    const dataBytes = frames * 2 // 16-bit mono
    // 12 (RF64/WAVE) + 36 (ds64) + 24 (fmt ) + 8 (data header) + dataBytes
    const buf = new ArrayBuffer(12 + 36 + 24 + 8 + dataBytes)
    const view = new DataView(buf)
    const writeAscii = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i))
    }
    writeAscii(0, 'RF64')
    view.setUint32(4, 0xffffffff, true)
    writeAscii(8, 'WAVE')
    // ds64 chunk
    writeAscii(12, 'ds64')
    view.setUint32(16, 28, true)
    view.setUint32(20, buf.byteLength - 8, true) // riffSize lo
    view.setUint32(24, 0, true) // riffSize hi
    view.setUint32(28, dataBytes, true) // dataSize lo
    view.setUint32(32, 0, true) // dataSize hi
    view.setUint32(36, frames, true) // sampleCount lo
    view.setUint32(40, 0, true)
    view.setUint32(44, 0, true) // tableLength
    // fmt chunk
    writeAscii(48, 'fmt ')
    view.setUint32(52, 16, true)
    view.setUint16(56, 1, true)
    view.setUint16(58, 1, true)
    view.setUint32(60, 48_000, true)
    view.setUint32(64, 96_000, true)
    view.setUint16(68, 2, true)
    view.setUint16(70, 16, true)
    // data chunk with 0xFFFFFFFF marker
    writeAscii(72, 'data')
    view.setUint32(76, 0xffffffff, true)
    for (let i = 0; i < frames; i += 1) view.setInt16(80 + i * 2, 16_384, true)

    const blob = new Blob([buf], { type: 'audio/wav' })
    const layout = await readWavLayout(blob)
    expect(layout).toMatchObject({
      format: 'int',
      channelCount: 1,
      sampleRate: 48_000,
      bitsPerSample: 16,
      dataBytes,
    })
    const pcm = await readPcmWav(blob)
    expect(pcm?.channels[0]).toHaveLength(frames)
    expect(pcm?.channels[0]?.[0]).toBeCloseTo(0.5, 4)
  })

  it('applies smooth half-cosine de-click ramps at coded-silence edges in mixScore', async () => {
    const channelData = new Float32Array(48_000).fill(1.0)
    class FakeOffline {
      async startRendering() {
        return {
          length: channelData.length,
          sampleRate: 48_000,
          numberOfChannels: 1,
          getChannelData: () => channelData,
        }
      }
    }
    vi.stubGlobal('OfflineAudioContext', FakeOffline)

    const score: ListeningScore = {
      id: createStableId(1_723_000_000_801),
      workspaceId: seedWorkspace.id,
      title: 'Silence ramp test',
      durationMs: 1_000,
      tracks: [],
      codedSilences: [
        {
          id: createStableId(1_723_000_000_802),
          scoreId: createStableId(1_723_000_000_801),
          kind: 'coded_silence',
          order: 0,
          label: 'Pause',
          startMs: 200,
          durationMs: 400,
        },
      ],
      createdByUserId: seedUsers[0]!.id,
      createdAt: '2026-08-15T00:00:00.000Z',
      updatedAt: '2026-08-15T00:00:00.000Z',
      revision: 1,
    }
    const mixed = await mixScore(score, vi.fn(), vi.fn(), new AbortController().signal)
    const out = mixed.getChannelData(0)
    const start = Math.round(0.2 * 48_000)
    const end = Math.round(0.6 * 48_000)
    const ramp = 144
    expect(out[start - ramp - 1]).toBe(1)
    expect(out[end + ramp]).toBe(1)
    expect(out.subarray(start, end).every((value) => value === 0)).toBe(true)
    for (let n = 1; n <= ramp; n++) {
      const gain = 0.5 * (1 - Math.cos((Math.PI * n) / (ramp + 1)))
      expect(out[start - n]).toBeCloseTo(gain, 6)
      expect(out[end + n - 1]).toBeCloseTo(gain, 6)
    }
  })

  it.each(['en', 'es'] as const)(
    'labels both score formats and keeps keyboard focus while packing in %s',
    async (locale) => {
      const user = userEvent.setup()
      const score = createEmptyScore([], seedProjects, locale, 1)
      score.title = 'Synthetic ports'
      const filenames: string[] = []
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        filenames.push(this.download)
      })
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      let finish!: (bytes: Uint8Array) => void
      const pack = vi.fn(
        () =>
          new Promise<Uint8Array>((resolve) => {
            finish = resolve
          }),
      )
      render(
        <ComposerView
          locale={locale}
          items={[]}
          projects={seedProjects}
          scores={[score]}
          notes={[]}
          mediaBaseUrl="/demo"
          onOpenItem={vi.fn()}
          onPackage={pack}
        />,
      )
      const json = screen.getByRole('button', { name: translate(locale, 'scoreReferences') })
      const zip = screen.getByRole('button', { name: translate(locale, 'scorePortable') })
      for (const button of [json, zip]) {
        expect(button.textContent).toBeTruthy()
        expect(button.querySelector('svg')).not.toBeNull()
      }
      json.focus()
      await user.keyboard('{Enter}{Tab}')
      expect(zip).toHaveFocus()
      await user.keyboard('{Enter}{Enter}')
      expect(pack).toHaveBeenCalledOnce()
      expect(zip).toHaveFocus()
      expect(zip).toHaveAttribute('aria-busy', 'true')
      finish(new Uint8Array([1, 2, 3]))
      await waitFor(() =>
        expect(filenames).toEqual([
          'synthetic-ports.cesta-score.json',
          'private-synthetic-ports.cesta-score.zip',
        ]),
      )
      expect(zip).toHaveFocus()
      expect(zip).not.toHaveAttribute('aria-busy')
    },
  )

  it('handles Delete shortcut on focused coded silence buttons in ComposerView', async () => {
    const user = userEvent.setup()
    const scoreId = createStableId(1_723_000_000_810)
    const score: ListeningScore = {
      id: scoreId,
      workspaceId: seedWorkspace.id,
      title: 'Keyboard silence delete',
      durationMs: 20_000,
      tracks: [],
      codedSilences: [
        {
          id: createStableId(1_723_000_000_811),
          scoreId,
          kind: 'coded_silence',
          order: 0,
          label: 'Hold breath',
          startMs: 2_000,
          durationMs: 4_000,
        },
      ],
      createdByUserId: seedUsers[0]!.id,
      createdAt: '2026-08-15T00:00:00.000Z',
      updatedAt: '2026-08-15T00:00:00.000Z',
      revision: 1,
    }
    const onChangeScores = vi.fn()
    const { container } = render(
      <ComposerView
        items={cloneSeedItems()}
        projects={seedProjects}
        locale="en"
        mediaBaseUrl="/demo"
        onOpenItem={vi.fn()}
        scores={[score]}
        onChangeScores={onChangeScores}
      />,
    )
    const silenceBtn = container.querySelector('.daw-coded-silence') as HTMLButtonElement
    expect(silenceBtn).toBeTruthy()
    silenceBtn.focus()
    await user.keyboard('{Delete}')
    await waitFor(() => {
      const latest = onChangeScores.mock.calls.at(-1)?.[0] as ListeningScore[] | undefined
      expect(latest?.[0]?.codedSilences).toHaveLength(0)
    })
  })

  it('selects audio/mp4 fallback on Safari, resolves pending stopRecording on close, and keeps worklet lean', async () => {
    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: (mime: string) => mime === 'audio/mp4',
    })
    expect(selectCompressedRecorderMimeType()).toBe('audio/mp4')

    expect(CAPTURE_WORKLET_SOURCE).not.toContain('envMin')
    expect(CAPTURE_WORKLET_SOURCE).not.toContain('aPower')

    // Closing a session while stopRecording is awaiting worklet reply must resolve instead of hanging.
    const session = new FieldRecorderSession({
      onMeter: () => undefined,
      onError: () => undefined,
    })
    const internals = session as unknown as {
      stream: unknown
      context: unknown
      workletNode: unknown
      recordingFormat: 'wav' | 'webm'
      recordingChannels: number
      startedAt: Date
      pcmChunks: Int16Array[]
    }
    internals.stream = { getTracks: () => [] }
    internals.context = { sampleRate: 8_000, close: async () => undefined }
    internals.workletNode = {
      port: { postMessage: vi.fn(), onmessage: null },
      disconnect: vi.fn(),
    }
    internals.recordingFormat = 'wav'
    internals.recordingChannels = 1
    internals.startedAt = new Date()
    internals.pcmChunks = [new Int16Array(800)]

    const stopPromise = session.stopRecording([], null, { replyTimeoutMs: 60_000 })
    // Let stopRecording advance past releaseWakeLock and register stopResolver.
    await Promise.resolve()
    await session.close()
    const take = await stopPromise
    expect(take).not.toBeNull()
    expect(take?.truncated).toBe(true)
  })

  it('keeps playbackStore muted gain at exact 0 on rampIn and suspends AudioContext on pause', () => {
    const suspend = vi.fn().mockResolvedValue(undefined)
    const setValueAtTime = vi.fn()
    const linearRampToValueAtTime = vi.fn()
    const cancelScheduledValues = vi.fn()
    const storeInternals = playbackStore as unknown as {
      audioCtx: AudioContext | null
      gainNode: GainNode | null
      rampIn: () => void
    }
    storeInternals.audioCtx = {
      state: 'running',
      currentTime: 1,
      suspend,
      resume: vi.fn().mockResolvedValue(undefined),
    } as unknown as AudioContext
    storeInternals.gainNode = {
      gain: {
        setValueAtTime,
        linearRampToValueAtTime,
        cancelScheduledValues,
        setTargetAtTime: vi.fn(),
      },
    } as unknown as GainNode

    if (!playbackStore.getSnapshot().muted) playbackStore.toggleMute()
    storeInternals.rampIn()
    expect(setValueAtTime).toHaveBeenCalledWith(0, 1)
    expect(linearRampToValueAtTime).not.toHaveBeenCalled()

    playbackStore.pause()
    expect(suspend).toHaveBeenCalledTimes(1)
    if (playbackStore.getSnapshot().muted) playbackStore.toggleMute()
    storeInternals.audioCtx = null
    storeInternals.gainNode = null
  })

  it('uses BirdNET 4-weeks-per-month calendar and anti-aliasing low-pass when downsampling', () => {
    expect(birdnetWeek(new Date(2026, 0, 1))).toBe(1)
    expect(birdnetWeek(new Date(2026, 5, 15))).toBe(22)
    expect(birdnetWeek(new Date(2026, 9, 15))).toBe(38)
    expect(birdnetWeek(new Date(2026, 10, 30))).toBe(44)
    expect(birdnetWeek(new Date(2026, 11, 31))).toBe(48)

    // 96 kHz -> 48 kHz: a 38 kHz ultrasonic tone aliases into 10 kHz without LPF,
    // but must be strongly attenuated by our 4th-order Butterworth anti-aliasing filter.
    const rate = 96_000
    const length = 9_600
    const ultrasonic = new Float32Array(length)
    const audible = new Float32Array(length)
    for (let i = 0; i < length; i += 1) {
      ultrasonic[i] = Math.sin((2 * Math.PI * 38_000 * i) / rate)
      audible[i] = Math.sin((2 * Math.PI * 4_000 * i) / rate)
    }
    const rms = (buf: Float32Array) => {
      // Skip initial filter transient (first 256 samples)
      let sum = 0
      const start = 256
      for (let i = start; i < buf.length; i += 1) sum += buf[i]! * buf[i]!
      return Math.sqrt(sum / Math.max(1, buf.length - start))
    }
    const ultraOut = createMonoResampler(rate, 1)(ultrasonic)
    const audibleOut = createMonoResampler(rate, 1)(audible)
    const attenuationDb = 20 * Math.log10(rms(ultraOut) / rms(audibleOut))
    expect(attenuationDb).toBeLessThan(-18)
    expect(rms(audibleOut)).toBeGreaterThan(0.65)
  })
})
