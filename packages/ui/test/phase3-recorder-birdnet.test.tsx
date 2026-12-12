import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addListeningRecord, collectItemIssues, updateItem, createStableId } from '@cesta/domain'
import { seedActivities, seedItems, seedProjects, seedUsers } from '@cesta/testing'
import {
  aWeightingCurveDb,
  aWeightingFilter,
  clearMicCalibration,
  createLevelStats,
  filterMagnitude,
  formatWeightedLevel,
  getMicCalibration,
  saveMicCalibration,
} from '../src/features/recorder/levels.js'
import { encodePcm16ChunksToWav } from '../src/features/recorder/wavEncoder.js'
import { FieldRecorderView } from '../src/features/recorder/FieldRecorderView.js'
import {
  BIRDNET_FILE_LIST,
  BIRDNET_MANIFEST,
} from '../src/features/bioacoustics/birdnetManifest.js'
import {
  DEFAULT_BIRDNET_CONFIG,
  resolveBirdnetBaseUrl,
} from '../src/features/bioacoustics/birdnetConfig.js'
import { runBirdnetAnalysis } from '../src/features/bioacoustics/birdnetRunner.js'
import {
  downloadBirdnetModel,
  readCachedBirdnetBytes,
  removeBirdnetModel,
} from '../src/features/bioacoustics/birdnetStorage.js'
import {
  allowedSpecies,
  BIRDNET_WINDOW,
  birdnetWeek,
  BIRDNET_AGENT_IDENTITY_ID,
  buildBirdnetListeningRecord,
  createMonoResampler,
  createWindower,
  parseLabels,
  summarizeDetections,
} from '../src/features/bioacoustics/birdnetLogic.js'
import { BirdnetSettingsSection } from '../src/features/bioacoustics/BirdnetSettingsSection.js'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe('Phase 3 Field Recorder metrology & lossless WAV encoder', () => {
  it('computes IEC 61672 A-weighting biquad response with unity gain at 1 kHz', () => {
    const filter = aWeightingFilter(48_000)
    const gain1k = 20 * Math.log10(filterMagnitude(filter, 1000, 48_000))
    const gain50 = 20 * Math.log10(filterMagnitude(filter, 50, 48_000))
    const analog50 = aWeightingCurveDb(50)

    expect(Math.abs(gain1k)).toBeLessThan(0.05)
    expect(Math.abs(gain50 - analog50)).toBeLessThan(1.0)
    expect(gain50).toBeLessThan(-25)
  })

  it('tracks Leq, Lmax, L90 and persists per-microphone SPL calibration offsets', () => {
    const stats = createLevelStats()
    for (let i = 0; i < 10; i += 1) stats.push(0.01) // -40 dBFS
    stats.push(0.5) // -6.0 dBFS peak
    const summary = stats.summary()
    expect(summary).not.toBeNull()
    expect(summary!.maxDbfs).toBeCloseTo(-6.0, 0)
    expect(summary!.l90Dbfs).toBeCloseTo(-40.0, 0)
    expect(summary!.leqDbfs).toBeGreaterThan(summary!.l90Dbfs)
    expect(summary!.weighting).toBe('A')

    const fallback = createLevelStats()
    fallback.push(0.01)
    fallback.push(0.01, false)
    expect(fallback.summary()!.weighting).toBe('none')
    fallback.reset()
    fallback.push(0.01)
    expect(fallback.summary()!.weighting).toBe('A')

    saveMicCalibration({
      micLabel: 'Zoom F3 Stereo',
      offsetDb: 112.5,
      referenceSplDb: 94,
      calibratedAt: '2026-12-05T12:00:00.000Z',
    })
    const loaded = getMicCalibration('Zoom F3 Stereo')
    expect(loaded?.offsetDb).toBe(112.5)
    expect(formatWeightedLevel(-30, loaded!.offsetDb, 'en')).toBe('82.5 dB(A) SPL')
    expect(formatWeightedLevel(-30, null, 'en')).toBe('−30.0 dBFS(A)')
    expect(formatWeightedLevel(-30, null, 'en', 'none')).toBe('−30.0 dBFS')
    expect(formatWeightedLevel(-30, loaded!.offsetDb, 'en', 'none')).toBe('82.5 dB SPL')

    clearMicCalibration('Zoom F3 Stereo')
    expect(getMicCalibration('Zoom F3 Stereo')).toBeNull()
  })

  it('encodes interleaved 16-bit PCM chunks into a valid RIFF WAV header', () => {
    const chunkA = new Int16Array([0, 1000, -1000, 2000])
    const chunkB = new Int16Array([3000, -3000])
    const wav = encodePcm16ChunksToWav([chunkA, chunkB], 48_000, 2)
    const view = new DataView(wav.buffer)

    expect(String.fromCharCode(wav[0]!, wav[1]!, wav[2]!, wav[3]!)).toBe('RIFF')
    expect(String.fromCharCode(wav[8]!, wav[9]!, wav[10]!, wav[11]!)).toBe('WAVE')
    expect(view.getUint16(22, true)).toBe(2) // channels
    expect(view.getUint32(24, true)).toBe(48_000) // sample rate
    expect(view.getUint16(34, true)).toBe(16) // bit depth
    expect(view.getUint32(40, true)).toBe(12) // 6 int16 samples * 2 bytes
    expect(wav.byteLength).toBe(56)
  })
})

