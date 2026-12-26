import { reconcilePoolWithdrawal } from './pool-withdrawal.js'
import type { PoolLocationInput, UpsertPoolItemRequest } from '@cesta/api-contract'
import {
  assertValidItem,
  createItemDraft,
  normalizeLicense,
  transferSummary,
  updateItem,
  type Item,
  type Location,
  type RightsRecord,
  type StableId,
} from '@cesta/domain'
import { canonicalJson, publicLicenseFields, type PublicItemProjection } from '@cesta/export'
import {
  publicLocationFor,
  strictestLocationPrivacy,
  publicGridCellForPoint,
} from '@cesta/geospatial'
import {
  isFullPoolItem,
  canWriteToPool,
  PoolRequestError,
  type PoolConnectionConfig,
  type PoolRemoteRecord,
  type PoolSyncTransport,
} from './pool-transport.js'

/** The metadata that travels between a device and a Shared Pool. Audio does not. */
export const POOL_FIELDS = [
  'title',
  'summary',
  'visibility',
  'language',
  'tags',
  'rights',
  'locations',
] as const

export type PoolField = (typeof POOL_FIELDS)[number]

/**
 * How an Item was last compared: `full` when the pool returned the whole Item (own Items, or
 * any Item for a staff role), `projection` when it returned the public projection.
 */
export type PoolForm = 'full' | 'projection'

/**
 * Per-Item sync state for one connection: a fingerprint of each field as last agreed with the
 * pool. A field that differs from its fingerprint changed on that side since the last sync.
 * An empty fingerprint means "never agreed" (a conflict that still needs an answer).
 */
export interface PoolLedgerEntry {
  remoteRevision?: number
  canWithdraw?: boolean
  /** Local intent also blocks uploads while the server's answer is unknown. */
  withdrawal?: PoolWithdrawal
  form: PoolForm
  base: Record<PoolField, string>
  syncedAt: string
}

export interface PoolWithdrawal {
  requestedRevision: number
  appliedRevision: number
  receipt?: { revision: number; withdrawnAt: string }
  needsReview?: boolean
}

export type PoolLedger = Record<string, PoolLedgerEntry>

export interface PoolSharePolicy {
  /** Send exact geometry, accuracy, altitude and location notes. Off unless the user chose it. */
  shareExactLocations: boolean
}

export interface PoolSyncContext {
  /** Local Project this pool maps to: only its Items are pushed, and pulls land in it. */
  localProjectId: StableId
  workspaceId: StableId
  /** Local user recorded as owner of Items pulled from the pool. */
  ownerUserId: StableId
  actorId: StableId
}

export interface PoolConflict {
  itemId: StableId
  title: string
  localRevision: number
  shareExactLocations: boolean
  fields: PoolField[]
  remote: PoolRemoteRecord
}

export type PoolChoice = 'local' | 'pool'
export type PoolResolution = PoolChoice | Partial<Record<PoolField, PoolChoice>>

export interface PoolUpload {
  id: StableId
  localRevision: number
  request: UpsertPoolItemRequest
}

export interface PoolSyncSummary {
  pushed: number
  pulled: number
  unchanged: number
  /** Local changes to Items this participant may not edit in the pool; they stay local. */
  keptLocal: number
  skippedPrivate: number
  /** Synced before, then removed on this device; not pulled again. */
  removedLocally: number
  /** Synced before, no longer in the pool (deleted, or access changed); kept on this device. */
  missingInPool: number
  conflicts: PoolConflict[]
  errors: string[]
  syncedAt: string
  ledger: PoolLedger
}

export interface SyncItemsOptions {
  signal?: AbortSignal
  onReceipt?: (id: StableId, entry: PoolLedgerEntry) => void
  transport: PoolSyncTransport
  config: PoolConnectionConfig
  localItems: readonly Item[]
  ledger: PoolLedger
  context: PoolSyncContext
  /** Persist a local Item: create it when `expectedRevision` is null, otherwise save it. */
  saveLocalItem: (item: Item, expectedRevision: number | null) => Promise<Item>
  /** Inspect the exact batch after comparison and successful pulls, before the first PUT. */
  confirmUploads?: (uploads: readonly PoolUpload[]) => Promise<boolean>
  /** Re-read after review, immediately before sending each approved revision. */
  readLocalItem?: (id: StableId) => Promise<Item | null>
  now?: () => Date
}

