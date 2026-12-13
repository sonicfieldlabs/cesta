import {
  assertValidItem,
  createStableId,
  deriveItemKind,
  isListeningRecordHead,
  isStableId,
  provenanceForAgent,
  type ActorKind,
  type AgentIdentity,
  type EpistemicStatus,
  type Item,
  type ListeningRecord,
  type ListeningStatement,
  type Locale,
  type Location,
  type StableId,
  type Visibility,
  normalizeLicense,
} from '@cesta/domain'
import { publicGeometryFor } from '@cesta/geospatial'

export const AKOUSMA_SCHEMA_VERSION = '1.6.0' as const
export const CESTA_AKOUSMA_CONTRACT = 'cesta/listening-record/v1.0' as const

export interface AkousmaRecord {
  akousma_id: string
  schema_version: string
  created_at: string
  session_id?: string
  summary?: string
  subject?: string
  audio?: {
    asset_id: string
    type?: string
    uri?: string
    content_hash?: string
    duration_seconds?: number
    sample_rate?: number
    channels?: number
    provenance_id?: string
    media?: {
      container?: string
      codec?: string
      bit_depth?: number
      codec_history?: string[]
    }
  }
  provenance: {
    provenance_id?: string
    source_type: 'generated' | 'recorded' | 'imported' | 'cloned' | 'designed' | 'unknown'
    origin: 'live-input' | 'system-output' | 'file' | 'generated' | 'unknown'
    originating_app: string
    device?: string
    provider?: string
    model_id?: string
    seed?: number
    consent_status?: 'owned' | 'licensed' | 'public_domain' | 'unknown' | 'restricted'
    created_at?: string
    capture_conditions?: string
    rights_note?: string
    pipeline_effects?: Array<
      | 'capture'
      | 'telephony'
      | 'acousmatization'
      | 'amplification'
      | 'phonofixation'
      | 'phonogeneration'
      | 'reshaping'
    >
  }
  listening?: Record<string, unknown>
  lineage: {
    parent_akousma_ids: string[]
    operation?: string
    prompt?: string
    model?: string
    params?: Record<string, unknown>
    event_ids?: string[]
    relations?: Array<{
      type:
        | 'variant_of'
        | 'response_to'
        | 'same_source_as'
        | 'recurrence_of'
        | 'series_with'
        | 'compares_with'
        | 'replaces'
        | 'other'
      target_akousma_id: string
      note?: string
    }>
  }
  tags?: string[]
  annotations?: Record<string, unknown>
  location?: {
    lat: number
    lon: number
    accuracy_m?: number
    altitude_m?: number
    label?: string
    source?: 'gps' | 'network' | 'manual' | 'config' | 'inferred'
    captured_at?: string
  }
  capture?: Record<string, unknown>
  covenant?: Record<string, unknown>
  auditum?: Record<string, unknown>
  extensions?: Record<string, unknown>
  [key: string]: unknown
}

interface CestaListeningPayload {
  record_id: StableId
  item_id: StableId
  author_identity_id: StableId
  actor_kind: ActorKind
  authorship: 'human' | 'machine'
  revises_record_id?: StableId
  target: ListeningRecord['target']
  body: string
  language: Locale
  visibility: Visibility
  epistemic_summary?: EpistemicStatus[]
  statements: ListeningStatement[]
  agent_provenance?: ListeningRecord['agentProvenance']
  method?: string
  context?: string
  listened_at?: ListeningRecord['listenedAt']
  custom_fields: Record<string, unknown>
  revision: number
}

const epistemicStatuses = new Set<EpistemicStatus>([
  'heard',
  'measured',
  'inferred',
  'undetermined',
  'context',
  'response',
])

const actorKinds = new Set<ActorKind>(['human', 'collective', 'agent', 'hybrid'])

const canonicalListenerTypes = new Set([
  'human',
  'agent',
  'hybrid',
  'community',
  'institution',
  'sensor',
  'habitat',
  'other_animal',
  'ensemble',
  'other',
])

const collectiveHumanListenerTypes = new Set(['human', 'community', 'institution'])

