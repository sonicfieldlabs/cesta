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
  LockKeyhole,
  MapPin,
  Play,
  Plus,
  ShieldCheck,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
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
  LICENSE_IDS,
  isLicenseId,
  licenseLabel,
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
  RevisionConflictError,
  resolveTimeZone,
} from '@cesta/domain'
import { stringField, captureHasChanges, capturePatch, editorDirty } from './captureDraft.js'
import { getLocalizedText, translate, type MessageKey } from '@cesta/i18n'
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton.js'
import { MediaSurface } from '../../components/MediaSurface.js'
import { StatusLabel } from '../../components/StatusLabel.js'
import {
  activityName,
  currentListeningRecords,
  formatBytes,
  formatDate,
  primaryAudioAsset,
  primaryPlace,
  projectName,
  userName,
} from '../../utils.js'
import { AddListeningDialog, type ListeningRecordSubmission } from './AddListeningDialog.js'
import { AttachmentsPanel } from './AttachmentsPanel.js'
import { formatItemCredit } from './itemCredit.js'
import { ListeningRecords } from './ListeningRecords.js'
import { loadBirdnetConfig } from '../bioacoustics/birdnetConfig.js'
import { birdnetAnalysisAvailable } from '../bioacoustics/birdnetManifest.js'
import { buildBirdnetListeningRecord } from '../bioacoustics/birdnetLogic.js'
import { decodeAudioUrlToPcm, runBirdnetAnalysis } from '../bioacoustics/birdnetRunner.js'
import { MapPicker } from '../map/MapPicker.js'
import {
  buildLocationFromPicker,
  pickerValueFromLocation,
  type MapPickerValue,
} from '../map/mapPickerUtils.js'
import { useDraftGuard } from '../../components/draftGuard.js'
import { incompletePicker } from '../map/mapPickerUtils.js'
import { formatCoordinates } from '../map/placeSearch.js'

const AudioRecipeEditor = lazy(() =>
  import('./AudioRecipeEditor.js').then((module) => ({ default: module.AudioRecipeEditor })),
)

type EditorTab = 'listen' | 'edit' | 'notes' | 'metadata' | 'map' | 'files' | 'rights' | 'history'