type PoolPayload = Omit<UpsertPoolItemRequest, 'projectId' | 'expectedRevision'>

function cyrb53(value: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

function fingerprint(value: unknown): string {
  return cyrb53(canonicalJson(value))
}

function cleanTags(tags: readonly string[]): string[] {
  return [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))]
}

function definedEntries<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}

function poolRights(rights: RightsRecord): RightsRecord {
  return definedEntries({
    rightsHolder: rights.rightsHolder,
    consentStatus: rights.consentStatus,
    sensitivity: rights.sensitivity,
    publicationAllowed: rights.publicationAllowed,
    machineProcessingAllowed: rights.machineProcessingAllowed,
    publicLocationPolicy: rights.publicLocationPolicy,
    downloadPolicy: rights.downloadPolicy,
    license: normalizeLicense(rights.license) || 'all-rights-reserved',
  })
}

type ProjectionRights = PublicItemProjection['rights']

function projectionRights(
  rights: Pick<
    RightsRecord,
    'license' | 'publicationAllowed' | 'publicLocationPolicy' | 'downloadPolicy'
  >,
): ProjectionRights {
  return {
    ...publicLicenseFields(normalizeLicense(rights.license) || 'all-rights-reserved'),
    publicationAllowed: rights.publicationAllowed,
    publicLocationPolicy: rights.publicLocationPolicy,
    ...(rights.downloadPolicy ? { downloadPolicy: rights.downloadPolicy } : {}),
  }
}

/**
 * The form of a Location that leaves the device. Without exact sharing, only the public
 * geometry the location's privacy (tightened by the Item policy) already allows is sent, with
 * the generalized label; a hidden location is not sent at all.
 */
function poolLocation(
  location: Location,
  itemPolicy: RightsRecord['publicLocationPolicy'],
  policy: PoolSharePolicy,
): PoolLocationInput | undefined {
  if (policy.shareExactLocations) {
    return definedEntries({
      id: location.id,
      role: location.role,
      label: location.label.trim() || 'Location',
      geometry: location.geometry,
      publicGeometry: location.publicGeometry,
      source: location.source,
      privacy: location.privacy,
      accuracyM: location.accuracyM,
      altitudeM: location.altitudeM,
      municipality: location.municipality,
      administrativeArea: location.administrativeArea,
      countryCode: location.countryCode,
      notes: location.notes,
    })
  }
  // Rebuild from a point. Never trust a stored route or a polygon derived from exact geometry.
  if (location.geometry && location.geometry.type !== 'Point') return undefined
  const publicLocation = publicLocationFor(
    location,
    strictestLocationPrivacy(itemPolicy, 'blurred'),
  )
  if (!location.geometry && publicLocation) {
    if (
      publicLocation.geometry.type !== 'Polygon' ||
      publicLocation.privacy === 'exact' ||
      publicLocation.privacy === 'hidden'
    )
      return undefined
    const ring = publicLocation.geometry.coordinates[0]
    const low = ring?.[0],
      high = ring?.[2]
    if (
      !low ||
      !high ||
      canonicalJson(
        publicGridCellForPoint(
          { type: 'Point', coordinates: [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2] },
          publicLocation.privacy,
        ),
      ) !== canonicalJson(publicLocation.geometry)
    )
      return undefined
  }
  if (
    location.geometry?.type === 'Point' &&
    publicLocation?.geometry.type === 'Polygon' &&
    publicLocation.geometry.coordinates.some((ring) =>
      ring.some(
        ([x, y]) =>
          x === location.geometry?.coordinates[0] && y === location.geometry.coordinates[1],
      ),
    )
  )
    return undefined
  if (!publicLocation) return undefined
  return definedEntries({
    id: location.id,
    role: location.role,
    label: publicLocation.label.trim() || 'Location',
    publicGeometry: publicLocation.geometry,
    source: location.source,
    privacy: publicLocation.privacy,
    municipality: publicLocation.municipality,
    administrativeArea: publicLocation.administrativeArea,
    countryCode: publicLocation.countryCode,
  })
}

