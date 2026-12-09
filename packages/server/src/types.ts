import type { ProcessingJob } from '@cesta/audio-contracts'
import type { PublicItemProjection, PublicProjectProjection } from '@cesta/export'
import type {
  AuditEvent,
  Activity,
  Item,
  ItemStatus,
  Locale,
  LocationRole,
  Project,
  ProjectTemplate,
  ProjectRole,
  StableId,
  Visibility,
  Workspace,
} from '@cesta/domain'

export interface Principal {
  userId: StableId
  actorId: StableId
  workspaceId: StableId
  email: string
  displayName: string
  locale: Locale
}

export interface ProjectMembership {
  projectId: StableId
  userId: StableId
  role: ProjectRole
  createdAt: string
}

export interface InvitationRecord {
  id: StableId
  workspaceId: StableId
  projectId: StableId
  email: string
  role: ProjectRole
  tokenHash: string
  invitedByUserId?: StableId
  expiresAt: string
  acceptedAt?: string
  createdAt: string
}

export interface SessionRecord {
  id: StableId
  userId: StableId
  tokenHash: string
  expiresAt: string
  createdAt: string
  revokedAt?: string
}

export interface AcceptedInvitation {
  principal: Principal
  membership: ProjectMembership
  session: SessionRecord
}

export interface ItemAccessSummary {
  id: StableId
  projectId: StableId
  ownerUserId: StableId
  status: ItemStatus
  visibility: Visibility
  deletedAt?: string
}

export type ItemProjection = PublicItemProjection
export type ProjectProjection = PublicProjectProjection

export interface PublicProjectPage {
  project: ProjectProjection
  items: ItemProjection[]
}

export interface HostedItemFilters {
  projectId: StableId
  text?: string
  status?: ItemStatus
  visibility?: Visibility
  ownerUserId?: StableId
  tag?: string
  updatedFrom?: string
  updatedTo?: string
  bounds?: { west: number; south: number; east: number; north: number }
  locationRole?: LocationRole
  cursor?: string
  limit: number
}

export interface HostedItemPage<TItem extends Item | ItemProjection> {
  data: TItem[]
  total: number
  nextCursor?: string
}

export interface StoredItemView {
  summary: ItemAccessSummary
  projection: ItemProjection
  item?: Item
}

export type UploadState = 'pending' | 'uploading' | 'complete' | 'failed' | 'expired'

export interface UploadRecord {
  id: StableId
  itemId: StableId
  projectId: StableId
  createdByUserId: StableId
  originalFilename: string
  declaredMimeType: string
  expectedSizeBytes: number
  expectedSha256: string
  state: UploadState
  createdAt: string
  expiresAt: string
  completedAssetId?: StableId
  failureCode?: string
}

export interface UploadPartRecord {
  uploadId: StableId
  partNumber: number
  objectKey: string
  sizeBytes: number
  sha256: string
  createdAt: string
}

export interface ReviewRecord {
  id: StableId
  itemId: StableId
  projectId: StableId
  reviewerUserId: StableId
  decision: 'approved' | 'changes_requested'
  note?: string
  createdAt: string
}

export interface HostedJob {
  projectId: StableId
  job: ProcessingJob
}

export interface NewInvitationInput {
  invitation: InvitationRecord
  audit: AuditEvent
}

export interface AcceptInvitationInput {
  tokenHash: string
  displayName: string
  locale: Locale
  userId: StableId
  actorId: StableId
  session: SessionRecord
  acceptedAt: string
  audit: AuditEvent
}

export interface SaveItemInput {
  actorUserId: StableId
  item: Item
  expectedRevision: number
  projection: ItemProjection
  audit: AuditEvent
  review?: ReviewRecord
}

export interface FinalizeUploadInput extends SaveItemInput {
  uploadId: StableId
  jobs: HostedJob[]
}

export interface HostedSeed {
  workspace: Workspace
  projects: Project[]
  activities?: Activity[]
  projectTemplates?: ProjectTemplate[]
}

export interface SaveProjectTemplateInput {
  actorUserId: StableId
  template: ProjectTemplate
  expectedRevision?: number
  audit: AuditEvent
}

export interface SaveActivityInput {
  actorUserId: StableId
  activity: Activity
  expectedRevision?: number
  audit: AuditEvent
}

/** A workshop join code. Only its SHA-256 is stored; the code is shown once at creation. */
export interface WorkshopCodeRecord {
  codeHash: string
  projectId: StableId
  label?: string
  issuedByUserId: StableId
  maxUses: number
  uses: number
  expiresAt: string
  createdAt: string
  revokedAt?: string
}

export interface JoinWorkshopInput {
  codeHash: string
  /** SHA-256 of the device's random key; joining again with it reuses the participant. */
  deviceKeyHash?: string
  displayName: string
  locale: Locale
  joinedAt: string
  /** Identity used only when this device joins the Project for the first time. */
  newParticipant: { userId: StableId; actorId: StableId; email: string }
  session: SessionRecord
  audit: AuditEvent
}

export interface JoinedWorkshop extends AcceptedInvitation {
  rejoined: boolean
}

/** A per-device key that renews an invited member's session without a new invitation. */
export interface RenewalKeyRecord {
  keyHash: string
  userId: StableId
  projectId: StableId
  createdAt: string
  expiresAt: string
  lastUsedAt?: string
  revokedAt?: string
}

export interface RenewSessionInput {
  keyHash: string
  renewedAt: string
  /** The key's new expiry; renewing extends it, it never shortens it. */
  keyExpiresAt: string
  /** userId is filled in from the key by the store. */
  session: Omit<SessionRecord, 'userId'>
  auditId: StableId
}
