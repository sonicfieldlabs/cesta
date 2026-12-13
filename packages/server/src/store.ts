import { isDeepStrictEqual } from 'node:util'
import type { ProcessingJob } from '@cesta/audio-contracts'
import {
  assertValidItem,
  isPubliclyEligible,
  assertPreservedItemHistory,
  type AuditEvent,
  type Activity,
  type AudioAsset,
  type Item,
  type MediaAttachment,
  type Project,
  type ProjectTemplate,
  type ProjectRole,
  RevisionConflictError,
  type StableId,
  type Workspace,
} from '@cesta/domain'
import { geometryForScope, geometryIntersectsBounds } from '@cesta/geospatial'
import { isPublicAssetRole } from '@cesta/export'
import { HostedError } from './errors.js'
import {
  canEditItem,
  canCreateItems,
  canManageInvitations,
  canReadItem,
  canReadOriginal,
  canReadSensitiveItem,
  isStaffRole,
} from './permissions.js'
import type {
  AcceptedInvitation,
  AcceptInvitationInput,
  FinalizeUploadInput,
  HostedItemFilters,
  HostedItemPage,
  HostedJob,
  HostedSeed,
  InvitationRecord,
  ItemAccessSummary,
  ItemProjection,
  JoinedWorkshop,
  JoinWorkshopInput,
  RenewalKeyRecord,
  RenewSessionInput,
  NewInvitationInput,
  Principal,
  ProjectMembership,
  SaveItemInput,
  SaveActivityInput,
  SaveProjectTemplateInput,
  SessionRecord,
  StoredItemView,
  UploadPartRecord,
  UploadRecord,
  WorkshopCodeRecord,
} from './types.js'

export interface AssetObjectAccess {
  item: ItemAccessSummary
  asset: AudioAsset
  objectKey: string
}

export interface AttachmentObjectAccess {
  item: ItemAccessSummary
  attachment: Pick<MediaAttachment, 'id' | 'mimeType' | 'fileSizeBytes' | 'sha256'> & {
    /** Present for project readers only; the public read never names the file. */
    originalFilename?: string
  }
  objectKey: string
}

// A job whose lease keeps expiring is requeued at most this many times before
// it is settled as failed instead of looping forever.
export const MAX_JOB_ATTEMPTS = 5
export const JOB_ATTEMPTS_EXHAUSTED_MESSAGE = `The job lease expired ${MAX_JOB_ATTEMPTS} times; the worker likely fails on this input.`

export type WorkerSaveScope =
  | { kind: 'append_derivative' | 'mark_asset_ready' | 'metadata'; asset: AudioAsset }
  | { kind: 'peaks' }

function workerStableItemFields(item: Item): Record<string, unknown> {
  const stable: Record<string, unknown> = { ...item }
  delete stable.audioAssets
  delete stable.revision
  delete stable.updatedAt
  delete stable.derivedKind
  return stable
}

function withoutTechnicalFields(asset: AudioAsset) {
  const fields: Record<string, unknown> = { ...asset }
  for (const key of [
    'container',
    'codec',
    'durationMs',
    'sampleRateHz',
    'bitDepth',
    'channels',
    'channelLayout',
    'extractorName',
    'extractorVersion',
    'embeddedMetadata',
    'rawExtraction',
  ])
    delete fields[key]
  return fields
}

/** Derive permissions from the locked queue row, never from the submitted Item. */
export function assertWorkerSaveScope(
  prior: Item,
  item: Item,
  lease?: Pick<ProcessingJob, 'type' | 'payload'>,
): WorkerSaveScope {
  if (item.revision !== prior.revision + 1) {
    throw new HostedError(
      409,
      'worker_revision_scope',
      'The render worker must advance the Item by exactly one revision.',
    )
  }
  const priorIds = new Set(prior.audioAssets.map((asset) => asset.id))
  const newAssets = item.audioAssets.filter((asset) => !priorIds.has(asset.id))
  const existingAssets = item.audioAssets.filter((asset) => priorIds.has(asset.id))
  const newAsset = newAssets[0]
  let scope: WorkerSaveScope | undefined
  const target = lease?.payload.assetId
  if (lease?.type === 'generate_waveform_peaks' && priorIds.has(target as StableId)) {
    const key = 'cesta:derivatives'
    const priorDerivatives =
      prior.customFields[key] &&
      typeof prior.customFields[key] === 'object' &&
      !Array.isArray(prior.customFields[key])
        ? (prior.customFields[key] as Record<string, unknown>)
        : {}
    const nextDerivatives = item.customFields[key] as Record<string, unknown> | undefined
    const peaks = nextDerivatives?.waveform_peaks
    const priorByAsset =
      priorDerivatives.byAsset &&
      typeof priorDerivatives.byAsset === 'object' &&
      !Array.isArray(priorDerivatives.byAsset)
        ? (priorDerivatives.byAsset as Record<string, unknown>)
        : undefined
    const priorForTarget =
      priorByAsset &&
      typeof priorByAsset[target as string] === 'object' &&
      priorByAsset[target as string] !== null &&
      !Array.isArray(priorByAsset[target as string])
        ? (priorByAsset[target as string] as Record<string, unknown>)
        : {}
    const expectedFlat = {
      ...prior,
      revision: item.revision,
      updatedAt: item.updatedAt,
      customFields: {
        ...prior.customFields,
        [key]: {
          ...priorDerivatives,
          waveform_peaks: peaks,
        },
      },
    }
    const expectedByAsset = {
      ...prior,
      revision: item.revision,
      updatedAt: item.updatedAt,
      customFields: {
        ...prior.customFields,
        [key]: {
          ...priorDerivatives,
          waveform_peaks: peaks,
          byAsset: {
            ...(priorByAsset ?? {}),
            [target as string]: {
              ...priorForTarget,
              waveform_peaks: peaks,
            },
          },
        },
      },
    }
    if (
      typeof peaks === 'string' &&
      /^objects\/sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u.test(peaks) &&
      (isDeepStrictEqual(item, expectedByAsset) || isDeepStrictEqual(item, expectedFlat))
    )
      return { kind: 'peaks' }
  }
  if (
    newAssets.length === 1 &&
    newAsset &&
    ((newAsset.role === 'web_preview' &&
      lease?.type === 'generate_preview' &&
      target === newAsset.sourceAssetId &&
      !newAsset.editRecipeId &&
      !prior.audioAssets.some((a) => a.role === 'web_preview' && a.sourceAssetId === target)) ||
      (newAsset.role === 'edited_derivative' &&
        (!lease ||
          (lease.type === 'render_edit_recipe' &&
            lease.payload.recipeId === newAsset.editRecipeId &&
            lease.payload.sourceAssetId === newAsset.sourceAssetId)) &&
        prior.editRecipes?.some(
          (recipe) =>
            recipe.id === newAsset.editRecipeId && recipe.sourceAssetId === newAsset.sourceAssetId,
        ))) &&
    newAsset.itemId === item.id &&
    newAsset.sourceAssetId &&
    priorIds.has(newAsset.sourceAssetId) &&
    newAsset.storageUri ===
      'objects/sha256/' + newAsset.sha256.slice(0, 2) + '/' + newAsset.sha256 &&
    newAsset.ingestStatus === 'ready' &&
    isDeepStrictEqual(existingAssets, prior.audioAssets)
  ) {
    scope = { kind: 'append_derivative', asset: newAsset }
  }
  if (newAssets.length === 0 && item.audioAssets.length === prior.audioAssets.length) {
    const changed = item.audioAssets
      .map((asset, index) => ({ asset, priorAsset: prior.audioAssets[index]! }))
      .filter(({ asset, priorAsset }) => !isDeepStrictEqual(asset, priorAsset))
    const flip = changed[0]
    if (
      changed.length === 1 &&
      flip &&
      (!lease || (lease.type === 'validate_audio' && (!target || target === flip.asset.id))) &&
      flip.priorAsset.ingestStatus === 'processing' &&
      isDeepStrictEqual(flip.asset, { ...flip.priorAsset, ingestStatus: 'ready' })
    ) {
      scope = { kind: 'mark_asset_ready', asset: flip.asset }
    } else if (
      changed.length === 1 &&
      flip &&
      lease?.type === 'extract_metadata' &&
      target === flip.asset.id &&
      isDeepStrictEqual(withoutTechnicalFields(flip.asset), withoutTechnicalFields(flip.priorAsset))
    ) {
      scope = { kind: 'metadata', asset: flip.asset }
    }
  }
  if (!scope) {
    throw new HostedError(
      409,
      'worker_asset_scope',
      'The proposed changes are outside the media job scope.',
    )
  }
  if (!isDeepStrictEqual(workerStableItemFields(item), workerStableItemFields(prior))) {
    throw new HostedError(
      409,
      'worker_item_scope',
      'The render worker may not change Item metadata or recipe history.',
    )
  }
  return scope
}

