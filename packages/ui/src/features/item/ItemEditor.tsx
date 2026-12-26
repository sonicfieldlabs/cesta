import {
  ArrowLeft,
  AlertTriangle,
  Bird,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  FileAudio,
  FileJson,
  HardDrive,
  Play,
  Plus,
  Tag,
  Trash2,
  X,
} from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ATTACHMENT_MAX_BYTES,
  createBrowserAudioReference,
  createBrowserMediaAttachment,
  releaseBrowserAttachment,
  releaseBrowserAudio,
  resolveBrowserAttachmentUrl,
} from '@cesta/client'
import type { EditRenderProgress, MediaSources } from '@cesta/client'
import {
  addCaptureEvent,
  addListeningRecord,
  addMediaAttachment,
  attachAudioAsset,
  createStableId,
  removeAudioAsset,
  situatedLocalInputValue,
  removeListeningRecord,
  removeMediaAttachment,
  reorderMediaAttachments,
  reviseListeningRecord,
  updateCaptureEvent,
  updateItem,
  updateMediaAttachment,
  collectItemReadinessIssues,
  DomainInvariantError,
  DEFAULT_LICENSE,
  isLicenseId,
  normalizeLicense,
  type AcousticEnvironment,
  type CaptureEvent,
  type DownloadPolicy,
  type Item,
  type ListeningRecord,
  type Locale,
  type Location,
  type LocationPrivacy,
  type MediaAttachment,
  type Project,
  type ProjectTemplate,
  type RecordingCategory,
  type Activity,
  type AudioAsset,
  type Sensitivity,
  type StableId,
  type UserProfile,
  resolveTimeZone,
} from '@cesta/domain'
import { stringField, captureHasChanges, capturePatch, editorDirty } from './captureDraft.js'
import { getLocalizedText, translate } from '@cesta/i18n'
import { TabList, TabPanels } from '../../components/Tabs.js'
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton.js'
import { MediaSurface } from '../../components/MediaSurface.js'
import { StatusLabel } from '../../components/StatusLabel.js'
import { currentListeningRecords, formatBytes, primaryAudioAsset, userName } from '../../utils.js'
import { AddListeningDialog, type ListeningRecordSubmission } from './AddListeningDialog.js'
import { audienceAfterMove, type AudienceChoice } from './itemAudience.js'
import { formatItemCredit } from './itemCredit.js'
import { ListeningRecords } from './ListeningRecords.js'
import { ItemContextRail } from './ItemContextRail.js'
import { ItemFilesTab, ItemHistoryTab } from './ItemFilesAndHistoryTabs.js'
import { ItemMapTab } from './ItemMapTab.js'
import { ItemRightsTab } from './ItemRightsTab.js'
import {
  ACOUSTIC_ENVIRONMENTS,
  acousticEnvironmentText,
  editorErrorMessage,
  formatMilliseconds,
  isRecord,
  ItemChangedElsewhereError,
  RECORDING_CATEGORIES,
  recordActorId,
  recordingCategoryText,
} from './itemEditorLabels.js'
import { loadBirdnetConfig } from '../bioacoustics/birdnetConfig.js'
import { birdnetAnalysisAvailable } from '../bioacoustics/birdnetManifest.js'
import { buildBirdnetListeningRecord } from '../bioacoustics/birdnetLogic.js'
import { decodeAudioUrlToPcm, runBirdnetAnalysis } from '../bioacoustics/birdnetRunner.js'
import {
  buildLocationFromPicker,
  incompletePicker,
  pickerValueFromLocation,
  type MapPickerValue,
} from '../map/mapPickerUtils.js'
import { downloadBytes } from '../../cestaAppHelpers.js'
import { useDraftGuard } from '../../components/draftGuard.js'

const AudioRecipeEditor = lazy(() =>
  import('./AudioRecipeEditor.js').then((module) => ({ default: module.AudioRecipeEditor })),
)

type EditorTab = 'listen' | 'edit' | 'notes' | 'metadata' | 'map' | 'files' | 'rights' | 'history'

interface ItemEditorProps {
  archiveItems?: Item[]
  dependentScores?: string[]
  referencedAssets?: Set<StableId>
  referencedRecords?: ReadonlyMap<string, ReadonlySet<string>>
  item: Item
  missing?: boolean
  projects: Project[]
  activities: Activity[]
  users: UserProfile[]
  currentUser: UserProfile
  template?: ProjectTemplate
  locale: Locale
  mediaBaseUrl?: string
  mediaSources?: MediaSources
  resolveMediaSources?: (item: Item, asset: AudioAsset) => MediaSources
  resolveAttachmentUrl?: (item: Item, attachment: MediaAttachment) => string | undefined
  nativeStorage?: boolean
  onBack: () => void
  onDirtyChange?: (dirty: boolean) => void
  onSave: (item: Item, expectedRevision: number) => Promise<Item>
  onArchive?: (id: StableId, expectedRevision: number) => Promise<void>
  onAttachNativeAudio?: (item: Item, file: File) => Promise<Item>
  onAttachNativeFile?: (item: Item, file: File) => Promise<MediaAttachment>
  onPlayInMiniPlayer?: (item: Item) => void
  onRenderEditRecipe?: (
    item: Item,
    recipeId: StableId,
    onProgress: (progress: EditRenderProgress) => void,
  ) => Promise<Item>
  onSubmit: (item: Item) => Promise<Item>
  onExport: (item: Item) => void
  onBeforeAttachAudio?: (file: File) => void
}