function recordAuthorship(record: ListeningRecord): 'human' | 'machine' {
  if (record.authorship) return record.authorship
  return record.actorKind === 'human' || record.actorKind === 'collective' ? 'human' : 'machine'
}

function listenerTypesForRecord(record: ListeningRecord): string[] {
  const preserved = record.customFields['cesta:akousmaListenerTypes']
  if (Array.isArray(preserved)) {
    const canonical = [
      ...new Set(
        preserved.filter(
          (value): value is string =>
            typeof value === 'string' && canonicalListenerTypes.has(value),
        ),
      ),
    ]
    if (canonical.length > 0) return canonical
  }
  return [record.actorKind === 'collective' ? 'community' : record.actorKind]
}

function stableAkousmaId(id: StableId): string {
  const hex = id.replace('urn:uuid:', '').replaceAll('-', '')
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  let value = BigInt(`0x${hex}`)
  let encoded = ''
  for (let index = 0; index < 26; index += 1) {
    encoded = alphabet[Number(value & 31n)] + encoded
    value >>= 5n
  }
  return `akm_${encoded}`
}

function sourceConsent(item: Item): AkousmaRecord['provenance']['consent_status'] {
  return item.rights.consentStatus === 'restricted' ||
    item.rights.consentStatus === 'withdrawn' ||
    !item.rights.publicationAllowed
    ? 'restricted'
    : 'unknown'
}

function listeningPayload(record: ListeningRecord): CestaListeningPayload {
  // The retained import envelope may itself contain exact coordinates and local paths.
  const fields = structuredClone(record.customFields)
  delete fields['cesta:akousmaSource']
  return {
    record_id: record.id,
    item_id: record.itemId,
    author_identity_id: record.authorIdentityId,
    actor_kind: record.actorKind,
    authorship: recordAuthorship(record),
    ...(record.revisesRecordId ? { revises_record_id: record.revisesRecordId } : {}),
    target: structuredClone(record.target),
    body: record.body,
    language: record.language,
    visibility: record.visibility,
    ...(record.epistemicSummary ? { epistemic_summary: [...record.epistemicSummary] } : {}),
    statements: structuredClone(record.statements),
    ...(record.agentProvenance
      ? { agent_provenance: structuredClone(record.agentProvenance) }
      : {}),
    ...(record.method ? { method: record.method } : {}),
    ...(record.context ? { context: record.context } : {}),
    ...(record.listenedAt ? { listened_at: structuredClone(record.listenedAt) } : {}),
    custom_fields: fields,
    revision: record.revision,
  }
}