export interface HostedStore {
  getWorkspace(id: StableId): Promise<Workspace | null>
  getProject(id: StableId, actorUserId?: StableId): Promise<Project | null>
  listProjects(userId: StableId): Promise<Project[]>
  getProjectTemplate(actorUserId: StableId, projectId: StableId): Promise<ProjectTemplate | null>
  saveProjectTemplate(input: SaveProjectTemplateInput): Promise<ProjectTemplate>
  getActivity(actorUserId: StableId, activityId: StableId): Promise<Activity | null>
  listActivities(actorUserId: StableId, projectId: StableId): Promise<Activity[]>
  saveActivity(input: SaveActivityInput): Promise<Activity>
  getMembership(userId: StableId, projectId: StableId): Promise<ProjectMembership | null>
  findSession(tokenHash: string, now: string): Promise<Principal | null>
  revokeSession(tokenHash: string, revokedAt: string): Promise<void>
  acceptInvitation(input: AcceptInvitationInput): Promise<AcceptedInvitation>
  createInvitation(input: NewInvitationInput): Promise<InvitationRecord>
  /** Stores a workshop code. Throws 409 `workshop_code_exists` when its hash is taken. */
  createWorkshopCode(
    actorUserId: StableId,
    record: WorkshopCodeRecord,
    audit: AuditEvent,
  ): Promise<WorkshopCodeRecord>
  /** Returns false when no active code with that hash exists in the Project. */
  revokeWorkshopCode(
    actorUserId: StableId,
    projectId: StableId,
    codeHash: string,
    revokedAt: string,
    audit: AuditEvent,
  ): Promise<boolean>
  /**
   * Validates the code (unrevoked, unexpired, issuer still coordinates the Project) and
   * creates a session: for the participant already known by `deviceKeyHash`, or for a new
   * contributor, which counts one use of the code. One transaction.
   */
  joinWorkshop(input: JoinWorkshopInput): Promise<JoinedWorkshop>
  /** Stores (or refreshes) the signed-in member's device key for this Project. */
  registerRenewalKey(record: RenewalKeyRecord): Promise<void>
  /**
   * Issues a new session for a valid, unrevoked device key whose user is active and still a
   * member of the key's Project. No invitation or workshop code is consumed.
   */
  renewSession(input: RenewSessionInput): Promise<AcceptedInvitation>
  /** Revokes the caller's own device key. */
  revokeRenewalKey(userId: StableId, keyHash: string, revokedAt: string): Promise<void>
  getItemSummary(actorUserId: StableId, itemId: StableId): Promise<ItemAccessSummary | null>
  getItem(actorUserId: StableId, itemId: StableId): Promise<StoredItemView | null>
  getPublicProject(projectId: StableId): Promise<Project | null>
  getPublicItem(itemId: StableId): Promise<ItemProjection | null>
  listPublicItems(projectId: StableId): Promise<ItemProjection[]>
  listItems(
    actorUserId: StableId,
    filters: HostedItemFilters,
  ): Promise<HostedItemPage<Item | ItemProjection>>
  insertItem(
    actorUserId: StableId,
    item: Item,
    projection: ItemProjection,
    audit: AuditEvent,
  ): Promise<Item>
  saveItem(input: SaveItemInput): Promise<Item>
  saveItems(inputs: SaveItemInput[]): Promise<Item[]>
  createUpload(
    actorUserId: StableId,
    upload: UploadRecord,
    audit: AuditEvent,
  ): Promise<UploadRecord>
  getUpload(actorUserId: StableId, uploadId: StableId): Promise<UploadRecord | null>
  recordUploadPart(
    actorUserId: StableId,
    part: UploadPartRecord,
  ): Promise<{ part: UploadPartRecord; replacedObjectKey?: string }>
  listUploadParts(actorUserId: StableId, uploadId: StableId): Promise<UploadPartRecord[]>
  finalizeUpload(input: FinalizeUploadInput): Promise<Item>
  getAssetObject(actorUserId: StableId, assetId: StableId): Promise<AssetObjectAccess | null>
  getPublicAssetObject(assetId: StableId): Promise<AssetObjectAccess | null>
  getAttachmentObject(
    actorUserId: StableId,
    attachmentId: StableId,
  ): Promise<AttachmentObjectAccess | null>
  /** Only a public attachment of a published, public Item that allows publication. */
  getPublicAttachmentObject(attachmentId: StableId): Promise<AttachmentObjectAccess | null>
  getJob(actorUserId: StableId, jobId: StableId): Promise<HostedJob | null>
  queueJob(actorUserId: StableId, job: HostedJob, audit: AuditEvent): Promise<HostedJob>
  retryJob(actorUserId: StableId, jobId: StableId, audit: AuditEvent): Promise<HostedJob>
  claimNextJob(
    workerId: string,
    startedAt: string,
    jobTypes?: ProcessingJob['type'][],
  ): Promise<HostedJob | null>
  settleJob(job: ProcessingJob): Promise<void>
  heartbeatJob(jobId: StableId, attemptCount: number, at: string): Promise<boolean>
  releaseJob(jobId: StableId, attemptCount: number): Promise<boolean>
  saveWorkerItem(
    item: Item,
    expectedRevision: number,
    projection: ItemProjection,
    job?: Pick<ProcessingJob, 'id' | 'attemptCount'>,
  ): Promise<Item>
  listAuditEvents(
    actorUserId: StableId,
    projectId: StableId,
    options?: { limit?: number; before?: string },
  ): Promise<AuditEvent[]>
}

