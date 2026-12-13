import { createHash } from 'node:crypto'
import { strictestLocationPrivacy, publicGeometryFor } from '@cesta/geospatial'
import { Readable } from 'node:stream'
import type { ProcessingJob } from '@cesta/audio-contracts'
import {
  applyActivityInheritance,
  isPubliclyEligible,
  captureDefaults,
  applyBulkMetadata,
  addEditRecipe,
  addMediaAttachment,
  assertValidItem,
  assertValidProjectTemplate,
  attachAudioAsset,
  createItemDraft,
  createDefaultProjectTemplate,
  createEditRecipe,
  createEditRecipeVersion,
  createStableId,
  normalizeLicense,
  removeMediaAttachment,
  RevisionConflictError,
  transitionItem,
  transitionItemWithTemplate,
  updateItem,
  updateMediaAttachment,
  type AuditEvent,
  type Activity,
  type BulkMetadataChanges,
  type GeoJsonGeometry,
  type Item,
  type EditOperation,
  type EditRecipe,
  type EditRecipeOutput,
  type Locale,
  type Location,
  type MediaAttachment,
  type MediaAttachmentKind,
  type LocationPrivacy,
  type LocationRole,
  type LocationSource,
  type ProjectRole,
  type ProjectTemplate,
  type RightsRecord,
  type StableId,
  type Visibility,
} from '@cesta/domain'
import {
  canonicalJson,
  createPublicProjectDataset,
  createPublicProjectProjection,
  normalizedPublicItem,
  createStaticPublicDatasetArchive,
  serializeItemSidecar,
  type ItemSidecar,
  type PublicProjectDataset,
  type StaticPublicDatasetArchive,
} from '@cesta/export'
import {
  bearerToken,
  canonicalEmail,
  createOpaqueToken,
  createWorkshopCode as generateWorkshopCode,
  hashOpaqueToken,
  INVITATION_TTL_MS,
  normalizeWorkshopCode,
  RENEWAL_KEY_TTL_MS,
  renewalKeyHash,
  SESSION_TTL_MS,
} from './auth.js'
import { HostedError } from './errors.js'
import {
  canCreateItems,
  canEditItem,
  canManageInvitations,
  canWithdrawPoolItem,
  canPublish,
  canReview,
  isStaffRole,
} from './permissions.js'
import { createItemProjection } from './projection.js'
import type { AssetObjectAccess, AttachmentObjectAccess, HostedStore } from './store.js'
import {
  ATTACHMENT_MAX_BYTES,
  attachmentKindsFor,
  cleanAttachment,
  isHostedAttachmentMime,
  sanitizeAttachmentFilename,
  sniffAttachmentMime,
} from './attachments.js'
import {
  assembleUpload,
  normalizeDeclaredAudioMime,
  sanitizeFilename,
  sniffAudioMime,
  type ObjectStore,
} from './storage.js'
import type {
  HostedItemFilters,
  HostedItemPage,
  HostedJob,
  InvitationRecord,
  JoinedWorkshop,
  ItemProjection,
  Principal,
  PublicProjectPage,
  ReviewRecord,
  SessionRecord,
  UploadPartRecord,
  UploadRecord,
  WorkshopCodeRecord,
} from './types.js'

const SHA256_PATTERN = /^[a-f0-9]{64}$/

export interface NewLocationInput {
  role: LocationRole
  label: string
  geometry?: GeoJsonGeometry
  publicGeometry?: GeoJsonGeometry
  accuracyM?: number
  altitudeM?: number
  source: LocationSource
  privacy: LocationPrivacy
  municipality?: string
  administrativeArea?: string
  countryCode?: string
  notes?: string
}

export interface CreateHostedItemInput {
  projectId: StableId
  activityId?: StableId
  title: string
  summary?: string
  visibility?: Visibility
  language?: Locale
  tags?: string[]
  locations?: NewLocationInput[]
  rights?: Partial<RightsRecord>
}

export interface CreateActivityInput {
  projectId: StableId
  title: Activity['title']
  description?: Activity['description']
  startsAt?: string
  endsAt?: string
  timeZone?: string
  placeLabel?: string
  municipality?: string
  defaultTags?: string[]
  defaultVisibility?: Visibility
  defaultRights?: Partial<RightsRecord>
  instructions?: Activity['instructions']
  route?: GeoJsonGeometry
}

export interface UpdateProjectTemplateInput {
  expectedRevision: number
  name: ProjectTemplate['name']
  fields: ProjectTemplate['fields']
  allowedGeometryTypes: ProjectTemplate['allowedGeometryTypes']
  defaultLocationPrivacy: ProjectTemplate['defaultLocationPrivacy']
  publicationRequiresConsent: boolean
  publicationRequiresRightsHolder: boolean
}

export interface BulkHostedItemUpdateInput {
  items: Array<{ itemId: StableId; expectedRevision: number }>
  activityId?: StableId
  addTags?: string[]
  removeTags?: string[]
  visibility?: Visibility
  rights?: Partial<RightsRecord>
  customFields?: Record<string, unknown>
}

export interface CreateUploadInput {
  originalFilename: string
  declaredMimeType: string
  sizeBytes: number
  sha256: string
}

/** A Shared Pool write: the Item's metadata under the id it has on the device (D4). */
export interface UpsertPoolItemInput {
  locationMode?: 'preserve' | 'generalized'
  projectId: StableId
  expectedRevision?: number
  title: string
  summary: string
  visibility: Visibility
  language: Locale
  tags: string[]
  locations: Array<NewLocationInput & { id: StableId }>
  rights: Partial<RightsRecord>
}

export interface UpsertPoolItemResult {
  item: Item
  created: boolean
}

export interface CreateWorkshopCodeInput {
  label?: string
  expiresInHours?: number
  maxUses?: number
}

export interface WorkshopCodeResult {
  code: string
  projectId: StableId
  label?: string
  expiresAt: string
  maxUses: number
}

export const WORKSHOP_CODE_DEFAULT_HOURS = 8
export const WORKSHOP_CODE_DEFAULT_USES = 40

type PoolFields = Pick<
  Item,
  'title' | 'summary' | 'visibility' | 'language' | 'tags' | 'rights' | 'locations'
>

/** The metadata a pool write may change, without timestamps, for change detection. */
function poolComparable(fields: PoolFields): string {
  return canonicalJson({
    title: fields.title,
    summary: fields.summary,
    visibility: fields.visibility,
    language: fields.language,
    tags: fields.tags,
    rights: fields.rights,
    locations: fields.locations.map((location) => {
      const { createdAt, updatedAt, ...rest } = location
      void createdAt
      void updatedAt
      return rest
    }),
  })
}

export interface InvitationResult {
  invitation: Omit<InvitationRecord, 'tokenHash'>
  token: string
}

export interface AuthenticationResult {
  principal: Principal
  projectId: StableId
  role: ProjectRole
  sessionToken: string
  expiresAt: string
  /** True when this device can renew the session later without a new invitation. */
  renewable?: boolean
}

export interface UploadedPartResult {
  partNumber: number
  sizeBytes: number
  sha256: string
}

export interface AssetStream {
  access: AssetObjectAccess
  body: Readable
  range?: { start: number; end: number }
}

export interface AttachmentStream {
  access: AttachmentObjectAccess
  body: Readable
}

export interface AddAttachmentInput {
  expectedRevision: number
  filename: string
  /** Declared type; it must match the type recognised from the bytes. */
  mimeType: string
  kind?: MediaAttachmentKind
  visibility?: Visibility
  caption?: string
  altText?: string
  isCover?: boolean
  /** SHA-256 of the bytes as sent, checked before any metadata is removed. */
  sha256?: string
}

export interface UpdateAttachmentInput {
  expectedRevision: number
  kind?: MediaAttachmentKind
  visibility?: Visibility
  caption?: string
  altText?: string
  isCover?: boolean
}

/** Rights entering the hosted store carry licence identifiers; custom licences stay as typed. */
function normalizedRights<T extends Partial<RightsRecord>>(rights: T | undefined): T {
  if (!rights) return {} as T
  const copy = structuredClone(rights)
  if (copy.license !== undefined) {
    copy.license = normalizeLicense(copy.license) || 'all-rights-reserved'
  }
  return copy
}

async function readCapped(body: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    size += buffer.byteLength
    if (size > maxBytes) {
      body.destroy()
      throw new HostedError(413, 'attachment_too_large', 'The attachment exceeds 25 MiB.', {
        maxSizeBytes: maxBytes,
      })
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function parseAssetRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | undefined {
  if (!header) return undefined
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim())
  if (!match || (!match[1] && !match[2]) || size <= 0) {
    throw new HostedError(416, 'invalid_range', 'Only one satisfiable byte range is supported.', {
      size,
    })
  }
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] ? (match[2] ? Number(match[2]) : size - 1) : size - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) {
    throw new HostedError(416, 'invalid_range', 'The requested byte range is not satisfiable.', {
      size,
    })
  }
  return { start, end: Math.min(end, size - 1) }
}