export function exportListeningRecordToAkousma(input: {
  item: Item
  recordId: StableId
  locationScope?: 'omit' | 'exact' | 'public'
}): AkousmaRecord {
  const { item } = input
  assertValidItem(item)
  const record = item.listeningRecords.find((candidate) => candidate.id === input.recordId)
  if (!record) throw new Error(`Listening Record ${input.recordId} is not part of Item ${item.id}.`)
  const targetAssetId = record.target.assetId
  const asset = targetAssetId
    ? item.audioAssets.find((candidate) => candidate.id === targetAssetId)
    : item.audioAssets.find((candidate) => candidate.role === 'original')
  const location = record.locationId
    ? item.locations.find((candidate) => candidate.id === record.locationId)
    : undefined
  const geometry =
    input.locationScope === 'exact'
      ? location?.geometry
      : input.locationScope === 'public' && location
        ? publicGeometryFor(location, item.rights.publicLocationPolicy)
        : undefined
  const point = geometry?.type === 'Point' ? geometry.coordinates : undefined
  const agent = record.agentProvenance
  const exportedAkousmaId = stableAkousmaId(record.id)
  const listeningId = `lst_${record.id.replace('urn:uuid:', '').replaceAll('-', '')}`
  const exportedListenerTypes = listenerTypesForRecord(record)
  const noAudioAbsence = !asset
    ? [
        {
          id: `absence_${listeningId}`,
          kind: 'unavailable' as const,
          subject: 'raw audio',
          attributed_to: 'cesta archive record',
          listening_id: listeningId,
          count: 1,
          note: 'This is an attributable listening-only account; no placeholder audio was created.',
        },
      ]
    : []
  return {
    akousma_id: exportedAkousmaId,
    schema_version: AKOUSMA_SCHEMA_VERSION,
    created_at: record.createdAt,
    summary: record.title ?? record.body,
    ...(!asset ? { subject: 'listening-only record' } : {}),
    ...(asset
      ? {
          audio: {
            asset_id: asset.id,
            type: asset.mimeType,
            content_hash: `sha256:${asset.sha256}`,
            ...(asset.durationMs !== undefined
              ? { duration_seconds: asset.durationMs / 1_000 }
              : {}),
            ...(asset.sampleRateHz !== undefined ? { sample_rate: asset.sampleRateHz } : {}),
            ...(asset.channels !== undefined ? { channels: asset.channels } : {}),
            media: {
              ...(asset.container ? { container: asset.container } : {}),
              ...(asset.codec ? { codec: asset.codec } : {}),
              ...(asset.bitDepth !== undefined ? { bit_depth: asset.bitDepth } : {}),
            },
          },
        }
      : {}),
    provenance: {
      source_type: 'unknown',
      origin: asset ? 'file' : 'unknown',
      originating_app: 'cesta',
      consent_status: sourceConsent(item),
      created_at: asset?.createdAt ?? item.createdAt,
      ...(item.rights.notes ? { rights_note: item.rights.notes } : {}),
      ...(agent ? { provider: agent.providerOrRuntime, model_id: agent.model } : {}),
    },
    listening: {
      'cesta.listening': {
        contract: CESTA_AKOUSMA_CONTRACT,
        created_at: record.createdAt,
        summary: record.body,
        payload: listeningPayload(record),
      },
    },
    auditum: {
      contract: 'earworm/auditum/v2',
      listenings: exportedListenerTypes.map((type, index) => ({
        listening_id: index === 0 ? listeningId : `${listeningId}_${index + 1}`,
        listener_id: record.authorIdentityId,
        listener_type: type,
        created_at: record.createdAt,
        report_namespace: 'cesta.listening',
        contract: CESTA_AKOUSMA_CONTRACT,
        claim_set_ref: '#/listening/cesta.listening/payload/statements',
        note: record.body,
      })),
      disagreements: [],
      honest_absences: noAudioAbsence,
      actions: [],
      route_decisions: [
        {
          decision_id: `decision_export_${listeningId}`,
          gate: 'memory',
          outcome: 'proceed',
          subject: 'Cesta listening account export',
          reason: 'A scoped local export requested this attributable account.',
          decided_at: record.updatedAt,
          listening_id: listeningId,
          producer_contract: CESTA_AKOUSMA_CONTRACT,
          authority: {
            mode: 'execute_scoped',
            actor: record.authorIdentityId,
            granted_by: 'explicit local export action',
            requires_confirmation: false,
            reversible: true,
          },
        },
      ],
      ...(record.revisesRecordId
        ? {
            revision: {
              revision_id: `rev_${exportedAkousmaId}`,
              revises_akousma_id: stableAkousmaId(record.revisesRecordId),
              reason: 'The local author revised their listening account.',
              changes: ['human listening account'],
              created_at: record.createdAt,
            },
          }
        : {}),
    },
    lineage: {
      parent_akousma_ids: [],
      ...(record.revisesRecordId
        ? {
            relations: [
              {
                type: 'replaces' as const,
                target_akousma_id: stableAkousmaId(record.revisesRecordId),
                note: 'Additive human listening revision; the earlier account remains intact.',
              },
            ],
          }
        : {}),
      ...(agent ? { model: `${agent.model}@${agent.modelVersion}`, params: agent.parameters } : {}),
    },
    tags: [...item.tags],
    annotations: {
      'cesta.annotations': structuredClone(record.annotations),
    },
    ...(point
      ? {
          location: {
            lon: point[0],
            lat: point[1],
            ...(input.locationScope === 'exact' && location?.accuracyM !== undefined
              ? { accuracy_m: location.accuracyM }
              : {}),
            ...(input.locationScope === 'exact' && location?.altitudeM !== undefined
              ? { altitude_m: location.altitudeM }
              : {}),
            ...(input.locationScope === 'exact' && location?.label
              ? { label: location.label }
              : {}),
            source: location?.source === 'manual' ? 'manual' : 'inferred',
          },
        }
      : {}),
    extensions: {
      'cesta.core': {
        item_id: item.id,
        project_id: item.projectId,
        record_id: record.id,
        record_revision: record.revision,
        actor_kind: record.actorKind,
        authorship: recordAuthorship(record),
        visibility: record.visibility,
        rights: {
          license: normalizeLicense(item.rights.license),
          consent_status: item.rights.consentStatus,
          machine_processing_allowed: item.rights.machineProcessingAllowed,
          publication_allowed: item.rights.publicationAllowed,
        },
      },
    },
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function auditumListenerTypes(source: AkousmaRecord): string[] {
  const auditum = object(source.auditum)
  const listenings = Array.isArray(auditum?.listenings) ? auditum.listenings : []
  return [
    ...new Set(
      listenings.flatMap((entry) => {
        const listening = object(entry)
        const type = string(listening?.listener_type)
        return type ? [type] : []
      }),
    ),
  ]
}

function classificationFromAuditum(
  source: AkousmaRecord,
): { actorKind: ActorKind; authorship: 'human' | 'machine' } | undefined {
  const types = auditumListenerTypes(source)
  if (types.length === 0 || types.some((type) => !canonicalListenerTypes.has(type))) {
    return undefined
  }
  if (types.every((type) => type === 'human')) {
    return { actorKind: 'human', authorship: 'human' }
  }
  if (types.length === 1 && types[0] === 'agent') {
    return { actorKind: 'agent', authorship: 'machine' }
  }
  if (types.every((type) => collectiveHumanListenerTypes.has(type))) {
    return { actorKind: 'collective', authorship: 'human' }
  }
  if (
    types.every((type) => type === 'human' || type === 'agent' || type === 'hybrid') &&
    types.some((type) => type === 'human') &&
    types.some((type) => type === 'agent' || type === 'hybrid')
  ) {
    return { actorKind: 'hybrid', authorship: 'machine' }
  }
  if (types.includes('hybrid')) return { actorKind: 'hybrid', authorship: 'machine' }
  if (types.every((type) => type === 'agent')) return { actorKind: 'agent', authorship: 'machine' }
  return { actorKind: 'collective', authorship: 'machine' }
}

function recognizedStatements(value: unknown, now: number): ListeningStatement[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((candidate, index) => {
    const claim = object(candidate)
    if (!claim) return []
    const category = claim?.category
    const body = string(claim?.body)
    if (
      !body ||
      typeof category !== 'string' ||
      !epistemicStatuses.has(category as EpistemicStatus)
    ) {
      return []
    }
    const id = isStableId(claim?.id) ? claim.id : createStableId(now + index + 1)
    return [
      {
        id,
        category: category as EpistemicStatus,
        body,
        ...(typeof claim.confidence === 'number' ? { confidence: claim.confidence } : {}),
        ...(typeof claim.startMs === 'number' ? { startMs: claim.startMs } : {}),
        ...(typeof claim.endMs === 'number' ? { endMs: claim.endMs } : {}),
      },
    ]
  })
}

function importedAgentProvenance(value: unknown): ListeningRecord['agentProvenance'] {
  const source = object(value)
  if (!source) return undefined
  const model = string(source.model)
  const modelVersion = string(source.modelVersion)
  const providerOrRuntime = string(source.providerOrRuntime)
  const harness = string(source.harness)
  const executedAt = string(source.executedAt)
  if (
    !model ||
    !modelVersion ||
    !providerOrRuntime ||
    !harness ||
    !executedAt ||
    !Number.isFinite(Date.parse(executedAt))
  ) {
    return undefined
  }
  const agentIdentityId = isStableId(source.agentIdentityId) ? source.agentIdentityId : undefined
  const responsibleUserId = isStableId(source.responsibleUserId)
    ? source.responsibleUserId
    : undefined
  return {
    ...(agentIdentityId ? { agentIdentityId } : {}),
    model,
    modelVersion,
    providerOrRuntime,
    harness,
    executedAt,
    ...(string(source.inputAssetSha256)
      ? { inputAssetSha256: string(source.inputAssetSha256) }
      : {}),
    ...(object(source.parameters)
      ? { parameters: structuredClone(object(source.parameters)) }
      : {}),
    ...(responsibleUserId ? { responsibleUserId } : {}),
    ...(string(source.responsiblePolicy)
      ? { responsiblePolicy: string(source.responsiblePolicy) }
      : {}),
  }
}

export interface ImportedAkousma {
  item: Item
  record: ListeningRecord
  location?: Location
}

export function importListeningRecordFromAkousma(input: {
  item: Item
  akousma: AkousmaRecord
  authorIdentityId: StableId
  actorKind?: ActorKind
  agentIdentity?: AgentIdentity
  visibility?: Visibility
  language?: Locale
  now?: Date
}): ImportedAkousma {
  const source = structuredClone(input.akousma)
  if (!source || !string(source.akousma_id) || !string(source.schema_version)) {
    throw new Error('Acousmata import requires an akousma ID and schema version.')
  }
  if (!object(source.provenance) || !object(source.lineage)) {
    throw new Error('Acousmata import requires provenance and lineage blocks.')
  }
  const envelope = object(source.listening?.['cesta.listening'])
  if (
    source.schema_version !== AKOUSMA_SCHEMA_VERSION ||
    (envelope?.contract !== undefined && envelope.contract !== CESTA_AKOUSMA_CONTRACT)
  )
    throw new Error('Unsupported Akousma schema or listening contract.')
  const payload = object(envelope?.payload)
  const auditumClassification = classificationFromAuditum(source)
  const actorKind =
    auditumClassification?.actorKind ??
    input.actorKind ??
    (typeof payload?.actor_kind === 'string' && actorKinds.has(payload.actor_kind as ActorKind)
      ? (payload.actor_kind as ActorKind)
      : input.agentIdentity
        ? 'agent'
        : 'human')
  const body = string(payload?.body) ?? string(envelope?.summary) ?? string(source.summary)
  if (!body) throw new Error('Acousmata import requires an attributable listening summary.')
  const timestamp = (input.now ?? new Date()).toISOString()
  const timestampMs = Date.parse(timestamp)
  const sourceAssetId = string(source.audio?.asset_id)
  const matchedAsset = input.item.audioAssets.find(
    (asset) =>
      (!source.audio?.content_hash && asset.id === sourceAssetId) ||
      `sha256:${asset.sha256}` === source.audio?.content_hash ||
      asset.sha256 === source.audio?.content_hash,
  )
  const payloadTarget = object(payload?.target)
  const startMs = typeof payloadTarget?.startMs === 'number' ? payloadTarget.startMs : undefined
  const endMs = typeof payloadTarget?.endMs === 'number' ? payloadTarget.endMs : undefined
  const authorship =
    auditumClassification?.authorship ??
    (payload?.authorship === 'human' || payload?.authorship === 'machine'
      ? payload.authorship
      : actorKind === 'human' || actorKind === 'collective'
        ? 'human'
        : 'machine')
  const statements = recognizedStatements(payload?.statements, timestampMs).map((statement) =>
    authorship === 'machine' && statement.category === 'heard'
      ? { ...statement, category: 'inferred' as const }
      : statement,
  )
  const sourceSummary = Array.isArray(payload?.epistemic_summary)
    ? payload.epistemic_summary.filter(
        (entry): entry is EpistemicStatus =>
          typeof entry === 'string' && epistemicStatuses.has(entry as EpistemicStatus),
      )
    : [...new Set(statements.map((statement) => statement.category))]
  const summary = [
    ...new Set(
      sourceSummary.map((status) =>
        authorship === 'machine' && status === 'heard' ? 'inferred' : status,
      ),
    ),
  ]
  let location: Location | undefined
  const locationSource = object(source.location)
  if (
    locationSource &&
    typeof locationSource.lon === 'number' &&
    Number.isFinite(locationSource.lon) &&
    typeof locationSource.lat === 'number' &&
    Number.isFinite(locationSource.lat)
  ) {
    location = {
      id: createStableId(timestampMs + 1_000),
      role: 'listening',
      geometry: { type: 'Point', coordinates: [locationSource.lon, locationSource.lat] },
      label: string(locationSource.label) ?? 'Imported listening location',
      source: 'import',
      privacy: 'hidden',
      ...(typeof locationSource.accuracy_m === 'number'
        ? { accuracyM: locationSource.accuracy_m }
        : {}),
      ...(typeof locationSource.altitude_m === 'number'
        ? { altitudeM: locationSource.altitude_m }
        : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
    }
  }
  const agentProvenance =
    actorKind === 'agent' || actorKind === 'hybrid'
      ? input.agentIdentity
        ? provenanceForAgent(
            input.agentIdentity,
            new Date(timestamp),
            matchedAsset?.sha256,
            object(payload?.agent_provenance)?.parameters as Record<string, unknown> | undefined,
          )
        : importedAgentProvenance(payload?.agent_provenance)
      : undefined
  if ((actorKind === 'agent' || actorKind === 'hybrid') && !agentProvenance) {
    throw new Error('Machine and hybrid Acousmata imports require an Agent Identity or provenance.')
  }
  const authorIdentityId =
    authorship === 'machine' && input.agentIdentity
      ? input.agentIdentity.actorId
      : input.authorIdentityId
  const sourceRevision = object(object(source.auditum)?.revision)
  const sourcePreviousAkousmaId = string(sourceRevision?.revises_akousma_id)
  const sourcePreviousRecordId = isStableId(payload?.revises_record_id)
    ? payload.revises_record_id
    : undefined
  const previous = input.item.listeningRecords.find((candidate) => {
    if (sourcePreviousRecordId && candidate.id === sourcePreviousRecordId) return true
    const candidateSource = object(candidate.customFields['cesta:akousmaSource'])
    return sourcePreviousAkousmaId && candidateSource?.akousma_id === sourcePreviousAkousmaId
  })
  if (
    previous &&
    (authorship !== 'human' ||
      recordAuthorship(previous) !== 'human' ||
      previous.authorIdentityId !== authorIdentityId ||
      !isListeningRecordHead(input.item, previous.id))
  ) {
    throw new Error(
      'The imported Akousma revision does not follow the current local human revision head.',
    )
  }
  const listenerTypes = auditumListenerTypes(source).filter((type) =>
    canonicalListenerTypes.has(type),
  )
  const record: ListeningRecord = {
    id: createStableId(timestampMs),
    itemId: input.item.id,
    target: matchedAsset
      ? {
          type: startMs !== undefined || endMs !== undefined ? 'fragment' : 'asset',
          assetId: matchedAsset.id,
          ...(startMs !== undefined ? { startMs } : {}),
          ...(endMs !== undefined ? { endMs } : {}),
        }
      : { type: 'item' },
    authorIdentityId,
    actorKind,
    authorship,
    ...(previous ? { revisesRecordId: previous.id } : {}),
    ...(string(source.summary) ? { title: string(source.summary) } : {}),
    body,
    language: input.language ?? 'en',
    ...(location ? { locationId: location.id } : {}),
    ...(string(payload?.method) ? { method: string(payload?.method) } : {}),
    ...(string(payload?.context) ? { context: string(payload?.context) } : {}),
    visibility: input.visibility ?? 'private',
    ...(summary.length ? { epistemicSummary: summary } : {}),
    ...(agentProvenance ? { agentProvenance } : {}),
    statements,
    annotations: [],
    customFields: {
      'cesta:akousmaSource': source,
      'cesta:akousmaContract': string(envelope?.contract) ?? 'unversioned',
      ...(listenerTypes.length ? { 'cesta:akousmaListenerTypes': listenerTypes } : {}),
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    revision: previous ? previous.revision + 1 : 1,
  }
  const listeningRecords = [...input.item.listeningRecords, record]
  const next = assertValidItem({
    ...input.item,
    locations: location ? [...input.item.locations, location] : input.item.locations,
    listeningRecords,
    derivedKind: deriveItemKind({
      audioAssets: input.item.audioAssets,
      listeningRecords,
      attachments: input.item.attachments,
    }),
    revision: input.item.revision + 1,
    updatedAt: timestamp,
  })
  return { item: next, record, ...(location ? { location } : {}) }
}