interface InMemoryUser {
  principal: Principal
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function summaryFor(item: Item): ItemAccessSummary {
  return {
    id: item.id,
    projectId: item.projectId,
    ownerUserId: item.ownerUserId,
    status: item.status,
    visibility: item.visibility,
    ...(item.deletedAt ? { deletedAt: item.deletedAt } : {}),
  }
}

function membershipKey(userId: StableId, projectId: StableId): string {
  return `${userId}:${projectId}`
}

function matchesFilters(
  item: Item,
  filters: HostedItemFilters,
  geometryScope: 'exact' | 'public',
): boolean {
  if (item.projectId !== filters.projectId || item.deletedAt) return false
  if (filters.status && item.status !== filters.status) return false
  if (filters.visibility && item.visibility !== filters.visibility) return false
  if (filters.ownerUserId && item.ownerUserId !== filters.ownerUserId) return false
  if (filters.tag && !item.tags.includes(filters.tag)) return false
  if (filters.updatedFrom && item.updatedAt < filters.updatedFrom) return false
  if (filters.updatedTo && item.updatedAt > filters.updatedTo) return false
  if (filters.text) {
    const needle = filters.text.toLocaleLowerCase()
    const haystack = [
      item.title,
      item.summary,
      ...item.tags,
      ...item.locations.map((location) => location.label),
    ]
      .join(' ')
      .toLocaleLowerCase()
    if (!haystack.includes(needle)) return false
  }
  if (
    filters.locationRole &&
    !item.locations.some((location) => location.role === filters.locationRole)
  ) {
    return false
  }
  if (filters.bounds) {
    const intersects = item.locations.some((location) => {
      if (filters.locationRole && location.role !== filters.locationRole) return false
      const geometry = geometryForScope(location, geometryScope)
      return geometry ? geometryIntersectsBounds(geometry, filters.bounds!) : false
    })
    if (!intersects) return false
  }
  return true
}

export class InMemoryHostedStore implements HostedStore {
  private readonly workspaces = new Map<StableId, Workspace>()
  private readonly projects = new Map<StableId, Project>()
  private readonly projectTemplates = new Map<StableId, ProjectTemplate>()
  private readonly activities = new Map<StableId, Activity>()
  private readonly users = new Map<StableId, InMemoryUser>()
  private readonly userIdsByEmail = new Map<string, StableId>()
  private readonly memberships = new Map<string, ProjectMembership>()
  private readonly invitations = new Map<StableId, InvitationRecord>()
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly items = new Map<StableId, Item>()
  private readonly reviewedTemplates = new Map<StableId, number>()

  private isPublic(item: Item) {
    const template = this.projectTemplates.get(item.projectId)
    return (
      !!template &&
      this.reviewedTemplates.get(item.id) === template.revision &&
      isPubliclyEligible(item, template)
    )
  }

  private trackPublication(item: Item, reviewed = false) {
    const template = this.projectTemplates.get(item.projectId)
    if (!template || !isPubliclyEligible(item, template)) this.reviewedTemplates.delete(item.id)
    else if (reviewed) this.reviewedTemplates.set(item.id, template.revision)
  }

  private readonly projections = new Map<StableId, ItemProjection>()
  private readonly uploads = new Map<StableId, UploadRecord>()
  private readonly uploadParts = new Map<string, UploadPartRecord>()
  private readonly jobs = new Map<StableId, HostedJob>()
  private readonly audits: AuditEvent[] = []
  private readonly workshopCodes = new Map<string, WorkshopCodeRecord>()
  /** `${projectId}:${deviceKeyHash}` → participant user id. */
  private readonly workshopParticipants = new Map<string, StableId>()
  private readonly renewalKeys = new Map<string, RenewalKeyRecord>()

  constructor(seed: HostedSeed) {
    this.workspaces.set(seed.workspace.id, clone(seed.workspace))
    for (const project of seed.projects) this.projects.set(project.id, clone(project))
    for (const template of seed.projectTemplates ?? []) {
      this.projectTemplates.set(template.projectId, clone(template))
    }
    for (const activity of seed.activities ?? []) this.activities.set(activity.id, clone(activity))
  }

  seedInvitation(invitation: InvitationRecord): void {
    this.invitations.set(invitation.id, clone(invitation))
  }

  seedMembership(principal: Principal, membership: ProjectMembership): void {
    this.users.set(principal.userId, { principal: clone(principal) })
    this.userIdsByEmail.set(principal.email, principal.userId)
    this.memberships.set(membershipKey(principal.userId, membership.projectId), clone(membership))
  }

  async getWorkspace(id: StableId): Promise<Workspace | null> {
    const workspace = this.workspaces.get(id)
    return workspace ? clone(workspace) : null
  }

  async getProject(id: StableId, actorUserId?: StableId): Promise<Project | null> {
    void actorUserId
    const project = this.projects.get(id)
    return project ? clone(project) : null
  }

  async listProjects(userId: StableId): Promise<Project[]> {
    return [...this.memberships.values()]
      .filter((membership) => membership.userId === userId)
      .map((membership) => this.projects.get(membership.projectId))
      .filter((project): project is Project => Boolean(project))
      .map(clone)
  }

