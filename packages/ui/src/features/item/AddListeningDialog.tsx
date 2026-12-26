import { CalendarDays, Clock3, MapPin, Plus, Trash2, X } from 'lucide-react'
import { useDraftDialog } from '../../components/draftGuard.js'
import { useMemo, useState } from 'react'
import {
  createStableId,
  type ActorKind,
  type Annotation,
  type EpistemicStatus,
  type Item,
  type ListeningRecord,
  type Locale,
  type Location,
  type StableId,
  type UserProfile,
  situatedLocalInputValue,
  situatedFromLocal,
  localDateTimeString,
  resolveTimeZone,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { formatTimecode, parseTimecode } from './timecode.js'
import { useModalFocusTrap } from '../../components/useModalFocusTrap.js'

const EPISTEMIC_STATUSES: EpistemicStatus[] = [
  'heard',
  'measured',
  'inferred',
  'undetermined',
  'context',
  'response',
]

const MOTIVATIONS: Annotation['motivation'][] = [
  'describing',
  'classifying',
  'commenting',
  'questioning',
  'linking',
  'measuring',
]

interface AnnotationDraft {
  id: StableId
  assetId: StableId
  start: string
  end: string
  body: string
  motivation: Annotation['motivation']
  epistemicStatus: EpistemicStatus
  tags: string
  createdAt: string
}

export interface ListeningRecordSubmission {
  record: ListeningRecord
  location?: Location
}

interface AddListeningDialogProps {
  item: Item
  users: UserProfile[]
  locale: Locale
  existingRecord?: ListeningRecord
  onClose: () => void
  onRecoverDraft?: (draft: unknown) => void
  onSubmit: (submission: ListeningRecordSubmission) => Promise<void>
}

export function AddListeningDialog({
  item,
  users,
  locale,
  existingRecord,
  onClose,
  onRecoverDraft,
  onSubmit,
}: AddListeningDialogProps) {
  const [recordId] = useState(() => existingRecord?.id ?? createStableId())
  const [authorId, setAuthorId] = useState(
    existingRecord?.authorIdentityId ??
      users.find((user) => user.id === item.ownerUserId)?.actorId ??
      users[0]?.actorId ??
      item.ownerUserId,
  )
  const [actorKind, setActorKind] = useState<ActorKind>(existingRecord?.actorKind ?? 'human')
  const [targetId, setTargetId] = useState<StableId | 'item'>(() =>
    // An existing whole-item record must stay whole-item; falling through to
    // the first asset would silently rewrite its target on an unrelated edit.
    existingRecord
      ? (existingRecord.target.assetId ?? 'item')
      : (item.audioAssets[0]?.id ?? 'item'),
  )
  const [title, setTitle] = useState(existingRecord?.title ?? '')
  const [timeZone, setTimeZone] = useState(
    () => existingRecord?.listenedAt?.timeZone ?? resolveTimeZone(),
  )
  const [body, setBody] = useState(existingRecord?.body ?? '')
  const [date, setDate] = useState(() =>
    existingRecord ? listeningDateValue(existingRecord) : currentLocalDateTimeValue(),
  )
  const existingLocation = item.locations.find(
    (location) => location.id === existingRecord?.locationId,
  )
  const [place, setPlace] = useState(existingLocation?.label ?? '')
  const [method, setMethod] = useState(existingRecord?.method ?? '')
  const [context, setContext] = useState(existingRecord?.context ?? '')
  const [epistemicSummary, setEpistemicSummary] = useState<EpistemicStatus[]>(
    existingRecord?.epistemicSummary ?? [],
  )
  const [model, setModel] = useState(existingRecord?.agentProvenance?.model ?? '')
  const [modelVersion, setModelVersion] = useState(
    existingRecord?.agentProvenance?.modelVersion ?? '',
  )
  const [runtime, setRuntime] = useState(existingRecord?.agentProvenance?.providerOrRuntime ?? '')
  const [harness, setHarness] = useState(existingRecord?.agentProvenance?.harness ?? '')
  const [annotations, setAnnotations] = useState<AnnotationDraft[]>(() =>
    (existingRecord?.annotations ?? []).map((annotation) => ({
      id: annotation.id,
      assetId: annotation.targetAssetId,
      start: formatTimecode(annotation.startMs),
      end: annotation.endMs === undefined ? '' : formatTimecode(annotation.endMs),
      body: annotation.body,
      motivation: annotation.motivation,
      epistemicStatus: annotation.epistemicStatus,
      tags: annotation.tags.join(', '),
      createdAt: annotation.createdAt,
    })),
  )
  const [initialAnnotations] = useState(annotations)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const draft = {
    recordId,
    title,
    timeZone,
    authorId,
    actorKind,
    targetId,
    body,
    date,
    place,
    method,
    context,
    epistemicSummary,
    model,
    modelVersion,
    runtime,
    harness,
    annotations,
  }
  const close = useDraftDialog(locale, draft, saving, onClose)
  const dialogRef = useModalFocusTrap<HTMLElement>(true, close)

  const targetAsset = useMemo(
    () => item.audioAssets.find((asset) => asset.id === targetId),
    [item.audioAssets, targetId],
  )
  const needsAgentProvenance = actorKind === 'agent' || actorKind === 'hybrid'
  const machineAuthored = existingRecord
    ? (existingRecord.authorship ??
        (existingRecord.actorKind === 'agent' || existingRecord.actorKind === 'hybrid'
          ? 'machine'
          : 'human')) === 'machine'
    : needsAgentProvenance
  const availableEpistemicStatuses = machineAuthored
    ? EPISTEMIC_STATUSES.filter((status) => status !== 'heard')
    : EPISTEMIC_STATUSES

  function selectActorKind(nextActorKind: ActorKind) {
    setActorKind(nextActorKind)
    if (nextActorKind !== 'agent' && nextActorKind !== 'hybrid') return
    setEpistemicSummary((current) => current.filter((status) => status !== 'heard'))
    setAnnotations((current) =>
      current.map((annotation) =>
        annotation.epistemicStatus === 'heard'
          ? { ...annotation, epistemicStatus: 'inferred' }
          : annotation,
      ),
    )
  }

  function addAnnotation() {
    const assetId = targetAsset?.id ?? item.audioAssets[0]?.id
    if (!assetId) return
    const now = new Date().toISOString()
    setAnnotations((current) => [
      ...current,
      {
        id: createStableId(),
        assetId,
        start: '00:00.000',
        end: '',
        body: '',
        motivation: 'describing',
        epistemicStatus: machineAuthored ? 'inferred' : 'heard',
        tags: '',
        createdAt: now,
      },
    ])
  }

  function updateAnnotation(index: number, changes: Partial<AnnotationDraft>) {
    setAnnotations((current) =>
      current.map((annotation, annotationIndex) =>
        annotationIndex === index ? { ...annotation, ...changes } : annotation,
      ),
    )
  }

  function removeAnnotation(index: number) {
    setAnnotations((current) => current.filter((_, annotationIndex) => annotationIndex !== index))
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (onRecoverDraft) return
    setSaving(true)
    setError('')

    try {
      if (body.trim().length === 0) throw new Error(translate(locale, 'listeningNoteRequired'))
      if (needsAgentProvenance && (!model.trim() || !modelVersion.trim() || !runtime.trim())) {
        throw new Error(translate(locale, 'agentProvenanceRequired'))
      }

      const now = new Date().toISOString()
      const normalizedAnnotations = annotations.map((annotation, index) =>
        existingRecord && initialAnnotations.includes(annotation)
          ? existingRecord.annotations[initialAnnotations.indexOf(annotation)]!
          : normalizeAnnotation(annotation, index, recordId, item, now, locale),
      )
      const locationSubmission = listeningLocation(item, existingLocation, place, now)
      const unchanged =
        existingRecord &&
        date === listeningDateValue(existingRecord) &&
        timeZone === (existingRecord.listenedAt?.timeZone ?? resolveTimeZone())
      const listenedAt = unchanged
        ? existingRecord.listenedAt
        : date
          ? situatedFromLocal(date, timeZone)
          : undefined
      if (!unchanged && date) {
        try {
          new Intl.DateTimeFormat('en', { timeZone })
          if (
            !listenedAt?.utc ||
            localDateTimeString(new Date(listenedAt.utc), timeZone).slice(0, 16) !==
              date.slice(0, 16)
          )
            throw new Error()
        } catch {
          throw new Error(translate(locale, 'invalidWallTime'))
        }
      }
      const selectedTarget = item.audioAssets.some((asset) => asset.id === targetId)
        ? ({ type: 'asset', assetId: targetId as StableId } as const)
        : ({ type: 'item' } as const)

      const record: ListeningRecord = {
        id: recordId,
        itemId: item.id,
        target:
          existingRecord && (existingRecord.target.assetId ?? 'item') === targetId
            ? existingRecord.target
            : selectedTarget,
        authorIdentityId: authorId,
        actorKind,
        authorship:
          existingRecord?.authorship ??
          (actorKind === 'human' || actorKind === 'collective' ? 'human' : 'machine'),
        ...(existingRecord?.revisesRecordId
          ? { revisesRecordId: existingRecord.revisesRecordId }
          : {}),
        ...(title.trim() ? { title: title.trim() } : {}),
        body: body.trim(),
        language: existingRecord?.language ?? locale,
        ...(listenedAt ? { listenedAt } : {}),
        ...(locationSubmission.locationId ? { locationId: locationSubmission.locationId } : {}),
        ...(method ? { method } : {}),
        ...(context.trim() ? { context: context.trim() } : {}),
        visibility: existingRecord?.visibility ?? item.visibility,
        ...(epistemicSummary.length > 0 ? { epistemicSummary } : {}),
        ...(needsAgentProvenance
          ? {
              agentProvenance: {
                model: model.trim(),
                modelVersion: modelVersion.trim(),
                providerOrRuntime: runtime.trim(),
                harness: harness.trim() || 'Cesta local record editor',
                executedAt: existingRecord?.agentProvenance?.executedAt ?? now,
                ...(targetAsset ? { inputAssetSha256: targetAsset.sha256 } : {}),
              },
            }
          : {}),
        statements: existingRecord?.statements ?? [],
        annotations: normalizedAnnotations,
        customFields: existingRecord?.customFields ?? {},
        createdAt: existingRecord?.createdAt ?? now,
        updatedAt: now,
        revision: existingRecord ? existingRecord.revision + 1 : 1,
      }

      await onSubmit({
        record,
        ...(locationSubmission.location ? { location: locationSubmission.location } : {}),
      })
      onClose()
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : translate(locale, 'unableToSaveListening'),
      )
      setSaving(false)
    }
  }

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section
        ref={dialogRef}
        className="dialog listening-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="listening-record-dialog-title"
        tabIndex={-1}
      >
        <header>
          <div>
            <h2 id="listening-record-dialog-title">
              {translate(locale, existingRecord ? 'editListening' : 'addListening')}
            </h2>
            <p>{item.title}</p>
          </div>
          <button
            className="icon-button"
            type="button"
            onClick={close}
            aria-label={translate(locale, 'close')}
          >
            <X aria-hidden="true" />
          </button>
        </header>

        <form className="listening-form" onSubmit={submit}>
          <section className="listening-form-section" aria-labelledby="listening-situation-title">
            <div className="dialog-section-heading">
              <div>
                <h3 id="listening-situation-title">{translate(locale, 'listeningSituation')}</h3>
                <p>{translate(locale, 'separateListeningRecord')}</p>
              </div>
            </div>
            <div className="listening-form-grid">
              <label className="field">
                {translate(locale, 'listeningTitleField')}
                <input value={title} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <label className="field">
                {translate(locale, 'listenZone')}
                <input value={timeZone} onChange={(e) => setTimeZone(e.target.value)} />
              </label>
              <label className="field">
                <span>{translate(locale, 'authorProfile')}</span>
                <select
                  value={authorId}
                  onChange={(event) => setAuthorId(event.target.value as typeof authorId)}
                  disabled={Boolean(existingRecord)}
                >
                  {users.map((user) => (
                    <option
                      key={user.id}
                      value={
                        existingRecord &&
                        (existingRecord.authorIdentityId === user.id ||
                          existingRecord.authorIdentityId === user.actorId)
                          ? existingRecord.authorIdentityId
                          : user.actorId
                      }
                    >
                      {user.displayName}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{translate(locale, 'actorKind')}</span>
                <select
                  value={actorKind}
                  onChange={(event) => selectActorKind(event.target.value as ActorKind)}
                  disabled={Boolean(existingRecord)}
                >
                  <option value="human">{translate(locale, 'human')}</option>
                  <option value="collective">{translate(locale, 'collective')}</option>
                  <option value="agent">{translate(locale, 'machineAgent')}</option>
                  <option value="hybrid">{translate(locale, 'hybrid')}</option>
                </select>
              </label>
              <label className="field">
                <span>{translate(locale, 'target')}</span>
                <select
                  value={targetId}
                  onChange={(event) =>
                    setTargetId(
                      event.target.value === 'item' ? 'item' : (event.target.value as StableId),
                    )
                  }
                >
                  <option value="item">{translate(locale, 'wholeItem')}</option>
                  {item.audioAssets.map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.originalFilename}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field field--icon">
                <span>{translate(locale, 'dateAndTime')}</span>
                <div>
                  <input
                    type="datetime-local"
                    value={date}
                    onChange={(event) => setDate(event.target.value)}
                  />
                  <CalendarDays aria-hidden="true" />
                </div>
              </label>
              <label className="field field--icon">
                <span>{translate(locale, 'listeningPlace')}</span>
                <div>
                  <input value={place} onChange={(event) => setPlace(event.target.value)} />
                  <MapPin aria-hidden="true" />
                </div>
              </label>
              <label className="field">
                <span>{translate(locale, 'listeningMethod')}</span>
                <select value={method} onChange={(event) => setMethod(event.target.value)}>
                  <option value="">{translate(locale, 'unspecified')}</option>
                  <option value="in_situ">{translate(locale, 'inSitu')}</option>
                  <option value="headphones">{translate(locale, 'headphones')}</option>
                  <option value="loudspeakers">{translate(locale, 'loudspeakers')}</option>
                  <option value="studio_monitors">{translate(locale, 'studioMonitors')}</option>
                  <option value="phone_speaker">{translate(locale, 'phoneSpeaker')}</option>
                  <option value="group_discussion">{translate(locale, 'groupDiscussion')}</option>
                </select>
              </label>
              <label className="field field--wide">
                <span>{translate(locale, 'listeningConditions')}</span>
                <input
                  value={context}
                  onChange={(event) => setContext(event.target.value)}
                  placeholder={translate(locale, 'listeningConditionsPlaceholder')}
                />
              </label>
            </div>
          </section>

          {needsAgentProvenance && (
            <section className="listening-form-section" aria-labelledby="agent-provenance-title">
              <div className="dialog-section-heading">
                <div>
                  <h3 id="agent-provenance-title">{translate(locale, 'agentProvenance')}</h3>
                  <p>{translate(locale, 'agentProvenanceDescription')}</p>
                </div>
              </div>
              <div className="listening-form-grid">
                <label className="field">
                  <span>{translate(locale, 'model')}</span>
                  <input value={model} onChange={(event) => setModel(event.target.value)} />
                </label>
                <label className="field">
                  <span>{translate(locale, 'modelVersion')}</span>
                  <input
                    value={modelVersion}
                    onChange={(event) => setModelVersion(event.target.value)}
                  />
                </label>
                <label className="field">
                  <span>{translate(locale, 'runtime')}</span>
                  <input value={runtime} onChange={(event) => setRuntime(event.target.value)} />
                </label>
                <label className="field">
                  <span>{translate(locale, 'harness')}</span>
                  <input value={harness} onChange={(event) => setHarness(event.target.value)} />
                </label>
              </div>
            </section>
          )}

          <section className="listening-form-section" aria-labelledby="listening-account-title">
            <div className="dialog-section-heading">
              <div>
                <h3 id="listening-account-title">{translate(locale, 'listeningAccount')}</h3>
                <p>{translate(locale, 'plainNoteRemainsValid')}</p>
              </div>
            </div>
            <label className="field field--wide">
              <span>{translate(locale, 'listeningNote')}</span>
              <textarea
                required
                data-modal-initial-focus
                rows={6}
                value={body}
                onChange={(event) => setBody(event.target.value)}
              />
            </label>
            <fieldset className="epistemic-fieldset">
              <legend>{translate(locale, 'epistemicStatus')}</legend>
              <div>
                {availableEpistemicStatuses.map((status) => (
                  <label key={status}>
                    <input
                      type="checkbox"
                      checked={epistemicSummary.includes(status)}
                      onChange={(event) =>
                        setEpistemicSummary((current) =>
                          event.target.checked
                            ? [...current, status]
                            : current.filter((candidate) => candidate !== status),
                        )
                      }
                    />
                    <span>{translate(locale, status)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </section>

          <section className="listening-form-section" aria-labelledby="annotations-title">
            <div className="dialog-section-heading">
              <div>
                <h3 id="annotations-title">{translate(locale, 'timeAnnotations')}</h3>
                <p>{translate(locale, 'annotationDescription')}</p>
              </div>
              <button
                className="text-button"
                type="button"
                onClick={addAnnotation}
                disabled={item.audioAssets.length === 0}
              >
                {translate(locale, 'addAnnotation')} <Plus aria-hidden="true" />
              </button>
            </div>

            {item.audioAssets.length === 0 && (
              <p className="boundary-note listening-boundary-note">
                {translate(locale, 'annotationRequiresAudio')}
              </p>
            )}

            <div className="annotation-editor-list">
              {annotations.map((annotation, index) => (
                <article className="annotation-editor" key={annotation.id}>
                  <header>
                    <div>
                      <span className="annotation-index">{index + 1}</span>
                      <strong>
                        {translate(locale, 'annotation')} {index + 1}
                      </strong>
                    </div>
                    <button
                      className="icon-button"
                      type="button"
                      onClick={() => removeAnnotation(index)}
                      aria-label={`${translate(locale, 'remove')} ${translate(locale, 'annotation')} ${index + 1}`}
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  </header>
                  <div className="annotation-form-grid">
                    {item.audioAssets.length > 1 && (
                      <label className="field annotation-asset-field">
                        <span>{translate(locale, 'target')}</span>
                        <select
                          value={annotation.assetId}
                          onChange={(event) =>
                            updateAnnotation(index, { assetId: event.target.value as StableId })
                          }
                        >
                          {item.audioAssets.map((asset) => (
                            <option key={asset.id} value={asset.id}>
                              {asset.originalFilename}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="field field--timecode">
                      <span>{translate(locale, 'startTime')}</span>
                      <div>
                        <Clock3 aria-hidden="true" />
                        <input
                          required
                          value={annotation.start}
                          onChange={(event) =>
                            updateAnnotation(index, { start: event.target.value })
                          }
                          aria-label={`${translate(locale, 'annotation')} ${index + 1} ${translate(locale, 'startTime')}`}
                          placeholder="00:15.100"
                        />
                      </div>
                    </label>
                    <label className="field field--timecode">
                      <span>{translate(locale, 'endTime')}</span>
                      <div>
                        <Clock3 aria-hidden="true" />
                        <input
                          value={annotation.end}
                          onChange={(event) => updateAnnotation(index, { end: event.target.value })}
                          aria-label={`${translate(locale, 'annotation')} ${index + 1} ${translate(locale, 'endTime')}`}
                          placeholder={translate(locale, 'pointAnnotation')}
                        />
                      </div>
                    </label>
                    <label className="field">
                      <span>{translate(locale, 'epistemicStatus')}</span>
                      <select
                        value={annotation.epistemicStatus}
                        onChange={(event) =>
                          updateAnnotation(index, {
                            epistemicStatus: event.target.value as EpistemicStatus,
                          })
                        }
                      >
                        {availableEpistemicStatuses.map((status) => (
                          <option key={status} value={status}>
                            {translate(locale, status)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>{translate(locale, 'motivation')}</span>
                      <select
                        value={annotation.motivation}
                        onChange={(event) =>
                          updateAnnotation(index, {
                            motivation: event.target.value as Annotation['motivation'],
                          })
                        }
                      >
                        {MOTIVATIONS.map((motivation) => (
                          <option key={motivation} value={motivation}>
                            {translate(locale, motivation)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field field--wide">
                      <span>{translate(locale, 'annotationNote')}</span>
                      <textarea
                        required
                        rows={3}
                        value={annotation.body}
                        onChange={(event) => updateAnnotation(index, { body: event.target.value })}
                      />
                    </label>
                    <label className="field field--wide">
                      <span>{translate(locale, 'tags')}</span>
                      <input
                        value={annotation.tags}
                        onChange={(event) => updateAnnotation(index, { tags: event.target.value })}
                        placeholder={translate(locale, 'commaSeparatedTags')}
                      />
                    </label>
                  </div>
                </article>
              ))}
            </div>
          </section>

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          {onRecoverDraft && <p role="alert">{translate(locale, 'itemDraftDescription')}</p>}
          <footer>
            {onRecoverDraft && (
              <button
                className="button button--quiet"
                type="button"
                onClick={() => onRecoverDraft(draft)}
              >
                {translate(locale, 'downloadItemDraft')}
              </button>
            )}
            <button className="button button--quiet" type="button" onClick={close}>
              {translate(locale, 'close')}
            </button>
            <button
              className="button button--primary"
              type="submit"
              disabled={Boolean(onRecoverDraft) || saving || body.trim().length === 0}
            >
              {saving
                ? translate(locale, 'saving')
                : translate(locale, existingRecord ? 'saveListening' : 'addListening')}
            </button>
          </footer>
        </form>
      </section>
    </div>
  )
}

function normalizeAnnotation(
  draft: AnnotationDraft,
  index: number,
  recordId: StableId,
  item: Item,
  now: string,
  locale: Locale,
): Annotation {
  const startMs = parseTimecode(draft.start)
  const endMs = draft.end.trim() ? parseTimecode(draft.end) : undefined
  const asset = item.audioAssets.find((candidate) => candidate.id === draft.assetId)
  if (!asset || startMs === undefined) {
    throw new Error(
      `${translate(locale, 'annotation')} ${index + 1}: ${translate(locale, 'invalidStartTime')}`,
    )
  }
  if (endMs !== undefined && endMs < startMs) {
    throw new Error(
      `${translate(locale, 'annotation')} ${index + 1}: ${translate(locale, 'endBeforeStart')}`,
    )
  }
  if (
    asset.durationMs !== undefined &&
    (startMs > asset.durationMs || (endMs !== undefined && endMs > asset.durationMs))
  ) {
    throw new Error(
      `${translate(locale, 'annotation')} ${index + 1}: ${translate(locale, 'annotationBeyondAudio')}`,
    )
  }
  if (draft.body.trim().length === 0) {
    throw new Error(
      `${translate(locale, 'annotation')} ${index + 1}: ${translate(locale, 'annotationNoteRequired')}`,
    )
  }
  const tags = [
    ...new Set(
      draft.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ]
  return {
    id: draft.id,
    listeningRecordId: recordId,
    targetAssetId: draft.assetId,
    startMs,
    ...(endMs !== undefined ? { endMs } : {}),
    body: draft.body.trim(),
    motivation: draft.motivation,
    epistemicStatus: draft.epistemicStatus,
    tags,
    createdAt: draft.createdAt,
    updatedAt: now,
  }
}

function listeningLocation(
  item: Item,
  existingLocation: Location | undefined,
  place: string,
  now: string,
): { locationId?: StableId; location?: Location } {
  const label = place.trim()
  if (!label) return {}
  const matched = item.locations.find(
    (location) =>
      location.role === 'listening' &&
      location.label.localeCompare(label, undefined, { sensitivity: 'base' }) === 0,
  )
  if (matched) return { locationId: matched.id }
  if (existingLocation?.role === 'listening' && existingLocation.label === label) {
    return { locationId: existingLocation.id }
  }
  const location: Location = {
    id: createStableId(),
    role: 'listening',
    label,
    source: 'manual',
    privacy: item.rights.publicLocationPolicy,
    createdAt: now,
    updatedAt: now,
  }
  return { locationId: location.id, location }
}

function listeningDateValue(record?: ListeningRecord): string {
  return situatedLocalInputValue(record?.listenedAt)
}

function currentLocalDateTimeValue(): string {
  const date = new Date()
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}