export function ItemEditor({
  item: liveItem,
  missing = false,
  archiveItems,
  dependentScores = [],
  referencedAssets,
  referencedRecords,
  projects,
  activities,
  users,
  currentUser,
  template,
  locale,
  mediaBaseUrl,
  mediaSources,
  resolveMediaSources,
  resolveAttachmentUrl,
  nativeStorage = false,
  onBack,
  onDirtyChange,
  onSave,
  onArchive,
  onAttachNativeAudio,
  onAttachNativeFile,
  onPlayInMiniPlayer,
  onRenderEditRecipe,
  onSubmit,
  onExport,
  onBeforeAttachAudio,
}: ItemEditorProps) {
  // Keep the exact revision being edited. Even a detached audio asset can own
  // an unsaved recipe, and comparing fields against the live row loses that baseline.
  const [item, setBaseItem] = useState(liveItem)
  const [removed, setRemoved] = useState(missing)
  if (missing && !removed) setRemoved(true)
  const baseRevision = item.revision
  const remoteRevision = missing || removed || liveItem.revision !== baseRevision
  const [tab, setTab] = useState<EditorTab>('listen')
  // Images shown in the strip under the player, resolved once per change of the attachments.
  const stripImages = useMemo(
    () =>
      [...(item.attachments ?? [])]
        .sort((left, right) => left.order - right.order)
        .flatMap((attachment) => {
          if (
            !attachment.mimeType.startsWith('image/') &&
            attachment.kind !== 'image' &&
            attachment.kind !== 'sketch'
          )
            return []
          const url =
            resolveAttachmentUrl?.(item, attachment) ?? resolveBrowserAttachmentUrl(attachment)
          return url ? [{ attachment, url }] : []
        }),
    [item, resolveAttachmentUrl],
  )
  const [seekRequest, setSeekRequest] = useState<{ ms: number; nonce: number }>()
  const [title, setTitle] = useState(item.title)
  const [summary, setSummary] = useState(item.summary)
  const [projectId, setProjectId] = useState(item.projectId)
  const [activityId, setActivityId] = useState(item.activityId ?? '')
  const [ownerUserId, setOwnerUserId] = useState(item.ownerUserId)
  const [visibility, setVisibility] = useState(item.visibility)
  const [visibilityEdited, setVisibilityEdited] = useState(false)
  const [inheritedAudience, setInheritedAudience] = useState<AudienceChoice['inheritedFrom']>()
  const [manualCopy, setManualCopy] = useState<{ credit: string; revision: number }>()
  const [tags, setTags] = useState<string[]>(() => [...item.tags])
  const [tagDraft, setTagDraft] = useState('')
  const [recordingCategory, setRecordingCategory] = useState<RecordingCategory | ''>(
    item.recordingCategory ?? '',
  )
  const [acousticEnvironment, setAcousticEnvironment] = useState<AcousticEnvironment | ''>(
    item.acousticEnvironment ?? '',
  )
  const [participantsText, setParticipantsText] = useState((item.participants ?? []).join(', '))
  const [institutionalCode, setInstitutionalCode] = useState(item.institutionalCode ?? '')
  const [rightsHolder, setRightsHolder] = useState(item.rights.rightsHolder ?? '')
  const [license, setLicense] = useState(normalizeLicense(item.rights.license))
  const [customLicenseOpen, setCustomLicenseOpen] = useState(
    () => !isLicenseId(normalizeLicense(item.rights.license)),
  )
  const [consentStatus, setConsentStatus] = useState(item.rights.consentStatus)
  const [sensitivity, setSensitivity] = useState<Sensitivity>(item.rights.sensitivity)
  const [publicLocationPolicy, setPublicLocationPolicy] = useState<LocationPrivacy>(
    item.rights.publicLocationPolicy,
  )
  const [downloadPolicy, setDownloadPolicy] = useState<DownloadPolicy | ''>(
    item.rights.downloadPolicy ?? '',
  )
  const [publicationAllowed, setPublicationAllowed] = useState(item.rights.publicationAllowed)
  const [machineProcessingAllowed, setMachineProcessingAllowed] = useState(
    item.rights.machineProcessingAllowed,
  )
  const [rightsNotes, setRightsNotes] = useState(item.rights.notes ?? '')
  const [customFields, setCustomFields] = useState<Record<string, unknown>>(() =>
    structuredClone(item.customFields),
  )
  const [captureId, setCaptureId] = useState(item.captureEvents[0]?.id)
  const captureEvent = item.captureEvents.find((c) => c.id === captureId) ?? item.captureEvents[0]
  const [recipeDirty, setRecipeDirty] = useState(false)
  const recipeDraft = useRef<unknown>(undefined)
  const rememberRecipe = useCallback(
    (dirty: boolean, draft: unknown) => {
      recipeDraft.current = dirty ? draft : undefined
      setRecipeDirty(dirty)
    },
    [setRecipeDirty],
  )
  const [originalPicker, setOriginalPicker] = useState('')
  const [captureLocal, setCaptureLocal] = useState(situatedLocalInputValue(captureEvent?.startedAt))
  const [recordistId, setRecordistId] = useState(
    captureEvent?.recordistIdentityIds[0] ?? currentUser.actorId,
  )
  const [recorder, setRecorder] = useState(stringField(captureEvent?.equipment, 'recorder'))
  const [microphones, setMicrophones] = useState(
    stringField(captureEvent?.equipment, 'microphones'),
  )
  const [fieldContext, setFieldContext] = useState(captureEvent?.fieldContext ?? '')
  const [addingListening, setAddingListening] = useState(false)
  const [editingListening, setEditingListening] = useState<ListeningRecord>()
  const [runningBirdnet, setRunningBirdnet] = useState(false)
  const [editingLocationId, setEditingLocationId] = useState<StableId | 'new' | null>(null)
  const [locationDraft, setLocationDraft] = useState<MapPickerValue | null>(null)
  const [locationNotice, setLocationNotice] = useState('')
  const [savingLocation, setSavingLocation] = useState(false)
  const [saving, setSaving] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const audioInput = useRef<HTMLInputElement>(null)
  // Attachment captions normally commit on blur. A concurrent removal can
  // invalidate that write while the field is still focused.
  const [attachmentText, setAttachmentText] = useState<
    Record<string, Partial<Pick<MediaAttachment, 'caption' | 'altText'>>>
  >({})
  const attachmentDrafts = remoteRevision
    ? (item.attachments ?? []).flatMap((file) => {
        const text = attachmentText[file.id]
        if (
          !text ||
          ((text.caption ?? file.caption) === file.caption &&
            (text.altText ?? file.altText) === file.altText)
        )
          return []
        return [{ id: file.id, ...text }]
      })
    : []
  const noticeTimer = useRef<number | undefined>(undefined)
  const normalizedParticipants = participantsText
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  const captureDraft = { captureLocal, recordistId, recorder, microphones, fieldContext }
  const captureDirty = captureHasChanges(captureEvent, currentUser.actorId, captureDraft)
  const metadataDirty =
    !!tagDraft.trim() ||
    title !== item.title ||
    summary !== item.summary ||
    projectId !== item.projectId ||
    activityId !== (item.activityId ?? '') ||
    ownerUserId !== item.ownerUserId ||
    visibility !== item.visibility ||
    JSON.stringify(tags) !== JSON.stringify(item.tags) ||
    recordingCategory !== (item.recordingCategory ?? '') ||
    acousticEnvironment !== (item.acousticEnvironment ?? '') ||
    JSON.stringify(normalizedParticipants) !== JSON.stringify(item.participants ?? []) ||
    institutionalCode.trim() !== (item.institutionalCode ?? '') ||
    rightsHolder.trim() !== (item.rights.rightsHolder ?? '') ||
    (normalizeLicense(license) || normalizeLicense(item.rights.license)) !==
      normalizeLicense(item.rights.license) ||
    consentStatus !== item.rights.consentStatus ||
    sensitivity !== item.rights.sensitivity ||
    publicLocationPolicy !== item.rights.publicLocationPolicy ||
    downloadPolicy !== (item.rights.downloadPolicy ?? '') ||
    publicationAllowed !== item.rights.publicationAllowed ||
    machineProcessingAllowed !== item.rights.machineProcessingAllowed ||
    rightsNotes.trim() !== (item.rights.notes ?? '') ||
    JSON.stringify(customFields) !== JSON.stringify(item.customFields) ||
    captureDirty
  const locationDirty = !!locationDraft && JSON.stringify(locationDraft) !== originalPicker
  const dirty =
    editorDirty(metadataDirty, recipeDirty, locationDirty) || attachmentDrafts.length > 0
  useDraftGuard(false, undefined, saving || submitting || savingLocation)
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange])
  function canDiscard(changed: boolean) {
    return !changed || window.confirm(translate(locale, 'youHaveUnsavedChangesDiscardThem'))
  }
  function changeTab(next: EditorTab) {
    if (tab === 'files' && next !== tab) {
      if (!canDiscard(attachmentDrafts.length > 0)) return false
      setAttachmentText({})
    }
    if (tab === 'edit' && next !== tab) {
      if (!canDiscard(recipeDirty)) return false
      setRecipeDirty(false)
    }
    setTab(next)
  }
  function selectCapture(id: StableId) {
    const target = item.captureEvents.find((c) => c.id === id)
    if (!target || !canDiscard(captureDirty)) return
    setCaptureId(id)
    setCaptureLocal(situatedLocalInputValue(target.startedAt))
    setRecordistId(target.recordistIdentityIds[0] ?? currentUser.actorId)
    setRecorder(stringField(target.equipment, 'recorder'))
    setMicrophones(stringField(target.equipment, 'microphones'))
    setFieldContext(target.fieldContext ?? '')
  }

  useEffect(() => {
    if (!dirty) return
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => window.removeEventListener('beforeunload', warnBeforeUnload)
  }, [dirty])

  function leaveEditor() {
    if (saving || submitting || savingLocation || !canDiscard(dirty)) return
    onDirtyChange?.(false)
    onBack()
  }

  function downloadDraft(listeningDraft?: unknown) {
    // Export raw controls, including incomplete input that a sidecar would reject or trim.
    const draft = {
      format: 'cesta-private-item-draft@1',
      itemId: item.id,
      workspaceId: item.workspaceId,
      baseRevision,
      title,
      summary,
      projectId,
      activityId,
      ownerUserId,
      visibility,
      tags,
      tagDraft,
      recordingCategory,
      acousticEnvironment,
      participantsText,
      institutionalCode,
      rights: {
        rightsHolder,
        license,
        consentStatus,
        sensitivity,
        publicLocationPolicy,
        downloadPolicy,
        publicationAllowed,
        machineProcessingAllowed,
        notes: rightsNotes,
      },
      customFields,
      capture: { captureId, ...captureDraft },
      location: locationDraft && { editingLocationId, ...locationDraft },
      recipe: recipeDirty ? recipeDraft.current : undefined,
      listeningDraft,
      attachmentDrafts,
    }
    downloadBytes(
      new TextEncoder().encode(JSON.stringify(draft, null, 2)),
      'private-cesta-item-draft.json',
      'application/json',
    )
  }

  function reloadEditorFields() {
    const item = liveItem
    setBaseItem(item)
    setRemoved(false)
    setAttachmentText({})
    setLocationDraft(null)
    setEditingLocationId(null)
    setLocationNotice('')
    setRecipeDirty(false)
    setTab('listen')
    setNotice('')
    setTitle(item.title)
    setSummary(item.summary)
    setProjectId(item.projectId)
    setActivityId(item.activityId ?? '')
    setOwnerUserId(item.ownerUserId)
    setVisibility(item.visibility)
    setVisibilityEdited(false)
    setInheritedAudience(undefined)
    setManualCopy(undefined)
    setTags([...item.tags])
    setTagDraft('')
    setRecordingCategory(item.recordingCategory ?? '')
    setAcousticEnvironment(item.acousticEnvironment ?? '')
    setParticipantsText((item.participants ?? []).join(', '))
    setInstitutionalCode(item.institutionalCode ?? '')
    setRightsHolder(item.rights.rightsHolder ?? '')
    const normalizedLicense = normalizeLicense(item.rights.license)
    setLicense(normalizedLicense)
    setCustomLicenseOpen(!isLicenseId(normalizedLicense))
    setConsentStatus(item.rights.consentStatus)
    setSensitivity(item.rights.sensitivity)
    setPublicLocationPolicy(item.rights.publicLocationPolicy)
    setDownloadPolicy(item.rights.downloadPolicy ?? '')
    setPublicationAllowed(item.rights.publicationAllowed)
    setMachineProcessingAllowed(item.rights.machineProcessingAllowed)
    setRightsNotes(item.rights.notes ?? '')
    setCustomFields(structuredClone(item.customFields))
    setCaptureId(item.captureEvents[0]?.id)
    setCaptureLocal(situatedLocalInputValue(item.captureEvents[0]?.startedAt))
    setRecordistId(item.captureEvents[0]?.recordistIdentityIds[0] ?? currentUser.actorId)
    setRecorder(stringField(item.captureEvents[0]?.equipment, 'recorder'))
    setMicrophones(stringField(item.captureEvents[0]?.equipment, 'microphones'))
    setFieldContext(item.captureEvents[0]?.fieldContext ?? '')
    setError('')
  }

  useEffect(
    () => () => {
      if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current)
    },
    [],
  )

  async function saveAggregate(
    next: Item,
    expectedRevision: number,
    message: string,
  ): Promise<Item> {
    setSaving(true)
    setError('')
    try {
      if (expectedRevision !== baseRevision || remoteRevision) {
        throw new ItemChangedElsewhereError()
      }
      const saved = await onSave(next, expectedRevision)
      setBaseItem(saved)
      setNotice(message)
      if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current)
      noticeTimer.current = window.setTimeout(() => setNotice(''), 2400)
      return saved
    } catch (caught) {
      setError(editorErrorMessage(caught, locale))
      throw caught
    } finally {
      setSaving(false)
    }
  }

  async function saveFromChild(next: Item, expectedRevision: number): Promise<Item> {
    if (remoteRevision || expectedRevision !== baseRevision) {
      throw new ItemChangedElsewhereError()
    }
    const saved = await onSave(next, expectedRevision)
    setBaseItem(saved)
    return saved
  }

  function buildMetadataItem(): Item {
    const cleanLicense =
      normalizeLicense(license) || normalizeLicense(item.rights.license) || DEFAULT_LICENSE
    const changes: Parameters<typeof updateItem>[1] = {}
    if (title !== item.title) changes.title = title.trim()
    if (summary !== item.summary) changes.summary = summary
    if (projectId !== item.projectId) changes.projectId = projectId
    if (activityId !== (item.activityId ?? ''))
      changes.activityId = (activityId || undefined) as Item['activityId']
    if (ownerUserId !== item.ownerUserId) changes.ownerUserId = ownerUserId
    if (visibility !== item.visibility) changes.visibility = visibility
    if (tagDraft.trim() || JSON.stringify(tags) !== JSON.stringify(item.tags))
      changes.tags = [...tags, ...tagDraft.split(',')]
    if (recordingCategory !== (item.recordingCategory ?? ''))
      changes.recordingCategory = recordingCategory || undefined
    if (acousticEnvironment !== (item.acousticEnvironment ?? ''))
      changes.acousticEnvironment = acousticEnvironment || undefined
    if (participantsText !== (item.participants ?? []).join(', '))
      changes.participants = normalizedParticipants.length ? normalizedParticipants : undefined
    if (institutionalCode !== (item.institutionalCode ?? ''))
      changes.institutionalCode = institutionalCode.trim() || undefined
    if (JSON.stringify(customFields) !== JSON.stringify(item.customFields))
      changes.customFields = customFields
    const rights = {
      ...item.rights,
      consentStatus,
      sensitivity,
      publicLocationPolicy,
      publicationAllowed,
      machineProcessingAllowed,
    }
    if (rightsHolder !== (item.rights.rightsHolder ?? ''))
      rights.rightsHolder = rightsHolder.trim() || undefined
    if (normalizeLicense(license) !== normalizeLicense(item.rights.license))
      rights.license = cleanLicense
    if (downloadPolicy !== (item.rights.downloadPolicy ?? ''))
      rights.downloadPolicy = downloadPolicy || undefined
    if (rightsNotes !== (item.rights.notes ?? '')) rights.notes = rightsNotes.trim() || undefined
    if (JSON.stringify(rights) !== JSON.stringify(item.rights)) changes.rights = rights
    let next = Object.keys(changes).length
      ? updateItem(item, changes, item.revision, new Date(), currentUser.actorId)
      : item
    if (inheritedAudience && changes.visibility) {
      next = {
        ...next,
        provenance: {
          ...next.provenance,
          '/visibility': {
            source: 'inherited',
            sourceField: inheritedAudience.field,
            inheritedFromId: inheritedAudience.id,
            updatedAt: next.updatedAt,
          },
        },
      }
    }
    if (captureEvent && captureDirty) {
      const patch = capturePatch(captureEvent, currentUser.actorId, captureDraft, locale)
      next = updateCaptureEvent(next, captureEvent.id, patch, next.revision, currentUser.actorId)
    }
    if (next.revision > item.revision + 1) {
      next = { ...next, revision: item.revision + 1 }
    }
    return next
  }

  async function commitMetadata() {
    const next = buildMetadataItem()
    if (next === item) return item
    const saved = await saveAggregate(next, item.revision, translate(locale, 'savedLocally'))
    // Reconcile only the submitted values. A user may already be typing the next edit.
    setTitle((current) => (current === title ? saved.title : current))
    setTags((current) => (current === tags ? saved.tags : current))
    setTagDraft((current) => (current === tagDraft ? '' : current))
    setInstitutionalCode((current) =>
      current === institutionalCode ? (saved.institutionalCode ?? '') : current,
    )
    setRightsHolder((current) =>
      current === rightsHolder ? (saved.rights.rightsHolder ?? '') : current,
    )
    setRightsNotes((current) => (current === rightsNotes ? (saved.rights.notes ?? '') : current))
    setRecorder((current) => (current === recorder ? recorder.trim() : current))
    setMicrophones((current) => (current === microphones ? microphones.trim() : current))
    setInheritedAudience((current) => (current === inheritedAudience ? undefined : current))
    setNotice(translate(locale, 'savedLocally'))
    return saved
  }

  async function saveMetadata() {
    try {
      await commitMetadata()
    } catch (caught) {
      setError(editorErrorMessage(caught, locale, 'unableToSaveItem'))
    }
  }

  async function submitForReview() {
    setSubmitting(true)
    setError('')
    try {
      if (remoteRevision) throw new ItemChangedElsewhereError()
      const latest = metadataDirty ? await commitMetadata() : item
      const submitted = await onSubmit(latest)
      setBaseItem(submitted)
      setNotice(translate(locale, 'readyForLocalReview'))
    } catch (caught) {
      setError(
        caught instanceof DomainInvariantError
          ? caught.issues.join(' ')
          : caught instanceof Error
            ? caught.message
            : translate(locale, 'unableToSubmitItem'),
      )
    } finally {
      setSubmitting(false)
    }
  }

  async function saveRecord({ record, location }: ListeningRecordSubmission) {
    let next = item
    if (location) {
      next = updateItem(
        next,
        { locations: [...next.locations, location] },
        next.revision,
        new Date(),
        currentUser.actorId,
      )
    }
    const existing = next.listeningRecords.some((candidate) => candidate.id === record.id)
    next = existing
      ? reviseListeningRecord(
          next,
          record.id,
          {
            target: record.target,
            title: record.title,
            body: record.body,
            language: record.language,
            listenedAt: record.listenedAt,
            locationId: record.locationId,
            method: record.method,
            context: record.context,
            visibility: record.visibility,
            epistemicSummary: record.epistemicSummary,
            statements: record.statements,
            annotations: record.annotations,
            customFields: record.customFields,
          },
          next.revision,
          recordActorId(record, currentUser),
          new Date(record.updatedAt),
        )
      : addListeningRecord(next, record, new Date(record.updatedAt))
    if (next.revision > item.revision + 1) {
      next = { ...next, revision: item.revision + 1 }
    }
    await saveAggregate(next, item.revision, translate(locale, 'savedLocally'))
  }

  function openNewListening() {
    setEditingListening(undefined)
    setAddingListening(true)
  }

  function openListeningEditor(record: ListeningRecord) {
    setEditingListening(record)
    setAddingListening(true)
  }

  async function removeRecord(recordId: ListeningRecord['id']) {
    const record = item.listeningRecords.find((candidate) => candidate.id === recordId)
    if (!record) return
    if (referencedRecords?.get(recordId)?.size)
      throw new Error(translate(locale, 'scoreDetachRecord'))
    const next = removeListeningRecord(
      item,
      recordId,
      item.revision,
      recordActorId(record, currentUser),
    )
    await saveAggregate(next, item.revision, translate(locale, 'savedLocally'))
  }

  async function attachFile(file: File) {
    setError('')
    let assetId: Item['audioAssets'][number]['id'] | undefined
    try {
      if (remoteRevision) throw new ItemChangedElsewhereError()
      onBeforeAttachAudio?.(file)
      if (nativeStorage && onAttachNativeAudio) {
        const updated = await onAttachNativeAudio(item, file)
        setBaseItem(updated)
        setNotice(translate(locale, 'savedLocally'))
        return
      }
      const reference = await createBrowserAudioReference(file, item.id)
      assetId = reference.id
      let next = attachAudioAsset(item, reference)
      if (!next.captureEvents.some((event) => event.assetId === reference.id)) {
        const now = new Date().toISOString()
        const captureLocation = next.locations.find((candidate) => candidate.role === 'capture')
        const event: CaptureEvent = {
          id: createStableId(),
          itemId: next.id,
          assetId: reference.id,
          ...(captureLocation ? { locationId: captureLocation.id } : {}),
          recordistIdentityIds: [currentUser.actorId],
          equipment: {},
          customFields: {},
          createdAt: now,
          updatedAt: now,
          revision: 1,
        }
        next = addCaptureEvent(next, event)
      }
      await saveAggregate(next, item.revision, translate(locale, 'savedLocally'))
    } catch (caught) {
      if (assetId) releaseBrowserAudio(item.id, assetId)
      setError(editorErrorMessage(caught, locale, 'unableToAttachAudio'))
    }
  }

  async function removeAsset(assetId: Item['audioAssets'][number]['id']) {
    try {
      const next = removeAudioAsset(item, assetId, item.revision)
      await saveAggregate(next, item.revision, translate(locale, 'savedLocally'))
      releaseBrowserAudio(item.id, assetId)
    } catch (caught) {
      setError(editorErrorMessage(caught, locale, 'unableToSaveItem'))
    }
  }

  function addTagsFromDraft(raw: string) {
    const incoming = raw
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
    if (incoming.length === 0) return
    setTags((current) => [...new Set([...current, ...incoming])])
    setTagDraft('')
  }

  async function addAttachmentFiles(files: File[]) {
    if (remoteRevision) throw new ItemChangedElsewhereError()
    // Checked before anything is stored, in the browser as on desktop.
    if (files.some((file) => file.size > ATTACHMENT_MAX_BYTES)) {
      throw new Error(translate(locale, 'attachmentTooLarge'))
    }
    let next = item
    const addedBrowserIds: StableId[] = []
    try {
      for (const file of files) {
        const attachment =
          nativeStorage && onAttachNativeFile
            ? await onAttachNativeFile(next, file)
            : await createBrowserMediaAttachment(file, next.id, {
                order: (next.attachments ?? []).length,
                visibility: next.visibility,
              })
        if (!nativeStorage || !onAttachNativeFile) {
          addedBrowserIds.push(attachment.id)
        }
        next = addMediaAttachment(next, attachment)
      }
      await saveAggregate(next, item.revision, translate(locale, 'savedLocally'))
    } catch (caught) {
      for (const id of addedBrowserIds) releaseBrowserAttachment(item.id, id)
      throw caught
    }
  }

  async function editAttachment(
    attachmentId: StableId,
    changes: Partial<
      Pick<MediaAttachment, 'kind' | 'caption' | 'altText' | 'isCover' | 'visibility'>
    >,
  ) {
    const next = updateMediaAttachment(item, attachmentId, changes, item.revision)
    await saveAggregate(next, item.revision, translate(locale, 'savedLocally'))
  }

  async function deleteAttachment(attachmentId: StableId) {
    const next = removeMediaAttachment(item, attachmentId, item.revision)
    await saveAggregate(next, item.revision, translate(locale, 'savedLocally'))
    releaseBrowserAttachment(item.id, attachmentId)
  }

  async function reorderAttachments(orderedIds: StableId[]) {
    const next = reorderMediaAttachments(item, orderedIds, item.revision)
    await saveAggregate(next, item.revision, translate(locale, 'savedLocally'))
  }

  function startAddLocation() {
    setLocationNotice('')
    if (!canDiscard(locationDirty)) return
    setEditingLocationId('new')
    const initial: MapPickerValue = {
      label: '',
      privacy: item.rights.publicLocationPolicy,
      role: item.audioAssets.length > 0 ? 'capture' : 'listening',
      source: 'manual',
    }
    setOriginalPicker(JSON.stringify(initial))
    setLocationDraft(initial)
  }

  function startEditLocation(location: Location) {
    setLocationNotice('')
    if (!canDiscard(locationDirty)) return
    setOriginalPicker(JSON.stringify(pickerValueFromLocation(location)))
    setEditingLocationId(location.id)
    setLocationDraft(pickerValueFromLocation(location))
  }

  async function saveLocationDraft() {
    if (!locationDraft || !editingLocationId) return
    if (incompletePicker(locationDraft)) {
      setError(translate(locale, 'invalidMapDraft'))
      return
    }
    setSavingLocation(true)
    setError('')
    try {
      const existing =
        editingLocationId === 'new'
          ? undefined
          : item.locations.find((loc) => loc.id === editingLocationId)
      const built = buildLocationFromPicker(locationDraft, existing)
      const nextLocations = existing
        ? item.locations.map((loc) => (loc.id === existing.id ? built : loc))
        : [...item.locations, built]
      const updated = updateItem(
        item,
        { locations: nextLocations },
        item.revision,
        new Date(),
        currentUser.actorId,
      )
      await saveAggregate(updated, item.revision, translate(locale, 'locationSaved'))
      setEditingLocationId(null)
      setLocationDraft(null)
    } catch (caught) {
      // saveAggregate reports its own failures; this covers building the location and the Item.
      setError(editorErrorMessage(caught, locale, 'unableToSaveItem'))
    } finally {
      setSavingLocation(false)
    }
  }

  async function removeLocation(locationId: StableId) {
    setError('')
    try {
      const nextLocations = item.locations.filter((loc) => loc.id !== locationId)
      const updated = updateItem(
        item,
        { locations: nextLocations },
        item.revision,
        new Date(),
        currentUser.actorId,
      )
      await saveAggregate(updated, item.revision, translate(locale, 'locationRemoved'))
      if (editingLocationId === locationId) {
        setEditingLocationId(null)
        setLocationDraft(null)
      }
    } catch (caught) {
      setError(editorErrorMessage(caught, locale, 'unableToSaveItem'))
    }
  }

  async function analyzeWithBirdnet() {
    if (
      !original ||
      !mediaSources?.audioUrl ||
      !item.rights.machineProcessingAllowed ||
      !birdnetAnalysisAvailable()
    )
      return
    setRunningBirdnet(true)
    setError('')
    try {
      const cfg = loadBirdnetConfig()
      const decoded = await decodeAudioUrlToPcm(mediaSources.audioUrl)
      const capturePoint =
        capture?.geometry?.type === 'Point' ? capture.geometry.coordinates : undefined
      const analysis = await runBirdnetAnalysis({
        machineProcessingAllowed: item.rights.machineProcessingAllowed,
        pcmSamples: decoded.samples,
        sampleRate: decoded.sampleRate,
        channels: decoded.channels,
        minConfidence: cfg.minConfidence,
        useGeoFilter: cfg.useGeoFilter,
        coordinates: capturePoint ? { lat: capturePoint[1], lng: capturePoint[0] } : undefined,
        recordedAt: recordedAt ? new Date(recordedAt) : new Date(item.createdAt),
        locale,
      })
      const record = buildBirdnetListeningRecord({
        item,
        asset: original,
        analysis,
        responsibleUserId: currentUser.id,
        locale,
      })
      const next = addListeningRecord(item, record)
      await saveAggregate(next, item.revision, translate(locale, 'birdnet24AnalysisSavedAs'))
    } catch (caught) {
      setError(editorErrorMessage(caught, locale, 'unexpectedError'))
    } finally {
      setRunningBirdnet(false)
    }
  }

  function canUseSavedItem() {
    if (remoteRevision || dirty || saving || submitting || savingLocation) {
      setError(translate(locale, remoteRevision ? 'itemChangedElsewhere' : 'saveBeforeSharing'))
      return false
    }
    return true
  }

  async function copyCredit(privateCopy = false) {
    if (!canUseSavedItem()) return
    const credit = formatItemCredit(item, projects, users, locale, { privateCopy, template })
    setManualCopy(undefined)
    setError('')
    setNotice('')
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(credit)
      setNotice(translate(locale, 'creditCopied'))
      if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current)
      noticeTimer.current = window.setTimeout(() => setNotice(''), 2600)
    } catch {
      setManualCopy({ credit, revision: item.revision })
      setError(translate(locale, 'unableToCopyToClipboard'))
    }
  }

  function moveToContext(nextProjectId: StableId, nextActivityId: string) {
    const project = projects.find((p) => p.id === nextProjectId)
    const activity = activities.find(
      (a) => a.id === nextActivityId && a.projectId === nextProjectId,
    )
    if (!project || (nextActivityId && !activity)) return
    const explicit =
      visibilityEdited || (!inheritedAudience && item.provenance['/visibility']?.source === 'user')
    const choice = audienceAfterMove(
      project,
      activity,
      visibility,
      () => explicit && window.confirm(translate(locale, 'keepAudienceOnMove')),
    )
    setProjectId(nextProjectId)
    setActivityId(nextActivityId)
    if (choice.inheritedFrom) {
      setVisibility(choice.visibility)
      setVisibilityEdited(false)
      setInheritedAudience(choice.inheritedFrom)
      setNotice(translate(locale, 'audienceNarrowed'))
    } else if (inheritedAudience) {
      // Keep a narrower audience without retaining the previous context as its source.
      setInheritedAudience(undefined)
      setNotice('')
    }
  }

  const original = primaryAudioAsset(item)
  const tabs = {
    id: useId(),
    value: tab,
    values: [
      'listen',
      ...(original ? (['edit'] as const) : []),
      'notes',
      'metadata',
      'map',
      'files',
      'rights',
      'history',
    ] as const,
  }
  const capture = item.locations.find((location) => location.role === 'capture')
  const listening = item.locations.find((location) => location.role === 'listening')
  const recordedAt =
    captureEvent?.startedAt?.utc ??
    captureEvent?.startedAt?.local ??
    original?.embeddedCreatedAt?.utc ??
    original?.embeddedCreatedAt?.local
  const hasNativeArtifacts = nativeStorage && Boolean(item.customFields['cesta:derivatives'])
  const readinessIssues = template ? collectItemReadinessIssues(item, template, 'submission') : []
  const templateCustomFields =
    template?.fields.filter((field) => field.visible && field.key.startsWith('custom:')) ?? []

  return (
    <div className="editor-layout">
      <section className="editor-main">
        <header className="editor-header">
          <div className="breadcrumb">
            <button type="button" onClick={leaveEditor}>
              {translate(locale, 'library')}
            </button>
            <span>/</span>
            <h1>{title.trim() || item.title || translate(locale, 'item')}</h1>
          </div>
          <div className="editor-title-row">
            <button
              className="button button--icon back-button"
              type="button"
              onClick={leaveEditor}
              aria-label={translate(locale, 'back')}
            >
              <ArrowLeft aria-hidden="true" />
            </button>
            <input
              className="editor-title-input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              aria-label={translate(locale, 'title')}
            />
            <StatusLabel status={item.status} locale={locale} />
            <div className="item-tools">
              {!remoteRevision && original && onPlayInMiniPlayer && (
                <button
                  className="button button--quiet"
                  type="button"
                  onClick={() => onPlayInMiniPlayer(item)}
                >
                  <Play aria-hidden="true" /> {translate(locale, 'queueAndPlay')}
                </button>
              )}
              {birdnetAnalysisAvailable() &&
                original &&
                mediaSources?.audioUrl &&
                item.rights.machineProcessingAllowed && (
                  <button
                    className="button button--quiet"
                    type="button"
                    disabled={remoteRevision || runningBirdnet}
                    onClick={() => void analyzeWithBirdnet()}
                  >
                    <Bird aria-hidden="true" />
                    {runningBirdnet ? translate(locale, 'analyzing') : 'BirdNET 2.4'}
                  </button>
                )}
              <button
                className="button button--quiet"
                type="button"
                disabled={remoteRevision}
                onClick={() => void copyCredit()}
              >
                <Copy aria-hidden="true" /> {translate(locale, 'copyCredit')}
              </button>
              <button
                className="button button--quiet"
                type="button"
                disabled={remoteRevision}
                title={translate(locale, 'localPrivateCopy')}
                onClick={() => {
                  if (canUseSavedItem()) onExport(item)
                }}
              >
                {translate(locale, 'export')} · {translate(locale, 'private')}
              </button>
              {onArchive && dependentScores.length > 0 && (
                <details>
                  <summary>
                    {translate(locale, 'composer')} · {dependentScores.length}
                  </summary>
                  <small>
                    {translate(locale, 'scoreDetachItem')} {dependentScores.join(' · ')}
                  </small>
                </details>
              )}
              {onArchive && dependentScores.length === 0 && (
                <ConfirmDeleteButton
                  key={baseRevision}
                  className="icon-button danger-button"
                  disabled={remoteRevision || saving || submitting || savingLocation}
                  locale={locale}
                  // The desktop Library keeps an archived Item (soft delete); the browser profile
                  // deletes it and its stored files.
                  label={`${translate(locale, nativeStorage ? 'archiveItemAction' : 'deleteItemAction')} ${item.title}`}
                  onConfirm={() => {
                    if (remoteRevision || !canDiscard(dirty)) return
                    setSubmitting(true)
                    void onArchive(item.id, baseRevision)
                      .catch((caught: unknown) => setError(editorErrorMessage(caught, locale)))
                      .finally(() => setSubmitting(false))
                  }}
                >
                  <Trash2 aria-hidden="true" />
                </ConfirmDeleteButton>
              )}
              {item.status === 'draft' && (
                <button
                  className="button button--quiet"
                  type="button"
                  onClick={submitForReview}
                  disabled={submitting || saving || remoteRevision}
                >
                  <ClipboardCheck aria-hidden="true" />
                  {submitting ? translate(locale, 'saving') : translate(locale, 'submitted')}
                </button>
              )}
            </div>
            <button
              className="button button--primary item-save"
              type="button"
              onClick={saveMetadata}
              disabled={
                !metadataDirty ||
                saving ||
                submitting ||
                remoteRevision ||
                title.trim().length === 0
              }
            >
              {saving ? translate(locale, 'saving') : translate(locale, 'saveChanges')}
            </button>
          </div>
          <TabList
            {...tabs}
            className="editor-tabs"
            label={translate(locale, 'itemSections')}
            onChange={changeTab}
          >
            {(value) => translate(locale, value)}
          </TabList>
        </header>

        {manualCopy && manualCopy.revision === item.revision && !dirty && !remoteRevision && (
          <label className="field">
            {translate(locale, 'creditManualCopy')}
            <textarea
              readOnly
              value={manualCopy.credit}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
        )}
        {remoteRevision && (
          <div className="editor-revision-conflict" role="alert">
            <p>{translate(locale, missing ? 'itemRemovedElsewhere' : 'itemChangedElsewhere')}</p>
            <small>{translate(locale, 'itemDraftDescription')}</small>
            <button className="button button--quiet" type="button" onClick={() => downloadDraft()}>
              {translate(locale, 'downloadItemDraft')}
            </button>
            <button
              className="button button--quiet"
              type="button"
              disabled={saving || submitting || savingLocation}
              onClick={() => {
                if (missing) leaveEditor()
                else if (canDiscard(dirty)) reloadEditorFields()
              }}
            >
              {translate(locale, missing ? 'closeItemDraft' : 'loadSavedVersion')}
            </button>
          </div>
        )}

        <TabPanels {...tabs} className="editor-content">
          {tab === 'listen' && (
            <>
              {remoteRevision ? null : original ? (
                <MediaSurface
                  key={original.id}
                  asset={original}
                  locale={locale}
                  mediaBaseUrl={mediaBaseUrl}
                  sources={mediaSources}
                  seekRequest={seekRequest}
                  annotations={currentListeningRecords(item).flatMap((record) =>
                    record.annotations.filter(
                      (annotation) => annotation.targetAssetId === original.id,
                    ),
                  )}
                />
              ) : (
                <div className="listening-only-surface">
                  <div>
                    <FileAudio aria-hidden="true" />
                  </div>
                  <h2>
                    {(item.attachments?.length ?? 0) > 0 && item.listeningRecords.length === 0
                      ? translate(locale, 'media')
                      : translate(locale, 'listening')}
                  </h2>
                  <p>{translate(locale, 'listeningStandalone')}</p>
                </div>
              )}
              {!remoteRevision && stripImages.length > 0 && (
                <div className="attachment-strip" aria-label={translate(locale, 'attachments')}>
                  {stripImages.map(({ attachment, url }) => (
                    <button
                      key={attachment.id}
                      type="button"
                      className="attachment-strip__item"
                      title={attachment.caption || attachment.originalFilename}
                      onClick={() => {
                        setTab('files')
                        document.getElementById(`${tabs.id}-tab-files`)?.focus()
                      }}
                    >
                      <img
                        src={url}
                        alt={
                          attachment.altText || attachment.caption || attachment.originalFilename
                        }
                      />
                    </button>
                  ))}
                </div>
              )}
              <ListeningRecords
                item={item}
                users={users}
                locale={locale}
                onAdd={openNewListening}
                onEdit={openListeningEditor}
                onRemove={removeRecord}
                referencedRecords={referencedRecords}
                readOnly={remoteRevision || saving || submitting}
                onSeekAnnotation={
                  original
                    ? (startMs) =>
                        setSeekRequest((current) => ({
                          ms: startMs,
                          nonce: (current?.nonce ?? 0) + 1,
                        }))
                    : undefined
                }
                currentUser={currentUser}
              />
            </>
          )}

          {tab === 'edit' && original && (
            <Suspense
              fallback={
                <div className="editor-loading">{translate(locale, 'loadingAudioEditor')}</div>
              }
            >
              <AudioRecipeEditor
                key={original.id}
                onDirtyChange={rememberRecipe}
                readOnly={remoteRevision}
                item={item}
                original={original}
                userId={currentUser.id}
                locale={locale}
                mediaBaseUrl={mediaBaseUrl}
                resolveMediaSources={remoteRevision ? undefined : resolveMediaSources}
                onSave={saveFromChild}
                onRender={
                  onRenderEditRecipe
                    ? async (editItem, recipeId, onProgress) => {
                        if (remoteRevision) throw new ItemChangedElsewhereError()
                        const saved = await onRenderEditRecipe(editItem, recipeId, onProgress)
                        setBaseItem(saved)
                        return saved
                      }
                    : undefined
                }
              />
            </Suspense>
          )}

          {tab === 'notes' && (
            <section className="editor-section">
              <div className="section-heading">
                <h2>{translate(locale, 'notes')}</h2>
                <button
                  className="text-button"
                  type="button"
                  disabled={remoteRevision}
                  onClick={openNewListening}
                >
                  {translate(locale, 'addListening')} <Plus aria-hidden="true" />
                </button>
              </div>
              <label className="field field--wide">
                <span>{translate(locale, 'itemSummary')}</span>
                <textarea
                  rows={5}
                  value={summary}
                  onChange={(event) => setSummary(event.target.value)}
                />
              </label>
              <ListeningRecords
                item={item}
                users={users}
                locale={locale}
                onAdd={openNewListening}
                onEdit={openListeningEditor}
                onRemove={removeRecord}
                referencedRecords={referencedRecords}
                readOnly={remoteRevision || saving || submitting}
                currentUser={currentUser}
                compact
              />
            </section>
          )}

          {tab === 'metadata' && (
            <section className="editor-section metadata-review">
              <header className="metadata-review-heading">
                <div>
                  <span className="eyebrow">{translate(locale, 'preservationRecord')}</span>
                  <h2>{translate(locale, 'metadata')}</h2>
                  <p>{translate(locale, 'metadataReviewDescription')}</p>
                </div>
                <span className="metadata-revision">
                  {translate(locale, 'schema')} 0.1.0 ·{' '}
                  {translate(locale, 'revision').toLocaleLowerCase(locale)} {item.revision}
                </span>
              </header>

              <div className="metadata-identity-card">
                <FileAudio aria-hidden="true" />
                <div>
                  <span>{translate(locale, 'originalFile')}</span>
                  <strong>
                    {original?.originalFilename ?? translate(locale, 'noAudioOriginal')}
                  </strong>
                  <small>
                    {original
                      ? `${formatBytes(original.fileSizeBytes, locale)} · ${original.mimeType}`
                      : '—'}
                  </small>
                </div>
                <div className="metadata-stable-id">
                  <span>{translate(locale, 'stableId')}</span>
                  <code>{item.id}</code>
                </div>
              </div>

              <section className="metadata-card">
                <header>
                  <Tag aria-hidden="true" />
                  <div>
                    <h3>{translate(locale, 'descriptorsAndTags')}</h3>
                    <p>
                      {translate(
                        locale,
                        'editorialClassificationAcousticEnvironmentParticipantsAnd',
                      )}
                    </p>
                  </div>
                </header>
                <div className="capture-form-grid">
                  <label className="field">
                    <span>{translate(locale, 'recordingCategory')}</span>
                    <select
                      value={recordingCategory}
                      onChange={(event) =>
                        setRecordingCategory(event.target.value as RecordingCategory | '')
                      }
                    >
                      <option value="">{translate(locale, 'unspecified')}</option>
                      {RECORDING_CATEGORIES.map((category) => (
                        <option key={category} value={category}>
                          {recordingCategoryText(category, locale)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>{translate(locale, 'acousticEnvironment')}</span>
                    <select
                      value={acousticEnvironment}
                      onChange={(event) =>
                        setAcousticEnvironment(event.target.value as AcousticEnvironment | '')
                      }
                    >
                      <option value="">{translate(locale, 'unspecified')}</option>
                      {ACOUSTIC_ENVIRONMENTS.map((env) => (
                        <option key={env} value={env}>
                          {acousticEnvironmentText(env, locale)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>{translate(locale, 'participants')}</span>
                    <input
                      value={participantsText}
                      onChange={(event) => setParticipantsText(event.target.value)}
                      placeholder={translate(locale, 'participantsPlaceholder')}
                    />
                  </label>
                  <label className="field">
                    <span>{translate(locale, 'institutionalCode')}</span>
                    <input
                      value={institutionalCode}
                      onChange={(event) => setInstitutionalCode(event.target.value)}
                      placeholder={translate(locale, 'institutionalCodePlaceholder')}
                    />
                  </label>
                  <div className="field field--wide tag-chips-editor">
                    <span>{translate(locale, 'tags')}</span>
                    {tags.length > 0 && (
                      <div className="tag-chips-list">
                        {tags.map((tag) => (
                          <span className="tag-chip" key={tag}>
                            {tag}
                            <button
                              type="button"
                              aria-label={`${translate(locale, 'removeTag')} ${tag}`}
                              onClick={() =>
                                setTags((current) => current.filter((entry) => entry !== tag))
                              }
                            >
                              <X aria-hidden="true" size={12} />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                    <input
                      aria-label={translate(locale, 'tags')}
                      value={tagDraft}
                      placeholder={translate(locale, 'addTagPlaceholder')}
                      onChange={(event) => setTagDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ',') {
                          event.preventDefault()
                          addTagsFromDraft(tagDraft)
                        }
                      }}
                      onBlur={() => {
                        if (tagDraft.trim()) addTagsFromDraft(tagDraft)
                      }}
                    />
                  </div>
                </div>
              </section>

              {templateCustomFields.length > 0 && (
                <section className="metadata-card template-custom-fields">
                  <header>
                    <ClipboardCheck aria-hidden="true" />
                    <div>
                      <h3>{translate(locale, 'projectFields')}</h3>
                      <p>{translate(locale, 'fieldsConfiguredByTheActiveProject')}</p>
                    </div>
                  </header>
                  <div className="template-custom-grid">
                    {templateCustomFields.map((field) => {
                      const key = field.key.slice('custom:'.length)
                      const current = customFields[key]
                      return (
                        <label className="field" key={field.key}>
                          <span>
                            {getLocalizedText(field.label, locale)}
                            {field.requirement !== 'optional' ? ' · *' : ''}
                          </span>
                          {field.vocabulary?.length ? (
                            <select
                              value={typeof current === 'string' ? current : ''}
                              onChange={(event) =>
                                setCustomFields((fields) => ({
                                  ...fields,
                                  [key]: event.target.value,
                                }))
                              }
                            >
                              <option value="">{translate(locale, 'unspecified')}</option>
                              {field.vocabulary.map((entry) => (
                                <option key={entry.value} value={entry.value}>
                                  {getLocalizedText(entry.label, locale)}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              value={typeof current === 'string' ? current : ''}
                              onChange={(event) =>
                                setCustomFields((fields) => ({
                                  ...fields,
                                  [key]: event.target.value,
                                }))
                              }
                            />
                          )}
                          {field.helpText && (
                            <small>{getLocalizedText(field.helpText, locale)}</small>
                          )}
                        </label>
                      )
                    })}
                  </div>
                </section>
              )}

              {original && (
                <>
                  <div className="metadata-grid">
                    <section className="metadata-card">
                      <header>
                        <HardDrive aria-hidden="true" />
                        <div>
                          <h3>{translate(locale, 'technicalProfile')}</h3>
                          <p>{translate(locale, 'technicalProfileNote')}</p>
                        </div>
                      </header>
                      <dl className="technical-table">
                        <div>
                          <dt>{translate(locale, 'container')}</dt>
                          <dd>
                            {original.container?.toUpperCase() ?? translate(locale, 'undetermined')}
                          </dd>
                        </div>
                        <div>
                          <dt>{translate(locale, 'codec')}</dt>
                          <dd>{original.codec ?? translate(locale, 'undetermined')}</dd>
                        </div>
                        <div>
                          <dt>{translate(locale, 'duration')}</dt>
                          <dd>
                            {original.durationMs === undefined
                              ? translate(locale, 'undetermined')
                              : formatMilliseconds(original.durationMs)}
                          </dd>
                        </div>
                        <div>
                          <dt>{translate(locale, 'sampleRate')}</dt>
                          <dd>
                            {original.sampleRateHz
                              ? `${original.sampleRateHz.toLocaleString()} Hz`
                              : translate(locale, 'undetermined')}
                          </dd>
                        </div>
                        <div>
                          <dt>{translate(locale, 'bitDepth')}</dt>
                          <dd>
                            {original.bitDepth
                              ? `${original.bitDepth}-bit`
                              : translate(locale, 'undetermined')}
                          </dd>
                        </div>
                        <div>
                          <dt>{translate(locale, 'channels')}</dt>
                          <dd>
                            {original.channels ?? translate(locale, 'undetermined')}
                            {original.channelLayout ? ` · ${original.channelLayout}` : ''}
                          </dd>
                        </div>
                        <div>
                          <dt>{translate(locale, 'extractor')}</dt>
                          <dd>
                            {original.extractorName ?? translate(locale, 'unspecified')}{' '}
                            {original.extractorVersion ? `· ${original.extractorVersion}` : ''}
                          </dd>
                        </div>
                        <div>
                          <dt>{translate(locale, 'ingestState')}</dt>
                          <dd>{original.ingestStatus}</dd>
                        </div>
                      </dl>
                    </section>

                    <section className="metadata-card checksum-card">
                      <header>
                        <ClipboardCheck aria-hidden="true" />
                        <div>
                          <h3>{translate(locale, 'integrity')}</h3>
                          <p>
                            {translate(
                              locale,
                              hasNativeArtifacts ? 'integrityVerifiedNote' : 'checksumRetainedNote',
                            )}
                          </p>
                        </div>
                      </header>
                      <div className="checksum-state">
                        <CheckCircle2 aria-hidden="true" />
                        <strong>{translate(locale, 'checksumRecorded')}</strong>
                      </div>
                      <code className="checksum-value">{original.sha256}</code>
                      <small>{original.storageUri}</small>
                    </section>
                  </div>

                  <section className="metadata-card raw-reports-card">
                    <header>
                      <FileJson aria-hidden="true" />
                      <div>
                        <h3>{translate(locale, 'rawExtractorReports')}</h3>
                        <p>{translate(locale, 'rawReportsNote')}</p>
                      </div>
                    </header>
                    <RawReport
                      name="ffprobe"
                      value={original.rawExtraction.ffprobe}
                      locale={locale}
                    />
                    <RawReport
                      name="MediaInfo"
                      value={original.rawExtraction.mediainfo}
                      locale={locale}
                    />
                  </section>
                </>
              )}

              {captureEvent && (
                <section className="metadata-card capture-review-card">
                  <header>
                    <ClipboardCheck aria-hidden="true" />
                    <div>
                      <h3>{translate(locale, 'captureContext')}</h3>
                      <p>{translate(locale, 'captureContextNote')}</p>
                    </div>
                  </header>
                  {captureEvent.recordistIdentityIds.length > 1 && (
                    <p>
                      {translate(locale, 'primaryRecordistHint')}{' '}
                      {captureEvent.recordistIdentityIds
                        .slice(1)
                        .map((id) => userName(users, id))
                        .join(', ')}
                    </p>
                  )}
                  {captureEvent.startedAt && !captureEvent.startedAt.confirmed && (
                    <div className="metadata-caution">
                      <AlertTriangle aria-hidden="true" />
                      {translate(locale, 'unconfirmedTimezoneNote')}
                    </div>
                  )}
                  {item.captureEvents.length > 1 && (
                    <label className="field">
                      {translate(locale, 'selectCapture')}
                      <select
                        value={captureEvent.id}
                        onChange={(e) => selectCapture(e.target.value as StableId)}
                      >
                        {item.captureEvents.map((c, i) => (
                          <option key={c.id} value={c.id}>
                            {i + 1} ·{' '}
                            {item.audioAssets.find((a) => a.id === c.assetId)?.originalFilename ??
                              c.id}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div className="capture-form-grid">
                    <label className="field">
                      <span>{translate(locale, 'captureDateTime')}</span>
                      <input
                        type="datetime-local"
                        value={captureLocal.slice(0, 16)}
                        onChange={(event) => setCaptureLocal(event.target.value)}
                      />
                      <small>
                        {translate(locale, 'captureTimeZone')}:{' '}
                        {captureEvent.startedAt?.timeZone ?? resolveTimeZone()}
                      </small>
                    </label>
                    <label className="field">
                      <span>{translate(locale, 'recordist')}</span>
                      <select
                        value={recordistId}
                        onChange={(event) =>
                          setRecordistId(event.target.value as typeof recordistId)
                        }
                      >
                        {!users.some((user) => user.actorId === recordistId) && (
                          <option value={recordistId}>{userName(users, recordistId)}</option>
                        )}
                        {users.map((user) => (
                          <option key={user.id} value={user.actorId}>
                            {user.displayName}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>{translate(locale, 'recorderDevice')}</span>
                      <input
                        value={recorder}
                        onChange={(event) => setRecorder(event.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>{translate(locale, 'microphones')}</span>
                      <input
                        value={microphones}
                        onChange={(event) => setMicrophones(event.target.value)}
                      />
                    </label>
                    <label className="field field--wide capture-context-field">
                      <span>{translate(locale, 'fieldContext')}</span>
                      <textarea
                        rows={3}
                        value={fieldContext}
                        onChange={(event) => setFieldContext(event.target.value)}
                        placeholder={translate(locale, 'fieldContextPlaceholder')}
                      />
                    </label>
                  </div>
                </section>
              )}
            </section>
          )}

          {tab === 'map' && (
            <ItemMapTab
              item={item}
              template={template}
              archiveItems={archiveItems}
              locale={locale}
              editingLocationId={editingLocationId}
              locationDraft={locationDraft}
              savingLocation={savingLocation}
              readOnly={remoteRevision}
              locationNotice={locationNotice}
              onStartAdd={startAddLocation}
              onStartEdit={startEditLocation}
              onRemove={(locationId) => void removeLocation(locationId)}
              onChangeDraft={setLocationDraft}
              onCancelDraft={() => {
                if (!canDiscard(locationDirty)) return
                setEditingLocationId(null)
                setLocationDraft(null)
              }}
              onSaveDraft={() => void saveLocationDraft()}
            />
          )}

          {tab === 'files' && (
            <ItemFilesTab
              item={item}
              locale={locale}
              audioInputRef={audioInput}
              readOnly={remoteRevision}
              onTextDraft={(id, field, value) =>
                setAttachmentText((current) => ({
                  ...current,
                  [id]: { ...current[id], [field]: value },
                }))
              }
              referencedAssets={referencedAssets}
              resolveAttachmentUrl={resolveAttachmentUrl}
              onAttachAudio={attachFile}
              onRemoveAsset={removeAsset}
              onAddAttachmentFiles={addAttachmentFiles}
              onUpdateAttachment={editAttachment}
              onRemoveAttachment={deleteAttachment}
              onReorderAttachments={reorderAttachments}
            />
          )}

          {tab === 'rights' && (
            <ItemRightsTab
              locale={locale}
              rightsHolder={rightsHolder}
              onRightsHolderChange={setRightsHolder}
              license={license}
              onLicenseChange={setLicense}
              customLicenseOpen={customLicenseOpen}
              onCustomLicenseOpenChange={setCustomLicenseOpen}
              consentStatus={consentStatus}
              onConsentStatusChange={setConsentStatus}
              sensitivity={sensitivity}
              onSensitivityChange={setSensitivity}
              publicLocationPolicy={publicLocationPolicy}
              onPublicLocationPolicyChange={setPublicLocationPolicy}
              downloadPolicy={downloadPolicy}
              onDownloadPolicyChange={setDownloadPolicy}
              publicationAllowed={publicationAllowed}
              onPublicationAllowedChange={setPublicationAllowed}
              machineProcessingAllowed={machineProcessingAllowed}
              onMachineProcessingAllowedChange={setMachineProcessingAllowed}
              rightsNotes={rightsNotes}
              onRightsNotesChange={setRightsNotes}
              onCopyCredit={() => void copyCredit()}
              privateCredit={
                dirty || remoteRevision
                  ? undefined
                  : formatItemCredit(item, projects, users, locale, { privateCopy: true })
              }
              onCopyPrivateCredit={() => void copyCredit(true)}
            />
          )}

          {tab === 'history' && <ItemHistoryTab item={item} users={users} locale={locale} />}
        </TabPanels>

        <footer className="editor-status-line" data-revision={item.revision}>
          <span>
            {translate(locale, 'revision')} {item.revision}
          </span>
          <i>·</i>
          {!remoteRevision && (
            <span>
              {hasNativeArtifacts ? 'Sidecar + SQLite' : translate(locale, 'savedLocally')}
            </span>
          )}
          {notice && <strong role="status">{notice}</strong>}
          {error && (
            <strong className="form-error" role="alert">
              {error}
            </strong>
          )}
        </footer>
      </section>

      <ItemContextRail
        item={item}
        locale={locale}
        projects={projects}
        activities={activities}
        users={users}
        template={template}
        readinessIssues={readinessIssues}
        projectId={projectId}
        onProjectChange={(nextProjectId) => {
          if (nextProjectId !== projectId) moveToContext(nextProjectId, '')
        }}
        activityId={activityId}
        onActivityChange={(id) => moveToContext(projectId, id)}
        ownerUserId={ownerUserId}
        onOwnerChange={setOwnerUserId}
        visibility={visibility}
        audienceSource={
          inheritedAudience
            ? 'inherited'
            : visibilityEdited || visibility !== item.visibility
              ? 'entered'
              : undefined
        }
        onVisibilityChange={(value) => {
          setVisibility(value)
          setVisibilityEdited(true)
          setInheritedAudience(undefined)
          setNotice('')
        }}
        consentStatus={consentStatus}
        onConsentStatusChange={setConsentStatus}
        captureEvent={captureEvent}
        recordedAt={recordedAt}
        capture={capture}
        listening={listening}
      />

      {addingListening && (
        <AddListeningDialog
          item={item}
          users={users}
          locale={locale}
          existingRecord={editingListening}
          onClose={() => {
            setAddingListening(false)
            setEditingListening(undefined)
          }}
          onRecoverDraft={remoteRevision ? downloadDraft : undefined}
          onSubmit={saveRecord}
        />
      )}
    </div>
  )
}

function RawReport({ name, value, locale }: { name: string; value: unknown; locale: Locale }) {
  const record = isRecord(value) ? value : undefined
  const status =
    typeof record?.status === 'string' ? record.status : value ? 'retained' : 'unavailable'
  const message = typeof record?.message === 'string' ? record.message : undefined
  return (
    <details className="raw-report">
      <summary>
        <span>
          <strong>{name}</strong>
          <small>{message ?? translate(locale, 'rawReportRetained')}</small>
        </span>
        <i data-status={status}>
          {status === 'unavailable'
            ? translate(locale, 'unavailable')
            : status === 'retained'
              ? translate(locale, 'rawReportRetainedStatus')
              : status}
        </i>
      </summary>
      <pre>{JSON.stringify(value ?? { status: 'unavailable' }, null, 2)}</pre>
    </details>
  )
}