  async getProjectTemplate(
    actorUserId: StableId,
    projectId: StableId,
  ): Promise<ProjectTemplate | null> {
    const membership = this.memberships.get(membershipKey(actorUserId, projectId))
    if (!membership) return null
    const template = this.projectTemplates.get(projectId)
    return template ? clone(template) : null
  }

  async saveProjectTemplate(input: SaveProjectTemplateInput): Promise<ProjectTemplate> {
    const current = this.projectTemplates.get(input.template.projectId)
    if (current && input.expectedRevision !== current.revision) {
      throw new RevisionConflictError(input.expectedRevision ?? 0, current.revision)
    }
    this.projectTemplates.set(input.template.projectId, clone(input.template))
    this.audits.push(clone(input.audit))
    return clone(input.template)
  }

  async getActivity(actorUserId: StableId, activityId: StableId): Promise<Activity | null> {
    const activity = this.activities.get(activityId)
    if (!activity) return null
    const membership = this.memberships.get(membershipKey(actorUserId, activity.projectId))
    return membership ? clone(activity) : null
  }

  async listActivities(actorUserId: StableId, projectId: StableId): Promise<Activity[]> {
    const membership = this.memberships.get(membershipKey(actorUserId, projectId))
    if (!membership) return []
    return [...this.activities.values()]
      .filter((activity) => activity.projectId === projectId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map(clone)
  }

  async saveActivity(input: SaveActivityInput): Promise<Activity> {
    const current = this.activities.get(input.activity.id)
    if (current && input.expectedRevision !== current.revision) {
      throw new RevisionConflictError(input.expectedRevision ?? 0, current.revision)
    }
    if (!current && input.expectedRevision !== undefined) {
      throw new HostedError(404, 'activity_not_found', 'The Activity does not exist.')
    }
    this.activities.set(input.activity.id, clone(input.activity))
    this.audits.push(clone(input.audit))
    return clone(input.activity)
  }

  async getMembership(userId: StableId, projectId: StableId): Promise<ProjectMembership | null> {
    const membership = this.memberships.get(membershipKey(userId, projectId))
    return membership ? clone(membership) : null
  }

  async findSession(tokenHash: string, now: string): Promise<Principal | null> {
    const session = this.sessions.get(tokenHash)
    if (!session || session.revokedAt || session.expiresAt <= now) return null
    const user = this.users.get(session.userId)
    return user ? clone(user.principal) : null
  }

  async revokeSession(tokenHash: string, revokedAt: string): Promise<void> {
    const session = this.sessions.get(tokenHash)
    if (session) this.sessions.set(tokenHash, { ...session, revokedAt })
  }

  async acceptInvitation(input: AcceptInvitationInput): Promise<AcceptedInvitation> {
    const invitation = [...this.invitations.values()].find(
      (candidate) => candidate.tokenHash === input.tokenHash,
    )
    if (!invitation || invitation.acceptedAt || invitation.expiresAt <= input.acceptedAt) {
      throw new HostedError(400, 'invalid_invitation', 'The invitation is invalid or expired.')
    }
    const existingUserId = this.userIdsByEmail.get(invitation.email)
    const userId = existingUserId ?? input.userId
    const actorId = existingUserId
      ? this.users.get(existingUserId)!.principal.actorId
      : input.actorId
    const principal: Principal = {
      userId,
      actorId,
      workspaceId: invitation.workspaceId,
      email: invitation.email,
      displayName: input.displayName,
      locale: input.locale,
    }
    const membership: ProjectMembership = {
      projectId: invitation.projectId,
      userId,
      role: invitation.role,
      createdAt: input.acceptedAt,
    }
    const session = { ...input.session, userId }
    this.users.set(userId, { principal })
    this.userIdsByEmail.set(invitation.email, userId)
    this.memberships.set(membershipKey(userId, invitation.projectId), membership)
    this.sessions.set(session.tokenHash, session)
    this.invitations.set(invitation.id, { ...invitation, acceptedAt: input.acceptedAt })
    this.audits.push(clone(input.audit))
    return clone({ principal, membership, session })
  }

  async createInvitation(input: NewInvitationInput): Promise<InvitationRecord> {
    const existing = [...this.invitations.values()].find(
      (invitation) =>
        invitation.projectId === input.invitation.projectId &&
        invitation.email === input.invitation.email &&
        !invitation.acceptedAt &&
        invitation.expiresAt > input.invitation.createdAt,
    )
    if (existing) {
      throw new HostedError(409, 'active_invitation_exists', 'An active invitation already exists.')
    }
    this.invitations.set(input.invitation.id, clone(input.invitation))
    this.audits.push(clone(input.audit))
    return clone(input.invitation)
  }

  async createWorkshopCode(
    actorUserId: StableId,
    record: WorkshopCodeRecord,
    audit: AuditEvent,
  ): Promise<WorkshopCodeRecord> {
    const membership = this.memberships.get(membershipKey(actorUserId, record.projectId))
    if (!membership || !canManageInvitations(membership.role)) {
      throw new HostedError(
        403,
        'workshop_code_forbidden',
        'Only Project coordinators can issue codes.',
      )
    }
    if (this.workshopCodes.has(record.codeHash)) {
      throw new HostedError(409, 'workshop_code_exists', 'The workshop code already exists.')
    }
    this.workshopCodes.set(record.codeHash, clone(record))
    this.audits.push(clone(audit))
    return clone(record)
  }

  async revokeWorkshopCode(
    actorUserId: StableId,
    projectId: StableId,
    codeHash: string,
    revokedAt: string,
    audit: AuditEvent,
  ): Promise<boolean> {
    const membership = this.memberships.get(membershipKey(actorUserId, projectId))
    if (!membership || !canManageInvitations(membership.role)) {
      throw new HostedError(
        403,
        'workshop_code_forbidden',
        'Only Project coordinators can revoke codes.',
      )
    }
    const record = this.workshopCodes.get(codeHash)
    if (!record || record.projectId !== projectId || record.revokedAt) return false
    this.workshopCodes.set(codeHash, { ...record, revokedAt })
    this.audits.push(clone(audit))
    return true
  }

  async registerRenewalKey(record: RenewalKeyRecord): Promise<void> {
    if (!this.memberships.get(membershipKey(record.userId, record.projectId))) {
      throw new HostedError(403, 'project_forbidden', 'Project membership is required.')
    }
    const existing = this.renewalKeys.get(record.keyHash)
    if (existing && existing.userId !== record.userId) {
      throw new HostedError(409, 'renewal_key_conflict', 'This device key is already in use.')
    }
    this.renewalKeys.set(record.keyHash, clone(record))
  }

  async renewSession(input: RenewSessionInput): Promise<AcceptedInvitation> {
    const key = this.renewalKeys.get(input.keyHash)
    const membership = key
      ? this.memberships.get(membershipKey(key.userId, key.projectId))
      : undefined
    const user = key ? this.users.get(key.userId) : undefined
    if (!key || key.revokedAt || key.expiresAt <= input.renewedAt || !membership || !user) {
      throw new HostedError(401, 'renewal_key_invalid', 'Sign in again with an invitation.')
    }
    this.renewalKeys.set(input.keyHash, {
      ...key,
      lastUsedAt: input.renewedAt,
      expiresAt: input.keyExpiresAt > key.expiresAt ? input.keyExpiresAt : key.expiresAt,
    })
    const session: SessionRecord = { ...input.session, userId: key.userId }
    this.sessions.set(session.tokenHash, clone(session))
    this.audits.push({
      id: input.auditId,
      entityType: 'project',
      entityId: key.projectId,
      eventType: 'session.renewed',
      actorUserId: key.userId,
      after: { sessionId: session.id },
      occurredAt: input.renewedAt,
    })
    return clone({ principal: user.principal, membership, session })
  }

  async revokeRenewalKey(userId: StableId, keyHash: string, revokedAt: string): Promise<void> {
    const key = this.renewalKeys.get(keyHash)
    if (key?.userId === userId && !key.revokedAt) {
      this.renewalKeys.set(keyHash, { ...key, revokedAt })
    }
  }

  async joinWorkshop(input: JoinWorkshopInput): Promise<JoinedWorkshop> {
    const code = this.workshopCodes.get(input.codeHash)
    if (!code || code.revokedAt) {
      throw new HostedError(
        404,
        'workshop_code_not_found',
        'Workshop join code is invalid or revoked.',
      )
    }
    if (code.expiresAt <= input.joinedAt) {
      throw new HostedError(410, 'workshop_code_expired', 'This workshop join code has expired.')
    }
    const issuer = this.memberships.get(membershipKey(code.issuedByUserId, code.projectId))
    if (!issuer || !canManageInvitations(issuer.role)) {
      throw new HostedError(
        403,
        'workshop_code_issuer_inactive',
        'The coordinator who issued this code no longer manages the Project.',
      )
    }
    const project = this.projects.get(code.projectId)
    if (!project) throw new HostedError(404, 'project_not_found', 'The project does not exist.')

    const participantKey = input.deviceKeyHash
      ? `${code.projectId}:${input.deviceKeyHash}`
      : undefined
    const knownUserId = participantKey ? this.workshopParticipants.get(participantKey) : undefined
    const knownMembership = knownUserId
      ? this.memberships.get(membershipKey(knownUserId, code.projectId))
      : undefined
    const knownUser = knownUserId ? this.users.get(knownUserId) : undefined

    let principal: Principal
    let membership: ProjectMembership
    const rejoined = Boolean(knownUser && knownMembership)
    if (knownUser && knownMembership) {
      principal = {
        ...knownUser.principal,
        displayName: input.displayName,
        locale: input.locale,
      }
      membership = knownMembership
    } else {
      if (code.uses >= code.maxUses) {
        throw new HostedError(
          409,
          'workshop_code_exhausted',
          'This workshop join code reached its participant limit.',
        )
      }
      principal = {
        userId: input.newParticipant.userId,
        actorId: input.newParticipant.actorId,
        workspaceId: project.workspaceId,
        email: input.newParticipant.email,
        displayName: input.displayName,
        locale: input.locale,
      }
      membership = {
        projectId: code.projectId,
        userId: principal.userId,
        role: 'contributor',
        createdAt: input.joinedAt,
      }
      this.memberships.set(membershipKey(principal.userId, code.projectId), membership)
      this.userIdsByEmail.set(principal.email, principal.userId)
      if (participantKey) this.workshopParticipants.set(participantKey, principal.userId)
      this.workshopCodes.set(input.codeHash, { ...code, uses: code.uses + 1 })
    }
    this.users.set(principal.userId, { principal })
    const session = { ...input.session, userId: principal.userId }
    this.sessions.set(session.tokenHash, session)
    this.audits.push(
      clone({
        ...input.audit,
        entityId: code.projectId,
        actorUserId: principal.userId,
        after: { userId: principal.userId, rejoined },
      }),
    )
    return clone({ principal, membership, session, rejoined })
  }

  private itemAccess(
    actorUserId: StableId,
    itemId: StableId,
  ): {
    item: Item
    role: ProjectRole
  } | null {
    const item = this.items.get(itemId)
    if (!item || item.deletedAt) return null
    const membership = this.memberships.get(membershipKey(actorUserId, item.projectId))
    if (
      !membership ||
      !canReadItem(membership.role, item, actorUserId) ||
      (item.visibility === 'public' &&
        !canReadSensitiveItem(membership.role, item, actorUserId) &&
        !this.isPublic(item))
    )
      return null
    return { item, role: membership.role }
  }

  async getItemSummary(actorUserId: StableId, itemId: StableId): Promise<ItemAccessSummary | null> {
    const access = this.itemAccess(actorUserId, itemId)
    return access ? summaryFor(access.item) : null
  }

  async getItem(actorUserId: StableId, itemId: StableId): Promise<StoredItemView | null> {
    const access = this.itemAccess(actorUserId, itemId)
    if (!access) return null
    const projection = this.projections.get(itemId)
    if (!projection) throw new Error(`Missing projection for Item ${itemId}.`)
    const sensitive = canReadSensitiveItem(access.role, access.item, actorUserId)
    return clone({
      summary: summaryFor(access.item),
      projection,
      ...(sensitive ? { item: access.item } : {}),
    })
  }

  async getPublicItem(itemId: StableId): Promise<ItemProjection | null> {
    const item = this.items.get(itemId)
    if (!item || !this.isPublic(item)) {
      return null
    }
    const projection = this.projections.get(itemId)
    return projection ? clone(projection) : null
  }

  async getPublicProject(projectId: StableId): Promise<Project | null> {
    const hasPublishedItem = [...this.items.values()].some(
      (item) => item.projectId === projectId && this.isPublic(item),
    )
    const project = this.projects.get(projectId)
    return hasPublishedItem && project ? clone(project) : null
  }

  async listPublicItems(projectId: StableId): Promise<ItemProjection[]> {
    return [...this.items.values()]
      .filter((item) => item.projectId === projectId && this.isPublic(item))
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((item) => this.projections.get(item.id))
      .filter((projection): projection is ItemProjection => Boolean(projection))
      .map(clone)
  }

  async listItems(
    actorUserId: StableId,
    filters: HostedItemFilters,
  ): Promise<HostedItemPage<Item | ItemProjection>> {
    const membership = this.memberships.get(membershipKey(actorUserId, filters.projectId))
    if (!membership) throw new HostedError(403, 'project_forbidden', 'Project access is required.')
    const candidates = [...this.items.values()]
      .filter(
        (item) =>
          canReadItem(membership.role, item, actorUserId) &&
          (item.visibility !== 'public' ||
            canReadSensitiveItem(membership.role, item, actorUserId) ||
            this.isPublic(item)),
      )
      .filter((item) =>
        matchesFilters(
          item,
          filters,
          canReadSensitiveItem(membership.role, item, actorUserId) ? 'exact' : 'public',
        ),
      )
      .sort((left, right) =>
        right.updatedAt === left.updatedAt
          ? right.id.localeCompare(left.id)
          : right.updatedAt.localeCompare(left.updatedAt),
      )
    let afterCursor = candidates
    if (filters.cursor) {
      const cursorItem = this.items.get(filters.cursor as StableId)
      if (!cursorItem || cursorItem.projectId !== filters.projectId) {
        throw new HostedError(400, 'invalid_cursor', 'The cursor is not in the filtered result.')
      }
      afterCursor = candidates.filter(
        (candidate) =>
          candidate.updatedAt < cursorItem.updatedAt ||
          (candidate.updatedAt === cursorItem.updatedAt && candidate.id < cursorItem.id),
      )
    }
    const pageCandidates = afterCursor.slice(0, filters.limit)
    const data = pageCandidates.map((item) => {
      if (canReadSensitiveItem(membership.role, item, actorUserId)) return clone(item)
      const projection = this.projections.get(item.id)
      if (!projection) throw new Error(`Missing projection for Item ${item.id}.`)
      return clone(projection)
    })
    const last = pageCandidates.at(-1)
    const hasMore = afterCursor.length > pageCandidates.length
    return {
      data,
      total: candidates.length,
      ...(hasMore && last ? { nextCursor: last.id } : {}),
    }
  }

  async insertItem(
    actorUserId: StableId,
    item: Item,
    projection: ItemProjection,
    audit: AuditEvent,
  ): Promise<Item> {
    if (this.items.has(item.id))
      throw new HostedError(409, 'item_exists', 'The Item already exists.')
    const membership = this.memberships.get(membershipKey(actorUserId, item.projectId))
    if (!membership || !canCreateItems(membership.role)) {
      throw new HostedError(403, 'item_create_forbidden', 'This project role cannot create Items.')
    }
    this.assertLocationIdsOwnedBy(item)
    this.trackPublication(item, true)
    this.items.set(item.id, clone(item))
    this.projections.set(item.id, clone(projection))
    this.audits.push(clone(audit))
    return clone(item)
  }

  async saveItem(input: SaveItemInput): Promise<Item> {
    return (await this.saveItems([input]))[0]!
  }

  /** Location ids are global, as in PostgreSQL: one Item may not claim another's. */
  private assertLocationIdsOwnedBy(item: Item): void {
    const ids = new Set(item.locations.map((location) => location.id))
    for (const other of this.items.values()) {
      if (other.id === item.id) continue
      if (other.locations.some((location) => ids.has(location.id))) {
        throw new HostedError(
          409,
          'location_id_conflict',
          'A Location id is already used by another Item.',
        )
      }
    }
  }

  async saveItems(inputs: SaveItemInput[]): Promise<Item[]> {
    const ids = new Set<StableId>()
    for (const input of inputs) {
      if (ids.has(input.item.id)) {
        throw new HostedError(400, 'duplicate_item_update', 'A bulk update repeats an Item.')
      }
      ids.add(input.item.id)
      const current = this.items.get(input.item.id)
      if (!current) {
        throw new HostedError(404, 'item_not_found', 'The requested Item does not exist.')
      }
      if (current.revision !== input.expectedRevision) {
        throw new RevisionConflictError(input.expectedRevision, current.revision)
      }
      assertPreservedItemHistory(current, input.item)
      this.assertLocationIdsOwnedBy(input.item)
      const membership = this.memberships.get(
        membershipKey(input.actorUserId, input.item.projectId),
      )
      if (!membership || !canEditItem(membership.role, current, input.actorUserId)) {
        throw new HostedError(
          403,
          'item_update_forbidden',
          'This project role cannot perform the update.',
        )
      }
    }
    for (const input of inputs) {
      this.trackPublication(input.item, input.audit.eventType === 'publication.published')
      this.items.set(input.item.id, clone(input.item))
      this.projections.set(input.item.id, clone(input.projection))
      this.audits.push(clone(input.audit))
    }
    return inputs.map((input) => clone(input.item))
  }

  async createUpload(
    actorUserId: StableId,
    upload: UploadRecord,
    audit: AuditEvent,
  ): Promise<UploadRecord> {
    const access = this.itemAccess(actorUserId, upload.itemId)
    if (!access || !canReadSensitiveItem(access.role, access.item, actorUserId)) {
      throw new HostedError(
        403,
        'upload_forbidden',
        'This Item cannot receive uploads from this user.',
      )
    }
    this.uploads.set(upload.id, clone(upload))
    this.audits.push(clone(audit))
    return clone(upload)
  }

  async getUpload(actorUserId: StableId, uploadId: StableId): Promise<UploadRecord | null> {
    const upload = this.uploads.get(uploadId)
    if (!upload) return null
    const access = this.itemAccess(actorUserId, upload.itemId)
    if (!access || !canReadSensitiveItem(access.role, access.item, actorUserId)) return null
    return clone(upload)
  }

  async recordUploadPart(
    actorUserId: StableId,
    part: UploadPartRecord,
  ): Promise<{ part: UploadPartRecord; replacedObjectKey?: string }> {
    const upload = await this.getUpload(actorUserId, part.uploadId)
    if (!upload) throw new HostedError(404, 'upload_not_found', 'The upload does not exist.')
    if (upload.state === 'complete') {
      throw new HostedError(409, 'upload_complete', 'The upload is already complete.')
    }
    const key = `${part.uploadId}:${part.partNumber}`
    const previous = this.uploadParts.get(key)
    const total = [...this.uploadParts.values()]
      .filter(
        (candidate) =>
          candidate.uploadId === part.uploadId && candidate.partNumber !== part.partNumber,
      )
      .reduce((sum, candidate) => sum + candidate.sizeBytes, part.sizeBytes)
    if (total > upload.expectedSizeBytes) {
      throw new HostedError(413, 'upload_too_large', 'Upload parts exceed the declared size.')
    }
    if (previous?.sha256 === part.sha256 && previous.sizeBytes === part.sizeBytes) {
      return { part: clone(previous) }
    }
    this.uploadParts.set(key, clone(part))
    this.uploads.set(upload.id, { ...upload, state: 'uploading' })
    return { part: clone(part), ...(previous ? { replacedObjectKey: previous.objectKey } : {}) }
  }

  async listUploadParts(actorUserId: StableId, uploadId: StableId): Promise<UploadPartRecord[]> {
    const upload = await this.getUpload(actorUserId, uploadId)
    if (!upload) throw new HostedError(404, 'upload_not_found', 'The upload does not exist.')
    return [...this.uploadParts.values()]
      .filter((part) => part.uploadId === uploadId)
      .sort((left, right) => left.partNumber - right.partNumber)
      .map(clone)
  }

  async finalizeUpload(input: FinalizeUploadInput): Promise<Item> {
    const current = this.items.get(input.item.id)
    const upload = this.uploads.get(input.uploadId)
    if (!current || !upload) {
      throw new HostedError(404, 'upload_not_found', 'The upload does not exist.')
    }
    if (upload.completedAssetId) return clone(current)
    const membership = this.memberships.get(membershipKey(input.actorUserId, current.projectId))
    if (!membership || !canReadSensitiveItem(membership.role, current, input.actorUserId)) {
      throw new HostedError(
        403,
        'upload_forbidden',
        'This Item cannot receive uploads from this user.',
      )
    }
    if (current.revision !== input.expectedRevision) {
      throw new RevisionConflictError(input.expectedRevision, current.revision)
    }
    this.trackPublication(input.item, input.audit.eventType === 'publication.published')
    this.items.set(input.item.id, clone(input.item))
    this.projections.set(input.item.id, clone(input.projection))
    const original = input.item.audioAssets.find(
      (asset) => !current.audioAssets.some((candidate) => candidate.id === asset.id),
    )
    if (!original) throw new Error('Upload finalization did not attach an Audio Asset.')
    this.uploads.set(upload.id, {
      ...upload,
      state: 'complete',
      completedAssetId: original.id,
    })
    for (const job of input.jobs) this.jobs.set(job.job.id, clone(job))
    this.audits.push(clone(input.audit))
    return clone(input.item)
  }

  async getAssetObject(
    actorUserId: StableId,
    assetId: StableId,
  ): Promise<AssetObjectAccess | null> {
    for (const item of this.items.values()) {
      const asset = item.audioAssets.find((candidate) => candidate.id === assetId)
      if (!asset) continue
      const membership = this.memberships.get(membershipKey(actorUserId, item.projectId))
      if (!membership || !canReadOriginal(membership.role, item, actorUserId)) return null
      return clone({ item: summaryFor(item), asset, objectKey: asset.storageUri })
    }
    return null
  }

  async getPublicAssetObject(assetId: StableId): Promise<AssetObjectAccess | null> {
    for (const item of this.items.values()) {
      if (!this.isPublic(item)) {
        continue
      }
      const asset = item.audioAssets.find(
        (candidate) =>
          candidate.id === assetId &&
          candidate.ingestStatus === 'ready' &&
          isPublicAssetRole(candidate.role),
      )
      if (!asset) continue
      const projection = this.projections.get(item.id)
      if (!projection?.audioAssets.some((candidate) => candidate.id === assetId)) return null
      return clone({ item: summaryFor(item), asset, objectKey: asset.storageUri })
    }
    return null
  }

  async getAttachmentObject(
    actorUserId: StableId,
    attachmentId: StableId,
  ): Promise<AttachmentObjectAccess | null> {
    for (const item of this.items.values()) {
      const attachment = item.attachments?.find((candidate) => candidate.id === attachmentId)
      if (!attachment) continue
      const membership = this.memberships.get(membershipKey(actorUserId, item.projectId))
      if (!membership || !canReadOriginal(membership.role, item, actorUserId)) return null
      if (!attachment.storageUri.startsWith('objects/sha256/')) return null
      return clone({
        item: summaryFor(item),
        attachment: {
          id: attachment.id,
          mimeType: attachment.mimeType,
          fileSizeBytes: attachment.fileSizeBytes,
          sha256: attachment.sha256,
          originalFilename: attachment.originalFilename,
        },
        objectKey: attachment.storageUri,
      })
    }
    return null
  }

  async getPublicAttachmentObject(attachmentId: StableId): Promise<AttachmentObjectAccess | null> {
    for (const item of this.items.values()) {
      const attachment = item.attachments?.find((candidate) => candidate.id === attachmentId)
      if (!attachment) continue
      if (!this.isPublic(item) || !attachment.storageUri.startsWith('objects/sha256/')) {
        return null
      }
      const projected = this.projections
        .get(item.id)
        ?.attachments?.find((candidate) => candidate.id === attachmentId)
      if (!projected) return null
      return clone({
        item: summaryFor(item),
        attachment: {
          id: projected.id,
          mimeType: projected.mimeType,
          fileSizeBytes: projected.fileSizeBytes,
          sha256: projected.sha256,
        },
        objectKey: attachment.storageUri,
      })
    }
    return null
  }

  async getJob(actorUserId: StableId, jobId: StableId): Promise<HostedJob | null> {
    const job = this.jobs.get(jobId)
    if (!job) return null
    const membership = this.memberships.get(membershipKey(actorUserId, job.projectId))
    return membership ? clone(job) : null
  }

  async queueJob(actorUserId: StableId, job: HostedJob, audit: AuditEvent): Promise<HostedJob> {
    const membership = this.memberships.get(membershipKey(actorUserId, job.projectId))
    if (!membership) throw new HostedError(403, 'job_forbidden', 'Project membership is required.')
    this.jobs.set(job.job.id, clone(job))
    this.audits.push(clone(audit))
    return clone(job)
  }

  async retryJob(actorUserId: StableId, jobId: StableId, audit: AuditEvent): Promise<HostedJob> {
    const current = await this.getJob(actorUserId, jobId)
    if (!current) throw new HostedError(404, 'job_not_found', 'The job does not exist.')
    if (current.job.state !== 'failed') {
      throw new HostedError(409, 'job_not_retryable', 'Only a failed job can be retried.')
    }
    const { errorCode, errorMessage, startedAt, completedAt, progress, ...job } = current.job
    void errorCode
    void errorMessage
    void startedAt
    void completedAt
    void progress
    const retried: HostedJob = {
      projectId: current.projectId,
      job: { ...job, state: 'queued' },
    }
    this.jobs.set(jobId, clone(retried))
    this.audits.push(clone(audit))
    return clone(retried)
  }

  async claimNextJob(
    workerId: string,
    startedAt: string,
    jobTypes: ProcessingJob['type'][] = [],
  ): Promise<HostedJob | null> {
    const runningItemIds = new Set<string>()
    for (const { job } of this.jobs.values()) {
      if (job.state === 'running' && typeof job.payload.itemId === 'string') {
        runningItemIds.add(job.payload.itemId)
      }
    }
    const next = [...this.jobs.values()]
      .filter(
        ({ job }) =>
          job.state === 'queued' &&
          (jobTypes.length === 0 || jobTypes.includes(job.type)) &&
          !(typeof job.payload.itemId === 'string' && runningItemIds.has(job.payload.itemId)),
      )
      .sort((left, right) =>
        left.job.createdAt === right.job.createdAt
          ? left.job.id.localeCompare(right.job.id)
          : left.job.createdAt.localeCompare(right.job.createdAt),
      )[0]
    if (!next) return null
    const claimed: HostedJob = {
      projectId: next.projectId,
      job: {
        ...next.job,
        state: 'running',
        startedAt,
        attemptCount: next.job.attemptCount + 1,
        toolVersions: { ...next.job.toolVersions, worker: workerId },
      },
    }
    this.jobs.set(claimed.job.id, clone(claimed))
    return clone(claimed)
  }

  async settleJob(job: ProcessingJob): Promise<void> {
    const current = this.jobs.get(job.id)
    if (!current) throw new HostedError(404, 'job_not_found', 'The job does not exist.')
    // A settle arriving after the job was requeued (stale lease) or already
    // settled must not clobber the newer attempt.
    if (current.job.state !== 'running' || current.job.attemptCount !== job.attemptCount) return
    this.jobs.set(job.id, { projectId: current.projectId, job: clone(job) })
  }

  async heartbeatJob(jobId: StableId, attemptCount: number, at: string): Promise<boolean> {
    const current = this.jobs.get(jobId)
    if (!current || current.job.state !== 'running' || current.job.attemptCount !== attemptCount)
      return false
    this.jobs.set(jobId, { ...current, job: { ...current.job, startedAt: at } })
    return true
  }

  async releaseJob(jobId: StableId, attemptCount: number): Promise<boolean> {
    const current = this.jobs.get(jobId)
    if (!current || current.job.state !== 'running' || current.job.attemptCount !== attemptCount)
      return false
    const { startedAt, progress, ...job } = current.job
    void startedAt
    void progress
    this.jobs.set(jobId, { projectId: current.projectId, job: { ...job, state: 'queued' } })
    return true
  }

  async requeueStaleJobs(staleBefore: string): Promise<number> {
    let requeued = 0
    for (const [jobId, entry] of this.jobs) {
      if (entry.job.state !== 'running') continue
      if ((entry.job.startedAt ?? entry.job.createdAt) >= staleBefore) continue
      // A job that keeps expiring its lease is poison: settle it as failed
      // once its attempts are exhausted instead of requeueing it forever.
      if (entry.job.attemptCount >= MAX_JOB_ATTEMPTS) {
        const { progress, ...job } = entry.job
        void progress
        this.jobs.set(jobId, {
          projectId: entry.projectId,
          job: {
            ...job,
            state: 'failed',
            errorCode: 'job_attempts_exhausted',
            errorMessage: JOB_ATTEMPTS_EXHAUSTED_MESSAGE,
            completedAt: new Date().toISOString(),
          },
        })
        continue
      }
      const { errorCode, errorMessage, startedAt, completedAt, progress, ...job } = entry.job
      void errorCode
      void errorMessage
      void startedAt
      void completedAt
      void progress
      this.jobs.set(jobId, {
        projectId: entry.projectId,
        job: { ...job, state: 'queued' },
      })
      requeued += 1
    }
    return requeued
  }

  async saveWorkerItem(
    item: Item,
    expectedRevision: number,
    projection: ItemProjection,
    job?: Pick<ProcessingJob, 'id' | 'attemptCount'>,
  ): Promise<Item> {
    if (job) {
      const entry = this.jobs.get(job.id)
      const currentJob = entry?.job
      if (
        !currentJob ||
        currentJob.state !== 'running' ||
        currentJob.attemptCount !== job.attemptCount ||
        !currentJob.resourceIds.includes(item.id) ||
        entry?.projectId !== item.projectId
      ) {
        throw new HostedError(409, 'job_lease_lost', 'The worker no longer owns this job attempt.')
      }
    }
    const current = this.items.get(item.id)
    if (!current) throw new HostedError(404, 'item_not_found', 'The requested Item does not exist.')
    if (current.revision !== expectedRevision) {
      throw new RevisionConflictError(expectedRevision, current.revision)
    }
    const lease = job ? this.jobs.get(job.id)?.job : undefined
    const scope = assertWorkerSaveScope(current, item, lease)
    const valid = assertValidItem(item)
    if (lease && scope.kind === 'append_derivative') lease.outputArtifactIds = [scope.asset.id]
    this.trackPublication(valid)
    this.items.set(valid.id, clone(valid))
    this.projections.set(valid.id, clone(projection))
    return clone(valid)
  }

  async listAuditEvents(
    actorUserId: StableId,
    projectId: StableId,
    options?: { limit?: number; before?: string },
  ): Promise<AuditEvent[]> {
    const membership = this.memberships.get(membershipKey(actorUserId, projectId))
    if (!membership || !isStaffRole(membership.role)) {
      throw new HostedError(403, 'audit_forbidden', 'Audit history requires a staff role.')
    }
    const limit = Math.max(1, Math.min(1_000, options?.limit ?? 200))
    const itemIds = new Set(
      [...this.items.values()]
        .filter((item) => item.projectId === projectId)
        .map((item) => item.id),
    )
    return this.audits
      .filter(
        (event) =>
          (event.entityId === projectId ||
            itemIds.has(event.entityId) ||
            (typeof event.after === 'object' &&
              event.after !== null &&
              (event.after as { projectId?: unknown }).projectId === projectId)) &&
          (!options?.before || event.occurredAt < options.before),
      )
      .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
      .slice(0, limit)
      .map(clone)
  }
}