function poolMetadata(item: PoolRemoteRecord) {
  return {
    title: item.title.trim() || 'Untitled',
    summary: (isFullPoolItem(item) ? transferSummary(item) : item.summary).trim(),
    visibility: item.visibility,
    language: item.language,
    tags: cleanTags(item.tags),
  }
}

function sharedLocations(item: Item, policy: PoolSharePolicy) {
  return item.locations.flatMap((location) => {
    const sent = poolLocation(location, item.rights.publicLocationPolicy, policy)
    return sent ? [sent] : []
  })
}

/** What this device sends to the pool for an Item, under the share policy. */
export function poolPayloadFor(item: Item, policy: PoolSharePolicy): PoolPayload {
  return {
    ...poolMetadata(item),
    locations: sharedLocations(item, policy),
    rights: poolRights(item.rights),
  }
}

type Comparable = Record<PoolField, unknown>

type ProjectionLocation = PublicItemProjection['locations'][number]

function projectionLocationForm(location: ProjectionLocation): ProjectionLocation {
  return definedEntries({
    id: location.id,
    role: location.role,
    label: location.label,
    privacy: location.privacy,
    publicGeometry: location.publicGeometry,
    municipality: location.municipality,
    administrativeArea: location.administrativeArea,
    countryCode: location.countryCode,
  })
}

/** A local Item seen the way the pool would show it in the given form. */
function localComparable(item: Item, form: PoolForm, policy: PoolSharePolicy): Comparable {
  if (form === 'full') {
    return {
      ...poolMetadata(item),
      rights: poolRights(item.rights),
      locations: sharedLocations(item, policy),
    }
  }
  return {
    ...poolMetadata(item),
    rights: projectionRights(item.rights),
    locations: item.locations.flatMap((location) => {
      const publicLocation = publicLocationFor(location, item.rights.publicLocationPolicy)
      if (!publicLocation) return []
      return [
        projectionLocationForm({
          id: location.id,
          role: location.role,
          label: publicLocation.label,
          privacy: publicLocation.privacy,
          publicGeometry: publicLocation.geometry,
          ...(publicLocation.municipality ? { municipality: publicLocation.municipality } : {}),
          ...(publicLocation.administrativeArea
            ? { administrativeArea: publicLocation.administrativeArea }
            : {}),
          ...(publicLocation.countryCode ? { countryCode: publicLocation.countryCode } : {}),
        }),
      ]
    }),
  }
}

function remoteComparable(record: PoolRemoteRecord, policy: PoolSharePolicy): Comparable {
  if (isFullPoolItem(record)) return localComparable(record, 'full', policy)
  return {
    ...poolMetadata(record),
    rights: projectionRights(record.rights),
    locations: record.locations.map(projectionLocationForm),
  }
}

function fingerprints(value: Comparable): Record<PoolField, string> {
  return Object.fromEntries(
    POOL_FIELDS.map((field) => [field, fingerprint(value[field])]),
  ) as Record<PoolField, string>
}

function formOf(record: PoolRemoteRecord): PoolForm {
  return isFullPoolItem(record) ? 'full' : 'projection'
}

/** Mirrors the server's edit rule and excludes archived and private copies. */
export function canPushToPool(record: PoolRemoteRecord, config: PoolConnectionConfig): boolean {
  // Without its pool user id this device cannot tell its own Items from others'.
  if (
    !isFullPoolItem(record) ||
    !canWriteToPool(config) ||
    record.status === 'archived' ||
    record.visibility === 'private'
  )
    return false
  switch (config.role) {
    case 'administrator':
    case 'coordinator':
    case 'cataloger':
      return true
    case 'facilitator':
      return record.status !== 'published'
    case 'contributor':
      return record.ownerUserId === config.userId && record.status === 'draft'
    default:
      return false
  }
}

