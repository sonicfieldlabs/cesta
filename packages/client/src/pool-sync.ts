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
  form: PoolForm
  base: Record<PoolField, string>
  syncedAt: string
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
  fields: PoolField[]
  remote: PoolRemoteRecord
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
  /** Push private Items that are not in the pool yet. They keep `private` visibility. */
  includePrivate?: boolean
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

/** What this device sends to the pool for an Item, under the share policy. */
export function poolPayloadFor(item: Item, policy: PoolSharePolicy): PoolPayload {
  return {
    title: item.title.trim() || 'Untitled',
    summary: transferSummary(item).trim(),
    visibility: item.visibility,
    language: item.language,
    tags: cleanTags(item.tags),
    locations: item.locations.flatMap((location) => {
      const sent = poolLocation(location, item.rights.publicLocationPolicy, policy)
      return sent ? [sent] : []
    }),
    rights: poolRights(item.rights),
  }
}

type Comparable = Record<PoolField, unknown>

function fullLocationForm(location: Location | PoolLocationInput): PoolLocationInput {
  return definedEntries({
    id: location.id,
    role: location.role,
    label: location.label,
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
    const payload = poolPayloadFor(item, policy)
    return {
      title: payload.title,
      summary: payload.summary,
      visibility: payload.visibility,
      language: payload.language,
      tags: payload.tags,
      rights: payload.rights,
      locations: payload.locations.map(fullLocationForm),
    }
  }
  return {
    title: item.title.trim() || 'Untitled',
    summary: transferSummary(item).trim(),
    visibility: item.visibility,
    language: item.language,
    tags: cleanTags(item.tags),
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
  const common = {
    title: record.title.trim() || 'Untitled',
    summary: record.summary.trim(),
    visibility: record.visibility,
    language: record.language,
    tags: cleanTags(record.tags),
  }
  return {
    ...common,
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

/** Mirrors the server's edit rule (`canEditItem`), so the client only pushes what it may. */
export function canPushToPool(record: PoolRemoteRecord, config: PoolConnectionConfig): boolean {
  // Without its pool user id this device cannot tell its own Items from others'.
  if (!isFullPoolItem(record) || !config.userId) return false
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
      summary: record.summary,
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
): Item {
  const changes: Parameters<typeof updateItem>[1] = {}
  for (const field of fields) {
    switch (field) {
      case 'title':
        changes.title = record.title.trim() || 'Untitled'
        break
      case 'summary':
        changes.summary = record.summary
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
        changes.locations = remoteLocations(record, local.locations, now.toISOString())
        break
    }
  }
  return updateItem(local, changes, local.revision, now, context.actorId)
}

/**
 * Applying the pool's locations would drop exact geometry this device holds (the pool has none
 * for that location, or removed it). That is never done silently.
 */
function wouldDropExactGeometry(local: Item, record: PoolRemoteRecord): boolean {
  const remoteExact = new Map<StableId, string>(
    isFullPoolItem(record)
      ? record.locations
          .filter((location) => location.geometry)
          .map((location) => [location.id, canonicalJson(location.geometry)])
      : [],
  )
  return local.locations.some(
    (location) =>
      location.geometry && remoteExact.get(location.id) !== canonicalJson(location.geometry),
  )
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
  includePrivate = false,
  now = () => new Date(),
}: SyncItemsOptions): Promise<PoolSyncSummary> {
  const policy: PoolSharePolicy = { shareExactLocations: config.shareExactLocations === true }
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

  const remoteItems = await transport.listRemoteItems(config, signal)
  const remoteById = new Map(remoteItems.map((record) => [record.id, record]))
  const localById = new Map(localItems.map((item) => [item.id, item]))
  const ids = new Set<StableId>([
    ...localItems
      .filter((item) => item.projectId === context.localProjectId)
      .map((item) => item.id),
    ...remoteItems.map((record) => record.id),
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

    if (local?.visibility === 'private' && !includePrivate) {
      summary.skippedPrivate += 1
      continue
    }
    if (local && !remote) {
      if (entry) {
        summary.missingInPool += 1
        continue
      }
      try {
        const payload = poolPayloadFor(local, policy)
        const saved = await transport.upsertItem(config, id, payload, undefined, signal)
        ledger[id] = {
          form: 'full',
          remoteRevision: saved.revision,
          base: fingerprints(localComparable(local, 'full', policy)),
          syncedAt,
        }
        summary.pushed += 1
      } catch (caught) {
        if (caught instanceof PoolRequestError && (caught.status === 401 || caught.status === 0))
          throw caught
        summary.errors.push(errorMessage(caught, `Failed to push "${local.title}".`))
      }
      if (ledger[id]) onReceipt?.(id, ledger[id])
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
    const itemPolicy = policy
    const localPrints = fingerprints(localComparable(local, form, itemPolicy))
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
    if (pull.includes('locations') && wouldDropExactGeometry(local, remote)) {
      pull.splice(pull.indexOf('locations'), 1)
      conflicts.push('locations')
    }

    let current = local
    let pullFailed = false
    if (pull.length > 0) {
      try {
        current = await saveLocalItem(
          applyPoolFields(local, remote, pull, context, now()),
          local.revision,
        )
        for (const field of pull) nextBase[field] = remotePrints[field]
        summary.pulled += 1
      } catch (caught) {
        pullFailed = true
        summary.errors.push(errorMessage(caught, `Failed to pull "${remote.title}".`))
      }
    }
    let remoteRevision = remote.revision
    let pushed = false
    if (pull.length && !pullFailed) {
      ledger[id] = { form, base: { ...nextBase }, syncedAt, remoteRevision }
      onReceipt?.(id, ledger[id])
    }
    checkStopped()
    if (push.length > 0) {
      if (current.visibility === 'private' && !includePrivate) {
        summary.skippedPrivate += 1
      } else if (conflicts.length > 0 || pullFailed) {
        // Pushing now would overwrite the pool's side (a conflict waiting for an answer, or
        // pool changes that did not reach this device). Try again on the next sync.
      } else if (canPushToPool(remote, config)) {
        try {
          const saved = await transport.upsertItem(
            config,
            id,
            {
              ...poolPayloadFor(current, itemPolicy),
              ...(!push.includes('locations')
                ? { locations: [], locationMode: 'preserve' as const }
                : !policy.shareExactLocations
                  ? { locationMode: 'generalized' as const }
                  : {}),
            },
            remote.revision,
            signal,
          )
          remoteRevision = saved.revision
          pushed = true
          for (const field of push) nextBase[field] = localPrints[field]
          summary.pushed += 1
        } catch (caught) {
          if (caught instanceof PoolRequestError && (caught.status === 401 || caught.status === 0))
            throw caught
          summary.errors.push(errorMessage(caught, `Failed to push "${local.title}".`))
        }
      } else {
        summary.keptLocal += 1
      }
    }
    if (conflicts.length > 0) {
      summary.conflicts.push({ itemId: id, title: local.title, fields: conflicts, remote })
    }
    if (pull.length === 0 && push.length === 0 && conflicts.length === 0) summary.unchanged += 1
    ledger[id] = { form, base: nextBase, syncedAt, remoteRevision }
    if (pushed) onReceipt?.(id, ledger[id])
  }

  summary.syncedAt = now().toISOString()
  return summary
}

export interface ResolvePoolConflictOptions {
  conflict: PoolConflict
  local: Item
  entry: PoolLedgerEntry | undefined
  /** `local` keeps this device's values (pushed next sync when allowed); `pool` takes the pool's. */
  choice: 'local' | 'pool'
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
    local.projectId !== context.localProjectId ||
    local.id !== conflict.itemId ||
    conflict.remote.id !== local.id ||
    conflict.remote.projectId !== config.projectId
  )
    throw new Error('This conflict no longer belongs to the selected sharing scope.')
  const policy = { shareExactLocations: config.shareExactLocations === true }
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
  }
  if (choice === 'local') return { entry: next }
  return {
    entry: next,
    item: applyPoolFields(local, conflict.remote, conflict.fields, context, now),
  }
}