describe('Phase 3 BirdNET 2.4 manifest, SHA-256 verification, and machine ListeningRecords', () => {
  it('requires both per-recording authorization and a qualification runtime', async () => {
    const input = {
      machineProcessingAllowed: false,
      locale: 'en' as const,
      pcmSamples: new Float32Array(1),
      channels: 1,
      sampleRate: 48000,
      minConfidence: 0.5,
      useGeoFilter: false,
    }
    await expect(runBirdnetAnalysis(input)).rejects.toThrow()
    await expect(runBirdnetAnalysis({ ...input, machineProcessingAllowed: true })).rejects.toThrow()
    expect(() =>
      resolveBirdnetBaseUrl({
        ...DEFAULT_BIRDNET_CONFIG,
        sourceMode: 'custom_url',
        customMirrorUrl: 'http://untrusted.example',
      }),
    ).toThrow()
  })
  it('pins the exact birdnet-team/real-time-pwa commit and rejects tampered downloads', async () => {
    expect(BIRDNET_MANIFEST.commit).toBe('5801fb639e786b0ccfcc265d64ed0b003334701f')
    expect(BIRDNET_FILE_LIST).toHaveLength(19)
    for (const file of BIRDNET_FILE_LIST) {
      expect(BIRDNET_MANIFEST.files[file]!.sha256).toMatch(/^[a-f0-9]{64}$/u)
    }

    expect(resolveBirdnetBaseUrl(DEFAULT_BIRDNET_CONFIG)).toContain(BIRDNET_MANIFEST.commit)
    expect(
      resolveBirdnetBaseUrl({
        ...DEFAULT_BIRDNET_CONFIG,
        sourceMode: 'custom_url',
        customMirrorUrl: 'https://mirror.local/birdnet/',
      }),
    ).toBe('https://mirror.local/birdnet')

    // Stub Cache Storage to test SHA-256 mismatch rejection cleanly in jsdom
    const fakeCache = {
      match: vi.fn().mockResolvedValue(undefined),
      put: vi.fn().mockResolvedValue(undefined),
      keys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(true),
    }
    const previousCaches = globalThis.caches
    Object.defineProperty(globalThis, 'caches', {
      value: {
        open: vi.fn().mockResolvedValue(fakeCache),
        delete: vi.fn().mockResolvedValue(true),
      },
      configurable: true,
    })
    try {
      const tamperedFetcher = vi
        .fn()
        .mockResolvedValue(
          new Response(new TextEncoder().encode('tampered-model-bytes'), { status: 200 }),
        )
      await expect(
        downloadBirdnetModel(DEFAULT_BIRDNET_CONFIG, () => undefined, {
          fetcher: tamperedFetcher as unknown as typeof fetch,
        }),
      ).rejects.toThrow(/SHA-256 mismatch/i)
      expect(fakeCache.put).not.toHaveBeenCalled()
      fakeCache.match.mockResolvedValueOnce(new Response('tampered'))
      await expect(readCachedBirdnetBytes('model.json')).rejects.toThrow()
      expect(fakeCache.delete).toHaveBeenCalledOnce()
      const controller = new AbortController()
      controller.abort()
      await expect(
        downloadBirdnetModel(DEFAULT_BIRDNET_CONFIG, undefined, {
          signal: controller.signal,
          fetcher: tamperedFetcher,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' })
      expect(tamperedFetcher).toHaveBeenCalledOnce()
      await removeBirdnetModel()
      expect(caches.delete).toHaveBeenCalledOnce()
    } finally {
      Object.defineProperty(globalThis, 'caches', { value: previousCaches, configurable: true })
    }
  })

  it('resamples, windows, summarizes, and builds a domain-valid machine ListeningRecord', () => {
    const resample = createMonoResampler(44_100, 2)
    const stereoInput = new Int16Array(44_100 * 2 * 3) // 3 seconds stereo at 44.1 kHz
    const mono48k = resample(stereoInput)
    expect(mono48k.length).toBeGreaterThan(143_000)

    const windower = createWindower(BIRDNET_WINDOW)
    const windows = [...windower.push(mono48k), ...windower.finish()]
    expect(windows).toHaveLength(1)
    expect(birdnetWeek(new Date('2026-06-15T12:00:00.000Z'))).toBeGreaterThanOrEqual(20)

    const labelsEn = parseLabels(
      'Turdus ignobilis_Black-billed Thrush\nEngine_Engine\nZonotrichia capensis_Rufous-collared Sparrow\n',
    )
    const labelsEs = parseLabels(
      'Turdus ignobilis_Zorzal Piquinegro\nEngine_Motor\nZonotrichia capensis_Copetón\n',
    )
    const allowed = allowedSpecies([0.42, 0.8, 0.01]) // excludes index 2 (< 0.03)
    const summary = summarizeDetections(
      [
        {
          startSec: 0,
          scores: [
            [0, 0.82],
            [1, 0.65],
            [2, 0.91],
          ],
        },
        { startSec: 3, scores: [[0, 0.89]] },
      ],
      { labelsEn, labelsEs, locale: 'es', minConfidence: 0.5, allowed },
    )

    expect(summary).toHaveLength(2)
    expect(summary[0]?.scientific).toBe('Turdus ignobilis')
    expect(summary[0]?.common).toBe('Zorzal Piquinegro')
    expect(summary[0]?.detections).toEqual([{ startSec: 0, endSec: 6, confidence: 0.89 }])
    expect(summary[1]?.other).toBe(true)

    const baseItem = structuredClone(seedItems[0]!)
    const allowedItem = updateItem(
      baseItem,
      { rights: { ...baseItem.rights, machineProcessingAllowed: true } },
      baseItem.revision,
      new Date(),
      createStableId(),
    )
    const asset = allowedItem.audioAssets[0]!
    const machineRecord = buildBirdnetListeningRecord({
      item: allowedItem,
      asset,
      analysis: {
        model: BIRDNET_MANIFEST.model,
        modelVersion: BIRDNET_MANIFEST.modelVersion,
        analyzedAt: '2026-12-05T14:00:00.000Z',
        minConfidence: 0.5,
        geoFiltered: true,
        week: 46,
        species: summary,
      },
      responsibleUserId: seedUsers[0]!.id,
      locale: 'en',
    })

    expect(machineRecord.authorIdentityId).toBe(BIRDNET_AGENT_IDENTITY_ID)
    expect(machineRecord.authorIdentityId).not.toBe(seedUsers[0]!.id)
    expect(machineRecord.agentProvenance?.agentIdentityId).toBe(BIRDNET_AGENT_IDENTITY_ID)
    expect(machineRecord.agentProvenance?.responsibleUserId).toBe(seedUsers[0]!.id)
    expect(machineRecord.actorKind).toBe('agent')
    expect(machineRecord.authorship).toBe('machine')
    expect(machineRecord.epistemicSummary).toEqual(['inferred'])
    expect(machineRecord.agentProvenance?.model).toBe('BirdNET GLOBAL 6K')
    expect(machineRecord.agentProvenance?.inputAssetSha256).toBe(asset.sha256)
    expect(machineRecord.annotations.every((a) => a.epistemicStatus === 'inferred')).toBe(true)

    const withRecord = addListeningRecord(allowedItem, machineRecord)
    expect(collectItemIssues(withRecord)).toEqual([])

    const blockedItem = updateItem(
      baseItem,
      { rights: { ...baseItem.rights, machineProcessingAllowed: false } },
      baseItem.revision,
      new Date(),
      createStableId(),
    )
    expect(() =>
      buildBirdnetListeningRecord({
        item: blockedItem,
        asset,
        analysis: {
          model: BIRDNET_MANIFEST.model,
          modelVersion: BIRDNET_MANIFEST.modelVersion,
          analyzedAt: '2026-12-05T14:00:00.000Z',
          minConfidence: 0.5,
          geoFiltered: false,
          species: summary,
        },
        responsibleUserId: seedUsers[0]!.id,
        locale: 'en',
      }),
    ).toThrow(/machine processing/i)
  })
})

describe('Phase 3 UI surfaces', () => {
  it('renders FieldRecorderView controls and toggles SPL calibration panel', async () => {
    const user = userEvent.setup()
    render(
      <FieldRecorderView
        projects={seedProjects}
        activities={seedActivities}
        locale="en"
        onSaveTake={vi.fn().mockResolvedValue(undefined)}
      />,
    )

    expect(screen.getByRole('heading', { name: 'Recorder' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Monitor mic/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Record from microphone/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /SPL calibration/i }))
    expect(screen.getByText(/Per-microphone SPL calibration/i)).toBeInTheDocument()
  })

  it('renders BirdnetSettingsSection with official commit, custom mirror, and local folder options', async () => {
    const user = userEvent.setup()
    render(<BirdnetSettingsSection locale="en" />)

    expect(screen.getByText(/BirdNET GLOBAL 6K v2\.4/i)).toBeInTheDocument()
    expect(screen.getAllByText(/5801fb63/).length).toBeGreaterThanOrEqual(1)

    const sourceSelect = screen.getByLabelText('Model source')
    await user.selectOptions(sourceSelect, 'custom_url')
    expect(screen.getByLabelText('Custom mirror base URL')).toBeInTheDocument()

    await user.selectOptions(sourceSelect, 'local_folder')
    expect(screen.getByRole('button', { name: /Import BirdNET 2\.4 folder/i })).toBeInTheDocument()
  })

  it('presents BirdNET as a weights manager while no analysis runtime is wired', () => {
    render(<BirdnetSettingsSection locale="en" />)
    expect(screen.getByRole('heading', { name: 'BirdNET 2.4 model weights' })).toBeInTheDocument()
    expect(screen.getByText(/Analysis is not yet available/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Minimum confidence')).not.toBeInTheDocument()
  })
})