function canWithdraw(record: PoolRemoteRecord, config: PoolConnectionConfig): boolean {
  return (
    isFullPoolItem(record) &&
    canPushToPool(record, config) &&
    (record.ownerUserId === config.userId ||
      config.role === 'administrator' ||
      config.role === 'coordinator')
  )
}

function locationFromProjection(
  location: ProjectionLocation,
  createdAt: string,
  updatedAt: string,
): Location {
  return {
    id: location.id,
    role: location.role,
    label: location.label,
    publicGeometry: structuredClone(location.publicGeometry),
    source: 'import',
    privacy: location.privacy,
    ...(location.municipality ? { municipality: location.municipality } : {}),
    ...(location.administrativeArea ? { administrativeArea: location.administrativeArea } : {}),
    ...(location.countryCode ? { countryCode: location.countryCode } : {}),
    createdAt,
    updatedAt,
  }
}

function locationFromFull(location: Location, createdAt: string, updatedAt: string): Location {
  const { bbox, ...rest } = structuredClone(location)
  void bbox
  return { ...rest, createdAt, updatedAt }
}

function remoteLocations(
  record: PoolRemoteRecord,
  existing: readonly Location[],
  now: string,
): Location[] {
  const createdAtById = new Map(existing.map((location) => [location.id, location.createdAt]))
  if (isFullPoolItem(record)) {
    return record.locations.map((location) =>
      locationFromFull(location, createdAtById.get(location.id) ?? now, now),
    )
  }
  return record.locations.map((location) =>
    locationFromProjection(location, createdAtById.get(location.id) ?? now, now),
  )
}

function remoteRights(record: PoolRemoteRecord, current?: RightsRecord): RightsRecord {
  if (isFullPoolItem(record))
    return { ...poolRights(record.rights), ...(current?.notes ? { notes: current.notes } : {}) }
  return {
    consentStatus: 'unknown',
    sensitivity: 'normal',
    machineProcessingAllowed: false,
    ...current,
    ...projectionRights(record.rights),
  }
}

/** A new local Item holding a pool Item's metadata, under the pool's id (decision D4). */
export function localItemFromPool(
  record: PoolRemoteRecord,
  context: PoolSyncContext,
  now: Date,
): Item {
  const timestamp = now.toISOString()
  const draft = createItemDraft(
    {
      workspaceId: context.workspaceId,
      projectId: context.localProjectId,
      ownerUserId: context.ownerUserId,
      createdByUserId: context.ownerUserId,
      createdByActorId: context.actorId,
      title: record.title.trim() || 'Untitled',
      summary: isFullPoolItem(record) ? transferSummary(record) : record.summary,
      visibility: record.visibility,
      language: record.language,
      rights: remoteRights(record),
    },
    now,
  )
  return assertValidItem({
    ...draft,
    id: record.id,
    tags: cleanTags(record.tags),
    locations: remoteLocations(record, [], timestamp),
    createdAt: record.createdAt <= timestamp ? record.createdAt : timestamp,
  })
}

/** Applies the pool's values of `fields` to a local Item, as one new local revision. */
export function applyPoolFields(
  local: Item,
  record: PoolRemoteRecord,
  fields: readonly PoolField[],
  context: PoolSyncContext,
  now: Date,
  policy: PoolSharePolicy = { shareExactLocations: false },
): Item {
  const changes: Parameters<typeof updateItem>[1] = {}
  for (const field of fields) {
    switch (field) {
      case 'title':
        changes.title = record.title.trim() || 'Untitled'
        break
      case 'summary':
        changes.summary = isFullPoolItem(record) ? transferSummary(record) : record.summary
        break
      case 'visibility':
        changes.visibility = record.visibility
        break
      case 'language':
        changes.language = record.language
        break
      case 'tags':
        changes.tags = cleanTags(record.tags)
        break
      case 'rights':
        changes.rights = remoteRights(record, local.rights)
        break
      case 'locations':
        changes.locations = mergeLocations(local, record, policy, now.toISOString()).locations
        break
    }
  }
  return updateItem(local, changes, local.revision, now, context.actorId)
}

/**
 * The server knows only the places this device shared. Never infer a deletion from
 * the absence of a hidden place, or replace a private point with its public cell.
 * Removal of a shared id and replacement of precision require an explicit choice.
 */