interface ItemEditorProps {
  archiveItems?: Item[]
  dependentScores?: string[]
  referencedAssets?: Set<StableId>
  item: Item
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
  onArchive?: (id: StableId) => Promise<void>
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
  item,
  archiveItems,
  dependentScores = [],
  referencedAssets,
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
  const [baseRevision, setBaseRevision] = useState(item.revision)
  const [title, setTitle] = useState(item.title)
  const [summary, setSummary] = useState(item.summary)
  const [projectId, setProjectId] = useState(item.projectId)
  const [activityId, setActivityId] = useState(item.activityId ?? '')
  const [ownerUserId, setOwnerUserId] = useState(item.ownerUserId)
  const [visibility, setVisibility] = useState(item.visibility)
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
  const noticeTimer = useRef<number | undefined>(undefined)
  const remoteRevision = item.revision !== baseRevision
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
  const dirty = editorDirty(metadataDirty, recipeDirty, locationDirty)
  useDraftGuard(false, undefined, saving || submitting || savingLocation)
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange])
  function canDiscard(changed: boolean) {
    return !changed || window.confirm(translate(locale, 'youHaveUnsavedChangesDiscardThem'))
  }
  function changeTab(next: EditorTab) {
    if (tab === 'edit' && next !== tab) {
      if (!canDiscard(recipeDirty)) return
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

  function reloadEditorFields() {
    setTitle(item.title)
    setSummary(item.summary)
    setProjectId(item.projectId)
    setActivityId(item.activityId ?? '')
    setOwnerUserId(item.ownerUserId)
    setVisibility(item.visibility)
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
    setBaseRevision(item.revision)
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
      setBaseRevision(saved.revision)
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
    setBaseRevision(saved.revision)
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
    if (captureEvent && captureDirty) {
      const patch = capturePatch(captureEvent, currentUser.actorId, captureDraft, locale)
      next = updateCaptureEvent(next, captureEvent.id, patch, next.revision, currentUser.actorId)
    }
    if (next.revision > item.revision + 1) {
      next = { ...next, revision: item.revision + 1 }
    }
    return next
  }

  async function saveMetadata() {
    try {
      const next = buildMetadataItem()
      if (next === item) return
      await saveAggregate(next, item.revision, translate(locale, 'savedLocally'))
      setTags(next.tags)
      setTagDraft('')
    } catch (caught) {
      setError(editorErrorMessage(caught, locale, 'unableToSaveItem'))
    }
  }

  async function submitForReview() {
    setSubmitting(true)
    setError('')
    try {
      if (remoteRevision) throw new ItemChangedElsewhereError()
      const latest = metadataDirty
        ? await saveAggregate(buildMetadataItem(), item.revision, translate(locale, 'savedLocally'))
        : item
      const submitted = await onSubmit(latest)
      setBaseRevision(submitted.revision)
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
      onBeforeAttachAudio?.(file)
      if (nativeStorage && onAttachNativeAudio) {
        const updated = await onAttachNativeAudio(item, file)
        setBaseRevision(updated.revision)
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

  async function copyCredit() {
    const credit = formatItemCredit(
      metadataDirty
        ? {
            ...item,
            title: title.trim() || item.title,
            institutionalCode: institutionalCode.trim() || undefined,
            rights: {
              ...item.rights,
              rightsHolder: rightsHolder.trim() || undefined,
              license: normalizeLicense(license) || normalizeLicense(item.rights.license),
            },
          }
        : item,
      projects,
      users,
      locale,
    )
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(credit)
      }
      setNotice(translate(locale, 'creditCopied'))
      if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current)
      noticeTimer.current = window.setTimeout(() => setNotice(''), 2600)
    } catch {
      setError(translate(locale, 'unableToCopyToClipboard'))
    }
  }

  const original = primaryAudioAsset(item)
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
            <span>{item.title}</span>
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
              {original && onPlayInMiniPlayer && (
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
                    disabled={runningBirdnet}
                    onClick={() => void analyzeWithBirdnet()}
                  >
                    <Bird aria-hidden="true" />
                    {runningBirdnet ? translate(locale, 'analyzing') : 'BirdNET 2.4'}
                  </button>
                )}
              <button
                className="button button--quiet"
                type="button"
                onClick={() => void copyCredit()}
              >
                <Copy aria-hidden="true" /> {translate(locale, 'copyCredit')}
              </button>
              <button
                className="button button--quiet"
                type="button"
                title={translate(locale, 'localPrivateCopy')}
                onClick={() => onExport(item)}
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
                  className="icon-button danger-button"
                  locale={locale}
                  // The desktop Library keeps an archived Item (soft delete); the browser profile
                  // deletes it and its stored files.
                  label={`${translate(locale, nativeStorage ? 'archiveItemAction' : 'deleteItemAction')} ${item.title}`}
                  onConfirm={() => {
                    if (canDiscard(dirty)) void onArchive(item.id)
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
                  disabled={submitting}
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
              disabled={saving || remoteRevision || title.trim().length === 0}
            >
              {saving ? translate(locale, 'saving') : translate(locale, 'saveChanges')}
            </button>
          </div>
          <nav
            className="editor-tabs"
            aria-label={translate(locale, 'itemSections')}
            role="tablist"
          >
            {(
              [
                'listen',
                ...(original ? (['edit'] as const) : []),
                'notes',
                'metadata',
                'map',
                'files',
                'rights',
                'history',
              ] as const
            ).map((value) => (
              <button
                key={value}
                type="button"
                role="tab"
                data-selected={tab === value}
                aria-selected={tab === value}
                onClick={() => changeTab(value)}
              >
                {value === 'edit' ? translate(locale, 'edit') : translate(locale, value)}
              </button>
            ))}
          </nav>
        </header>

        {remoteRevision && (
          <div className="editor-revision-conflict" role="alert">
            <p>{translate(locale, 'itemChangedElsewhere')}</p>
            <button
              className="button button--quiet"
              type="button"
              onClick={() => {
                if (canDiscard(metadataDirty)) reloadEditorFields()
              }}
            >
              {translate(locale, 'loadSavedVersion')}
            </button>
          </div>
        )}

        <div className="editor-content">
          {tab === 'listen' && (
            <>
              {original ? (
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
              {stripImages.length > 0 && (
                <div className="attachment-strip" aria-label={translate(locale, 'attachments')}>
                  {stripImages.map(({ attachment, url }) => (
                    <button
                      key={attachment.id}
                      type="button"
                      className="attachment-strip__item"
                      title={attachment.caption || attachment.originalFilename}
                      onClick={() => setTab('files')}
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
                onDirtyChange={setRecipeDirty}
                item={item}
                original={original}
                userId={currentUser.id}
                locale={locale}
                mediaBaseUrl={mediaBaseUrl}
                resolveMediaSources={resolveMediaSources}
                onSave={saveFromChild}
                onRender={
                  onRenderEditRecipe
                    ? async (editItem, recipeId, onProgress) => {
                        if (remoteRevision) throw new ItemChangedElsewhereError()
                        const saved = await onRenderEditRecipe(editItem, recipeId, onProgress)
                        setBaseRevision(saved.revision)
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
                <button className="text-button" type="button" onClick={openNewListening}>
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
            <section className="editor-section">
              <div className="section-heading">
                <div>
                  <h2>{translate(locale, 'map')}</h2>
                  <span>{translate(locale, 'exactLocationProtected')}</span>
                </div>
                <button className="button button--quiet" type="button" onClick={startAddLocation}>
                  <Plus aria-hidden="true" />
                  {translate(locale, 'addLocation')}
                </button>
              </div>

              {editingLocationId && locationDraft && (
                <div className="location-editor-panel">
                  <MapPicker
                    key={editingLocationId}
                    value={locationDraft}
                    locale={locale}
                    archiveItems={archiveItems ?? [item]}
                    publicOnly={item.locations.some(
                      (location) =>
                        location.id === editingLocationId &&
                        !location.geometry &&
                        location.publicGeometry !== undefined,
                    )}
                    onChange={setLocationDraft}
                  />
                  <div className="location-editor-panel__actions">
                    <button
                      className="button button--quiet"
                      type="button"
                      onClick={() => {
                        if (!canDiscard(locationDirty)) return
                        setEditingLocationId(null)
                        setLocationDraft(null)
                      }}
                    >
                      {translate(locale, 'cancel')}
                    </button>
                    <button
                      className="button button--primary"
                      type="button"
                      disabled={savingLocation}
                      onClick={() => void saveLocationDraft()}
                    >
                      {savingLocation
                        ? translate(locale, 'saving')
                        : translate(locale, 'saveLocation')}
                    </button>
                  </div>
                </div>
              )}

              {locationNotice && (
                <p className="boundary-note" role="status">
                  {locationNotice}
                </p>
              )}
              <div className="location-comparison">
                {item.locations.length === 0 ? (
                  <p>{translate(locale, 'noLocationAsserted')}</p>
                ) : (
                  item.locations.map((location) => (
                    <article key={location.id}>
                      <MapPin aria-hidden="true" />
                      <div>
                        <h3>{location.label}</h3>
                        <p>
                          {locationRoleText(location.role, locale)} ·{' '}
                          {locationSourceText(location.source, locale)} ·{' '}
                          {locationPrivacyText(location.privacy, locale)}
                          {location.municipality ? ` · ${location.municipality}` : ''}
                        </p>
                        <div className="location-card-actions">
                          <button
                            className="text-button"
                            type="button"
                            onClick={() => startEditLocation(location)}
                          >
                            {translate(locale, 'editOnMap')}
                          </button>
                          <button
                            className="text-button"
                            type="button"
                            onClick={() => void removeLocation(location.id)}
                          >
                            {translate(locale, 'remove')}
                          </button>
                        </div>
                      </div>
                      <dl>
                        <div>
                          <dt>{translate(locale, 'exactGeometry')}</dt>
                          <dd>
                            {location.geometry?.type === 'Point'
                              ? formatCoordinates(
                                  location.geometry.coordinates[1],
                                  location.geometry.coordinates[0],
                                )
                              : location.geometry
                                ? location.geometry.type
                                : translate(locale, 'none')}
                          </dd>
                        </div>
                        <div>
                          <dt>{translate(locale, 'publicGeometry')}</dt>
                          <dd>
                            {location.publicGeometry?.type === 'Point'
                              ? formatCoordinates(
                                  location.publicGeometry.coordinates[1],
                                  location.publicGeometry.coordinates[0],
                                )
                              : location.publicGeometry
                                ? `${location.publicGeometry.type} (${locationPrivacyText(location.privacy, locale)})`
                                : translate(locale, 'hidden')}
                          </dd>
                        </div>
                      </dl>
                    </article>
                  ))
                )}
              </div>
            </section>
          )}

          {tab === 'files' && (
            <section className="editor-section">
              <div className="section-heading">
                <h2>{translate(locale, 'files')}</h2>
                <input
                  ref={audioInput}
                  className="sr-only"
                  type="file"
                  accept="audio/*"
                  onChange={async (event) => {
                    const file = event.target.files?.[0]
                    if (file) await attachFile(file)
                    event.target.value = ''
                  }}
                />
                <button
                  className="button button--quiet"
                  type="button"
                  onClick={() => audioInput.current?.click()}
                >
                  <Upload aria-hidden="true" /> {translate(locale, 'addAudioReference')}
                </button>
              </div>
              <p className="boundary-note">{translate(locale, 'audioReferenceWarning')}</p>
              <div className="file-list">
                {item.audioAssets.map((asset) => (
                  <article key={asset.id}>
                    <FileAudio aria-hidden="true" />
                    <div>
                      <h3>{asset.originalFilename}</h3>
                      <p>
                        {assetRoleText(asset.role, locale)} · {asset.mimeType} ·{' '}
                        {formatBytes(asset.fileSizeBytes, locale)}
                      </p>
                      <code>{asset.sha256}</code>
                    </div>
                    {asset.role === 'original' || asset.role === 'preservation_master' ? (
                      <small>{translate(locale, 'preservedOriginal')}</small>
                    ) : referencedAssets?.has(asset.id) ||
                      item.listeningRecords.some(
                        (r) =>
                          r.target.assetId === asset.id ||
                          r.annotations.some((a) => a.targetAssetId === asset.id),
                      ) ||
                      item.editRecipes?.some((recipe) => recipe.sourceAssetId === asset.id) ||
                      item.audioAssets.some((a) => a.sourceAssetId === asset.id) ? (
                      <small>{translate(locale, 'linkedAudio')}</small>
                    ) : (
                      <ConfirmDeleteButton
                        className="icon-button danger-button"
                        locale={locale}
                        label={`${translate(locale, 'remove')} ${asset.originalFilename}`}
                        onConfirm={() => void removeAsset(asset.id)}
                      >
                        <Trash2 aria-hidden="true" />
                      </ConfirmDeleteButton>
                    )}
                  </article>
                ))}
              </div>
              <AttachmentsPanel
                attachments={item.attachments ?? []}
                locale={locale}
                resolveUrl={
                  resolveAttachmentUrl
                    ? (attachment) => resolveAttachmentUrl(item, attachment)
                    : undefined
                }
                onAddFiles={addAttachmentFiles}
                onUpdate={editAttachment}
                onRemove={deleteAttachment}
                onReorder={reorderAttachments}
              />
            </section>
          )}

          {tab === 'rights' && (
            <section className="editor-section rights-sheet">
              <div className="section-heading">
                <h2>{translate(locale, 'rights')}</h2>
                <button
                  className="button button--quiet"
                  type="button"
                  onClick={() => void copyCredit()}
                >
                  <Copy aria-hidden="true" /> {translate(locale, 'copyCredit')}
                </button>
              </div>
              <div className="rights-summary">
                <ShieldCheck aria-hidden="true" />
                <div>
                  <strong>{translate(locale, 'reviewRequired')}</strong>
                  <p>{translate(locale, 'rightsReviewNote')}</p>
                </div>
              </div>
              <div className="rights-edit-grid">
                <label className="field">
                  <span>{translate(locale, 'rightsHolder')}</span>
                  <input
                    value={rightsHolder}
                    onChange={(event) => setRightsHolder(event.target.value)}
                    placeholder={translate(locale, 'rightsHolderPlaceholder')}
                  />
                </label>
                <label className="field">
                  <span>{translate(locale, 'license')}</span>
                  <select
                    value={!customLicenseOpen && isLicenseId(license) ? license : '__custom__'}
                    onChange={(event) => {
                      if (event.target.value === '__custom__') {
                        setCustomLicenseOpen(true)
                        if (isLicenseId(license)) setLicense('')
                      } else {
                        setCustomLicenseOpen(false)
                        setLicense(event.target.value)
                      }
                    }}
                  >
                    {LICENSE_IDS.map((id) => (
                      <option key={id} value={id}>
                        {licenseLabel(id, locale)}
                      </option>
                    ))}
                    <option value="__custom__">{translate(locale, 'customLicense')}</option>
                  </select>
                </label>
                {(customLicenseOpen || !isLicenseId(license)) && (
                  <label className="field">
                    <span>{translate(locale, 'itemCustomLicense')}</span>
                    <input value={license} onChange={(event) => setLicense(event.target.value)} />
                  </label>
                )}
                <label className="field">
                  <span>{translate(locale, 'consentStatus')}</span>
                  <select
                    value={consentStatus}
                    onChange={(event) =>
                      setConsentStatus(event.target.value as typeof consentStatus)
                    }
                  >
                    <option value="pending">{translate(locale, 'pending')}</option>
                    <option value="granted">{translate(locale, 'granted')}</option>
                    <option value="restricted">{translate(locale, 'restricted')}</option>
                    <option value="withdrawn">{translate(locale, 'withdrawn')}</option>
                    <option value="unknown">{translate(locale, 'unknown')}</option>
                    <option value="not_required">{translate(locale, 'notRequired')}</option>
                  </select>
                </label>
                <label className="field">
                  <span>{translate(locale, 'sensitivity')}</span>
                  <select
                    value={sensitivity}
                    onChange={(event) => setSensitivity(event.target.value as Sensitivity)}
                  >
                    <option value="normal">{translate(locale, 'sensitivityNormal')}</option>
                    <option value="personal">{translate(locale, 'sensitivityPersonal')}</option>
                    <option value="community">{translate(locale, 'sensitivityCommunity')}</option>
                    <option value="ecological">{translate(locale, 'sensitivityEcological')}</option>
                    <option value="confidential">
                      {translate(locale, 'sensitivityConfidential')}
                    </option>
                  </select>
                </label>
                <label className="field">
                  <span>{translate(locale, 'publicLocation')}</span>
                  <select
                    value={publicLocationPolicy}
                    onChange={(event) =>
                      setPublicLocationPolicy(event.target.value as LocationPrivacy)
                    }
                  >
                    <option value="hidden">{locationPrivacyText('hidden', locale)}</option>
                    <option value="area_only">{locationPrivacyText('area_only', locale)}</option>
                    <option value="blurred">{locationPrivacyText('blurred', locale)}</option>
                    <option value="exact">{locationPrivacyText('exact', locale)}</option>
                  </select>
                </label>
                <label className="field">
                  <span>{translate(locale, 'downloadPolicy')}</span>
                  <select
                    value={downloadPolicy}
                    onChange={(event) =>
                      setDownloadPolicy(event.target.value as DownloadPolicy | '')
                    }
                  >
                    <option value="">{translate(locale, 'unspecified')}</option>
                    <option value="public_original">
                      {translate(locale, 'downloadPublicOriginal')}
                    </option>
                    <option value="pool_only">{translate(locale, 'downloadPoolOnly')}</option>
                    <option value="preview_only">{translate(locale, 'downloadPreviewOnly')}</option>
                    <option value="none">{translate(locale, 'downloadNone')}</option>
                  </select>
                </label>
              </div>
              <div className="rights-toggles">
                <label className="rights-toggle">
                  <input
                    type="checkbox"
                    checked={publicationAllowed}
                    onChange={(event) => setPublicationAllowed(event.target.checked)}
                  />
                  <span>{translate(locale, 'publicationAllowed')}</span>
                </label>
                <label className="rights-toggle">
                  <input
                    type="checkbox"
                    checked={machineProcessingAllowed}
                    onChange={(event) => setMachineProcessingAllowed(event.target.checked)}
                  />
                  <span>{translate(locale, 'machineProcessing')}</span>
                </label>
              </div>
              <label className="field field--wide">
                <span>{translate(locale, 'rightsNotes')}</span>
                <textarea
                  rows={3}
                  value={rightsNotes}
                  onChange={(event) => setRightsNotes(event.target.value)}
                />
              </label>
            </section>
          )}

          {tab === 'history' && (
            <section className="editor-section">
              <h2>{translate(locale, 'history')}</h2>
              <div className="history-list">
                {Object.entries(item.provenance).map(([path, provenance]) => (
                  <article key={path}>
                    <span>{provenance.source}</span>
                    <div>
                      <strong>{path}</strong>
                      <p>
                        {formatDate(provenance.updatedAt, locale)} ·{' '}
                        {provenance.extractor ??
                          userName(users, provenance.actorId ?? item.createdByUserId)}
                      </p>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>

        <footer className="editor-status-line">
          <span>
            {translate(locale, 'revision')} {item.revision}
          </span>
          <i>·</i>
          <span>{hasNativeArtifacts ? 'Sidecar + SQLite' : translate(locale, 'savedLocally')}</span>
          {notice && <strong role="status">{notice}</strong>}
          {error && (
            <strong className="form-error" role="alert">
              {error}
            </strong>
          )}
        </footer>
      </section>

      <aside className="context-rail">
        <h2>{translate(locale, 'context')}</h2>
        <ContextField label={translate(locale, 'project')} source={translate(locale, 'entered')}>
          <select
            value={projectId}
            onChange={(event) => {
              const nextProjectId = event.target.value as typeof projectId
              setProjectId(nextProjectId)
              // Activities belong to a Project; keeping the old Activity when
              // the Project changes would persist a cross-project reference.
              if (nextProjectId !== projectId) setActivityId('')
            }}
          >
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {projectName(projects, project.id, locale)}
              </option>
            ))}
          </select>
        </ContextField>
        <ContextField label={translate(locale, 'activity')} source={translate(locale, 'inherited')}>
          <select value={activityId} onChange={(event) => setActivityId(event.target.value)}>
            <option value="">—</option>
            {activities
              .filter((activity) => activity.projectId === projectId)
              .map((activity) => (
                <option key={activity.id} value={activity.id}>
                  {activityName(activities, activity.id, locale)}
                </option>
              ))}
          </select>
        </ContextField>
        <ContextField label={translate(locale, 'owner')} source={translate(locale, 'entered')}>
          <select
            value={ownerUserId}
            onChange={(event) => setOwnerUserId(event.target.value as typeof ownerUserId)}
          >
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.displayName}
              </option>
            ))}
          </select>
        </ContextField>
        <ContextField
          label={translate(locale, 'captureDate')}
          source={
            captureEvent?.startedAt ? translate(locale, 'entered') : translate(locale, 'detected')
          }
        >
          <input readOnly value={recordedAt ? formatDate(recordedAt, locale) : '—'} />
        </ContextField>
        <ContextField
          label={translate(locale, 'capturePlace')}
          source={
            capture?.source === 'embedded'
              ? translate(locale, 'detected')
              : translate(locale, 'entered')
          }
        >
          <input readOnly value={primaryPlace(item, 'capture')} />
        </ContextField>
        <ContextField
          label={translate(locale, 'listeningPlace')}
          source={
            listening?.source === 'inherited'
              ? translate(locale, 'inherited')
              : translate(locale, 'entered')
          }
        >
          <input readOnly value={primaryPlace(item, 'listening')} />
        </ContextField>
        <ContextField
          label={translate(locale, 'visibility')}
          source={translate(
            locale,
            item.provenance['/visibility']?.source === 'user'
              ? 'entered'
              : item.provenance['/visibility']?.source === 'detected'
                ? 'detected'
                : 'inherited',
          )}
        >
          <select
            value={visibility}
            onChange={(event) => setVisibility(event.target.value as typeof visibility)}
          >
            <option value="private">{translate(locale, 'private')}</option>
            <option value="project">{translate(locale, 'project')}</option>
            <option value="restricted">{translate(locale, 'restricted')}</option>
            <option value="link">{translate(locale, 'link')}</option>
            <option value="public">{translate(locale, 'public')}</option>
          </select>
        </ContextField>
        <ContextField
          label={translate(locale, 'rights')}
          source={translate(
            locale,
            (item.provenance['/rights/consentStatus'] ?? item.provenance['/rights'])?.source ===
              'user'
              ? 'entered'
              : 'inherited',
          )}
          warning={consentStatus !== 'granted' && consentStatus !== 'not_required'}
        >
          <select
            value={consentStatus}
            onChange={(event) => setConsentStatus(event.target.value as typeof consentStatus)}
          >
            <option value="pending">{translate(locale, 'reviewRequired')}</option>
            <option value="granted">{translate(locale, 'granted')}</option>
            <option value="restricted">{translate(locale, 'restricted')}</option>
            <option value="withdrawn">{translate(locale, 'withdrawn')}</option>
            <option value="unknown">{translate(locale, 'unknown')}</option>
            <option value="not_required">{translate(locale, 'notRequired')}</option>
          </select>
        </ContextField>
        {item.status === 'draft' && template && (
          <section className="readiness-card" aria-label={translate(locale, 'submissionReadiness')}>
            <div>
              <ClipboardCheck aria-hidden="true" />
              <strong>
                {readinessIssues.length === 0
                  ? translate(locale, 'readyToSubmit')
                  : translate(locale, 'readinessIssueCountRemaining', {
                      readinessIssueCount: readinessIssues.length,
                    })}
              </strong>
            </div>
            {readinessIssues.length > 0 && (
              <ul>
                {readinessIssues.slice(0, 4).map((issue) => (
                  <li key={`${issue.code}:${issue.field}`}>
                    {getLocalizedText(issue.label, locale)}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        <div className="context-security">
          <LockKeyhole aria-hidden="true" />
          <span>{translate(locale, 'exactLocationProtected')}</span>
        </div>
      </aside>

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
          onSubmit={saveRecord}
        />
      )}
    </div>
  )
}

function ContextField({
  label,
  source,
  warning = false,
  children,
}: {
  label: string
  source: string
  warning?: boolean
  children: React.ReactNode
}) {
  return (
    <label className="context-field" data-warning={warning}>
      <span>{label}</span>
      <div>
        {children}
        <small>{source}</small>
      </div>
    </label>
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
        <i data-status={status}>{status}</i>
      </summary>
      <pre>{JSON.stringify(value ?? { status: 'unavailable' }, null, 2)}</pre>
    </details>
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function recordActorId(record: ListeningRecord, currentUser: UserProfile): StableId {
  // Older local fixtures used the user ID as the listening identity. Preserve
  // their editability while all new records use the distinct actor ID.
  return record.authorIdentityId === currentUser.id ? currentUser.id : currentUser.actorId
}

function formatMilliseconds(value: number): string {
  const minutes = Math.floor(value / 60_000)
  const seconds = ((value % 60_000) / 1000).toFixed(3).padStart(6, '0')
  return `${minutes}:${seconds}`
}

function locationRoleText(role: Location['role'], locale: Locale): string {
  const labels: Record<Location['role'], MessageKey> = {
    capture: 'locationRoleCapture',
    listening: 'locationRoleListening',
    activity_route: 'locationRoleActivityRoute',
    representative: 'locationRoleRepresentative',
    publication: 'locationRolePublication',
    source_described: 'locationRoleSourceDescribed',
    other: 'locationRoleOther',
  }
  return translate(locale, labels[role])
}

function locationSourceText(source: Location['source'], locale: Locale): string {
  const labels: Record<Location['source'], MessageKey> = {
    manual: 'locationSourceManual',
    device: 'locationSourceDevice',
    embedded: 'locationSourceEmbedded',
    import: 'locationSourceImport',
    inherited: 'locationSourceInherited',
  }
  return translate(locale, labels[source])
}

function locationPrivacyText(privacy: Location['privacy'], locale: Locale): string {
  const labels: Record<Location['privacy'], MessageKey> = {
    exact: 'locationPrivacyExact',
    blurred: 'locationPrivacyBlurred',
    area_only: 'locationPrivacyAreaOnly',
    hidden: 'locationPrivacyHidden',
  }
  return translate(locale, labels[privacy])
}

const RECORDING_CATEGORIES: readonly RecordingCategory[] = [
  'soundscape',
  'bioacoustics',
  'testimony',
  'interview',
  'traditional_music',
  'craft_work',
  'public_space',
  'water_weather',
  'experiment',
  'other',
]

const ACOUSTIC_ENVIRONMENTS: readonly AcousticEnvironment[] = [
  'natural',
  'rural',
  'urban',
  'indoor',
  'mixed',
]

function recordingCategoryText(category: RecordingCategory, locale: Locale): string {
  const labels: Record<RecordingCategory, MessageKey> = {
    soundscape: 'recordingCategorySoundscape',
    bioacoustics: 'recordingCategoryBioacoustics',
    testimony: 'recordingCategoryTestimony',
    interview: 'recordingCategoryInterview',
    traditional_music: 'recordingCategoryTraditionalMusic',
    craft_work: 'recordingCategoryCraftWork',
    public_space: 'recordingCategoryPublicSpace',
    water_weather: 'recordingCategoryWaterWeather',
    experiment: 'recordingCategoryExperiment',
    other: 'recordingCategoryOther',
  }
  return translate(locale, labels[category])
}

function acousticEnvironmentText(env: AcousticEnvironment, locale: Locale): string {
  const labels: Record<AcousticEnvironment, MessageKey> = {
    natural: 'acousticEnvironmentNatural',
    rural: 'acousticEnvironmentRural',
    urban: 'acousticEnvironmentUrban',
    indoor: 'acousticEnvironmentIndoor',
    mixed: 'acousticEnvironmentMixed',
  }
  return translate(locale, labels[env])
}

function assetRoleText(role: AudioAsset['role'], locale: Locale): string {
  const labels: Record<AudioAsset['role'], MessageKey> = {
    original: 'assetRoleOriginal',
    preservation_master: 'assetRolePreservationMaster',
    alternate: 'assetRoleAlternate',
    attachment: 'assetRoleAttachment',
    edited_derivative: 'assetRoleEditedDerivative',
    web_preview: 'assetRoleWebPreview',
    channel_preview: 'assetRoleChannelPreview',
    excerpt: 'assetRoleExcerpt',
    external_reference: 'assetRoleExternalReference',
  }
  return translate(locale, labels[role])
}

/** The Item was saved somewhere else after this editor loaded it. */
class ItemChangedElsewhereError extends Error {
  override readonly name = 'ItemChangedElsewhereError'
  constructor() {
    super('This Item was saved elsewhere after it was opened.')
  }
}

/** One message per cause: a conflict with a save made elsewhere reads the same however found. */
function editorErrorMessage(
  caught: unknown,
  locale: Locale,
  fallback: MessageKey = 'unableToSaveItem',
): string {
  if (caught instanceof ItemChangedElsewhereError || caught instanceof RevisionConflictError) {
    return translate(locale, 'itemChangedElsewhere')
  }
  return caught instanceof Error ? caught.message : translate(locale, fallback)
}
