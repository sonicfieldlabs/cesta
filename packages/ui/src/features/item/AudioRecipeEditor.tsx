import { FocusedAudio } from '../../playback/FocusedAudio.js'
import {
  GitCompare,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Save,
  Sliders,
  SlidersHorizontal,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { releaseBrowserAudio, type EditRenderProgress, type MediaSources } from '@cesta/client'
import {
  addEditRecipe,
  attachAudioAsset,
  createEditRecipe,
  createEditRecipeVersion,
  type AudioAsset,
  type EditOperation,
  type EditRecipe,
  type FadeCurve,
  type Item,
  type Locale,
  type ParametricEqOperation,
  type StableId,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { createStereoSpectrumAnalyser, type StereoSpectrumAnalyser } from './audioAnalysis.js'
import { createDefaultEq, createEqAudioChain, isEqActive, type EqAudioChain } from './audioEq.js'
import { fadeGain } from './browserRenderCore.js'
import { canDecode, browserRenderSampleRate, renderEditRecipeInBrowser } from './browserRender.js'
import { EqModal } from './EqModal.js'
import { claimAudioFocus, type AudioFocusClaim } from '../../playback/audioFocus.js'

/** Changes to the same fields within this window are one undo step (a slider drag). */
const HISTORY_COALESCE_MS = 750

interface AudioRecipeEditorProps {
  onDirtyChange?: (dirty: boolean, draft: { assetId: StableId; fields: RecipeDraft }) => void
  readOnly?: boolean
  item: Item
  original: AudioAsset
  userId: StableId
  locale: Locale
  mediaBaseUrl?: string
  resolveMediaSources?: (item: Item, asset: AudioAsset) => MediaSources
  onSave: (item: Item, expectedRevision: number) => Promise<Item>
  onRender?: (
    item: Item,
    recipeId: StableId,
    onProgress: (progress: EditRenderProgress) => void,
  ) => Promise<Item>
}

type NormalizationMode = 'none' | 'peak' | 'loudness'

interface RecipeDraft {
  name: string
  startMs: number
  endMs: number
  fadeInCurve: FadeCurve
  fadeOutCurve: FadeCurve
  fadeInMs: number
  fadeOutMs: number
  eq: ParametricEqOperation
  gainDb: number
  selectedChannels: number[]
  mono: boolean
  normalization: NormalizationMode
  peakDbfs: number
  integratedLufs: number
  truePeakDbtp: number
  container: EditRecipe['output']['container']
}

function initialDraft(original: AudioAsset, locale: Locale = 'en'): RecipeDraft {
  const duration = original.durationMs ?? 60_000
  return {
    name: translate(locale, 'listeningExcerpt'),
    startMs: 0,
    endMs: duration,
    fadeInCurve: 'qsin',
    fadeOutCurve: 'qsin',
    fadeInMs: 0,
    fadeOutMs: 0,
    eq: createDefaultEq(),
    gainDb: 0,
    selectedChannels: Array.from({ length: original.channels ?? 1 }, (_, index) => index + 1),
    mono: false,
    normalization: 'none',
    peakDbfs: -1,
    integratedLufs: -18,
    truePeakDbtp: -1.5,
    container: 'wav',
  }
}

function draftFromRecipe(
  recipe: EditRecipe,
  original: AudioAsset,
  locale: Locale = 'en',
): RecipeDraft {
  const draft = initialDraft(original, locale)
  draft.name = recipe.name
  draft.container = recipe.output.container
  draft.mono = recipe.output.channelPolicy === 'mono'
  for (const operation of recipe.operations) {
    switch (operation.type) {
      case 'trim':
        draft.startMs = operation.startMs
        draft.endMs = operation.endMs
        break
      case 'fade_in':
        draft.fadeInCurve = operation.curve
        draft.fadeInMs = operation.durationMs
        break
      case 'fade_out':
        draft.fadeOutCurve = operation.curve
        draft.fadeOutMs = operation.durationMs
        break
      case 'eq':
        draft.eq = structuredClone(operation)
        break
      case 'gain':
        draft.gainDb = operation.db
        break
      case 'channel_select':
        draft.selectedChannels = [...operation.channels]
        break
      case 'mono_downmix':
        draft.mono = true
        break
      case 'peak_normalize':
        draft.normalization = 'peak'
        draft.peakDbfs = operation.targetDbfs
        break
      case 'loudness_normalize':
        draft.normalization = 'loudness'
        draft.integratedLufs = operation.integratedLufs
        draft.truePeakDbtp = operation.truePeakDbtp
        break
    }
  }
  return draft
}

function operationsFromDraft(draft: RecipeDraft, original: AudioAsset): EditOperation[] {
  const operations: EditOperation[] = []
  const duration = original.durationMs ?? draft.endMs
  if (draft.startMs > 0 || draft.endMs < duration) {
    operations.push({ type: 'trim', startMs: draft.startMs, endMs: draft.endMs })
  }
  if (draft.fadeInMs > 0) {
    operations.push({ type: 'fade_in', durationMs: draft.fadeInMs, curve: draft.fadeInCurve })
  }
  if (draft.fadeOutMs > 0) {
    operations.push({ type: 'fade_out', durationMs: draft.fadeOutMs, curve: draft.fadeOutCurve })
  }
  if (isEqActive(draft.eq)) {
    operations.push(structuredClone(draft.eq))
  }
  if (draft.gainDb !== 0) operations.push({ type: 'gain', db: draft.gainDb })
  if (
    original.channels &&
    draft.selectedChannels.length > 0 &&
    draft.selectedChannels.length < original.channels
  ) {
    operations.push({ type: 'channel_select', channels: [...draft.selectedChannels] })
  }
  if (draft.mono) operations.push({ type: 'mono_downmix', strategy: 'average' })
  if (draft.normalization === 'peak') {
    operations.push({ type: 'peak_normalize', targetDbfs: draft.peakDbfs })
  }
  if (draft.normalization === 'loudness') {
    operations.push({
      type: 'loudness_normalize',
      integratedLufs: draft.integratedLufs,
      truePeakDbtp: draft.truePeakDbtp,
      mode: 'two_pass',
    })
  }
  return operations
}

function operationLabel(operation: EditOperation, locale: Locale): string {
  switch (operation.type) {
    case 'trim':
      return `${translate(locale, 'trim')} ${formatTime(operation.startMs)}–${formatTime(operation.endMs)}`
    case 'fade_in':
      return `${translate(locale, 'fadeIn')} ${formatTime(operation.durationMs)} · ${operation.curve}`
    case 'fade_out':
      return `${translate(locale, 'fadeOut')} ${formatTime(operation.durationMs)} · ${operation.curve}`
    case 'eq': {
      const activeBands = operation.bands.filter(
        (b) => b.enabled && Math.abs(b.gainDb) > 0.01,
      ).length
      const parts = [translate(locale, 'parametricEq')]
      if (operation.highpass.enabled)
        parts.push(`HPF ${Math.round(operation.highpass.frequencyHz)} Hz`)
      if (activeBands > 0) {
        parts.push(translate(locale, 'activeBandsBands', { activeBands }))
      }
      if (operation.lowpass.enabled)
        parts.push(`LPF ${Math.round(operation.lowpass.frequencyHz)} Hz`)
      return parts.join(' · ')
    }
    case 'gain':
      return `${translate(locale, 'gain')} ${operation.db > 0 ? '+' : ''}${operation.db} dB`
    case 'channel_select':
      return `${translate(locale, 'channels')} ${operation.channels.join(', ')}`
    case 'mono_downmix':
      return `${translate(locale, 'monoDownmix')} · ${operation.strategy}`
    case 'peak_normalize':
      return `${translate(locale, 'peakNormalization')} ${operation.targetDbfs} dBFS`
    case 'loudness_normalize':
      return `${translate(locale, 'twoPassLoudness')} ${operation.integratedLufs} LUFS / ${operation.truePeakDbtp} dBTP`
  }
}

function formatTime(milliseconds: number): string {
  const totalSeconds = milliseconds / 1000
  const minutes = Math.floor(totalSeconds / 60)
  return `${minutes}:${(totalSeconds % 60).toFixed(3).padStart(6, '0')}`
}

export function AudioRecipeEditor({
  onDirtyChange,
  readOnly = false,
  item,
  original,
  userId,
  locale,
  resolveMediaSources,
  onSave,
  onRender,
}: AudioRecipeEditorProps) {
  const recipes = item.editRecipes ?? []
  const [draft, setDraft] = useState(() => initialDraft(original, locale))
  const [baseline, setBaseline] = useState(() => JSON.stringify(draft))
  const dirty = baseline !== JSON.stringify(draft)
  useEffect(
    () => onDirtyChange?.(dirty, { assetId: original.id, fields: draft }),
    [dirty, draft, onDirtyChange, original.id],
  )
  const [selectedRecipeId, setSelectedRecipeId] = useState<StableId>()
  const [compareRecipeId, setCompareRecipeId] = useState<StableId>()
  const [bypassed, setBypassed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [renderProgress, setRenderProgress] = useState<EditRenderProgress>()
  const [error, setError] = useState('')
  const [eqOpen, setEqOpen] = useState(false)
  const [auditioning, setAuditioning] = useState(false)
  const [analyser, setAnalyser] = useState<StereoSpectrumAnalyser | null>(null)
  const [historyDepth, setHistoryDepth] = useState({ past: 0, future: 0 })
  const past = useRef<RecipeDraft[]>([])
  const future = useRef<RecipeDraft[]>([])
  // A slider drag sends many changes to the same fields; they form one undo step.
  const lastHistoryEntry = useRef<{ fields: string; at: number } | null>(null)
  const latestItem = useRef(item)
  useEffect(() => {
    latestItem.current = item
  }, [item])
  const liveCtxRef = useRef<AudioContext | null>(null)
  const liveEqRef = useRef<EqAudioChain | null>(null)
  const liveGainRef = useRef<GainNode | null>(null)
  const liveFadeWetRef = useRef<GainNode | null>(null)
  const liveFadeDryRef = useRef<GainNode | null>(null)
  const liveMatrixRef = useRef<{
    sourceChannels: number
    toLeft: GainNode[]
    toRight: GainNode[]
  } | null>(null)
  const liveNodesRef = useRef<AudioNode[]>([])
  const liveSourceRef = useRef<AudioBufferSourceNode | null>(null)
  const liveAnalyserRef = useRef<StereoSpectrumAnalyser | null>(null)
  const liveRafRef = useRef<number>(0)
  const decodedCacheRef = useRef<{ url: string; buffer: AudioBuffer } | null>(null)
  const focusRef = useRef<AudioFocusClaim | null>(null)
  // The audition playhead and clock are written straight to the DOM on each animation frame, so
  // playback does not re-render the editor.
  const auditionPlayheadRef = useRef<HTMLDivElement>(null)
  const auditionClockRef = useRef<HTMLSpanElement>(null)
  const duration = original.durationMs ?? 60_000
  const selectedRecipe = recipes.find((recipe) => recipe.id === selectedRecipeId)
  const compareRecipe = recipes.find((recipe) => recipe.id === compareRecipeId)
  const derivative = item.audioAssets.find((asset) => asset.editRecipeId === selectedRecipeId)
  const activeAsset = !bypassed && derivative ? derivative : original
  const activeSources = resolveMediaSources?.(item, activeAsset)
  const originalSources = resolveMediaSources?.(item, original)
  const waveformUrl = originalSources?.waveformUrl
  const originalAudioUrl = originalSources?.audioUrl
  const audioUrl = activeSources?.audioUrl
  const regionLeft = (draft.startMs / duration) * 100
  const regionWidth = ((draft.endMs - draft.startMs) / duration) * 100
  const regionDuration = Math.max(1, draft.endMs - draft.startMs)
  const fadeInPct = Math.min(50, (draft.fadeInMs / regionDuration) * 100)
  const fadeOutPct = Math.min(50, (draft.fadeOutMs / regionDuration) * 100)
  const [canCancel, setCanCancel] = useState(false)
  const renderAbort = useRef<AbortController | null>(null)
  const canRenderHere =
    onRender ||
    !selectedRecipe ||
    canDecode(original, browserRenderSampleRate(selectedRecipe, original) ?? 48000)
  const eqActive = isEqActive(draft.eq)

  function applyChannelMatrix(
    matrix: { sourceChannels: number; toLeft: GainNode[]; toRight: GainNode[] },
    selectedChannels: number[],
    mono: boolean,
    isBypassed: boolean,
    now: number,
  ) {
    const n = matrix.sourceChannels
    const leftGains = new Array<number>(n).fill(0)
    const rightGains = new Array<number>(n).fill(0)
    if (isBypassed) {
      if (n === 1) {
        leftGains[0] = 1
        rightGains[0] = 1
      } else {
        for (let i = 0; i < n; i += 1) {
          if (i % 2 === 0) leftGains[i] = 1
          else rightGains[i] = 1
        }
        const leftCount = Math.ceil(n / 2)
        const rightCount = Math.floor(n / 2)
        for (let i = 0; i < n; i += 1) {
          if (leftGains[i]) leftGains[i] = 1 / leftCount
          if (rightGains[i]) rightGains[i] = 1 / Math.max(1, rightCount)
        }
      }
    } else {
      const valid = selectedChannels.map((ch) => ch - 1).filter((index) => index >= 0 && index < n)
      const chosen = valid.length > 0 ? valid : Array.from({ length: n }, (_, index) => index)
      if (mono || chosen.length === 1) {
        const weight = 1 / chosen.length
        for (const index of chosen) {
          leftGains[index] = weight
          rightGains[index] = weight
        }
      } else {
        const leftIndices = chosen.filter((_, pos) => pos % 2 === 0)
        const rightIndices = chosen.filter((_, pos) => pos % 2 === 1)
        for (const index of leftIndices) leftGains[index] = 1 / leftIndices.length
        for (const index of rightIndices) rightGains[index] = 1 / rightIndices.length
      }
    }
    for (let i = 0; i < n; i += 1) {
      matrix.toLeft[i]!.gain.setTargetAtTime(leftGains[i]!, now, 0.012)
      matrix.toRight[i]!.gain.setTargetAtTime(rightGains[i]!, now, 0.012)
    }
  }

  function stopLiveAudition() {
    if (liveRafRef.current) {
      window.cancelAnimationFrame(liveRafRef.current)
      liveRafRef.current = 0
    }
    try {
      liveSourceRef.current?.stop()
    } catch {
      // Ignore already stopped buffer source.
    }
    liveSourceRef.current = null
    liveEqRef.current?.dispose()
    liveEqRef.current = null
    liveAnalyserRef.current?.dispose()
    liveAnalyserRef.current = null
    for (const node of liveNodesRef.current) {
      try {
        node.disconnect()
      } catch {
        // Ignore already disconnected nodes.
      }
    }
    liveNodesRef.current = []
    liveMatrixRef.current = null
    liveGainRef.current = null
    liveFadeWetRef.current = null
    liveFadeDryRef.current = null
    focusRef.current?.release()
    focusRef.current = null
    if (liveCtxRef.current?.state === 'running') {
      void liveCtxRef.current.suspend().catch(() => undefined)
    }
    setAnalyser(null)
    setAuditioning(false)
  }

  function paintAuditionPosition(positionMs: number) {
    const playhead = auditionPlayheadRef.current
    if (playhead)
      playhead.style.left = `${Math.min(100, Math.max(0, (positionMs / duration) * 100))}%`
    const clock = auditionClockRef.current
    if (clock) clock.textContent = formatTime(positionMs)
  }

  useEffect(() => {
    const ctx = liveCtxRef.current
    if (liveEqRef.current) {
      liveEqRef.current.update(draft.eq, bypassed)
    }
    if (liveGainRef.current && ctx) {
      const targetGain = bypassed ? 1 : Math.pow(10, draft.gainDb / 20)
      liveGainRef.current.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.012)
    }
    if (liveMatrixRef.current && ctx) {
      applyChannelMatrix(
        liveMatrixRef.current,
        draft.selectedChannels,
        draft.mono,
        bypassed,
        ctx.currentTime,
      )
    }
    if (liveFadeWetRef.current && liveFadeDryRef.current && ctx) {
      liveFadeWetRef.current.gain.setTargetAtTime(bypassed ? 0 : 1, ctx.currentTime, 0.012)
      liveFadeDryRef.current.gain.setTargetAtTime(bypassed ? 1 : 0, ctx.currentTime, 0.012)
    }
  }, [bypassed, draft.eq, draft.gainDb, draft.mono, draft.selectedChannels])

  useEffect(
    () => () => {
      renderAbort.current?.abort()
      stopLiveAudition()
      void liveCtxRef.current?.close().catch(() => undefined)
      liveCtxRef.current = null
    },
    [],
  )

  async function toggleLiveAudition() {
    if (auditioning) {
      stopLiveAudition()
      return
    }
    const sourceUrl = originalAudioUrl ?? audioUrl
    if (!sourceUrl || typeof AudioContext === 'undefined') return
    setError('')
    if (!canDecode(original)) {
      setError(translate(locale, 'audioBudgetExceeded'))
      return
    }
    stopLiveAudition()
    const claim = claimAudioFocus('editor-audition', () => stopLiveAudition())
    if (!claim) {
      setError(translate(locale, 'auditionBlockedByRecorder'))
      return
    }
    focusRef.current = claim
    try {
      const ctx = liveCtxRef.current ?? new AudioContext()
      liveCtxRef.current = ctx
      if (ctx.state === 'suspended') await ctx.resume()

      let buffer: AudioBuffer
      if (decodedCacheRef.current?.url === sourceUrl) {
        buffer = decodedCacheRef.current.buffer
      } else {
        const response = await fetch(sourceUrl)
        if (!response.ok) throw new Error(`Unable to fetch source audio (${response.status}).`)
        const data = await response.arrayBuffer()
        if (!canDecode(original, ctx.sampleRate, data.byteLength))
          throw new Error(translate(locale, 'audioBudgetExceeded'))
        if (focusRef.current !== claim) return
        buffer = await ctx.decodeAudioData(data)
        if (focusRef.current !== claim) return
        decodedCacheRef.current = { url: sourceUrl, buffer }
      }

      if (focusRef.current !== claim) return
      const source = ctx.createBufferSource()
      source.buffer = buffer
      const sourceChannels = Math.max(1, buffer.numberOfChannels)
      const splitter = ctx.createChannelSplitter(sourceChannels)
      const merger = ctx.createChannelMerger(2)
      const toLeft: GainNode[] = []
      const toRight: GainNode[] = []
      source.connect(splitter)
      for (let c = 0; c < sourceChannels; c += 1) {
        const left = ctx.createGain()
        const right = ctx.createGain()
        splitter.connect(left, c)
        splitter.connect(right, c)
        left.connect(merger, 0, 0)
        right.connect(merger, 0, 1)
        toLeft.push(left)
        toRight.push(right)
      }
      const matrix = { sourceChannels, toLeft, toRight }
      applyChannelMatrix(matrix, draft.selectedChannels, draft.mono, bypassed, ctx.currentTime)

      const eqChain = createEqAudioChain(ctx, draft.eq, bypassed)
      const gainNode = ctx.createGain()
      const targetGain = bypassed ? 1 : Math.pow(10, draft.gainDb / 20)
      gainNode.gain.setValueAtTime(0.0001, ctx.currentTime)
      gainNode.gain.linearRampToValueAtTime(targetGain, ctx.currentTime + 0.012)

      merger.connect(eqChain.input)
      eqChain.output.connect(gainNode)

      // Parallel wet (faded) and dry (un-faded) branches allow toggling Bypass
      // mid-playback without restarting the buffer or losing envelope accuracy.
      const envelope = ctx.createGain()
      const fadeWet = ctx.createGain()
      const fadeDry = ctx.createGain()
      fadeWet.gain.setValueAtTime(bypassed ? 0 : 1, ctx.currentTime)
      fadeDry.gain.setValueAtTime(bypassed ? 1 : 0, ctx.currentTime)
      gainNode.connect(envelope).connect(fadeWet).connect(ctx.destination)
      gainNode.connect(fadeDry).connect(ctx.destination)

      const stereoAnalyser = createStereoSpectrumAnalyser(ctx, gainNode, 2048)
      liveSourceRef.current = source
      liveEqRef.current = eqChain
      liveGainRef.current = gainNode
      liveFadeWetRef.current = fadeWet
      liveFadeDryRef.current = fadeDry
      liveMatrixRef.current = matrix
      liveNodesRef.current = [
        source,
        splitter,
        ...toLeft,
        ...toRight,
        merger,
        gainNode,
        envelope,
        fadeWet,
        fadeDry,
      ]
      liveAnalyserRef.current = stereoAnalyser
      setAnalyser(stereoAnalyser)

      const startSec = Math.max(0, Math.min(buffer.duration, draft.startMs / 1000))
      const durSec = Math.max(
        0.05,
        Math.min(buffer.duration - startSec, (draft.endMs - draft.startMs) / 1000),
      )
      const startedAt = ctx.currentTime
      if (draft.fadeInMs || draft.fadeOutMs) {
        const values = new Float32Array(Math.ceil(durSec * 500) + 1)
        for (let i = 0; i < values.length; i++) {
          const time = (i * durSec * 1000) / (values.length - 1)
          const fadeIn = draft.fadeInMs ? fadeGain(time / draft.fadeInMs, draft.fadeInCurve) : 1
          const fadeOut = draft.fadeOutMs
            ? fadeGain((durSec * 1000 - time) / draft.fadeOutMs, draft.fadeOutCurve)
            : 1
          values[i] = fadeIn * fadeOut
        }
        envelope.gain.setValueCurveAtTime(values, startedAt, durSec)
      }
      source.onended = () => {
        if (liveSourceRef.current === source) stopLiveAudition()
      }
      source.start(0, startSec, durSec)
      setAuditioning(true)

      const tick = () => {
        if (liveSourceRef.current !== source) return
        const elapsedMs = (ctx.currentTime - startedAt) * 1000
        paintAuditionPosition(Math.min(draft.endMs, draft.startMs + elapsedMs))
        liveRafRef.current = window.requestAnimationFrame(tick)
      }
      liveRafRef.current = window.requestAnimationFrame(tick)
    } catch (caught) {
      if (focusRef.current !== claim) return
      setError(caught instanceof Error ? caught.message : translate(locale, 'audioPlaybackFailed'))
      stopLiveAudition()
    }
  }

  function syncHistoryDepth() {
    setHistoryDepth({ past: past.current.length, future: future.current.length })
  }

  function updateDraft(patch: Partial<RecipeDraft>) {
    const fields = Object.keys(patch).sort().join(',')
    const at = Date.now()
    const previous = lastHistoryEntry.current
    if (!previous || previous.fields !== fields || at - previous.at > HISTORY_COALESCE_MS) {
      past.current.push(structuredClone(draft))
      if (past.current.length > 100) past.current.shift()
    }
    lastHistoryEntry.current = { fields, at }
    future.current = []
    setDraft((current) => {
      const next = { ...current, ...patch }
      const maxRegion = Math.max(1, next.endMs - next.startMs)
      let fadeInMs = Math.max(
        0,
        Math.min(maxRegion, Number.isFinite(next.fadeInMs) ? next.fadeInMs : 0),
      )
      let fadeOutMs = Math.max(
        0,
        Math.min(maxRegion, Number.isFinite(next.fadeOutMs) ? next.fadeOutMs : 0),
      )
      if (fadeInMs + fadeOutMs > maxRegion) {
        if ('fadeInMs' in patch && !('fadeOutMs' in patch)) {
          fadeInMs = Math.max(0, maxRegion - fadeOutMs)
        } else if ('fadeOutMs' in patch && !('fadeInMs' in patch)) {
          fadeOutMs = Math.max(0, maxRegion - fadeInMs)
        } else {
          const scale = maxRegion / (fadeInMs + fadeOutMs)
          fadeInMs = Math.floor(fadeInMs * scale)
          fadeOutMs = Math.max(0, maxRegion - fadeInMs)
        }
      }
      return { ...next, fadeInMs, fadeOutMs }
    })
    syncHistoryDepth()
  }

  function undo() {
    const previous = past.current.pop()
    if (!previous) return
    lastHistoryEntry.current = null
    future.current.push(structuredClone(draft))
    setDraft(previous)
    syncHistoryDepth()
  }

  function redo() {
    const next = future.current.pop()
    if (!next) return
    lastHistoryEntry.current = null
    past.current.push(structuredClone(draft))
    setDraft(next)
    syncHistoryDepth()
  }

  function selectVersion(value: string) {
    if (dirty && !window.confirm(translate(locale, 'youHaveUnsavedChangesDiscardThem'))) return
    if (!value) {
      setSelectedRecipeId(undefined)
      setBaseline(JSON.stringify(initialDraft(original, locale)))
      setDraft(initialDraft(original, locale))
    } else {
      const recipe = recipes.find((candidate) => candidate.id === value)
      if (!recipe) return
      setSelectedRecipeId(recipe.id)
      setBaseline(JSON.stringify(draftFromRecipe(recipe, original, locale)))
      setDraft(draftFromRecipe(recipe, original, locale))
    }
    lastHistoryEntry.current = null
    past.current = []
    future.current = []
    syncHistoryDepth()
    setBypassed(false)
    setError('')
  }

  async function saveVersion() {
    setSaving(true)
    setError('')
    try {
      const input = {
        name: draft.name.trim(),
        operations: operationsFromDraft(draft, original),
        output: {
          container: draft.container,
          sampleRatePolicy: 'preserve' as const,
          channelPolicy: draft.mono ? ('mono' as const) : ('preserve' as const),
        },
        createdByUserId: userId,
      }
      const recipe = selectedRecipe
        ? createEditRecipeVersion(item, selectedRecipe.id, input)
        : createEditRecipe(item, { sourceAssetId: original.id, ...input })
      await onSave(addEditRecipe(item, recipe), item.revision)
      setBaseline(JSON.stringify(draft))
      setSelectedRecipeId(recipe.id)
      past.current = []
      future.current = []
      syncHistoryDepth()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : translate(locale, 'unableToSaveRecipe'))
    } finally {
      setSaving(false)
    }
  }

  async function renderVersion() {
    if (!selectedRecipe) return
    const canBrowserRender = !onRender && Boolean(originalAudioUrl)
    if (!onRender && !canBrowserRender) return
    setRendering(true)
    setError('')
    try {
      if (onRender) {
        await onRender(item, selectedRecipe.id, setRenderProgress)
      } else if (originalAudioUrl) {
        const controller = new AbortController()
        renderAbort.current = controller
        setCanCancel(true)
        const { asset } = await renderEditRecipeInBrowser(
          item,
          original,
          selectedRecipe,
          originalAudioUrl,
          setRenderProgress,
          controller.signal,
        )
        setCanCancel(false)
        renderAbort.current = null
        // Attach to the Item as it is now: a save made while rendering must not be overwritten.
        const current = latestItem.current
        try {
          if (!current.editRecipes?.some((recipe) => recipe.id === selectedRecipe.id)) {
            throw new Error(translate(locale, 'renderRecipeRemoved'))
          }
          await onSave(attachAudioAsset(current, asset), current.revision)
        } catch (caught) {
          // The derivative never reached the Item; do not leave its audio in browser storage.
          releaseBrowserAudio(current.id, asset.id)
          throw caught
        }
      }
      setBypassed(false)
    } catch (caught) {
      if (renderAbort.current?.signal.aborted) {
        setRenderProgress(undefined)
        return
      }
      setError(
        caught instanceof RangeError
          ? translate(locale, 'audioBudgetExceeded')
          : caught instanceof Error
            ? caught.message
            : translate(locale, 'unableToRenderDerivative'),
      )
    } finally {
      renderAbort.current = null
      setCanCancel(false)
      setRendering(false)
    }
  }

  const currentOperations = operationsFromDraft(draft, original)
  const comparisonOperations = compareRecipe?.operations ?? []

  return (
    <section className="audio-editor" aria-labelledby="audio-editor-title">
      <header className="audio-editor__heading">
        <div>
          <span className="eyebrow">{translate(locale, 'nonDestructiveEditor')}</span>
          <h2 id="audio-editor-title">{translate(locale, 'editRecipe')}</h2>
          <p>{translate(locale, 'controlsSaveVersionedInstructionsTheOriginal')}</p>
        </div>
        <div className="audio-editor__history-controls">
          <button
            type="button"
            className="button button--icon"
            onClick={undo}
            disabled={!historyDepth.past}
            aria-label={translate(locale, 'undoEdit')}
          >
            <RotateCcw aria-hidden="true" />
          </button>
          <button
            type="button"
            className="button button--icon"
            onClick={redo}
            disabled={!historyDepth.future}
            aria-label={translate(locale, 'redoEdit')}
          >
            <RotateCw aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="audio-editor__version-bar">
        <label className="field">
          <span>{translate(locale, 'activeVersion')}</span>
          <select
            value={selectedRecipeId ?? ''}
            onChange={(event) => selectVersion(event.target.value)}
          >
            <option value="">{translate(locale, 'newRecipe')}</option>
            {recipes.map((recipe) => (
              <option key={recipe.id} value={recipe.id}>
                v{recipe.version} · {recipe.name}
              </option>
            ))}
          </select>
        </label>
        <label className="bypass-control">
          <input
            type="checkbox"
            checked={bypassed}
            onChange={(event) => setBypassed(event.target.checked)}
          />
          <span>{translate(locale, 'bypassEdit')}</span>
          <small>
            {bypassed || !derivative
              ? translate(locale, 'original')
              : `${translate(locale, 'rendered')} v${selectedRecipe?.version ?? '—'}`}
          </small>
        </label>
      </div>

      <div className="audio-editor__waveform" data-bypassed={bypassed}>
        {waveformUrl ? (
          <img src={waveformUrl} alt={translate(locale, 'waveformEnvelopeAlt')} />
        ) : (
          <div
            className="audio-editor__waveform-fallback"
            aria-label={translate(locale, 'waveformEnvelopeUnavailable')}
          />
        )}
        <div
          className="audio-editor__region"
          style={{ left: `${regionLeft}%`, width: `${regionWidth}%` }}
        >
          {(draft.fadeInMs > 0 || draft.fadeOutMs > 0) && (
            <svg
              className="audio-editor__fade-svg"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {draft.fadeInMs > 0 && (
                <path
                  d={`M 0 100 Q ${fadeInPct * 0.45} 15 ${fadeInPct} 0 L 0 0 Z`}
                  fill="rgba(20, 21, 19, 0.28)"
                />
              )}
              {draft.fadeOutMs > 0 && (
                <path
                  d={`M ${100 - fadeOutPct} 0 Q ${100 - fadeOutPct * 0.45} 15 100 100 L 100 0 Z`}
                  fill="rgba(20, 21, 19, 0.28)"
                />
              )}
            </svg>
          )}
          <span>{formatTime(draft.startMs)}</span>
          <span>{formatTime(draft.endMs)}</span>
        </div>
        {auditioning && <div ref={auditionPlayheadRef} className="audio-editor__playhead" />}
      </div>

      <div className="audio-editor__audition-bar">
        {(originalAudioUrl || audioUrl) && (
          <button
            type="button"
            className="button button--quiet"
            onClick={() => void toggleLiveAudition()}
          >
            {auditioning ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            {auditioning
              ? translate(locale, 'pause')
              : translate(locale, bypassed ? 'auditionOriginal' : 'auditionProcessed')}
          </button>
        )}
        <button type="button" className="button button--quiet" onClick={() => setEqOpen(true)}>
          <Sliders aria-hidden="true" /> {translate(locale, 'openEq')}
        </button>
        {eqActive && (
          <span className="audio-editor__eq-badge">{translate(locale, 'eqActive')}</span>
        )}
        {auditioning && <span ref={auditionClockRef} className="audio-editor__audition-time" />}
      </div>
      <FocusedAudio
        key={audioUrl}
        className="audio-editor__player"
        controls
        preload="metadata"
        src={audioUrl}
      >
        {translate(locale, 'audioPlaybackUnsupported')}
      </FocusedAudio>

      <div className="audio-editor__region-controls">
        <label>
          <span>
            {translate(locale, 'trimStart')} · {formatTime(draft.startMs)}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(0, draft.endMs - 10)}
            step={10}
            value={draft.startMs}
            onChange={(event) => updateDraft({ startMs: Number(event.target.value) })}
          />
        </label>
        <label>
          <span>
            {translate(locale, 'trimEnd')} · {formatTime(draft.endMs)}
          </span>
          <input
            type="range"
            min={Math.min(duration, draft.startMs + 10)}
            max={duration}
            step={10}
            value={draft.endMs}
            onChange={(event) => updateDraft({ endMs: Number(event.target.value) })}
          />
        </label>
      </div>

      <div className="audio-editor__controls">
        <fieldset>
          <legend>{translate(locale, 'envelopeAndGain')}</legend>
          <label className="field">
            <span>{translate(locale, 'fadeInMs')}</span>
            <input
              type="number"
              min={0}
              max={Math.max(0, draft.endMs - draft.startMs - draft.fadeOutMs)}
              step={10}
              value={draft.fadeInMs}
              onChange={(event) => updateDraft({ fadeInMs: Number(event.target.value) })}
            />
          </label>
          <label className="field">
            <span>
              {translate(locale, 'fadeIn')} · {translate(locale, 'fadeShape')}
            </span>
            <select
              value={draft.fadeInCurve}
              onChange={(event) => updateDraft({ fadeInCurve: event.target.value as FadeCurve })}
            >
              <option value="linear">linear</option>
              <option value="qsin">qsin</option>
              <option value="exp">exp</option>
            </select>
          </label>
          <label className="field">
            <span>{translate(locale, 'fadeOutMs')}</span>
            <input
              type="number"
              min={0}
              max={Math.max(0, draft.endMs - draft.startMs - draft.fadeInMs)}
              step={10}
              value={draft.fadeOutMs}
              onChange={(event) => updateDraft({ fadeOutMs: Number(event.target.value) })}
            />
          </label>
          <label className="field">
            <span>
              {translate(locale, 'fadeOut')} · {translate(locale, 'fadeShape')}
            </span>
            <select
              value={draft.fadeOutCurve}
              onChange={(event) => updateDraft({ fadeOutCurve: event.target.value as FadeCurve })}
            >
              <option value="linear">linear</option>
              <option value="qsin">qsin</option>
              <option value="exp">exp</option>
            </select>
          </label>
          <label className="field">
            <span>{translate(locale, 'gainDb')}</span>
            <input
              type="number"
              min={-60}
              max={24}
              step={0.5}
              value={draft.gainDb}
              onChange={(event) => updateDraft({ gainDb: Number(event.target.value) })}
            />
          </label>
        </fieldset>

        <fieldset>
          <legend>{translate(locale, 'channels')}</legend>
          <div className="audio-editor__channel-list">
            {Array.from({ length: original.channels ?? 1 }, (_, index) => index + 1).map(
              (channel) => (
                <label key={channel}>
                  <input
                    type="checkbox"
                    checked={draft.selectedChannels.includes(channel)}
                    onChange={(event) => {
                      const channels = event.target.checked
                        ? [...draft.selectedChannels, channel].sort((left, right) => left - right)
                        : draft.selectedChannels.filter((candidate) => candidate !== channel)
                      if (channels.length) updateDraft({ selectedChannels: channels })
                    }}
                  />
                  {translate(locale, 'channel')} {channel}
                </label>
              ),
            )}
          </div>
          <label className="bypass-control">
            <input
              type="checkbox"
              checked={draft.mono}
              onChange={(event) => updateDraft({ mono: event.target.checked })}
            />
            <span>{translate(locale, 'monoDownmix')}</span>
            <small>{translate(locale, 'averageSelectedChannels')}</small>
          </label>
        </fieldset>

        <fieldset>
          <legend>{translate(locale, 'normalization')}</legend>
          <label className="field">
            <span>{translate(locale, 'method')}</span>
            <select
              value={draft.normalization}
              onChange={(event) =>
                updateDraft({ normalization: event.target.value as NormalizationMode })
              }
            >
              <option value="none">{translate(locale, 'none')}</option>
              <option value="peak">{translate(locale, 'peakNormalization')}</option>
              <option value="loudness">
                {translate(locale, onRender ? 'loudnessNormalizationTwoPass' : 'localLoudness')}
              </option>
            </select>
          </label>
          {draft.normalization === 'peak' && (
            <label className="field">
              <span>{translate(locale, 'targetDbfs')}</span>
              <input
                type="number"
                min={-30}
                max={0}
                step={0.5}
                value={draft.peakDbfs}
                onChange={(event) => updateDraft({ peakDbfs: Number(event.target.value) })}
              />
            </label>
          )}
          {draft.normalization === 'loudness' && (
            <>
              <label className="field">
                <span>{translate(locale, 'integratedTargetLufs')}</span>
                <input
                  type="number"
                  min={-36}
                  max={-5}
                  step={0.5}
                  value={draft.integratedLufs}
                  onChange={(event) => updateDraft({ integratedLufs: Number(event.target.value) })}
                />
              </label>
              <label className="field">
                <span>{translate(locale, onRender ? 'truePeakDbtp' : 'samplePeakLimit')}</span>
                <input
                  type="number"
                  min={-9}
                  max={0}
                  step={0.5}
                  value={draft.truePeakDbtp}
                  onChange={(event) => updateDraft({ truePeakDbtp: Number(event.target.value) })}
                />
              </label>
            </>
          )}
          <p className="boundary-note">{translate(locale, 'normalizationOptionalNote')}</p>
        </fieldset>
      </div>

      <div className="audio-editor__save-row">
        <label className="field">
          <span>{translate(locale, 'derivativeName')}</span>
          <input
            value={draft.name}
            maxLength={200}
            onChange={(event) => updateDraft({ name: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{translate(locale, 'output')}</span>
          <select
            value={draft.container}
            onChange={(event) =>
              updateDraft({ container: event.target.value as RecipeDraft['container'] })
            }
          >
            <option value="wav">WAV</option>
            <option disabled={!onRender} value="flac">
              FLAC
            </option>
            <option disabled={!onRender} value="mp3">
              MP3
            </option>
            <option disabled={!onRender} value="m4a">
              M4A
            </option>
            <option disabled={!onRender} value="ogg">
              Ogg
            </option>
          </select>
        </label>
        <button
          className="button button--quiet"
          type="button"
          onClick={saveVersion}
          disabled={readOnly || saving || !draft.name.trim()}
        >
          <Save aria-hidden="true" />
          {saving
            ? translate(locale, 'saving')
            : translate(locale, selectedRecipe ? 'saveNewVersion' : 'saveRecipe')}
        </button>
        <button
          className="button button--primary"
          type="button"
          onClick={renderVersion}
          disabled={
            readOnly ||
            dirty ||
            !selectedRecipe ||
            (!onRender &&
              (!originalAudioUrl || selectedRecipe.output.container !== 'wav' || !canRenderHere)) ||
            rendering
          }
        >
          <Play aria-hidden="true" />
          {translate(locale, rendering ? 'rendering' : 'renderDerivative')}
        </button>
      </div>
      {rendering && !onRender && (
        <button
          type="button"
          className="button button--quiet"
          disabled={!canCancel}
          onClick={() => renderAbort.current?.abort()}
        >
          {translate(locale, 'cancel')}
        </button>
      )}
      {!canRenderHere && <small role="alert">{translate(locale, 'audioBudgetExceeded')}</small>}
      {!onRender && originalAudioUrl && (
        <p className="boundary-note">{translate(locale, 'browserRenderNote')}</p>
      )}

      {renderProgress && (
        <div className="audio-editor__progress" role="status">
          <span style={{ width: `${renderProgress.percent}%` }} />
          <p>
            {renderProgress.message} · {Math.round(renderProgress.percent)}%
          </p>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <section className="audio-editor__recipe-summary">
        <header>
          <SlidersHorizontal aria-hidden="true" />
          <div>
            <h3>{translate(locale, 'operationList')}</h3>
            <p>
              {currentOperations.length
                ? `${currentOperations.length} ${translate(locale, 'explicitOperations')}`
                : translate(locale, 'noProcessingOperations')}
            </p>
          </div>
        </header>
        <ol>
          {currentOperations.map((operation, index) => (
            <li key={`${operation.type}-${index}`}>{operationLabel(operation, locale)}</li>
          ))}
        </ol>
      </section>

      {recipes.length > 1 && (
        <section className="audio-editor__comparison">
          <header>
            <GitCompare aria-hidden="true" />
            <div>
              <h3>{translate(locale, 'compareVersions')}</h3>
              <p>{translate(locale, 'compareVersionsNote')}</p>
            </div>
          </header>
          <label className="field">
            <span>{translate(locale, 'compareActiveDraftWith')}</span>
            <select
              value={compareRecipeId ?? ''}
              onChange={(event) =>
                setCompareRecipeId((event.target.value || undefined) as StableId | undefined)
              }
            >
              <option value="">{translate(locale, 'chooseVersion')}</option>
              {recipes
                .filter((recipe) => recipe.id !== selectedRecipeId)
                .map((recipe) => (
                  <option key={recipe.id} value={recipe.id}>
                    v{recipe.version} · {recipe.name}
                  </option>
                ))}
            </select>
          </label>
          {compareRecipe && (
            <div className="audio-editor__comparison-grid">
              <div>
                <strong>{translate(locale, 'activeDraft')}</strong>
                <ul>
                  {currentOperations.map((operation, index) => (
                    <li key={`${operation.type}-${index}`}>{operationLabel(operation, locale)}</li>
                  ))}
                </ul>
              </div>
              <div>
                <strong>v{compareRecipe.version}</strong>
                <ul>
                  {comparisonOperations.map((operation, index) => (
                    <li key={`${operation.type}-${index}`}>{operationLabel(operation, locale)}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </section>
      )}

      {eqOpen && (
        <EqModal
          eq={draft.eq}
          bypassed={bypassed}
          locale={locale}
          analyser={analyser}
          isPlaying={auditioning}
          onChange={(nextEq) => updateDraft({ eq: nextEq })}
          onToggleBypass={setBypassed}
          onClose={() => setEqOpen(false)}
        />
      )}
    </section>
  )
}