function mergeLocations(
  local: Item,
  record: PoolRemoteRecord,
  policy: PoolSharePolicy,
  now: string,
) {
  const full = isFullPoolItem(record)
  const exact = full && policy.shareExactLocations
  function visiblePlace(place: Location, privacy: RightsRecord['publicLocationPolicy']) {
    if (!full) return publicLocationFor(place, privacy)
    const sent = poolLocation(place, privacy, policy)
    return sent && { geometry: sent.publicGeometry, privacy: sent.privacy }
  }
  const byId = new Map(local.locations.map((location) => [location.id, location]))
  let needsReview = false
  const locations = remoteLocations(record, local.locations, now).map((incoming) => {
    const previous = byId.get(incoming.id)
    if (!previous) return incoming
    byId.delete(incoming.id)
    if (exact) {
      if (
        (previous.geometry &&
          (!incoming.geometry ||
            canonicalJson(previous.geometry) !== canonicalJson(incoming.geometry))) ||
        (previous.notes && !incoming.notes) ||
        (previous.accuracyM !== undefined && incoming.accuracyM === undefined) ||
        (previous.altitudeM !== undefined && incoming.altitudeM === undefined)
      )
        needsReview = true
      return incoming
    }

    // Compare only the representation visible to this connection. A distinct
    // public cell cannot silently move (or become attached to) a private point.
    const before = visiblePlace(previous, local.rights.publicLocationPolicy)
    const after = visiblePlace(incoming, record.rights.publicLocationPolicy)
    if (!before && !after) return previous
    const representation = visiblePlace(previous, record.rights.publicLocationPolicy)?.geometry
    const moved =
      previous.geometry &&
      after?.geometry &&
      (!representation || canonicalJson(representation) !== canonicalJson(after.geometry))
    if (moved || (!before && after)) needsReview = true
    if (moved) {
      // Only reached on save after explicit acceptance of the changed place.
      return { ...incoming, ...(previous.notes !== undefined ? { notes: previous.notes } : {}) }
    }
    return {
      ...incoming,
      ...previous,
      role: incoming.role,
      source: full ? incoming.source : previous.source,
      // Keep a more precise local privacy setting when the Pool has merely
      // returned the generalized form this device sent.
      privacy: before?.privacy === after?.privacy ? previous.privacy : incoming.privacy,
      ...(!previous.geometry && incoming.publicGeometry
        ? { publicGeometry: incoming.publicGeometry }
        : {}),
      updatedAt: now,
    }
  })
  for (const place of byId.values()) {
    const shared = visiblePlace(place, local.rights.publicLocationPolicy)
    if (!shared) locations.push(place)
    else {
      needsReview = true
      // After an explicit removal, retain unshared place data locally, hidden.
      if (!exact) locations.push({ ...place, privacy: 'hidden', updatedAt: now })
    }
  }
  return { locations, needsReview }
}

const COUPLED_FIELDS: readonly PoolField[] = ['visibility', 'rights', 'locations']

export function poolConflictGroups(fields: readonly PoolField[]): PoolField[][] {
  const coupled = fields.filter((field) => COUPLED_FIELDS.includes(field))
  return [
    ...fields.filter((field) => !COUPLED_FIELDS.includes(field)).map((field) => [field]),
    ...(coupled.length ? [coupled] : []),
  ]
}

/** Only shareable text and generalized places are rendered, even for staff. */
export function poolConflictValues(record: PoolRemoteRecord): Comparable {
  const comparison = remoteComparable(record, { shareExactLocations: false })
  return {
    ...comparison,
    locations: remoteLocations(record, [], record.updatedAt).map((place) => {
      const safe = poolLocation(place, record.rights.publicLocationPolicy, {
        shareExactLocations: false,
      })
      return {
        id: place.id,
        role: place.role,
        privacy: place.privacy,
        ...(safe?.publicGeometry ? { publicGeometry: safe.publicGeometry } : {}),
      }
    }),
  }
}

function errorMessage(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message : fallback
}