export interface HostedWorkflowOptions {
  clock?: () => Date
  maxUploadBytes?: number
}

/** Built public dataset archives kept per Project, keyed by the digest of their content. */
const DATASET_ARCHIVE_CACHE_SIZE = 32

export interface CachedDatasetArchive extends StaticPublicDatasetArchive {
  /** SHA-256 of the archive bytes, usable as an ETag. */
  sha256: string
}

export class HostedWorkflow {
  private readonly clock: () => Date
  private readonly maxUploadBytes: number
  private readonly datasetArchives = new Map<
    StableId,
    { digest: string; archive: CachedDatasetArchive }
  >()

  constructor(
    readonly store: HostedStore,
    readonly objectStore: ObjectStore,
    options: HostedWorkflowOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date())
    this.maxUploadBytes = options.maxUploadBytes ?? 20 * 1024 * 1024 * 1024
  }

  private now(): Date {
    return this.clock()
  }

  private audit(
    entityType: AuditEvent['entityType'],
    entityId: StableId,
    eventType: string,
    actorUserId: StableId,
    before: unknown,
    after: unknown,
    now: Date,
  ): AuditEvent {
    return {
      id: createStableId(now.getTime()),
      entityType,
      entityId,
      eventType,
      actorUserId,
      ...(before === undefined ? {} : { before }),
      ...(after === undefined ? {} : { after }),
      occurredAt: now.toISOString(),
    }
  }

  async authenticate(authorization: string | undefined): Promise<Principal> {
    const token = bearerToken(authorization)
    if (!token)
      throw new HostedError(401, 'authentication_required', 'A bearer session is required.')
    const principal = await this.store.findSession(hashOpaqueToken(token), this.now().toISOString())
    if (!principal)
      throw new HostedError(401, 'invalid_session', 'The session is invalid or expired.')
    return principal
  }

  async acceptInvitation(
    token: string,
    displayName: string,
    locale: Locale = 'en',
    deviceKey?: string,
  ): Promise<AuthenticationResult> {
    if (deviceKey !== undefined) this.requireDeviceKey(deviceKey)
    if (displayName.trim().length < 2 || displayName.trim().length > 120) {
      throw new HostedError(400, 'invalid_display_name', 'A display name is required.')
    }
    const now = this.now()
    const userId = createStableId(now.getTime())
    const sessionToken = createOpaqueToken('session')
    const session: SessionRecord = {
      id: createStableId(now.getTime()),
      userId,
      tokenHash: hashOpaqueToken(sessionToken),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
    }
    const accepted = await this.store.acceptInvitation({
      tokenHash: hashOpaqueToken(token),
      displayName: displayName.trim(),
      locale,
      userId,
      actorId: createStableId(now.getTime()),
      session,
      acceptedAt: now.toISOString(),
      audit: this.audit(
        'invitation',
        session.id,
        'invitation.accepted',
        userId,
        undefined,
        { userId },
        now,
      ),
    })
    if (
      ['administrator', 'coordinator'].includes(accepted.membership.role) &&
      !(await this.store.getProjectTemplate(
        accepted.principal.userId,
        accepted.membership.projectId,
      ))
    ) {
      const template = createDefaultProjectTemplate(
        accepted.membership.projectId,
        accepted.principal.userId,
        now,
      )
      await this.store.saveProjectTemplate({
        actorUserId: accepted.principal.userId,
        template,
        audit: this.audit(
          'project',
          accepted.membership.projectId,
          'project_template.created',
          accepted.principal.userId,
          undefined,
          { templateId: template.id, revision: template.revision },
          now,
        ),
      })
    }
    // The invitation is already spent here, so a failed key registration must not fail the
    // sign-in; the device just cannot renew and will need a new invitation later.
    let renewable = false
    if (deviceKey) {
      renewable = await this.store
        .registerRenewalKey({
          keyHash: renewalKeyHash(accepted.membership.projectId, deviceKey),
          userId: accepted.principal.userId,
          projectId: accepted.membership.projectId,
          createdAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + RENEWAL_KEY_TTL_MS).toISOString(),
        })
        .then(
          () => true,
          () => false,
        )
    }
    return {
      principal: accepted.principal,
      projectId: accepted.membership.projectId,
      role: accepted.membership.role,
      sessionToken,
      expiresAt: accepted.session.expiresAt,
      ...(deviceKey ? { renewable } : {}),
    }
  }

  /**
   * Issues a new session for a member who signed in on this device with an invitation. The key
   * is checked against the Project, the user's status and the current membership.
   */
  async renewSession(projectId: StableId, deviceKey: string): Promise<AuthenticationResult> {
    this.requireDeviceKey(deviceKey)
    const now = this.now()
    const sessionToken = createOpaqueToken('session')
    const renewed = await this.store.renewSession({
      keyHash: renewalKeyHash(projectId, deviceKey),
      renewedAt: now.toISOString(),
      keyExpiresAt: new Date(now.getTime() + RENEWAL_KEY_TTL_MS).toISOString(),
      session: {
        id: createStableId(now.getTime()),
        tokenHash: hashOpaqueToken(sessionToken),
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
      },
      auditId: createStableId(now.getTime()),
    })
    return {
      principal: renewed.principal,
      projectId: renewed.membership.projectId,
      role: renewed.membership.role,
      sessionToken,
      expiresAt: renewed.session.expiresAt,
      renewable: true,
    }
  }

  /** Ends the session and, when the device names its key, stops that key from renewing. */
  async revokeSession(
    authorization: string | undefined,
    renewal?: { projectId: StableId; deviceKey: string },
  ): Promise<void> {
    const token = bearerToken(authorization)
    if (!token)
      throw new HostedError(401, 'authentication_required', 'A bearer session is required.')
    const now = this.now().toISOString()
    if (renewal) {
      this.requireDeviceKey(renewal.deviceKey)
      const principal = await this.authenticate(authorization)
      await this.store.revokeRenewalKey(
        principal.userId,
        renewalKeyHash(renewal.projectId, renewal.deviceKey),
        now,
      )
    }
    await this.store.revokeSession(hashOpaqueToken(token), now)
  }

  private requireDeviceKey(deviceKey: string): void {
    if (!/^[A-Za-z0-9_-]{32,128}$/u.test(deviceKey)) {
      throw new HostedError(400, 'invalid_device_key', 'The device key is not valid.')
    }
  }

  async createInvitation(
    principal: Principal,
    projectId: StableId,
    emailValue: string,
    role: ProjectRole,
  ): Promise<InvitationResult> {
    const membership = await this.requireMembership(principal, projectId)
    if (!canManageInvitations(membership.role)) {
      throw new HostedError(403, 'invitation_forbidden', 'This project role cannot invite members.')
    }
    if (membership.role !== 'administrator' && role === 'administrator') {
      throw new HostedError(
        403,
        'role_escalation_forbidden',
        'Only administrators can invite administrators.',
      )
    }
    const project = await this.store.getProject(projectId, principal.userId)
    if (!project) throw new HostedError(404, 'project_not_found', 'The project does not exist.')
    const now = this.now()
    const token = createOpaqueToken('invite')
    const invitation: InvitationRecord = {
      id: createStableId(now.getTime()),
      workspaceId: project.workspaceId,
      projectId,
      email: canonicalEmail(emailValue),
      role,
      tokenHash: hashOpaqueToken(token),
      invitedByUserId: principal.userId,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + INVITATION_TTL_MS).toISOString(),
    }
    const created = await this.store.createInvitation({
      invitation,
      audit: this.audit(
        'invitation',
        invitation.id,
        'invitation.created',
        principal.userId,
        undefined,
        { projectId, email: invitation.email, role },
        now,
      ),
    })
    const { tokenHash, ...safeInvitation } = created
    void tokenHash
    return { invitation: safeInvitation, token }
  }

  async listProjects(principal: Principal) {
    return this.store.listProjects(principal.userId)
  }

  async getProjectTemplate(principal: Principal, projectId: StableId): Promise<ProjectTemplate> {
    const membership = await this.requireMembership(principal, projectId)
    const existing = await this.store.getProjectTemplate(principal.userId, projectId)
    if (existing) return existing
    const project = await this.store.getProject(projectId, principal.userId)
    if (!project) throw new HostedError(404, 'project_not_found', 'The project does not exist.')
    const template = createDefaultProjectTemplate(projectId, principal.userId, this.now())
    if (!['administrator', 'coordinator'].includes(membership.role)) return template
    return this.store.saveProjectTemplate({
      actorUserId: principal.userId,
      template,
      audit: this.audit(
        'project',
        projectId,
        'project_template.created',
        principal.userId,
        undefined,
        { templateId: template.id, revision: template.revision },
        this.now(),
      ),
    })
  }

  async updateProjectTemplate(
    principal: Principal,
    projectId: StableId,
    input: UpdateProjectTemplateInput,
  ): Promise<ProjectTemplate> {
    const membership = await this.requireMembership(principal, projectId)
    if (!['administrator', 'coordinator'].includes(membership.role)) {
      throw new HostedError(
        403,
        'template_update_forbidden',
        'Only Project coordinators can update its metadata template.',
      )
    }
    const current = await this.getProjectTemplate(principal, projectId)
    const now = this.now()
    const next = assertValidProjectTemplate({
      ...current,
      name: structuredClone(input.name),
      fields: structuredClone(input.fields),
      allowedGeometryTypes: [...input.allowedGeometryTypes],
      defaultLocationPrivacy: input.defaultLocationPrivacy,
      publicationRequiresConsent: input.publicationRequiresConsent,
      publicationRequiresRightsHolder: input.publicationRequiresRightsHolder,
      revision: current.revision + 1,
      updatedAt: now.toISOString(),
    })
    return this.store.saveProjectTemplate({
      actorUserId: principal.userId,
      template: next,
      expectedRevision: input.expectedRevision,
      audit: this.audit(
        'project',
        projectId,
        'project_template.updated',
        principal.userId,
        { templateId: current.id, revision: current.revision },
        { templateId: next.id, revision: next.revision },
        now,
      ),
    })
  }

  async listActivities(principal: Principal, projectId: StableId): Promise<Activity[]> {
    await this.requireMembership(principal, projectId)
    return this.store.listActivities(principal.userId, projectId)
  }

  async createActivity(principal: Principal, input: CreateActivityInput): Promise<Activity> {
    const membership = await this.requireMembership(principal, input.projectId)
    if (!isStaffRole(membership.role)) {
      throw new HostedError(
        403,
        'activity_create_forbidden',
        'A staff Project role is required to create Activities.',
      )
    }
    if (!input.title.en?.trim() && !input.title.es?.trim()) {
      throw new HostedError(400, 'invalid_activity_title', 'An Activity title is required.')
    }
    if (
      input.startsAt &&
      input.endsAt &&
      new Date(input.endsAt).getTime() < new Date(input.startsAt).getTime()
    ) {
      throw new HostedError(400, 'invalid_activity_range', 'Activity end precedes its start.')
    }
    const project = await this.store.getProject(input.projectId, principal.userId)
    if (!project) throw new HostedError(404, 'project_not_found', 'The project does not exist.')
    const now = this.now()
    const activity: Activity = {
      id: createStableId(now.getTime()),
      projectId: project.id,
      title: structuredClone(input.title),
      ...(input.description ? { description: structuredClone(input.description) } : {}),
      ...(input.startsAt ? { startsAt: input.startsAt } : {}),
      ...(input.endsAt ? { endsAt: input.endsAt } : {}),
      ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      ...(input.placeLabel?.trim() ? { placeLabel: input.placeLabel.trim() } : {}),
      ...(input.municipality?.trim() ? { municipality: input.municipality.trim() } : {}),
      defaultTags: [...new Set((input.defaultTags ?? []).map((tag) => tag.trim()).filter(Boolean))],
      defaultVisibility: input.defaultVisibility ?? project.defaultVisibility,
      ...(input.defaultRights ? { defaultRights: normalizedRights(input.defaultRights) } : {}),
      ...(input.instructions ? { instructions: structuredClone(input.instructions) } : {}),
      ...(input.route ? { route: structuredClone(input.route) } : {}),
      createdByUserId: principal.userId,
      revision: 1,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    }
    return this.store.saveActivity({
      actorUserId: principal.userId,
      activity,
      audit: this.audit(
        'activity',
        activity.id,
        'activity.created',
        principal.userId,
        undefined,
        { projectId: activity.projectId, revision: activity.revision },
        now,
      ),
    })
  }

  async createItem(principal: Principal, input: CreateHostedItemInput): Promise<Item> {
    const membership = await this.requireMembership(principal, input.projectId)
    if (!canCreateItems(membership.role)) {
      throw new HostedError(403, 'item_create_forbidden', 'This project role cannot create Items.')
    }
    const project = await this.store.getProject(input.projectId, principal.userId)
    if (!project) throw new HostedError(404, 'project_not_found', 'The project does not exist.')
    const title = input.title.trim()
    if (!title || title.length > 500) {
      throw new HostedError(400, 'invalid_title', 'An Item title is required.')
    }
    const now = this.now()
    const activity = input.activityId
      ? await this.store.getActivity(principal.userId, input.activityId)
      : null
    if (input.activityId && (!activity || activity.projectId !== project.id)) {
      throw new HostedError(
        400,
        'invalid_activity',
        'The Activity must exist in the selected Project.',
      )
    }
    const defaults = captureDefaults(
      project,
      activity ?? undefined,
      await this.getProjectTemplate(principal, project.id),
    )
    const defaultRights: RightsRecord = {
      license: 'all-rights-reserved',
      consentStatus: 'unknown',
      sensitivity: 'normal',
      publicationAllowed: false,
      machineProcessingAllowed: false,
      publicLocationPolicy: defaults.publicLocationPolicy,
      ...normalizedRights(input.rights),
    }
    const draft = createItemDraft(
      {
        workspaceId: project.workspaceId,
        projectId: project.id,
        ...(input.activityId ? { activityId: input.activityId } : {}),
        ownerUserId: principal.userId,
        createdByUserId: principal.userId,
        createdByActorId: principal.actorId,
        title,
        summary: input.summary?.trim() ?? '',
        visibility: input.visibility ?? defaults.visibility,
        language: input.language ?? project.defaultLanguage,
        rights: defaultRights,
      },
      now,
    )
    const locations: Location[] = (input.locations ?? []).map((location) => ({
      id: createStableId(now.getTime()),
      role: location.role,
      label: location.label.trim(),
      ...(location.geometry ? { geometry: structuredClone(location.geometry) } : {}),
      ...(location.publicGeometry
        ? { publicGeometry: structuredClone(location.publicGeometry) }
        : {}),
      ...(location.accuracyM !== undefined ? { accuracyM: location.accuracyM } : {}),
      ...(location.altitudeM !== undefined ? { altitudeM: location.altitudeM } : {}),
      source: location.source,
      privacy: location.privacy,
      ...(location.municipality ? { municipality: location.municipality } : {}),
      ...(location.administrativeArea ? { administrativeArea: location.administrativeArea } : {}),
      ...(location.countryCode ? { countryCode: location.countryCode } : {}),
      ...(location.notes ? { notes: location.notes } : {}),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    }))
    let item = assertValidItem({
      ...draft,
      tags: [...new Set((input.tags ?? []).map((tag) => tag.trim()).filter(Boolean))],
      locations,
      contributors: [
        {
          actorId: principal.actorId,
          userId: principal.userId,
          roles: ['uploader'],
        },
      ],
    })
    if (activity) item = applyActivityInheritance(item, activity, item.revision, now)
    return this.store.insertItem(
      principal.userId,
      item,
      createItemProjection(item),
      this.audit(
        'item',
        item.id,
        'item.created',
        principal.userId,
        undefined,
        { projectId: item.projectId, revision: item.revision },
        now,
      ),
    )
  }

  async getItem(principal: Principal, itemId: StableId): Promise<Item | ItemProjection> {
    const view = await this.store.getItem(principal.userId, itemId)
    if (!view) throw new HostedError(404, 'item_not_found', 'The requested Item does not exist.')
    return view.item ?? normalizedPublicItem(view.projection)
  }

  async getPublicItem(itemId: StableId): Promise<ItemProjection> {
    const item = await this.store.getPublicItem(itemId)
    if (!item) throw new HostedError(404, 'item_not_found', 'The requested Item does not exist.')
    return normalizedPublicItem(item)
  }

  async getPublicProject(projectId: StableId): Promise<PublicProjectPage> {
    const [project, items] = await Promise.all([
      this.store.getPublicProject(projectId),
      this.store.listPublicItems(projectId),
    ])
    if (!project || items.length === 0) {
      throw new HostedError(404, 'public_project_not_found', 'The public Project does not exist.')
    }
    return {
      project: createPublicProjectProjection(project),
      items: items.map((item) => normalizedPublicItem(item)),
    }
  }

  async getPublicDataset(projectId: StableId): Promise<PublicProjectDataset> {
    const [project, items] = await Promise.all([
      this.store.getPublicProject(projectId),
      this.store.listPublicItems(projectId),
    ])
    if (!project || items.length === 0) {
      throw new HostedError(404, 'public_project_not_found', 'The public Project does not exist.')
    }
    const exportedAt = [project.updatedAt, ...items.map((item) => item.updatedAt)].sort().at(-1)!
    return createPublicProjectDataset(project, items, exportedAt)
  }

  /**
   * Builds the public dataset ZIP once per dataset content. The dataset is read on every call so
   * publication changes (including an Item leaving the public set) take effect immediately; only
   * the compression and checksums are reused while the content is unchanged.
   */
  async exportStaticPublicDataset(projectId: StableId): Promise<CachedDatasetArchive> {
    const dataset = await this.getPublicDataset(projectId)
    const digest = createHash('sha256').update(canonicalJson(dataset)).digest('hex')
    const cached = this.datasetArchives.get(projectId)
    if (cached?.digest === digest) {
      this.datasetArchives.delete(projectId)
      this.datasetArchives.set(projectId, cached)
      return cached.archive
    }
    const built = await createStaticPublicDatasetArchive(dataset)
    const archive: CachedDatasetArchive = {
      ...built,
      sha256: createHash('sha256').update(built.bytes).digest('hex'),
    }
    this.datasetArchives.delete(projectId)
    this.datasetArchives.set(projectId, { digest, archive })
    if (this.datasetArchives.size > DATASET_ARCHIVE_CACHE_SIZE) {
      this.datasetArchives.delete(this.datasetArchives.keys().next().value!)
    }
    return archive
  }

  async listItems(
    principal: Principal,
    filters: HostedItemFilters,
  ): Promise<HostedItemPage<Item | ItemProjection>> {
    await this.requireMembership(principal, filters.projectId)
    return this.store.listItems(principal.userId, filters)
  }

  async createUpload(
    principal: Principal,
    itemId: StableId,
    input: CreateUploadInput,
  ): Promise<UploadRecord> {
    const view = await this.requireFullItem(principal, itemId)
    const membership = await this.requireMembership(principal, view.projectId)
    if (!canEditItem(membership.role, view, principal.userId) || view.status !== 'draft') {
      throw new HostedError(
        403,
        'upload_forbidden',
        'This Item cannot receive uploads from this user.',
      )
    }
    const declaredMimeType = normalizeDeclaredAudioMime(input.declaredMimeType)
    if (!declaredMimeType) {
      throw new HostedError(
        415,
        'unsupported_audio_type',
        'The declared audio type is not supported.',
      )
    }
    if (
      !Number.isSafeInteger(input.sizeBytes) ||
      input.sizeBytes <= 0 ||
      input.sizeBytes > this.maxUploadBytes
    ) {
      throw new HostedError(
        413,
        'invalid_upload_size',
        'The upload size is outside the configured limit.',
      )
    }
    const sha256 = input.sha256.toLocaleLowerCase()
    if (!SHA256_PATTERN.test(sha256)) {
      throw new HostedError(400, 'invalid_checksum', 'A complete lowercase SHA-256 is required.')
    }
    const now = this.now()
    const upload: UploadRecord = {
      id: createStableId(now.getTime()),
      itemId: view.id,
      projectId: view.projectId,
      createdByUserId: principal.userId,
      originalFilename: sanitizeFilename(input.originalFilename),
      declaredMimeType,
      expectedSizeBytes: input.sizeBytes,
      expectedSha256: sha256,
      state: 'pending',
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    }
    return this.store.createUpload(
      principal.userId,
      upload,
      this.audit(
        'upload',
        upload.id,
        'upload.created',
        principal.userId,
        undefined,
        { projectId: upload.projectId, itemId: upload.itemId, sizeBytes: upload.expectedSizeBytes },
        now,
      ),
    )
  }

  async uploadPart(
    principal: Principal,
    uploadId: StableId,
    partNumber: number,
    body: Readable,
  ): Promise<UploadedPartResult> {
    if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > 10_000) {
      throw new HostedError(400, 'invalid_part_number', 'The upload part number is invalid.')
    }
    const upload = await this.store.getUpload(principal.userId, uploadId)
    if (!upload) throw new HostedError(404, 'upload_not_found', 'The upload does not exist.')
    const now = this.now()
    if (upload.expiresAt <= now.toISOString()) {
      throw new HostedError(410, 'upload_expired', 'The upload has expired.')
    }
    if (upload.state === 'complete') {
      throw new HostedError(409, 'upload_complete', 'The upload is already complete.')
    }
    const suffix = createStableId(now.getTime()).replace('urn:uuid:', '')
    const objectKey = `uploads/${upload.id.replace('urn:uuid:', '')}/parts/${partNumber}-${suffix}`
    // The streaming cap aborts an over-declared body mid-flight; the declared
    // size is the most any single part may legitimately carry.
    const receipt = await this.objectStore.put(objectKey, body, {
      maxSizeBytes: upload.expectedSizeBytes,
    })
    if (receipt.sizeBytes <= 0) {
      await this.objectStore.deleteTemporary(objectKey)
      throw new HostedError(400, 'empty_upload_part', 'Upload parts cannot be empty.')
    }
    if (receipt.sizeBytes > upload.expectedSizeBytes) {
      await this.objectStore.deleteTemporary(objectKey)
      throw new HostedError(413, 'upload_too_large', 'The upload exceeds its declared size.')
    }
    const part: UploadPartRecord = {
      uploadId,
      partNumber,
      objectKey,
      sizeBytes: receipt.sizeBytes,
      sha256: receipt.sha256,
      createdAt: now.toISOString(),
    }
    let recorded: { part: UploadPartRecord; replacedObjectKey?: string }
    try {
      recorded = await this.store.recordUploadPart(principal.userId, part)
    } catch (error) {
      await this.objectStore.deleteTemporary(objectKey)
      throw error
    }
    if (recorded.part.objectKey !== objectKey) await this.objectStore.deleteTemporary(objectKey)
    if (recorded.replacedObjectKey)
      await this.objectStore.deleteTemporary(recorded.replacedObjectKey)
    return { partNumber, sizeBytes: recorded.part.sizeBytes, sha256: recorded.part.sha256 }
  }

  async completeUpload(principal: Principal, uploadId: StableId): Promise<Item> {
    const upload = await this.store.getUpload(principal.userId, uploadId)
    if (!upload) throw new HostedError(404, 'upload_not_found', 'The upload does not exist.')
    const current = await this.requireFullItem(principal, upload.itemId)
    const membership = await this.requireMembership(principal, current.projectId)
    if (!canEditItem(membership.role, current, principal.userId) || current.status !== 'draft') {
      throw new HostedError(
        403,
        'upload_forbidden',
        'This Item cannot receive uploads from this user.',
      )
    }
    if (upload.completedAssetId) return current
    if (upload.expiresAt <= this.now().toISOString()) {
      throw new HostedError(410, 'upload_expired', 'The upload has expired.')
    }
    const parts = await this.store.listUploadParts(principal.userId, upload.id)
    if (parts.length === 0 || parts.some((part, index) => part.partNumber !== index + 1)) {
      throw new HostedError(
        409,
        'upload_parts_incomplete',
        'Upload parts must be contiguous from part 1.',
      )
    }
    const assembled = await assembleUpload(
      this.objectStore,
      upload.id,
      parts.map((part) => part.objectKey),
    )
    const detectedMimeType = sniffAudioMime(assembled.prefix)
    const invalid =
      assembled.receipt.sizeBytes !== upload.expectedSizeBytes ||
      assembled.receipt.sha256 !== upload.expectedSha256 ||
      !detectedMimeType ||
      detectedMimeType !== upload.declaredMimeType
    if (invalid) {
      await this.objectStore.deleteTemporary(assembled.temporaryKey)
      throw new HostedError(
        422,
        'upload_verification_failed',
        'Size, checksum, or audio type verification failed.',
        {
          expectedSizeBytes: upload.expectedSizeBytes,
          receivedSizeBytes: assembled.receipt.sizeBytes,
          expectedSha256: upload.expectedSha256,
          receivedSha256: assembled.receipt.sha256,
          declaredMimeType: upload.declaredMimeType,
          detectedMimeType: detectedMimeType ?? null,
        },
      )
    }
    const immutableKey = `objects/sha256/${assembled.receipt.sha256.slice(0, 2)}/${assembled.receipt.sha256}`
    await this.objectStore.promote(assembled.temporaryKey, immutableKey)
    const now = this.now()
    const assetId = createStableId(now.getTime())
    const next = attachAudioAsset(
      current,
      {
        id: assetId,
        itemId: current.id,
        role: 'original',
        originalFilename: upload.originalFilename,
        storageUri: immutableKey,
        mimeType: detectedMimeType,
        fileSizeBytes: assembled.receipt.sizeBytes,
        sha256: assembled.receipt.sha256,
        embeddedMetadata: {},
        rawExtraction: {},
        ingestStatus: 'processing',
        createdAt: now.toISOString(),
      },
      now,
    )
    // Queue the full hosted verification, technical extraction, web preview,
    // waveform peaks, and sidecar pipeline handled by @cesta/worker.
    const jobTypes: ProcessingJob['type'][] = [
      'validate_audio',
      'extract_metadata',
      'generate_preview',
      'generate_waveform_peaks',
      'write_sidecar',
    ]
    const jobs: HostedJob[] = jobTypes.map((type, index) => {
      const jobTime = new Date(now.getTime() + index)
      return {
        projectId: next.projectId,
        job: {
          id: createStableId(jobTime.getTime()),
          type,
          resourceIds: [assetId, next.id],
          state: 'queued',
          payload: {
            assetId,
            itemId: next.id,
            verifiedUpload: {
              sha256: assembled.receipt.sha256,
              sizeBytes: assembled.receipt.sizeBytes,
              mimeType: detectedMimeType,
            },
          },
          attemptCount: 0,
          toolVersions: {},
          outputArtifactIds: [],
          createdAt: jobTime.toISOString(),
        },
      }
    })
    const saved = await this.store.finalizeUpload({
      actorUserId: principal.userId,
      uploadId: upload.id,
      item: next,
      expectedRevision: current.revision,
      projection: createItemProjection(next),
      jobs,
      audit: this.audit(
        'asset',
        assetId,
        'asset.original_preserved',
        principal.userId,
        undefined,
        {
          projectId: next.projectId,
          itemId: next.id,
          assetId,
          sha256: assembled.receipt.sha256,
          sizeBytes: assembled.receipt.sizeBytes,
        },
        now,
      ),
    })
    await Promise.all(
      parts.map((part) => this.objectStore.deleteTemporary(part.objectKey).catch(() => undefined)),
    )
    return saved
  }

  async submitItem(
    principal: Principal,
    itemId: StableId,
    expectedRevision: number,
  ): Promise<Item> {
    const current = await this.requireFullItem(principal, itemId)
    const membership = await this.requireMembership(principal, current.projectId)
    if (!canEditItem(membership.role, current, principal.userId) || current.status !== 'draft') {
      throw new HostedError(409, 'item_not_submittable', 'Only an editable draft can be submitted.')
    }
    const now = this.now()
    const template = await this.getProjectTemplate(principal, current.projectId)
    const next = transitionItemWithTemplate(current, 'submitted', template, expectedRevision, now)
    return this.store.saveItem({
      actorUserId: principal.userId,
      item: next,
      expectedRevision,
      projection: createItemProjection(next),
      audit: this.audit(
        'item',
        itemId,
        'item.submitted',
        principal.userId,
        { status: current.status, revision: current.revision },
        { projectId: current.projectId, status: next.status, revision: next.revision },
        now,
      ),
    })
  }

  async reviewItem(
    principal: Principal,
    itemId: StableId,
    expectedRevision: number,
    decision: ReviewRecord['decision'],
    note?: string,
  ): Promise<Item> {
    const current = await this.requireFullItem(principal, itemId)
    const membership = await this.requireMembership(principal, current.projectId)
    if (!canReview(membership.role)) {
      throw new HostedError(403, 'review_forbidden', 'This project role cannot review Items.')
    }
    if (current.status !== 'submitted') {
      throw new HostedError(409, 'item_not_reviewable', 'Only a submitted Item can be reviewed.')
    }
    const now = this.now()
    const next = transitionItem(
      current,
      decision === 'approved' ? 'reviewed' : 'draft',
      expectedRevision,
      now,
    )
    const review: ReviewRecord = {
      id: createStableId(now.getTime()),
      itemId,
      projectId: current.projectId,
      reviewerUserId: principal.userId,
      decision,
      ...(note?.trim() ? { note: note.trim() } : {}),
      createdAt: now.toISOString(),
    }
    return this.store.saveItem({
      actorUserId: principal.userId,
      item: next,
      expectedRevision,
      projection: createItemProjection(next),
      review,
      audit: this.audit(
        'review',
        review.id,
        `review.${decision}`,
        principal.userId,
        { itemStatus: current.status, revision: current.revision },
        { projectId: current.projectId, itemId, itemStatus: next.status, revision: next.revision },
        now,
      ),
    })
  }

  async publishItem(
    principal: Principal,
    itemId: StableId,
    expectedRevision: number,
  ): Promise<Item> {
    const current = await this.requireFullItem(principal, itemId)
    const membership = await this.requireMembership(principal, current.projectId)
    if (!canPublish(membership.role)) {
      throw new HostedError(403, 'publication_forbidden', 'This project role cannot publish Items.')
    }
    if (current.status !== 'reviewed') {
      throw new HostedError(409, 'item_not_publishable', 'Only a reviewed Item can be published.')
    }
    const now = this.now()
    const template = await this.getProjectTemplate(principal, current.projectId)
    const transitioned = transitionItemWithTemplate(
      current,
      'published',
      template,
      expectedRevision,
      now,
    )
    const next = assertValidItem({
      ...transitioned,
      visibility: 'public',
      publishedAt: now.toISOString(),
    })
    return this.store.saveItem({
      actorUserId: principal.userId,
      item: next,
      expectedRevision,
      projection: createItemProjection(next),
      audit: this.audit(
        'publication',
        itemId,
        'publication.published',
        principal.userId,
        { status: current.status, visibility: current.visibility, revision: current.revision },
        {
          projectId: current.projectId,
          status: next.status,
          visibility: next.visibility,
          revision: next.revision,
        },
        now,
      ),
    })
  }

  async bulkUpdateItems(principal: Principal, input: BulkHostedItemUpdateInput): Promise<Item[]> {
    if (input.items.length < 1 || input.items.length > 100) {
      throw new HostedError(
        400,
        'invalid_bulk_size',
        'A bulk metadata update requires between 1 and 100 Items.',
      )
    }
    if (new Set(input.items.map((entry) => entry.itemId)).size !== input.items.length) {
      throw new HostedError(400, 'duplicate_item_update', 'A bulk update repeats an Item.')
    }
    const activity = input.activityId
      ? await this.store.getActivity(principal.userId, input.activityId)
      : undefined
    if (input.activityId && !activity) {
      throw new HostedError(404, 'activity_not_found', 'The Activity does not exist.')
    }
    const changes: BulkMetadataChanges = {
      ...(activity ? { activity } : {}),
      ...(input.addTags ? { addTags: input.addTags } : {}),
      ...(input.removeTags ? { removeTags: input.removeTags } : {}),
      ...(input.visibility ? { visibility: input.visibility } : {}),
      ...(input.rights ? { rights: normalizedRights(input.rights) } : {}),
      ...(input.customFields ? { customFields: input.customFields } : {}),
    }
    if (Object.keys(changes).length === 0) {
      throw new HostedError(400, 'empty_bulk_update', 'At least one metadata change is required.')
    }
    const now = this.now()
    const saves = []
    for (const entry of input.items) {
      const current = await this.requireFullItem(principal, entry.itemId)
      const membership = await this.requireMembership(principal, current.projectId)
      if (!isStaffRole(membership.role)) {
        throw new HostedError(
          403,
          'bulk_update_forbidden',
          'Bulk metadata editing requires a staff Project role.',
        )
      }
      if (current.status === 'published' || current.status === 'archived') {
        throw new HostedError(
          409,
          'bulk_update_state_blocked',
          'Published or archived Items require an individual reviewed change.',
        )
      }
      const next = applyBulkMetadata(
        current,
        changes,
        entry.expectedRevision,
        principal.actorId,
        now,
      )
      saves.push({
        actorUserId: principal.userId,
        item: next,
        expectedRevision: entry.expectedRevision,
        projection: createItemProjection(next),
        audit: this.audit(
          'item',
          next.id,
          'item.metadata_bulk_updated',
          principal.userId,
          { revision: current.revision },
          {
            projectId: next.projectId,
            revision: next.revision,
            activityId: next.activityId,
          },
          now,
        ),
      })
    }
    return this.store.saveItems(saves)
  }

  async exportItem(principal: Principal, itemId: StableId): Promise<ItemSidecar> {
    const item = await this.requireFullItem(principal, itemId)
    return serializeItemSidecar(item)
  }

  async streamAsset(
    principal: Principal,
    assetId: StableId,
    rangeHeader?: string,
    ifRange?: string,
    ifNoneMatch?: string,
  ): Promise<AssetStream> {
    const access = await this.store.getAssetObject(principal.userId, assetId)
    if (!access) {
      throw new HostedError(
        403,
        'asset_forbidden',
        'The original Asset is not available to this user.',
      )
    }
    const etag = `"sha256-${access.asset.sha256}"`
    const range = parseAssetRange(
      ifNoneMatch === etag || (ifRange && ifRange !== etag) ? undefined : rangeHeader,
      access.asset.fileSizeBytes,
    )
    return {
      access,
      body: await this.objectStore.read(access.objectKey, range),
      ...(range ? { range } : {}),
    }
  }

  async streamPublicAsset(
    assetId: StableId,
    rangeHeader?: string,
    ifRange?: string,
    ifNoneMatch?: string,
  ): Promise<AssetStream> {
    const access = await this.store.getPublicAssetObject(assetId)
    if (!access) {
      throw new HostedError(
        404,
        'public_asset_not_found',
        'The published Asset derivative does not exist.',
      )
    }
    const etag = `"sha256-${access.asset.sha256}"`
    const range = parseAssetRange(
      ifNoneMatch === etag || (ifRange && ifRange !== etag) ? undefined : rangeHeader,
      access.asset.fileSizeBytes,
    )
    return {
      access,
      body: await this.objectStore.read(access.objectKey, range),
      ...(range ? { range } : {}),
    }
  }

  async addAttachment(
    principal: Principal,
    itemId: StableId,
    input: AddAttachmentInput,
    body: Readable,
  ): Promise<Item> {
    const declared = input.mimeType.trim().toLowerCase()
    if (!isHostedAttachmentMime(declared)) {
      body.destroy()
      throw new HostedError(
        415,
        'attachment_type_unsupported',
        'Attachments must be JPEG, PNG, WebP or PDF.',
      )
    }
    const kind = input.kind ?? attachmentKindsFor(declared)[0]!
    if (!attachmentKindsFor(declared).includes(kind)) {
      body.destroy()
      throw new HostedError(400, 'attachment_kind_mismatch', 'The kind does not match the type.')
    }
    const current = await this.requireFullItem(principal, itemId)
    const membership = await this.requireMembership(principal, current.projectId)
    if (!canEditItem(membership.role, current, principal.userId)) {
      body.destroy()
      throw new HostedError(
        403,
        'attachment_forbidden',
        'This Item cannot receive attachments from this user.',
      )
    }
    if (input.expectedRevision !== current.revision) {
      body.destroy()
      throw new RevisionConflictError(input.expectedRevision, current.revision)
    }
    const received = await readCapped(body, ATTACHMENT_MAX_BYTES)
    if (received.byteLength === 0) {
      throw new HostedError(400, 'empty_attachment', 'The attachment is empty.')
    }
    const receivedSha256 = createHash('sha256').update(received).digest('hex')
    const detected = sniffAttachmentMime(received.subarray(0, 16))
    if ((input.sha256 && input.sha256.toLowerCase() !== receivedSha256) || detected !== declared) {
      throw new HostedError(
        422,
        'attachment_verification_failed',
        'Checksum or type verification failed.',
        {
          ...(input.sha256 ? { expectedSha256: input.sha256, receivedSha256 } : {}),
          declaredMimeType: declared,
          detectedMimeType: detected ?? null,
        },
      )
    }
    const cleaned = cleanAttachment(received, declared)
    const sha256 = createHash('sha256').update(cleaned.bytes).digest('hex')
    const objectKey = `objects/sha256/${sha256.slice(0, 2)}/${sha256}`
    await this.objectStore.put(objectKey, Readable.from([cleaned.bytes]), {
      maxSizeBytes: ATTACHMENT_MAX_BYTES,
    })
    const now = this.now()
    const attachment: MediaAttachment = {
      id: createStableId(now.getTime()),
      itemId: current.id,
      kind,
      originalFilename: sanitizeAttachmentFilename(input.filename),
      storageUri: objectKey,
      mimeType: declared,
      fileSizeBytes: cleaned.bytes.byteLength,
      sha256,
      ...(cleaned.width ? { width: cleaned.width } : {}),
      ...(cleaned.height ? { height: cleaned.height } : {}),
      ...(input.caption?.trim() ? { caption: input.caption.trim() } : {}),
      ...(input.altText?.trim() ? { altText: input.altText.trim() } : {}),
      ...(input.isCover ? { isCover: true } : {}),
      order: current.attachments?.length ?? 0,
      ...(cleaned.metadataStripped ? { exifStripped: true } : {}),
      // Privacy by default: an attachment is public only when the request says so.
      visibility: input.visibility ?? 'project',
      createdAt: now.toISOString(),
    }
    const next = addMediaAttachment(current, attachment, now)
    return this.store.saveItem({
      actorUserId: principal.userId,
      item: next,
      expectedRevision: current.revision,
      projection: createItemProjection(next),
      audit: this.audit(
        'item',
        next.id,
        'item.attachment_added',
        principal.userId,
        { revision: current.revision },
        {
          revision: next.revision,
          attachmentId: attachment.id,
          mimeType: declared,
          sizeBytes: attachment.fileSizeBytes,
          sha256,
          metadataStripped: cleaned.metadataStripped,
        },
        now,
      ),
    })
  }

  async updateAttachment(
    principal: Principal,
    itemId: StableId,
    attachmentId: StableId,
    input: UpdateAttachmentInput,
  ): Promise<Item> {
    const current = await this.requireEditableAttachmentItem(principal, itemId, attachmentId)
    const existing = current.attachments!.find((candidate) => candidate.id === attachmentId)!
    if (
      input.kind !== undefined &&
      (!isHostedAttachmentMime(existing.mimeType) ||
        !attachmentKindsFor(existing.mimeType).includes(input.kind))
    ) {
      throw new HostedError(400, 'attachment_kind_mismatch', 'The kind does not match the type.')
    }
    const now = this.now()
    const next = updateMediaAttachment(
      current,
      attachmentId,
      {
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
        ...(input.caption !== undefined ? { caption: input.caption.trim() } : {}),
        ...(input.altText !== undefined ? { altText: input.altText.trim() } : {}),
        ...(input.isCover !== undefined ? { isCover: input.isCover } : {}),
      },
      input.expectedRevision,
      now,
    )
    return this.store.saveItem({
      actorUserId: principal.userId,
      item: next,
      expectedRevision: current.revision,
      projection: createItemProjection(next),
      audit: this.audit(
        'item',
        next.id,
        'item.attachment_updated',
        principal.userId,
        { revision: current.revision, visibility: existing.visibility },
        {
          revision: next.revision,
          attachmentId,
          visibility: input.visibility ?? existing.visibility,
        },
        now,
      ),
    })
  }

  /** Removes the attachment from the Item. The stored object is immutable and is kept. */
  async removeAttachment(
    principal: Principal,
    itemId: StableId,
    attachmentId: StableId,
    expectedRevision: number,
  ): Promise<Item> {
    const current = await this.requireEditableAttachmentItem(principal, itemId, attachmentId)
    const now = this.now()
    const next = removeMediaAttachment(current, attachmentId, expectedRevision, now)
    return this.store.saveItem({
      actorUserId: principal.userId,
      item: next,
      expectedRevision: current.revision,
      projection: createItemProjection(next),
      audit: this.audit(
        'item',
        next.id,
        'item.attachment_removed',
        principal.userId,
        { revision: current.revision, attachmentId },
        { revision: next.revision },
        now,
      ),
    })
  }

  async streamAttachment(principal: Principal, attachmentId: StableId): Promise<AttachmentStream> {
    const access = await this.store.getAttachmentObject(principal.userId, attachmentId)
    if (!access) {
      throw new HostedError(
        403,
        'attachment_forbidden',
        'The attachment is not available to this user.',
      )
    }
    return { access, body: await this.objectStore.read(access.objectKey) }
  }

  async streamPublicAttachment(attachmentId: StableId): Promise<AttachmentStream> {
    const access = await this.store.getPublicAttachmentObject(attachmentId)
    if (!access) {
      throw new HostedError(
        404,
        'public_attachment_not_found',
        'The public attachment does not exist.',
      )
    }
    return { access, body: await this.objectStore.read(access.objectKey) }
  }

  private async requireEditableAttachmentItem(
    principal: Principal,
    itemId: StableId,
    attachmentId: StableId,
  ): Promise<Item> {
    const current = await this.requireFullItem(principal, itemId)
    const membership = await this.requireMembership(principal, current.projectId)
    if (!canEditItem(membership.role, current, principal.userId)) {
      throw new HostedError(
        403,
        'attachment_forbidden',
        'This Item cannot change attachments for this user.',
      )
    }
    if (!current.attachments?.some((candidate) => candidate.id === attachmentId)) {
      throw new HostedError(404, 'attachment_not_found', 'The attachment does not exist.')
    }
    return current
  }

  async saveEditRecipe(
    principal: Principal,
    itemId: StableId,
    input: {
      expectedRevision: number
      sourceAssetId?: StableId
      previousVersionId?: StableId
      name: string
      operations: EditOperation[]
      output: EditRecipeOutput
    },
  ): Promise<EditRecipe> {
    const current = await this.requireFullItem(principal, itemId)
    const membership = await this.requireMembership(principal, current.projectId)
    if (!canEditItem(membership.role, current, principal.userId)) {
      throw new HostedError(403, 'edit_recipe_forbidden', 'This Item is not editable by this user.')
    }
    if (current.revision !== input.expectedRevision) {
      throw new RevisionConflictError(input.expectedRevision, current.revision)
    }
    const now = this.now()
    const recipe = input.previousVersionId
      ? createEditRecipeVersion(
          current,
          input.previousVersionId,
          {
            name: input.name,
            operations: input.operations,
            output: input.output,
            createdByUserId: principal.userId,
          },
          now,
        )
      : createEditRecipe(
          current,
          {
            sourceAssetId:
              input.sourceAssetId ??
              (() => {
                throw new HostedError(
                  400,
                  'source_asset_required',
                  'An initial Edit Recipe requires a source Asset.',
                )
              })(),
            name: input.name,
            operations: input.operations,
            output: input.output,
            createdByUserId: principal.userId,
          },
          now,
        )
    const next = addEditRecipe(current, recipe, now)
    await this.store.saveItem({
      actorUserId: principal.userId,
      item: next,
      expectedRevision: current.revision,
      projection: createItemProjection(next),
      audit: this.audit(
        'item',
        current.id,
        recipe.version === 1 ? 'edit_recipe.created' : 'edit_recipe.versioned',
        principal.userId,
        undefined,
        { projectId: current.projectId, recipeId: recipe.id, version: recipe.version },
        now,
      ),
    })
    return recipe
  }

  async queueEditRender(
    principal: Principal,
    itemId: StableId,
    recipeId: StableId,
  ): Promise<HostedJob> {
    const item = await this.requireFullItem(principal, itemId)
    const membership = await this.requireMembership(principal, item.projectId)
    if (!canEditItem(membership.role, item, principal.userId)) {
      throw new HostedError(403, 'edit_render_forbidden', 'This Item is not editable by this user.')
    }
    const recipe = item.editRecipes?.find((candidate) => candidate.id === recipeId)
    if (!recipe)
      throw new HostedError(404, 'edit_recipe_not_found', 'The Edit Recipe does not exist.')
    const source = item.audioAssets.find((asset) => asset.id === recipe.sourceAssetId)
    if (!source) {
      throw new HostedError(
        409,
        'edit_source_missing',
        'The source Asset is unavailable to render.',
      )
    }
    const now = this.now()
    const job: HostedJob = {
      projectId: item.projectId,
      job: {
        id: createStableId(now.getTime()),
        type: 'render_edit_recipe',
        resourceIds: [item.id, source.id, recipe.id],
        state: 'queued',
        payload: { itemId: item.id, sourceAssetId: source.id, recipeId: recipe.id },
        attemptCount: 0,
        toolVersions: {},
        outputArtifactIds: [],
        createdAt: now.toISOString(),
      },
    }
    return this.store.queueJob(
      principal.userId,
      job,
      this.audit(
        'job',
        job.job.id,
        'edit_render.queued',
        principal.userId,
        undefined,
        { projectId: item.projectId, itemId: item.id, recipeId: recipe.id },
        now,
      ),
    )
  }

  async getJob(principal: Principal, jobId: StableId): Promise<HostedJob> {
    const job = await this.store.getJob(principal.userId, jobId)
    if (!job) throw new HostedError(404, 'job_not_found', 'The job does not exist.')
    return job
  }

  async retryJob(principal: Principal, jobId: StableId): Promise<HostedJob> {
    const job = await this.getJob(principal, jobId)
    const membership = await this.requireMembership(principal, job.projectId)
    if (!isStaffRole(membership.role)) {
      throw new HostedError(
        403,
        'job_retry_forbidden',
        'Retrying processing requires a staff Project role.',
      )
    }
    const now = this.now()
    return this.store.retryJob(
      principal.userId,
      jobId,
      this.audit(
        'job',
        jobId,
        'job.retried',
        principal.userId,
        { state: job.job.state, attemptCount: job.job.attemptCount },
        { projectId: job.projectId, state: 'queued', attemptCount: job.job.attemptCount },
        now,
      ),
    )
  }

  async createWorkshopCode(
    principal: Principal,
    projectId: StableId,
    input: CreateWorkshopCodeInput = {},
  ): Promise<WorkshopCodeResult> {
    const membership = await this.requireMembership(principal, projectId)
    if (!canManageInvitations(membership.role)) {
      throw new HostedError(
        403,
        'workshop_code_forbidden',
        'Only Project coordinators can issue codes.',
      )
    }
    const project = await this.store.getProject(projectId, principal.userId)
    if (!project) throw new HostedError(404, 'project_not_found', 'The project does not exist.')
    const hours = Math.min(24, Math.max(1, input.expiresInHours ?? WORKSHOP_CODE_DEFAULT_HOURS))
    const maxUses = Math.min(200, Math.max(1, input.maxUses ?? WORKSHOP_CODE_DEFAULT_USES))
    const label = input.label?.trim() || undefined
    const now = this.now()
    const expiresAt = new Date(now.getTime() + hours * 3_600_000).toISOString()
    // Six characters from a 32-letter alphabet; retry the rare collision with a live code.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateWorkshopCode()
      const record: WorkshopCodeRecord = {
        codeHash: hashOpaqueToken(code),
        projectId,
        ...(label ? { label } : {}),
        issuedByUserId: principal.userId,
        maxUses,
        uses: 0,
        expiresAt,
        createdAt: now.toISOString(),
      }
      try {
        await this.store.createWorkshopCode(
          principal.userId,
          record,
          this.audit(
            'project',
            projectId,
            'workshop_code.created',
            principal.userId,
            undefined,
            { expiresAt, maxUses, ...(label ? { label } : {}) },
            now,
          ),
        )
        return { code, projectId, ...(label ? { label } : {}), expiresAt, maxUses }
      } catch (error) {
        if (error instanceof HostedError && error.code === 'workshop_code_exists') continue
        throw error
      }
    }
    throw new HostedError(503, 'workshop_code_unavailable', 'No free workshop code was found.')
  }

  async revokeWorkshopCode(principal: Principal, projectId: StableId, code: string) {
    const membership = await this.requireMembership(principal, projectId)
    if (!canManageInvitations(membership.role)) {
      throw new HostedError(
        403,
        'workshop_code_forbidden',
        'Only Project coordinators can revoke codes.',
      )
    }
    const now = this.now()
    return this.store.revokeWorkshopCode(
      principal.userId,
      projectId,
      hashOpaqueToken(normalizeWorkshopCode(code)),
      now.toISOString(),
      this.audit(
        'project',
        projectId,
        'workshop_code.revoked',
        principal.userId,
        undefined,
        undefined,
        now,
      ),
    )
  }

  /**
   * Joins a Project with a workshop code. A device that sends the same `deviceKey` again gets a
   * new session for the participant it already is, without using up the code.
   */
  async joinWorkshop(input: {
    code: string
    displayName: string
    locale?: Locale
    deviceKey?: string
  }): Promise<AuthenticationResult & { rejoined: boolean }> {
    const displayName = input.displayName.trim()
    if (displayName.length < 2 || displayName.length > 120) {
      throw new HostedError(400, 'invalid_display_name', 'A display name is required.')
    }
    const code = normalizeWorkshopCode(input.code)
    if (!code) {
      throw new HostedError(400, 'invalid_workshop_join', 'A workshop join code is required.')
    }
    if (input.deviceKey !== undefined) this.requireDeviceKey(input.deviceKey)
    const now = this.now()
    const userId = createStableId(now.getTime())
    const sessionToken = createOpaqueToken('session')
    const joined: JoinedWorkshop = await this.store.joinWorkshop({
      codeHash: hashOpaqueToken(code),
      ...(input.deviceKey ? { deviceKeyHash: hashOpaqueToken(input.deviceKey) } : {}),
      displayName,
      locale: input.locale ?? 'en',
      joinedAt: now.toISOString(),
      newParticipant: {
        userId,
        actorId: createStableId(now.getTime()),
        email: `workshop-${userId.slice(-12)}@lan.cesta.local`,
      },
      session: {
        id: createStableId(now.getTime()),
        userId,
        tokenHash: hashOpaqueToken(sessionToken),
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
      },
      audit: this.audit('project', userId, 'workshop.joined', userId, undefined, undefined, now),
    })
    return {
      principal: joined.principal,
      projectId: joined.membership.projectId,
      role: joined.membership.role,
      sessionToken,
      expiresAt: joined.session.expiresAt,
      rejoined: joined.rejoined,
    }
  }

  /** Withdraw a specific remote revision while preserving its media and history. */
  async withdrawPoolItem(
    principal: Principal,
    itemId: StableId,
    projectId: StableId,
    expectedRevision: number,
  ) {
    const membership = await this.requireMembership(principal, projectId)
    const current = await this.requireFullItem(principal, itemId)
    if (!canWithdrawPoolItem(membership.role, current, principal.userId, projectId)) {
      throw new HostedError(
        403,
        'withdrawal_forbidden',
        'Only an authorized owner or publisher may withdraw a Pool Item.',
      )
    }
    if (current.revision !== expectedRevision)
      throw new RevisionConflictError(expectedRevision, current.revision)
    if (
      current.status === 'draft' &&
      current.visibility === 'private' &&
      !current.rights.publicationAllowed
    )
      return { id: itemId, revision: current.revision, withdrawnAt: current.updatedAt }
    const now = this.now()
    const next = updateItem(
      current,
      { visibility: 'private', rights: { ...current.rights, publicationAllowed: false } },
      expectedRevision,
      now,
      principal.actorId,
    )
    next.status = 'draft'
    delete next.publishedAt
    const saved = await this.store.saveItem({
      actorUserId: principal.userId,
      item: next,
      expectedRevision,
      projection: createItemProjection(next),
      audit: this.audit(
        'publication',
        itemId,
        'publication.withdrawn',
        principal.userId,
        { revision: expectedRevision },
        { projectId, revision: next.revision },
        now,
      ),
    })
    return { id: itemId, revision: saved.revision, withdrawnAt: saved.updatedAt }
  }

  /**
   * Creates the Item under the id it has on the device, or updates it when `expectedRevision`
   * matches. A write whose metadata already matches the stored Item returns it unchanged, so a
   * retried push is idempotent. Only metadata is written; assets and records are untouched.
   */
  async upsertPoolItem(
    principal: Principal,
    itemId: StableId,
    input: UpsertPoolItemInput,
  ): Promise<UpsertPoolItemResult> {
    const membership = await this.requireMembership(principal, input.projectId)
    if (!canCreateItems(membership.role)) {
      throw new HostedError(403, 'item_create_forbidden', 'This project role cannot create Items.')
    }
    const project = await this.store.getProject(input.projectId, principal.userId)
    if (!project) throw new HostedError(404, 'project_not_found', 'The project does not exist.')
    const title = input.title.trim()
    if (!title || title.length > 500) {
      throw new HostedError(400, 'invalid_title', 'An Item title is required.')
    }
    const locationIds = new Set(input.locations.map((location) => location.id))
    if (locationIds.size !== input.locations.length) {
      throw new HostedError(400, 'duplicate_location_id', 'A pool write repeats a Location id.')
    }
    const now = this.now()
    const rights: RightsRecord = {
      license: 'all-rights-reserved',
      consentStatus: 'unknown',
      sensitivity: 'normal',
      publicationAllowed: false,
      machineProcessingAllowed: false,
      publicLocationPolicy: (await this.getProjectTemplate(principal, project.id))
        .defaultLocationPrivacy,
      ...input.rights,
    }
    rights.license = normalizeLicense(rights.license) || 'all-rights-reserved'

    const view = await this.store.getItem(principal.userId, itemId)
    const previousLocations = new Map(view?.item?.locations.map((entry) => [entry.id, entry]))
    const locations: Location[] = input.locations.map((location) => ({
      id: location.id,
      role: location.role,
      label: location.label.trim(),
      ...(location.geometry ? { geometry: structuredClone(location.geometry) } : {}),
      ...(location.publicGeometry
        ? { publicGeometry: structuredClone(location.publicGeometry) }
        : {}),
      ...(location.accuracyM !== undefined ? { accuracyM: location.accuracyM } : {}),
      ...(location.altitudeM !== undefined ? { altitudeM: location.altitudeM } : {}),
      source: location.source,
      privacy: location.privacy,
      ...(location.municipality ? { municipality: location.municipality } : {}),
      ...(location.administrativeArea ? { administrativeArea: location.administrativeArea } : {}),
      ...(location.countryCode ? { countryCode: location.countryCode } : {}),
      ...(location.notes ? { notes: location.notes } : {}),
      createdAt: previousLocations.get(location.id)?.createdAt ?? now.toISOString(),
      updatedAt: now.toISOString(),
    }))
    // Sanitized updates carry no private fields. Merge on the server so a title edit
    // cannot replace another owner's original geometry or internal rights notes.
    if (view?.item?.rights.notes) rights.notes = view.item.rights.notes
    else delete rights.notes
    if (view?.item && input.locationMode === 'preserve') {
      locations.splice(0, locations.length, ...view.item.locations)
    } else if (view?.item && input.locationMode === 'generalized') {
      for (const old of view.item.locations) {
        if (!old.geometry && !old.notes && old.privacy !== 'hidden') continue
        const index = locations.findIndex((location) => location.id === old.id)
        if (index < 0) {
          // An omitted assertion may have been made private on the device.
          locations.push({ ...old, privacy: 'hidden' })
          continue
        }
        const requested = locations[index]!
        const privacy = strictestLocationPrivacy(old.privacy, requested.privacy)
        const safe = publicGeometryFor(old, privacy)
        if (
          old.geometry &&
          requested.publicGeometry &&
          privacy !== 'hidden' &&
          canonicalJson(safe) !== canonicalJson(requested.publicGeometry)
        )
          throw new HostedError(
            409,
            'pool_item_conflict',
            'Review the changed location before synchronizing.',
          )
        locations[index] = { ...old, privacy }
        if (privacy !== old.privacy) delete locations[index]!.publicGeometry
      }
    }
    const fields: PoolFields = {
      title,
      summary: input.summary.trim(),
      visibility: input.visibility,
      language: input.language,
      tags: [...new Set(input.tags.map((tag) => tag.trim()).filter(Boolean))],
      rights,
      locations,
    }

    if (!view) {
      if (input.expectedRevision !== undefined) {
        throw new HostedError(404, 'item_not_found', 'The requested Item does not exist.')
      }
      const draft = createItemDraft(
        {
          workspaceId: project.workspaceId,
          projectId: project.id,
          ownerUserId: principal.userId,
          createdByUserId: principal.userId,
          createdByActorId: principal.actorId,
          title: fields.title,
          summary: fields.summary,
          visibility: fields.visibility,
          language: fields.language,
          rights: fields.rights,
        },
        now,
      )
      const item = assertValidItem({
        ...draft,
        id: itemId,
        tags: fields.tags,
        locations: fields.locations,
        contributors: [
          { actorId: principal.actorId, userId: principal.userId, roles: ['uploader'] },
        ],
      })
      try {
        const created = await this.store.insertItem(
          principal.userId,
          item,
          createItemProjection(item),
          this.audit(
            'item',
            item.id,
            'item.pool_created',
            principal.userId,
            undefined,
            { projectId: item.projectId, revision: item.revision },
            now,
          ),
        )
        return { item: created, created: true }
      } catch (error) {
        // The id exists but this participant cannot see it (another owner's private Item,
        // or another Project). Never overwrite or reveal it.
        if (error instanceof HostedError && error.code === 'item_exists') {
          throw new HostedError(
            409,
            'pool_item_conflict',
            'An Item with this id exists and is not writable here.',
          )
        }
        throw error
      }
    }

    if (view.summary.projectId !== input.projectId) {
      throw new HostedError(
        409,
        'pool_item_conflict',
        'An Item with this id exists and is not writable here.',
      )
    }
    if (!view.item || !canEditItem(membership.role, view.item, principal.userId)) {
      throw new HostedError(
        403,
        'item_update_forbidden',
        'This project role cannot perform the update.',
      )
    }
    const current = view.item
    const unchanged = poolComparable(current) === poolComparable(fields)
    if (unchanged) return { item: current, created: false }
    if (input.expectedRevision !== current.revision) {
      throw new RevisionConflictError(input.expectedRevision ?? 0, current.revision)
    }
    let next = updateItem(
      current,
      {
        title: fields.title,
        summary: fields.summary,
        visibility: fields.visibility,
        language: fields.language,
        tags: fields.tags,
        rights: fields.rights,
        locations: fields.locations,
      },
      current.revision,
      now,
      principal.actorId,
    )
    if (
      current.status === 'published' &&
      !isPubliclyEligible(next, await this.getProjectTemplate(principal, current.projectId))
    ) {
      next = { ...next, status: 'draft', rights: { ...next.rights, publicationAllowed: false } }
      delete next.publishedAt
    }
    const saved = await this.store.saveItem({
      actorUserId: principal.userId,
      item: next,
      expectedRevision: current.revision,
      projection: createItemProjection(next),
      audit: this.audit(
        'item',
        next.id,
        'item.pool_updated',
        principal.userId,
        { revision: current.revision },
        { revision: next.revision },
        now,
      ),
    })
    return { item: saved, created: false }
  }

  async listAuditEvents(
    principal: Principal,
    projectId: StableId,
    options?: { limit?: number; before?: string },
  ) {
    // Enforce the staff requirement here so the contract does not depend on
    // which store backend (RLS vs in-memory) happens to be configured.
    const membership = await this.requireMembership(principal, projectId)
    if (!isStaffRole(membership.role)) {
      throw new HostedError(403, 'audit_forbidden', 'Audit history requires a staff role.')
    }
    return this.store.listAuditEvents(principal.userId, projectId, options)
  }

  private async requireMembership(principal: Principal, projectId: StableId) {
    const membership = await this.store.getMembership(principal.userId, projectId)
    if (!membership) throw new HostedError(403, 'project_forbidden', 'Project access is required.')
    return membership
  }

  private async requireFullItem(principal: Principal, itemId: StableId): Promise<Item> {
    const view = await this.store.getItem(principal.userId, itemId)
    if (!view) throw new HostedError(404, 'item_not_found', 'The requested Item does not exist.')
    if (!view.item) {
      throw new HostedError(
        403,
        'item_sensitive_forbidden',
        'Sensitive Item data is not available to this role.',
      )
    }
    return view.item
  }
}