/**
 * Explicit, user-triggered two-way metadata sync between this device and a Shared Pool.
 *
 * Items keep one id on both sides. For an Item already synced, each field is compared with
 * the fingerprint agreed at the last sync: a field changed only in the pool is pulled, a field
 * changed only here is pushed (when this participant may edit it in the pool), and a field
 * changed on both sides is reported as a conflict and left untouched until the user chooses.
 */
export async function syncItemsWithPool({
  transport,
  config,
  localItems,
  ledger: previousLedger,
  signal,
  onReceipt,
  context,
  saveLocalItem,
  confirmUploads,
  readLocalItem,
  now = () => new Date(),
}: SyncItemsOptions): Promise<PoolSyncSummary> {
  const policy: PoolSharePolicy = {
    shareExactLocations: canWriteToPool(config) && config.shareExactLocations === true,
  }
  const ledger: PoolLedger = { ...previousLedger }
  const summary: PoolSyncSummary = {
    pushed: 0,
    pulled: 0,
    unchanged: 0,
    keptLocal: 0,
    skippedPrivate: 0,
    removedLocally: 0,
    missingInPool: 0,
    conflicts: [],
    errors: [],
    syncedAt: '',
    ledger,
  }

  const uploads: { upload: PoolUpload; base: PoolLedgerEntry['base'] }[] = []
  function queue(item: Item, payload: PoolPayload, expectedRevision?: number) {
    uploads.push({
      upload: {
        id: item.id,
        localRevision: item.revision,
        request: {
          projectId: config.projectId,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          ...payload,
        },
      },
      base: fingerprints(localComparable(item, 'full', policy)),
    })
  }

  async function readPool() {
    const records = await transport.listRemoteItems(config, signal)
    if (
      (config.localProjectId && config.localProjectId !== context.localProjectId) ||
      (config.projectId && records.some((record) => record.projectId !== config.projectId))
    )
      throw new PoolRequestError('Mismatched Pool project.', 0, 'wrong_destination')
    return new Map(records.map((record) => [record.id, record]))
  }
  const remoteById = await readPool()
  const localById = new Map(localItems.map((item) => [item.id, item]))
  const ids = new Set<StableId>([
    ...localItems
      .filter((item) => item.projectId === context.localProjectId)
      .map((item) => item.id),
    ...remoteById.keys(),
  ])

  const checkStopped = () => {
    if (signal?.aborted) throw new PoolRequestError('Pool request cancelled.', 0, 'cancelled')
  }
  for (const id of ids) {
    checkStopped()
    const local = localById.get(id)
    const remote = remoteById.get(id)
    const entry = ledger[id]
    const syncedAt = now().toISOString()

    if (local && local.projectId !== context.localProjectId) {
      // Same id, but this device keeps it in another Project: leave both sides alone.
      summary.keptLocal += 1
      continue
    }

    if (entry?.withdrawal) {
      // A withdrawn copy stays outside two-way sync, including after local edits.
      if (remote) {
        ledger[id] = reconcilePoolWithdrawal(entry, remote, syncedAt)
        onReceipt?.(id, ledger[id])
      } else summary.missingInPool += 1
      summary.keptLocal += 1
      continue
    }
    if (local?.visibility === 'private') {
      summary.skippedPrivate += 1
      continue
    }
    if (
      local?.status === 'archived' ||
      remote?.status === 'archived' ||
      remote?.visibility === 'private'
    ) {
      summary.keptLocal += 1
      continue
    }
    if (local && !remote) {
      if (entry) summary.missingInPool += 1
      else if (!canWriteToPool(config)) summary.keptLocal += 1
      else queue(local, poolPayloadFor(local, policy))
      continue
    }

    if (!local && remote) {
      if (entry) {
        summary.removedLocally += 1
        continue
      }
      try {
        await saveLocalItem(localItemFromPool(remote, context, now()), null)
        ledger[id] = {
          form: formOf(remote),
          canWithdraw: canWithdraw(remote, config),
          remoteRevision: remote.revision,
          base: fingerprints(remoteComparable(remote, policy)),
          syncedAt,
        }
        summary.pulled += 1
      } catch (caught) {
        summary.errors.push(errorMessage(caught, `Failed to pull "${remote.title}".`))
      }
      if (ledger[id]) onReceipt?.(id, ledger[id])
      continue
    }

    if (!local || !remote) continue

    const form = formOf(remote)
    const localPrints = fingerprints(localComparable(local, form, policy))
    const remotePrints = fingerprints(remoteComparable(remote, policy))
    const base = entry?.form === form ? entry.base : undefined
    const nextBase = { ...(base ?? {}) } as Record<PoolField, string>
    const pull: PoolField[] = []
    const push: PoolField[] = []
    const conflicts: PoolField[] = []
    for (const field of POOL_FIELDS) {
      if (localPrints[field] === remotePrints[field]) {
        nextBase[field] = localPrints[field]
      } else if (!base) {
        conflicts.push(field)
        nextBase[field] = ''
      } else if (localPrints[field] === base[field]) {
        pull.push(field)
      } else if (remotePrints[field] === base[field]) {
        push.push(field)
      } else {
        conflicts.push(field)
      }
    }
    if (pull.includes('summary') && transferSummary(local) !== local.summary) {
      pull.splice(pull.indexOf('summary'), 1)
      conflicts.push('summary')
    }
    if (pull.includes('locations') && mergeLocations(local, remote, policy, syncedAt).needsReview) {
      pull.splice(pull.indexOf('locations'), 1)
      conflicts.push('locations')
    }
    // Do not silently combine a change of audience or permissions with a
    // different side's places. All differing members must be chosen together.
    const coupled = (fields: PoolField[]) => fields.some((field) => COUPLED_FIELDS.includes(field))
    if (coupled(conflicts) || (coupled(pull) && coupled(push))) {
      for (const fields of [pull, push]) {
        for (const field of COUPLED_FIELDS) {
          if (!fields.includes(field)) continue
          fields.splice(fields.indexOf(field), 1)
          conflicts.push(field)
        }
      }
    }

    let current = local
    let pullFailed = false
    if (pull.length > 0) {
      try {
        current = await saveLocalItem(
          applyPoolFields(local, remote, pull, context, now(), policy),
          local.revision,
        )
        for (const field of pull) nextBase[field] = remotePrints[field]
        summary.pulled += 1
      } catch (caught) {
        pullFailed = true
        summary.errors.push(errorMessage(caught, `Failed to pull "${remote.title}".`))
      }
    }
    ledger[id] = {
      form,
      base: nextBase,
      syncedAt,
      remoteRevision: remote.revision,
      canWithdraw: canWithdraw(remote, config),
    }
    if (pull.length && !pullFailed) onReceipt?.(id, ledger[id])
    if (push.length > 0 && !pullFailed && !conflicts.length) {
      if (current.visibility === 'private') summary.skippedPrivate += 1
      else if (current.status === 'archived' || !canPushToPool(remote, config))
        summary.keptLocal += 1
      else
        queue(
          current,
          {
            ...poolPayloadFor(current, policy),
            ...(!push.includes('locations')
              ? { locations: [], locationMode: 'preserve' as const }
              : !policy.shareExactLocations
                ? { locationMode: 'generalized' as const }
                : {}),
          },
          remote.revision,
        )
    }
    if (conflicts.length > 0 && !pullFailed) {
      summary.conflicts.push({
        itemId: id,
        title: current.title,
        localRevision: current.revision,
        shareExactLocations: policy.shareExactLocations,
        fields: conflicts,
        remote,
      })
    }
    if (pull.length === 0 && push.length === 0 && conflicts.length === 0) summary.unchanged += 1
  }

  checkStopped()
  const approved =
    !uploads.length ||
    !confirmUploads ||
    (await confirmUploads(structuredClone(uploads.map(({ upload }) => upload))))
  checkStopped()
  if (!approved) summary.keptLocal += uploads.length
  else if (uploads.length) {
    // Approval can take time. Never send to a copy that changed access,
    // appeared, disappeared or was withdrawn during review.
    const latest = confirmUploads ? await readPool() : remoteById
    for (const { upload, base } of uploads) {
      const { id, localRevision, request } = upload
      const { projectId, expectedRevision, ...payload } = request
      const remote = latest.get(id)
      checkStopped()
      const current = readLocalItem ? await readLocalItem(id) : undefined
      checkStopped()
      if (
        !canWriteToPool(config) ||
        projectId !== config.projectId ||
        remote?.revision !== expectedRevision ||
        policy.shareExactLocations !== (config.shareExactLocations === true) ||
        (remote && !canPushToPool(remote, config)) ||
        (readLocalItem &&
          (!current ||
            current.id !== id ||
            current.revision !== localRevision ||
            current.projectId !== context.localProjectId ||
            current.status === 'archived' ||
            current.visibility === 'private'))
      ) {
        summary.keptLocal += 1
        continue
      }
      try {
        const saved = await transport.upsertItem(config, id, payload, expectedRevision, signal)
        ledger[id] = {
          form: 'full',
          remoteRevision: saved.revision,
          canWithdraw: canWithdraw(saved, config),
          base,
          syncedAt: now().toISOString(),
        }
        summary.pushed += 1
      } catch (caught) {
        if (caught instanceof PoolRequestError && (caught.status === 401 || caught.status === 0))
          throw caught
        summary.errors.push(errorMessage(caught, `Failed to push "${payload.title}".`))
        continue
      }
      onReceipt?.(id, ledger[id]!)
    }
  }

  summary.syncedAt = now().toISOString()
  return summary
}

export interface ResolvePoolConflictOptions {
  conflict: PoolConflict
  local: Item
  entry: PoolLedgerEntry | undefined
  /** `local` keeps this device's values (pushed next sync when allowed); `pool` takes the pool's. */
  choice: PoolResolution
  context: PoolSyncContext
  config: PoolConnectionConfig
  now?: Date
}

/**
 * Records the user's answer to a conflict. Returns the ledger entry to store and, for `pool`,
 * the updated local Item to save at `local.revision`.
 */
export function resolvePoolConflict({
  conflict,
  local,
  entry,
  choice,
  context,
  config,
  now = new Date(),
}: ResolvePoolConflictOptions): { entry: PoolLedgerEntry; item?: Item } {
  if (
    local.visibility === 'private' ||
    local.status === 'archived' ||
    conflict.remote.status === 'archived' ||
    conflict.remote.visibility === 'private' ||
    local.revision !== conflict.localRevision ||
    conflict.shareExactLocations !==
      (canWriteToPool(config) && config.shareExactLocations === true) ||
    entry?.withdrawal ||
    (entry && entry.remoteRevision !== conflict.remote.revision) ||
    local.projectId !== context.localProjectId ||
    local.id !== conflict.itemId ||
    conflict.remote.id !== local.id ||
    conflict.remote.projectId !== config.projectId
  )
    throw new Error('This conflict no longer belongs to the selected sharing scope.')
  const selected: PoolField[] = []
  for (const group of poolConflictGroups(conflict.fields)) {
    const side = typeof choice === 'string' ? choice : choice[group[0]!]
    if (
      (side !== 'pool' && side !== 'local') ||
      (typeof choice !== 'string' && group.some((field) => choice[field] !== side))
    ) {
      throw new Error('Choose one side for each group of related fields.')
    }
    if (side === 'pool') selected.push(...group)
  }
  const policy = { shareExactLocations: conflict.shareExactLocations }
  const form = formOf(conflict.remote)
  const remotePrints = fingerprints(remoteComparable(conflict.remote, policy))
  const localPrints = fingerprints(localComparable(local, form, policy))
  const base = { ...(entry?.form === form ? entry.base : localPrints) }
  for (const field of conflict.fields) base[field] = remotePrints[field]
  const next: PoolLedgerEntry = {
    form,
    base,
    syncedAt: now.toISOString(),
    remoteRevision: conflict.remote.revision,
    canWithdraw: canWithdraw(conflict.remote, config),
  }
  if (!selected.length) return { entry: next }
  return {
    entry: next,
    item: applyPoolFields(local, conflict.remote, selected, context, now, policy),
  }
}
