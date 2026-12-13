import {
  assertValidItem,
  isPubliclyEligible,
  assertPreservedItemHistory,
  assertValidProjectTemplate,
  type Activity,
  type AudioAsset,
  type AuditEvent,
  type Item,
  type Project,
  type ProjectTemplate,
  type ProjectRole,
  RevisionConflictError,
  type StableId,
  type Workspace,
} from '@cesta/domain'
import type { ProcessingJob } from '@cesta/audio-contracts'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { viewportQueryBounds } from '@cesta/geospatial'
import { HostedError } from './errors.js'
import {
  assertWorkerSaveScope,
  JOB_ATTEMPTS_EXHAUSTED_MESSAGE,
  MAX_JOB_ATTEMPTS,
  type AssetObjectAccess,
  type AttachmentObjectAccess,
  type HostedStore,
} from './store.js'
import type {
  AcceptedInvitation,
  AcceptInvitationInput,
  FinalizeUploadInput,
  HostedItemFilters,
  HostedItemPage,
  HostedJob,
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

function databaseId(id: StableId): string {
  return id.replace(/^urn:uuid:/, '')
}

function stableId(id: string): StableId {
  return `urn:uuid:${id}`
}

function databaseIds(ids: StableId[]): string[] {
  return ids.map(databaseId)
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value
}

function json(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value)
}

function databaseErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

interface WorkspaceRow extends QueryResultRow {
  id: string
  name: Workspace['name']
  default_language: Workspace['defaultLanguage']
  created_at: Date | string
  updated_at: Date | string
}

interface ProjectRow extends QueryResultRow {
  id: string
  workspace_id: string
  slug: string
  title: Project['title']
  description: Project['description'] | null
  status: Project['status']
  default_language: Project['defaultLanguage']
  default_visibility: Project['defaultVisibility']
  default_location_privacy: Project['defaultLocationPrivacy']
  created_by_user_id: string | null
  revision: string | number
  created_at: Date | string
  updated_at: Date | string
}

interface ProjectTemplateRow extends QueryResultRow {
  template: ProjectTemplate
  revision: string | number
}

interface ActivityRow extends QueryResultRow {
  aggregate: Activity
  revision: string | number
}

interface ItemRow extends QueryResultRow {
  id: string
  project_id: string
  owner_user_id: string
  status: Item['status']
  visibility: Item['visibility']
  deleted_at: Date | string | null
  updated_at: Date | string
  public_projection: ItemProjection
  aggregate: Item | null
}

interface UploadRow extends QueryResultRow {
  id: string
  item_id: string
  project_id: string
  created_by_user_id: string
  original_filename: string
  declared_mime_type: string
  expected_size_bytes: string | number
  expected_sha256: string
  state: UploadRecord['state']
  created_at: Date | string
  expires_at: Date | string
  completed_asset_id: string | null
  failure_code: string | null
}

interface JobRow extends QueryResultRow {
  id: string
  project_id: string
  type: ProcessingJob['type']
  resource_ids: string[]
  state: ProcessingJob['state']
  payload: Record<string, unknown>
  progress: ProcessingJob['progress'] | null
  attempt_count: number
  error_code: string | null
  error_message: string | null
  tool_versions: Record<string, string>
  output_artifact_ids: string[]
  created_at: Date | string
  started_at: Date | string | null
  completed_at: Date | string | null
}

function mapWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: stableId(row.id),
    name: row.name,
    defaultLanguage: row.default_language,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  }
}

function mapProject(row: ProjectRow): Project {
  if (!row.created_by_user_id) {
    throw new Error(`Project ${row.id} has not completed its bootstrap invitation.`)
  }
  return {
    id: stableId(row.id),
    workspaceId: stableId(row.workspace_id),
    slug: row.slug,
    title: row.title,
    ...(row.description ? { description: row.description } : {}),
    status: row.status,
    defaultLanguage: row.default_language,
    defaultVisibility: row.default_visibility,
    defaultLocationPrivacy: row.default_location_privacy,
    createdByUserId: stableId(row.created_by_user_id),
    revision: Number(row.revision),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  }
}

function itemSummary(row: ItemRow): ItemAccessSummary {
  return {
    id: stableId(row.id),
    projectId: stableId(row.project_id),
    ownerUserId: stableId(row.owner_user_id),
    status: row.status,
    visibility: row.visibility,
    ...(row.deleted_at ? { deletedAt: iso(row.deleted_at) } : {}),
  }
}

function mapUpload(row: UploadRow): UploadRecord {
  return {
    id: stableId(row.id),
    itemId: stableId(row.item_id),
    projectId: stableId(row.project_id),
    createdByUserId: stableId(row.created_by_user_id),
    originalFilename: row.original_filename,
    declaredMimeType: row.declared_mime_type,
    expectedSizeBytes: Number(row.expected_size_bytes),
    expectedSha256: row.expected_sha256,
    state: row.state,
    createdAt: iso(row.created_at),
    expiresAt: iso(row.expires_at),
    ...(row.completed_asset_id ? { completedAssetId: stableId(row.completed_asset_id) } : {}),
    ...(row.failure_code ? { failureCode: row.failure_code } : {}),
  }
}

function mapJob(row: JobRow): HostedJob {
  return {
    projectId: stableId(row.project_id),
    job: {
      id: stableId(row.id),
      type: row.type,
      resourceIds: row.resource_ids.map(stableId),
      state: row.state,
      payload: row.payload,
      ...(row.progress ? { progress: row.progress } : {}),
      attemptCount: row.attempt_count,
      ...(row.error_code ? { errorCode: row.error_code } : {}),
      ...(row.error_message ? { errorMessage: row.error_message } : {}),
      toolVersions: row.tool_versions,
      outputArtifactIds: row.output_artifact_ids.map(stableId),
      createdAt: iso(row.created_at),
      ...(row.started_at ? { startedAt: iso(row.started_at) } : {}),
      ...(row.completed_at ? { completedAt: iso(row.completed_at) } : {}),
    },
  }
}

export interface BootstrapHostedInput {
  workspaceId: StableId
  projectId: StableId
  invitationId: StableId
  email: string
  invitationTokenHash: string
  workspaceName: Workspace['name']
  projectSlug: string
  projectTitle: Project['title']
  defaultLanguage: Project['defaultLanguage']
  defaultVisibility: Project['defaultVisibility']
  defaultLocationPrivacy: Project['defaultLocationPrivacy']
  now: string
  invitationExpiresAt: string
}

export class PostgresHostedStore implements HostedStore {
  constructor(readonly pool: Pool) {}

  private async withRole<T>(
    role: 'cesta_api' | 'cesta_worker',
    actorUserId: StableId | undefined,
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('begin')
      await client.query(`set local role ${role}`)
      await client.query("select set_config('cesta.user_id', $1, true)", [
        actorUserId ? databaseId(actorUserId) : '',
      ])
      const result = await operation(client)
      await client.query('commit')
      return result
    } catch (error) {
      await client.query('rollback').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  }

  private withApi<T>(
    actorUserId: StableId | undefined,
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    return this.withRole('cesta_api', actorUserId, operation)
  }

  private withWorker<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.withRole('cesta_worker', undefined, operation)
  }

  async getWorkspace(id: StableId): Promise<Workspace | null> {
    return this.withApi(undefined, async (client) => {
      const result = await client.query<WorkspaceRow>(
        'select * from cesta.workspaces where id = $1',
        [databaseId(id)],
      )
      return result.rows[0] ? mapWorkspace(result.rows[0]) : null
    })
  }

  async getProject(id: StableId, actorUserId?: StableId): Promise<Project | null> {
    return this.withApi(actorUserId, async (client) => {
      const result = await client.query<ProjectRow>('select * from cesta.projects where id = $1', [
        databaseId(id),
      ])
      return result.rows[0] ? mapProject(result.rows[0]) : null
    })
  }

  async getPublicProject(id: StableId): Promise<Project | null> {
    return this.withApi(undefined, async (client) => {
      const result = await client.query<ProjectRow>('select * from cesta.projects where id = $1', [
        databaseId(id),
      ])
      return result.rows[0] ? mapProject(result.rows[0]) : null
    })
  }

  async listProjects(userId: StableId): Promise<Project[]> {
    return this.withApi(userId, async (client) => {
      const result = await client.query<ProjectRow>(
        'select * from cesta.projects order by updated_at desc, id desc',
      )
      return result.rows.map(mapProject)
    })
  }

  async getProjectTemplate(
    actorUserId: StableId,
    projectId: StableId,
  ): Promise<ProjectTemplate | null> {
    return this.withApi(actorUserId, async (client) => {
      const result = await client.query<ProjectTemplateRow>(
        'select template, revision from cesta.metadata_templates where project_id = $1',
        [databaseId(projectId)],
      )
      return result.rows[0] ? assertValidProjectTemplate(result.rows[0].template) : null
    })
  }

  async saveProjectTemplate(input: SaveProjectTemplateInput): Promise<ProjectTemplate> {
    return this.withApi(input.actorUserId, async (client) => {
      if (input.expectedRevision === undefined) {
        const result = await client.query<ProjectTemplateRow>(
          `insert into cesta.metadata_templates (
            id, project_id, name, template, created_by_user_id,
            revision, created_at, updated_at
          ) values ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8)
          on conflict (project_id) do nothing
          returning template, revision`,
          [
            databaseId(input.template.id),
            databaseId(input.template.projectId),
            json(input.template.name),
            json(input.template),
            databaseId(input.template.createdByUserId),
            input.template.revision,
            input.template.createdAt,
            input.template.updatedAt,
          ],
        )
        if (result.rows[0]) {
          await this.insertAudit(client, input.template.projectId, input.audit)
          return assertValidProjectTemplate(result.rows[0].template)
        }
        const existing = await client.query<ProjectTemplateRow>(
          'select template, revision from cesta.metadata_templates where project_id = $1',
          [databaseId(input.template.projectId)],
        )
        if (!existing.rows[0]) {
          throw new HostedError(409, 'template_create_conflict', 'The template was not created.')
        }
        return assertValidProjectTemplate(existing.rows[0].template)
      }

      const result = await client.query<ProjectTemplateRow>(
        `update cesta.metadata_templates set
          name = $3::jsonb,
          template = $4::jsonb,
          revision = $5,
          updated_at = $6
         where project_id = $1 and revision = $2
         returning template, revision`,
        [
          databaseId(input.template.projectId),
          input.expectedRevision,
          json(input.template.name),
          json(input.template),
          input.template.revision,
          input.template.updatedAt,
        ],
      )
      if (!result.rows[0]) {
        const current = await client.query<{ revision: string | number }>(
          'select revision from cesta.metadata_templates where project_id = $1',
          [databaseId(input.template.projectId)],
        )
        if (!current.rows[0]) {
          throw new HostedError(404, 'template_not_found', 'The Project Template does not exist.')
        }
        throw new RevisionConflictError(input.expectedRevision, Number(current.rows[0].revision))
      }
      await this.insertAudit(client, input.template.projectId, input.audit)
      return assertValidProjectTemplate(result.rows[0].template)
    })
  }

  async getActivity(actorUserId: StableId, activityId: StableId): Promise<Activity | null> {
    return this.withApi(actorUserId, async (client) => {
      const result = await client.query<ActivityRow>(
        'select aggregate, revision from cesta.activities where id = $1',
        [databaseId(activityId)],
      )
      return result.rows[0]?.aggregate ?? null
    })
  }

  async listActivities(actorUserId: StableId, projectId: StableId): Promise<Activity[]> {
    return this.withApi(actorUserId, async (client) => {
      const result = await client.query<ActivityRow>(
        `select aggregate, revision from cesta.activities
         where project_id = $1 order by updated_at desc, id`,
        [databaseId(projectId)],
      )
      return result.rows.map((row) => row.aggregate)
    })
  }

  async saveActivity(input: SaveActivityInput): Promise<Activity> {
    return this.withApi(input.actorUserId, async (client) => {
      let result
      if (input.expectedRevision === undefined) {
        result = await client.query<ActivityRow>(
          `insert into cesta.activities (
            id, project_id, title, starts_at, ends_at, municipality, default_tags,
            default_visibility, aggregate, created_by_user_id, revision, created_at, updated_at
          ) values ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13)
          returning aggregate, revision`,
          [
            databaseId(input.activity.id),
            databaseId(input.activity.projectId),
            json(input.activity.title),
            input.activity.startsAt ?? null,
            input.activity.endsAt ?? null,
            input.activity.municipality ?? null,
            input.activity.defaultTags,
            input.activity.defaultVisibility,
            json(input.activity),
            databaseId(input.activity.createdByUserId),
            input.activity.revision,
            input.activity.createdAt,
            input.activity.updatedAt,
          ],
        )
      } else {
        result = await client.query<ActivityRow>(
          `update cesta.activities set
            title = $3::jsonb, starts_at = $4, ends_at = $5, municipality = $6,
            default_tags = $7, default_visibility = $8, aggregate = $9::jsonb,
            revision = $10, updated_at = $11
           where id = $1 and revision = $2
           returning aggregate, revision`,
          [
            databaseId(input.activity.id),
            input.expectedRevision,
            json(input.activity.title),
            input.activity.startsAt ?? null,
            input.activity.endsAt ?? null,
            input.activity.municipality ?? null,
            input.activity.defaultTags,
            input.activity.defaultVisibility,
            json(input.activity),
            input.activity.revision,
            input.activity.updatedAt,
          ],
        )
      }
      if (!result.rows[0]) {
        const current = await client.query<{ revision: string | number }>(
          'select revision from cesta.activities where id = $1',
          [databaseId(input.activity.id)],
        )
        if (!current.rows[0]) {
          throw new HostedError(404, 'activity_not_found', 'The Activity does not exist.')
        }
        throw new RevisionConflictError(
          input.expectedRevision ?? 0,
          Number(current.rows[0].revision),
        )
      }
      await this.insertAudit(client, input.activity.projectId, input.audit)
      return result.rows[0].aggregate
    })
  }

  async getMembership(userId: StableId, projectId: StableId): Promise<ProjectMembership | null> {
    return this.withApi(userId, async (client) => {
      const result = await client.query<{
        project_id: string
        user_id: string
        role: ProjectRole
        created_at: Date | string
      }>(
        `select project_id, user_id, role, created_at
         from cesta.project_memberships
         where project_id = $1 and user_id = $2`,
        [databaseId(projectId), databaseId(userId)],
      )
      const row = result.rows[0]
      return row
        ? {
            projectId: stableId(row.project_id),
            userId: stableId(row.user_id),
            role: row.role,
            createdAt: iso(row.created_at),
          }
        : null
    })
  }

  async findSession(tokenHash: string, now: string): Promise<Principal | null> {
    return this.withApi(undefined, async (client) => {
      const result = await client.query<{
        user_id: string
        actor_id: string
        workspace_id: string
        email: string
        display_name: string
        locale: Principal['locale']
      }>('select * from cesta.authenticate_session($1, $2)', [tokenHash, now])
      const row = result.rows[0]
      return row
        ? {
            userId: stableId(row.user_id),
            actorId: stableId(row.actor_id),
            workspaceId: stableId(row.workspace_id),
            email: row.email,
            displayName: row.display_name,
            locale: row.locale,
          }
        : null
    })
  }

  async revokeSession(tokenHash: string, revokedAt: string): Promise<void> {
    await this.withApi(undefined, async (client) => {
      await client.query('select cesta.revoke_session($1, $2)', [tokenHash, revokedAt])
    })
  }

  async acceptInvitation(input: AcceptInvitationInput): Promise<AcceptedInvitation> {
    try {
      return await this.withApi(undefined, async (client) => {
        const result = await client.query<{
          user_id: string
          actor_id: string
          workspace_id: string
          email: string
          display_name: string
          locale: Principal['locale']
          project_id: string
          project_role: ProjectRole
          session_id: string
          session_expires_at: Date | string
        }>(
          `select * from cesta.accept_invitation(
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
          )`,
          [
            input.tokenHash,
            input.displayName,
            input.locale,
            databaseId(input.userId),
            databaseId(input.actorId),
            databaseId(input.session.id),
            input.session.tokenHash,
            input.session.expiresAt,
            input.acceptedAt,
            databaseId(input.audit.id),
          ],
        )
        const row = result.rows[0]
        if (!row)
          throw new HostedError(400, 'invalid_invitation', 'The invitation is invalid or expired.')
        const principal: Principal = {
          userId: stableId(row.user_id),
          actorId: stableId(row.actor_id),
          workspaceId: stableId(row.workspace_id),
          email: row.email,
          displayName: row.display_name,
          locale: row.locale,
        }
        const membership: ProjectMembership = {
          projectId: stableId(row.project_id),
          userId: principal.userId,
          role: row.project_role,
          createdAt: input.acceptedAt,
        }
        const session: SessionRecord = {
          id: stableId(row.session_id),
          userId: principal.userId,
          tokenHash: input.session.tokenHash,
          createdAt: input.acceptedAt,
          expiresAt: iso(row.session_expires_at),
        }
        return { principal, membership, session }
      })
    } catch (error) {
      if (databaseErrorCode(error) === '22023') {
        throw new HostedError(400, 'invalid_invitation', 'The invitation is invalid or expired.')
      }
      throw error
    }
  }

  async registerRenewalKey(record: RenewalKeyRecord): Promise<void> {
    try {
      await this.withApi(record.userId, async (client) => {
        const result = await client.query(
          `insert into cesta.session_renewal_keys (
            key_hash, user_id, project_id, created_at, expires_at
          ) values ($1, $2, $3, $4, $5)
          on conflict (key_hash) do update
            set expires_at = excluded.expires_at, revoked_at = null
            where session_renewal_keys.user_id = excluded.user_id`,
          [
            record.keyHash,
            databaseId(record.userId),
            databaseId(record.projectId),
            record.createdAt,
            record.expiresAt,
          ],
        )
        if (result.rowCount !== 1) {
          throw new HostedError(409, 'renewal_key_conflict', 'This device key is already in use.')
        }
      })
    } catch (error) {
      if (databaseErrorCode(error) === '42501') {
        throw new HostedError(403, 'project_forbidden', 'Project membership is required.')
      }
      throw error
    }
  }

  async renewSession(input: RenewSessionInput): Promise<AcceptedInvitation> {
    try {
      return await this.withApi(undefined, async (client) => {
        const result = await client.query<{
          user_id: string
          actor_id: string
          workspace_id: string
          email: string
          display_name: string
          locale: Principal['locale']
          project_id: string
          project_role: ProjectRole
          session_id: string
          session_expires_at: Date | string
        }>('select * from cesta.renew_session($1, $2, $3, $4, $5, $6, $7)', [
          input.keyHash,
          databaseId(input.session.id),
          input.session.tokenHash,
          input.session.expiresAt,
          input.keyExpiresAt,
          input.renewedAt,
          databaseId(input.auditId),
        ])
        const row = result.rows[0]
        if (!row) {
          throw new HostedError(401, 'renewal_key_invalid', 'Sign in again with an invitation.')
        }
        const principal: Principal = {
          userId: stableId(row.user_id),
          actorId: stableId(row.actor_id),
          workspaceId: stableId(row.workspace_id),
          email: row.email,
          displayName: row.display_name,
          locale: row.locale,
        }
        return {
          principal,
          membership: {
            projectId: stableId(row.project_id),
            userId: principal.userId,
            role: row.project_role,
            createdAt: input.renewedAt,
          },
          session: {
            id: stableId(row.session_id),
            userId: principal.userId,
            tokenHash: input.session.tokenHash,
            createdAt: input.renewedAt,
            expiresAt: iso(row.session_expires_at),
          },
        }
      })
    } catch (error) {
      if (databaseErrorCode(error) === 'CR401') {
        throw new HostedError(401, 'renewal_key_invalid', 'Sign in again with an invitation.')
      }
      throw error
    }
  }

  async revokeRenewalKey(userId: StableId, keyHash: string, revokedAt: string): Promise<void> {
    await this.withApi(userId, async (client) => {
      await client.query(
        `update cesta.session_renewal_keys set revoked_at = $3
         where key_hash = $1 and user_id = $2 and revoked_at is null`,
        [keyHash, databaseId(userId), revokedAt],
      )
    })
  }

  async createInvitation(input: NewInvitationInput): Promise<InvitationRecord> {
    try {
      return await this.withApi(input.invitation.invitedByUserId, async (client) => {
        await client.query(
          `insert into cesta.invitations (
            id, workspace_id, project_id, email, role, token_hash,
            invited_by_user_id, expires_at, created_at
          ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            databaseId(input.invitation.id),
            databaseId(input.invitation.workspaceId),
            databaseId(input.invitation.projectId),
            input.invitation.email,
            input.invitation.role,
            input.invitation.tokenHash,
            input.invitation.invitedByUserId ? databaseId(input.invitation.invitedByUserId) : null,
            input.invitation.expiresAt,
            input.invitation.createdAt,
          ],
        )
        await this.insertAudit(client, input.invitation.projectId, input.audit)
        return input.invitation
      })
    } catch (error) {
      if (databaseErrorCode(error) === '23505') {
        throw new HostedError(
          409,
          'active_invitation_exists',
          'An active invitation already exists.',
        )
      }
      throw error
    }
  }

  async createWorkshopCode(
    actorUserId: StableId,
    record: WorkshopCodeRecord,
    audit: AuditEvent,
  ): Promise<WorkshopCodeRecord> {
    try {
      return await this.withApi(actorUserId, async (client) => {
        await client.query(
          `insert into cesta.workshop_codes (
            code_hash, project_id, label, issued_by_user_id, max_uses, uses, expires_at, created_at
          ) values ($1, $2, $3, $4, $5, 0, $6, $7)`,
          [
            record.codeHash,
            databaseId(record.projectId),
            record.label ?? null,
            databaseId(record.issuedByUserId),
            record.maxUses,
            record.expiresAt,
            record.createdAt,
          ],
        )
        await this.insertAudit(client, record.projectId, audit)
        return { ...record, uses: 0 }
      })
    } catch (error) {
      if (databaseErrorCode(error) === '23505') {
        throw new HostedError(409, 'workshop_code_exists', 'The workshop code already exists.')
      }
      if (databaseErrorCode(error) === '42501') {
        throw new HostedError(
          403,
          'workshop_code_forbidden',
          'Only Project coordinators can issue codes.',
        )
      }
      throw error
    }
  }

  async revokeWorkshopCode(
    actorUserId: StableId,
    projectId: StableId,
    codeHash: string,
    revokedAt: string,
    audit: AuditEvent,
  ): Promise<boolean> {
    return this.withApi(actorUserId, async (client) => {
      const result = await client.query(
        `update cesta.workshop_codes
         set revoked_at = $3
         where code_hash = $1 and project_id = $2 and revoked_at is null`,
        [codeHash, databaseId(projectId), revokedAt],
      )
      if (!result.rowCount) return false
      await this.insertAudit(client, projectId, audit)
      return true
    })
  }

  async joinWorkshop(input: JoinWorkshopInput): Promise<JoinedWorkshop> {
    try {
      return await this.withApi(undefined, async (client) => {
        const result = await client.query<{
          user_id: string
          actor_id: string
          workspace_id: string
          email: string
          display_name: string
          locale: Principal['locale']
          project_id: string
          project_role: ProjectRole
          session_id: string
          session_expires_at: Date | string
          rejoined: boolean
        }>(
          `select * from cesta.join_workshop(
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
          )`,
          [
            input.codeHash,
            input.deviceKeyHash ?? null,
            input.displayName,
            input.locale,
            databaseId(input.newParticipant.userId),
            databaseId(input.newParticipant.actorId),
            input.newParticipant.email,
            databaseId(input.session.id),
            input.session.tokenHash,
            input.session.expiresAt,
            input.joinedAt,
            databaseId(input.audit.id),
          ],
        )
        const row = result.rows[0]
        if (!row) {
          throw new HostedError(
            404,
            'workshop_code_not_found',
            'Workshop join code is invalid or revoked.',
          )
        }
        const principal: Principal = {
          userId: stableId(row.user_id),
          actorId: stableId(row.actor_id),
          workspaceId: stableId(row.workspace_id),
          email: row.email,
          displayName: row.display_name,
          locale: row.locale,
        }
        return {
          principal,
          membership: {
            projectId: stableId(row.project_id),
            userId: principal.userId,
            role: row.project_role,
            createdAt: input.joinedAt,
          },
          session: {
            id: stableId(row.session_id),
            userId: principal.userId,
            tokenHash: input.session.tokenHash,
            createdAt: input.joinedAt,
            expiresAt: iso(row.session_expires_at),
          },
          rejoined: row.rejoined,
        }
      })
    } catch (error) {
      switch (databaseErrorCode(error)) {
        case 'CW404':
          throw new HostedError(
            404,
            'workshop_code_not_found',
            'Workshop join code is invalid or revoked.',
          )
        case 'CW410':
          throw new HostedError(
            410,
            'workshop_code_expired',
            'This workshop join code has expired.',
          )
        case 'CW403':
          throw new HostedError(
            403,
            'workshop_code_issuer_inactive',
            'The coordinator who issued this code no longer manages the Project.',
          )
        case 'CW409':
          throw new HostedError(
            409,
            'workshop_code_exhausted',
            'This workshop join code reached its participant limit.',
          )
        case 'CW401':
          throw new HostedError(
            403,
            'workshop_participant_disabled',
            'This participant can no longer join the Project.',
          )
        default:
          throw error
      }
    }
  }

  private async itemRow(client: PoolClient, itemId: StableId): Promise<ItemRow | undefined> {
    const result = await client.query<ItemRow>(
      `select
        item.id, item.project_id, item.owner_user_id, item.status, item.visibility,
        item.deleted_at, item.updated_at, item.public_projection, private.aggregate
       from cesta.items as item
       left join cesta.item_private_records as private on private.item_id = item.id
       where item.id = $1 and item.deleted_at is null`,
      [databaseId(itemId)],
    )
    return result.rows[0]
  }

  async getItemSummary(actorUserId: StableId, itemId: StableId): Promise<ItemAccessSummary | null> {
    return this.withApi(actorUserId, async (client) => {
      const row = await this.itemRow(client, itemId)
      return row ? itemSummary(row) : null
    })
  }

  async getItem(actorUserId: StableId, itemId: StableId): Promise<StoredItemView | null> {
    return this.withApi(actorUserId, async (client) => {
      const row = await this.itemRow(client, itemId)
      if (!row) return null
      return {
        summary: itemSummary(row),
        projection: row.public_projection,
        ...(row.aggregate ? { item: assertValidItem(row.aggregate) } : {}),
      }
    })
  }

  async getPublicItem(itemId: StableId): Promise<ItemProjection | null> {
    return this.withApi(undefined, async (client) => {
      const row = await this.itemRow(client, itemId)
      if (
        !row ||
        row.status !== 'published' ||
        row.visibility !== 'public' ||
        !row.public_projection.rights.publicationAllowed
      ) {
        return null
      }
      return row.public_projection
    })
  }

  async listPublicItems(projectId: StableId): Promise<ItemProjection[]> {
    return this.withApi(undefined, async (client) => {
      const result = await client.query<Pick<ItemRow, 'public_projection'>>(
        `select public_projection
         from cesta.items
         where project_id = $1
           and status = 'published'
           and visibility = 'public'
           and deleted_at is null
           and public_projection @> '{"rights":{"publicationAllowed":true}}'::jsonb
         order by id`,
        [databaseId(projectId)],
      )
      return result.rows.map((row) => row.public_projection)
    })
  }

  async listItems(
    actorUserId: StableId,
    filters: HostedItemFilters,
  ): Promise<HostedItemPage<Item | ItemProjection>> {
    return this.withApi(actorUserId, async (client) => {
      const values: unknown[] = [databaseId(filters.projectId)]
      const bind = (value: unknown): string => {
        values.push(value)
        return `$${values.length}`
      }
      const conditions = ['item.project_id = $1', 'item.deleted_at is null']
      if (filters.text) {
        const parameter = bind(filters.text)
        conditions.push(`item.search_document @@ websearch_to_tsquery('simple', ${parameter})`)
      }
      if (filters.status) conditions.push(`item.status = ${bind(filters.status)}`)
      if (filters.visibility) conditions.push(`item.visibility = ${bind(filters.visibility)}`)
      if (filters.ownerUserId) {
        conditions.push(`item.owner_user_id = ${bind(databaseId(filters.ownerUserId))}`)
      }
      if (filters.tag) conditions.push(`${bind(filters.tag)} = any(item.tags)`)
      if (filters.updatedFrom) conditions.push(`item.updated_at >= ${bind(filters.updatedFrom)}`)
      if (filters.updatedTo) conditions.push(`item.updated_at <= ${bind(filters.updatedTo)}`)
      if (filters.locationRole && !filters.bounds) {
        conditions.push(`exists (
          select 1 from cesta.item_locations as location
          where location.item_id = item.id
            and location.role = ${bind(filters.locationRole)}
        )`)
      }
      if (filters.bounds) {
        // A viewport crossing the antimeridian (west > east) becomes two envelopes.
        // Test exact_geometry and public_geometry directly (without wrapping them in CASE/COALESCE)
        // so PostGIS GIST indexes on both columns remain usable by the query planner.
        const windows = viewportQueryBounds(filters.bounds).map(
          (window) =>
            `st_makeenvelope(${bind(window.west)}, ${bind(window.south)}, ${bind(window.east)}, ${bind(window.north)}, 4326)`,
        )
        const exactIntersects = windows
          .map((env) => `st_intersects(secret.exact_geometry, ${env})`)
          .join(' or ')
        const publicIntersects = windows
          .map((env) => `st_intersects(location.public_geometry, ${env})`)
          .join(' or ')
        const roleCondition = filters.locationRole
          ? `and location.role = ${bind(filters.locationRole)}`
          : ''
        conditions.push(`exists (
          select 1
          from cesta.item_locations as location
          left join cesta.item_location_secrets as secret on secret.location_id = location.id
          where location.item_id = item.id
            ${roleCondition}
            and (
              (
                cesta.can_read_sensitive(item.project_id, item.owner_user_id)
                and secret.exact_geometry is not null
                and (${exactIntersects})
              )
              or (
                (not cesta.can_read_sensitive(item.project_id, item.owner_user_id) or secret.exact_geometry is null)
                and location.public_geometry is not null
                and (${publicIntersects})
              )
            )
        )`)
      }
      const countResult = await client.query<{ total: string }>(
        `select count(*)::text as total from cesta.items as item where ${conditions.join(' and ')}`,
        values,
      )
      if (filters.cursor) {
        const cursor = bind(databaseId(filters.cursor as StableId))
        // Look up the cursor row within the same Project without requiring it to still match
        // mutable filters or deleted_at, so mid-sync edits/soft-deletes do not abort pagination.
        const cursorResult = await client.query<{ updated_at: Date | string; id: string }>(
          `select updated_at, id from cesta.items where project_id = $1 and id = ${cursor}`,
          values,
        )
        if (!cursorResult.rowCount) {
          throw new HostedError(400, 'invalid_cursor', 'The cursor is not in the filtered result.')
        }
        const cursorUpdatedAt = bind(iso(cursorResult.rows[0]!.updated_at))
        conditions.push(`(item.updated_at, item.id) < (${cursorUpdatedAt}::timestamptz, ${cursor})`)
      }
      const limit = bind(filters.limit + 1)
      const result = await client.query<ItemRow>(
        `select
          item.id, item.project_id, item.owner_user_id, item.status, item.visibility,
          item.deleted_at, item.updated_at, item.public_projection, private.aggregate
         from cesta.items as item
         left join cesta.item_private_records as private on private.item_id = item.id
         where ${conditions.join(' and ')}
         order by item.updated_at desc, item.id desc
         limit ${limit}`,
        values,
      )
      const hasMore = result.rows.length > filters.limit
      const pageRows = result.rows.slice(0, filters.limit)
      const data = pageRows.map((row) =>
        row.aggregate ? assertValidItem(row.aggregate) : row.public_projection,
      )
      const last = pageRows.at(-1)
      return {
        data,
        total: Number(countResult.rows[0]?.total ?? 0),
        ...(hasMore && last ? { nextCursor: stableId(last.id) } : {}),
      }
    })
  }

  async insertItem(
    actorUserId: StableId,
    item: Item,
    projection: ItemProjection,
    audit: AuditEvent,
  ): Promise<Item> {
    try {
      return await this.insertItemRows(actorUserId, item, projection, audit)
    } catch (error) {
      // An id the client chose (Shared Pool writes keep device ids) may already exist,
      // possibly invisible to this actor. Report it without revealing anything about it.
      if (databaseErrorCode(error) === '23505') {
        throw new HostedError(409, 'item_exists', 'The Item already exists.')
      }
      throw error
    }
  }

  private async insertItemRows(
    actorUserId: StableId,
    item: Item,
    projection: ItemProjection,
    audit: AuditEvent,
  ): Promise<Item> {
    return this.withApi(actorUserId, async (client) => {
      await client.query(
        `insert into cesta.items (
          id, workspace_id, project_id, activity_id, owner_user_id, created_by_user_id,
          title, summary, status, visibility, derived_kind, language, tags, public_projection,
          revision, created_at, updated_at, published_at, deleted_at, reviewed_template_revision,reviewed_item_revision
        ) values (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb,
          $15, $16, $17, $18, $19, $20,$15
        )`,
        [...this.itemValues(item, projection), await this.publicationReview(client, item)],
      )
      await this.persistPrivateRecord(client, item)
      await this.syncLocations(client, item)
      await this.syncAssets(client, item)
      await this.syncAttachments(client, item)
      await this.syncEditRecipes(client, item)
      await this.insertAudit(client, item.projectId, audit)
      return item
    })
  }

  async saveItem(input: SaveItemInput): Promise<Item> {
    return (await this.saveItems([input]))[0]!
  }

  async saveItems(inputs: SaveItemInput[]): Promise<Item[]> {
    if (inputs.length === 0) return []
    const actorUserId = inputs[0]!.actorUserId
    if (inputs.some((input) => input.actorUserId !== actorUserId)) {
      throw new HostedError(400, 'mixed_bulk_actors', 'A bulk update requires one actor.')
    }
    if (new Set(inputs.map((input) => input.item.id)).size !== inputs.length) {
      throw new HostedError(400, 'duplicate_item_update', 'A bulk update repeats an Item.')
    }
    return this.withApi(actorUserId, async (client) => {
      for (const input of inputs) {
        await this.persistUpdatedItem(client, input)
        if (input.review) {
          await client.query(
            `insert into cesta.reviews (
              id, item_id, project_id, reviewer_user_id, decision, note, created_at
            ) values ($1, $2, $3, $4, $5, $6, $7)`,
            [
              databaseId(input.review.id),
              databaseId(input.review.itemId),
              databaseId(input.review.projectId),
              databaseId(input.review.reviewerUserId),
              input.review.decision,
              input.review.note ?? null,
              input.review.createdAt,
            ],
          )
        }
        await this.insertAudit(client, input.item.projectId, input.audit)
      }
      return inputs.map((input) => input.item)
    })
  }

  async createUpload(
    actorUserId: StableId,
    upload: UploadRecord,
    audit: AuditEvent,
  ): Promise<UploadRecord> {
    return this.withApi(actorUserId, async (client) => {
      await client.query(
        `insert into cesta.uploads (
          id, item_id, project_id, created_by_user_id, original_filename,
          declared_mime_type, expected_size_bytes, expected_sha256, state, created_at, expires_at
        ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          databaseId(upload.id),
          databaseId(upload.itemId),
          databaseId(upload.projectId),
          databaseId(upload.createdByUserId),
          upload.originalFilename,
          upload.declaredMimeType,
          upload.expectedSizeBytes,
          upload.expectedSha256,
          upload.state,
          upload.createdAt,
          upload.expiresAt,
        ],
      )
      await this.insertAudit(client, upload.projectId, audit)
      return upload
    })
  }

  async getUpload(actorUserId: StableId, uploadId: StableId): Promise<UploadRecord | null> {
    return this.withApi(actorUserId, async (client) => {
      const result = await client.query<UploadRow>('select * from cesta.uploads where id = $1', [
        databaseId(uploadId),
      ])
      return result.rows[0] ? mapUpload(result.rows[0]) : null
    })
  }

  async recordUploadPart(
    actorUserId: StableId,
    part: UploadPartRecord,
  ): Promise<{ part: UploadPartRecord; replacedObjectKey?: string }> {
    return this.withApi(actorUserId, async (client) => {
      // The upload row serializes competing part writes across API instances.
      const upload = await client.query<{ expected_size_bytes: string; state: string }>(
        'select expected_size_bytes, state from cesta.uploads where id = $1 for update',
        [databaseId(part.uploadId)],
      )
      if (!upload.rows[0])
        throw new HostedError(404, 'upload_not_found', 'The upload does not exist.')
      if (upload.rows[0].state === 'complete')
        throw new HostedError(409, 'upload_complete', 'The upload is already complete.')
      const existing = await client.query<{
        object_key: string
        size_bytes: string
        sha256: string
      }>(
        'select object_key, size_bytes, sha256 from cesta.upload_parts where upload_id = $1 and part_number = $2',
        [databaseId(part.uploadId), part.partNumber],
      )
      const previous = existing.rows[0]
      const total = await client.query<{ bytes: string }>(
        'select coalesce(sum(size_bytes), 0)::text as bytes from cesta.upload_parts where upload_id = $1 and part_number <> $2',
        [databaseId(part.uploadId), part.partNumber],
      )
      if (
        Number(total.rows[0]?.bytes ?? 0) + part.sizeBytes >
        Number(upload.rows[0].expected_size_bytes)
      ) {
        throw new HostedError(413, 'upload_too_large', 'Upload parts exceed the declared size.')
      }
      if (previous?.sha256 === part.sha256 && Number(previous.size_bytes) === part.sizeBytes) {
        return { part: { ...part, objectKey: previous.object_key } }
      }
      await client.query(
        `insert into cesta.upload_parts (
          upload_id, part_number, object_key, size_bytes, sha256, created_at
        ) values ($1, $2, $3, $4, $5, $6)
        on conflict (upload_id, part_number) do update set
          object_key = excluded.object_key,
          size_bytes = excluded.size_bytes,
          sha256 = excluded.sha256,
          created_at = excluded.created_at`,
        [
          databaseId(part.uploadId),
          part.partNumber,
          part.objectKey,
          part.sizeBytes,
          part.sha256,
          part.createdAt,
        ],
      )
      await client.query(
        "update cesta.uploads set state = 'uploading' where id = $1 and state = 'pending'",
        [databaseId(part.uploadId)],
      )
      return { part, ...(previous ? { replacedObjectKey: previous.object_key } : {}) }
    })
  }

  async listUploadParts(actorUserId: StableId, uploadId: StableId): Promise<UploadPartRecord[]> {
    return this.withApi(actorUserId, async (client) => {
      const result = await client.query<{
        upload_id: string
        part_number: number
        object_key: string
        size_bytes: string | number
        sha256: string
        created_at: Date | string
      }>(
        `select * from cesta.upload_parts
         where upload_id = $1 order by part_number`,
        [databaseId(uploadId)],
      )
      return result.rows.map((row) => ({
        uploadId: stableId(row.upload_id),
        partNumber: row.part_number,
        objectKey: row.object_key,
        sizeBytes: Number(row.size_bytes),
        sha256: row.sha256,
        createdAt: iso(row.created_at),
      }))
    })
  }

  async finalizeUpload(input: FinalizeUploadInput): Promise<Item> {
    return this.withApi(input.actorUserId, async (client) => {
      await this.persistUpdatedItem(client, input)
      const assetId = input.jobs[0]?.job.resourceIds[0]
      if (!assetId) throw new Error('Upload finalization requires an Asset job resource.')
      const updated = await client.query(
        `update cesta.uploads
         set state = 'complete', completed_asset_id = $2
         where id = $1 and completed_asset_id is null`,
        [databaseId(input.uploadId), databaseId(assetId)],
      )
      if (updated.rowCount !== 1) {
        throw new HostedError(409, 'upload_complete', 'The upload was already completed.')
      }
      for (const hostedJob of input.jobs) await this.insertJob(client, hostedJob)
      await this.insertAudit(client, input.item.projectId, input.audit)
      return input.item
    })
  }

  async getAssetObject(
    actorUserId: StableId,
    assetId: StableId,
  ): Promise<AssetObjectAccess | null> {
    return this.withApi(actorUserId, async (client) => {
      const result = await client.query<{
        object_key: string
        aggregate: Item
      }>(
        `select object.object_key, private.aggregate
         from cesta.asset_objects as object
         join cesta.item_private_records as private on private.item_id = object.item_id
         where object.asset_id = $1`,
        [databaseId(assetId)],
      )
      const row = result.rows[0]
      if (!row) return null
      const item = assertValidItem(row.aggregate)
      const asset = item.audioAssets.find((candidate) => candidate.id === assetId)
      if (!asset) return null
      return {
        item: {
          id: item.id,
          projectId: item.projectId,
          ownerUserId: item.ownerUserId,
          status: item.status,
          visibility: item.visibility,
          ...(item.deletedAt ? { deletedAt: item.deletedAt } : {}),
        },
        asset,
        objectKey: row.object_key,
      }
    })
  }

  async getPublicAssetObject(assetId: StableId): Promise<AssetObjectAccess | null> {
    return this.withApi(undefined, async (client) => {
      const result = await client.query<{
        item_id: string
        project_id: string
        owner_user_id: string
        item_status: Item['status']
        item_visibility: Item['visibility']
        asset_id: string
        role: AudioAsset['role']
        source_asset_id: string | null
        original_filename: string
        object_key: string
        mime_type: string
        file_size_bytes: string | number
        sha256: string
        duration_ms: string | number | null
        sample_rate_hz: number | null
        channels: number | null
        ingest_status: AudioAsset['ingestStatus']
        created_at: Date | string
      }>(
        `select
           item.id as item_id,
           item.project_id,
           item.owner_user_id,
           item.status as item_status,
           item.visibility as item_visibility,
           asset.id as asset_id,
           asset.role,
           asset.source_asset_id,
           object.original_filename,
           object.object_key,
           asset.mime_type,
           asset.file_size_bytes,
           asset.sha256,
           asset.duration_ms,
           asset.sample_rate_hz,
           asset.channels,
           asset.ingest_status,
           asset.created_at
         from cesta.items as item
         join cesta.audio_assets as asset on asset.item_id = item.id
         join cesta.asset_objects as object on object.asset_id = asset.id
         where asset.id = $1
           and item.status = 'published'
           and item.visibility = 'public'
           and item.deleted_at is null
           and item.public_projection @> '{"rights":{"publicationAllowed":true}}'::jsonb
           and asset.ingest_status = 'ready'
           and asset.role in ('web_preview', 'excerpt')`,
        [databaseId(assetId)],
      )
      const row = result.rows[0]
      if (!row) return null
      return {
        item: {
          id: stableId(row.item_id),
          projectId: stableId(row.project_id),
          ownerUserId: stableId(row.owner_user_id),
          status: row.item_status,
          visibility: row.item_visibility,
        },
        asset: {
          id: stableId(row.asset_id),
          itemId: stableId(row.item_id),
          role: row.role,
          ...(row.source_asset_id ? { sourceAssetId: stableId(row.source_asset_id) } : {}),
          originalFilename: row.original_filename,
          storageUri: row.object_key,
          mimeType: row.mime_type,
          fileSizeBytes: Number(row.file_size_bytes),
          sha256: row.sha256,
          ...(row.duration_ms !== null ? { durationMs: Number(row.duration_ms) } : {}),
          ...(row.sample_rate_hz !== null ? { sampleRateHz: row.sample_rate_hz } : {}),
          ...(row.channels !== null ? { channels: row.channels } : {}),
          embeddedMetadata: {},
          rawExtraction: {},
          ingestStatus: row.ingest_status,
          createdAt: iso(row.created_at),
        },
        objectKey: row.object_key,
      }
    })
  }

  async getAttachmentObject(
    actorUserId: StableId,
    attachmentId: StableId,
  ): Promise<AttachmentObjectAccess | null> {
    return this.withApi(actorUserId, async (client) => {
      const result = await client.query<{ object_key: string; aggregate: Item }>(
        `select object.object_key, private.aggregate
         from cesta.attachment_objects as object
         join cesta.item_private_records as private on private.item_id = object.item_id
         where object.attachment_id = $1`,
        [databaseId(attachmentId)],
      )
      const row = result.rows[0]
      if (!row) return null
      const item = assertValidItem(row.aggregate)
      const attachment = item.attachments?.find((candidate) => candidate.id === attachmentId)
      if (!attachment) return null
      return {
        item: {
          id: item.id,
          projectId: item.projectId,
          ownerUserId: item.ownerUserId,
          status: item.status,
          visibility: item.visibility,
          ...(item.deletedAt ? { deletedAt: item.deletedAt } : {}),
        },
        attachment: {
          id: attachment.id,
          mimeType: attachment.mimeType,
          fileSizeBytes: attachment.fileSizeBytes,
          sha256: attachment.sha256,
          originalFilename: attachment.originalFilename,
        },
        objectKey: row.object_key,
      }
    })
  }

  async getPublicAttachmentObject(attachmentId: StableId): Promise<AttachmentObjectAccess | null> {
    return this.withApi(undefined, async (client) => {
      const result = await client.query<{
        item_id: string
        project_id: string
        owner_user_id: string
        item_status: Item['status']
        item_visibility: Item['visibility']
        object_key: string
        public_projection: ItemProjection
      }>(
        `select
           item.id as item_id,
           item.project_id,
           item.owner_user_id,
           item.status as item_status,
           item.visibility as item_visibility,
           object.object_key,
           item.public_projection
         from cesta.attachment_objects as object
         join cesta.items as item on item.id = object.item_id
         where object.attachment_id = $1
           and item.status = 'published'
           and item.visibility = 'public'
           and item.deleted_at is null
           and item.public_projection @> '{"rights":{"publicationAllowed":true}}'::jsonb`,
        [databaseId(attachmentId)],
      )
      const row = result.rows[0]
      if (!row) return null
      const projected = row.public_projection.attachments?.find(
        (candidate) => candidate.id === attachmentId,
      )
      if (!projected) return null
      return {
        item: {
          id: stableId(row.item_id),
          projectId: stableId(row.project_id),
          ownerUserId: stableId(row.owner_user_id),
          status: row.item_status,
          visibility: row.item_visibility,
        },
        attachment: {
          id: projected.id,
          mimeType: projected.mimeType,
          fileSizeBytes: projected.fileSizeBytes,
          sha256: projected.sha256,
        },
        objectKey: row.object_key,
      }
    })
  }

  async getJob(actorUserId: StableId, jobId: StableId): Promise<HostedJob | null> {
    return this.withApi(actorUserId, async (client) => {
      const result = await client.query<JobRow>(
        'select * from cesta.processing_jobs where id = $1',
        [databaseId(jobId)],
      )
      return result.rows[0] ? mapJob(result.rows[0]) : null
    })
  }

  async queueJob(actorUserId: StableId, job: HostedJob, audit: AuditEvent): Promise<HostedJob> {
    return this.withApi(actorUserId, async (client) => {
      await this.insertJob(client, job)
      await this.insertAudit(client, job.projectId, audit)
      return job
    })
  }

  async retryJob(actorUserId: StableId, jobId: StableId, audit: AuditEvent): Promise<HostedJob> {
    return this.withApi(actorUserId, async (client) => {
      const result = await client.query<JobRow>(
        `update cesta.processing_jobs set
          state = 'queued',
          progress = null,
          error_code = null,
          error_message = null,
          worker_id = null,
          started_at = null,
          completed_at = null
         where id = $1 and state = 'failed'
         returning *`,
        [databaseId(jobId)],
      )
      const row = result.rows[0]
      if (!row) {
        const current = await client.query<{ state: ProcessingJob['state'] }>(
          'select state from cesta.processing_jobs where id = $1',
          [databaseId(jobId)],
        )
        if (!current.rows[0]) {
          throw new HostedError(404, 'job_not_found', 'The job does not exist.')
        }
        throw new HostedError(409, 'job_not_retryable', 'Only a failed job can be retried.')
      }
      const job = mapJob(row)
      await this.insertAudit(client, job.projectId, audit)
      return job
    })
  }

  async claimNextJob(
    workerId: string,
    startedAt: string,
    jobTypes: ProcessingJob['type'][] = [],
  ): Promise<HostedJob | null> {
    return this.withWorker(async (client) => {
      const result = await client.query<JobRow>(
        `update cesta.processing_jobs
         set state = 'running',
             worker_id = $1,
             started_at = $2,
             attempt_count = attempt_count + 1
         where id = (
           select id from cesta.processing_jobs
           where state = 'queued'
             and (cardinality($3::text[]) = 0 or type = any($3::text[]))
             and not exists (
               select 1 from cesta.processing_jobs as running
               where running.state = 'running'
                 and cesta.processing_jobs.payload->>'itemId' is not null
                 and running.payload->>'itemId' = cesta.processing_jobs.payload->>'itemId'
             )
           order by created_at, id
           limit 1
           for update skip locked
         )
         returning *`,
        [workerId, startedAt, jobTypes],
      )
      return result.rows[0] ? mapJob(result.rows[0]) : null
    })
  }

  async getWorkerItem(itemId: StableId): Promise<Item | null> {
    return this.withWorker(async (client) => {
      const result = await client.query<{ aggregate: Item }>(
        'select aggregate from cesta.item_private_records where item_id = $1',
        [databaseId(itemId)],
      )
      return result.rows[0] ? assertValidItem(result.rows[0].aggregate) : null
    })
  }

  async saveWorkerItem(
    item: Item,
    expectedRevision: number,
    projection: ItemProjection,
    job?: Pick<ProcessingJob, 'id' | 'attemptCount'>,
  ): Promise<Item> {
    return this.withWorker(async (client) => {
      let claimed: Pick<ProcessingJob, 'type' | 'payload'> | undefined
      if (job) {
        // Lock the job first. Requeue and settlement update the same row, so
        // an expired attempt cannot attach an artifact after a new claim.
        const lease = await client.query<{
          state: string
          attempt_count: number
          resource_ids: string[]
          type: ProcessingJob['type']
          payload: ProcessingJob['payload']
          project_id: string
        }>(
          'select state, attempt_count, resource_ids, project_id, type, payload from cesta.processing_jobs where id = $1 for update',
          [databaseId(job.id)],
        )
        if (
          lease.rows[0]?.state !== 'running' ||
          lease.rows[0].attempt_count !== job.attemptCount ||
          !lease.rows[0].resource_ids.includes(databaseId(item.id)) ||
          lease.rows[0].project_id !== databaseId(item.projectId)
        ) {
          throw new HostedError(
            409,
            'job_lease_lost',
            'The worker no longer owns this job attempt.',
          )
        }
        claimed = lease.rows[0]
      }
      const current = await client.query<{ revision: string | number; aggregate: Item }>(
        `select item.revision, private.aggregate
         from cesta.items as item
         join cesta.item_private_records as private on private.item_id = item.id
         where item.id = $1 for update`,
        [databaseId(item.id)],
      )
      const row = current.rows[0]
      if (!row) throw new HostedError(404, 'item_not_found', 'The requested Item does not exist.')
      if (Number(row.revision) !== expectedRevision) {
        throw new RevisionConflictError(expectedRevision, Number(row.revision))
      }
      const prior = assertValidItem(row.aggregate)
      const scope = assertWorkerSaveScope(prior, assertValidItem(item), claimed)
      await client.query(
        `update cesta.item_private_records
         set aggregate = $2::jsonb, revision = $3, updated_at = $4
         where item_id = $1`,
        [databaseId(item.id), json(item), item.revision, item.updatedAt],
      )
      if (scope.kind === 'append_derivative') {
        await this.insertWorkerAsset(client, item, scope.asset)
        // Record the output in the same transaction so a crash before settlement is recoverable.
        if (job)
          await client.query(
            'update cesta.processing_jobs set output_artifact_ids = $2::uuid[] where id = $1',
            [databaseId(job.id), databaseIds([scope.asset.id])],
          )
      } else if (scope.kind === 'metadata') {
        const a = scope.asset
        await client.query(
          'update cesta.audio_assets set duration_ms=$2, sample_rate_hz=$3, channels=$4 where id=$1',
          [databaseId(a.id), a.durationMs ?? null, a.sampleRateHz ?? null, a.channels ?? null],
        )
        await client.query(
          'update cesta.asset_objects set embedded_metadata=$2::jsonb, raw_extraction=$3::jsonb where asset_id=$1',
          [databaseId(a.id), json(a.embeddedMetadata), json(a.rawExtraction)],
        )
      } else if (scope.kind === 'mark_asset_ready') {
        await client.query('update cesta.audio_assets set ingest_status = $2 where id = $1', [
          databaseId(scope.asset.id),
          scope.asset.ingestStatus,
        ])
      }
      const updated = await client.query(
        `update cesta.items
         set public_projection = $3::jsonb, revision = $4, updated_at = $5,
         reviewed_item_revision = case when reviewed_item_revision = $2 then $4::bigint else null end
         where id = $1 and revision = $2`,
        [databaseId(item.id), expectedRevision, json(projection), item.revision, item.updatedAt],
      )
      if (updated.rowCount !== 1) {
        throw new RevisionConflictError(expectedRevision, Number(row.revision))
      }
      return item
    })
  }

  async settleJob(job: ProcessingJob): Promise<void> {
    await this.withWorker(async (client) => {
      const result = await client.query(
        `update cesta.processing_jobs set
          state = $2,
          progress = $3::jsonb,
          error_code = $4,
          error_message = $5,
          tool_versions = $6::jsonb,
          output_artifact_ids = $7::uuid[],
          started_at = $8,
          completed_at = $9
         where id = $1 and state = 'running' and attempt_count = $10`,
        [
          databaseId(job.id),
          job.state,
          json(job.progress),
          job.errorCode ?? null,
          job.errorMessage ?? null,
          json(job.toolVersions),
          databaseIds(job.outputArtifactIds),
          job.startedAt ?? null,
          job.completedAt ?? null,
          job.attemptCount,
        ],
      )
      if (result.rowCount !== 1) {
        const current = await client.query<{ state: ProcessingJob['state'] }>(
          'select state from cesta.processing_jobs where id = $1',
          [databaseId(job.id)],
        )
        if (!current.rows[0]) {
          throw new HostedError(404, 'job_not_found', 'The job does not exist.')
        }
        // Stale settle: the job was requeued (lease expired) or already
        // settled by another attempt; the newer state wins.
      }
    })
  }

  async heartbeatJob(jobId: StableId, attemptCount: number, at: string): Promise<boolean> {
    return this.withWorker(async (client) => {
      const result = await client.query(
        `update cesta.processing_jobs set started_at = $3
         where id = $1 and attempt_count = $2 and state = 'running'`,
        [databaseId(jobId), attemptCount, at],
      )
      return result.rowCount === 1
    })
  }

  async releaseJob(jobId: StableId, attemptCount: number): Promise<boolean> {
    return this.withWorker(async (client) => {
      // The attempt keeps its count, so a later save from it can never pass the lease check.
      const result = await client.query(
        `update cesta.processing_jobs
         set state = 'queued', progress = null, worker_id = null, started_at = null
         where id = $1 and attempt_count = $2 and state = 'running'`,
        [databaseId(jobId), attemptCount],
      )
      return result.rowCount === 1
    })
  }

  async requeueStaleJobs(staleBefore: string): Promise<number> {
    return this.withWorker(async (client) => {
      // A job that keeps expiring its lease is poison: settle it as failed
      // once its attempts are exhausted instead of requeueing it forever.
      await client.query(
        `update cesta.processing_jobs
         set state = 'failed',
             progress = null,
             error_code = 'job_attempts_exhausted',
             error_message = $2,
             completed_at = now()
         where state = 'running' and started_at < $1 and attempt_count >= $3`,
        [staleBefore, JOB_ATTEMPTS_EXHAUSTED_MESSAGE, MAX_JOB_ATTEMPTS],
      )
      const result = await client.query(
        `update cesta.processing_jobs
         set state = 'queued',
             progress = null,
             worker_id = null,
             started_at = null
         where state = 'running' and started_at < $1`,
        [staleBefore],
      )
      return result.rowCount ?? 0
    })
  }

  async listAuditEvents(
    actorUserId: StableId,
    projectId: StableId,
    options?: { limit?: number; before?: string },
  ): Promise<AuditEvent[]> {
    const limit = Math.max(1, Math.min(1_000, options?.limit ?? 200))
    return this.withApi(actorUserId, async (client) => {
      const params: unknown[] = [databaseId(projectId)]
      const where: string[] = ['project_id = $1']
      if (options?.before) {
        params.push(options.before)
        where.push(`occurred_at < $${params.length}`)
      }
      params.push(limit)
      const result = await client.query<{
        id: string
        entity_type: AuditEvent['entityType']
        entity_id: string
        event_type: string
        actor_user_id: string
        before_value: unknown | null
        after_value: unknown | null
        occurred_at: Date | string
      }>(
        `select * from cesta.audit_events
         where ${where.join(' and ')}
         order by occurred_at desc, id desc
         limit $${params.length}`,
        params,
      )
      return result.rows.map((row) => ({
        id: stableId(row.id),
        entityType: row.entity_type,
        entityId: stableId(row.entity_id),
        eventType: row.event_type,
        actorUserId: stableId(row.actor_user_id),
        ...(row.before_value === null ? {} : { before: row.before_value }),
        ...(row.after_value === null ? {} : { after: row.after_value }),
        occurredAt: iso(row.occurred_at),
      }))
    })
  }

  async bootstrap(input: BootstrapHostedInput): Promise<void> {
    const client = await this.pool.connect()
    try {
      await client.query('begin')
      await client.query(
        `insert into cesta.workspaces (id, name, default_language, created_at, updated_at)
         values ($1, $2::jsonb, $3, $4, $4)
         on conflict (id) do nothing`,
        [
          databaseId(input.workspaceId),
          json(input.workspaceName),
          input.defaultLanguage,
          input.now,
        ],
      )
      await client.query(
        `insert into cesta.projects (
          id, workspace_id, slug, title, status, default_language, default_visibility,
          default_location_privacy, revision, created_at, updated_at
        ) values ($1, $2, $3, $4::jsonb, 'active', $5, $6, $7, 1, $8, $8)
        on conflict (id) do nothing`,
        [
          databaseId(input.projectId),
          databaseId(input.workspaceId),
          input.projectSlug,
          json(input.projectTitle),
          input.defaultLanguage,
          input.defaultVisibility,
          input.defaultLocationPrivacy,
          input.now,
        ],
      )
      await client.query(
        `insert into cesta.invitations (
          id, workspace_id, project_id, email, role, token_hash, expires_at, created_at
        )
        select $1, $2, $3, $4, 'administrator', $5, $6, $7
        where not exists (
          select 1 from cesta.project_memberships
          where project_id = $3 and role = 'administrator'
        )
        on conflict (project_id, email) where accepted_at is null do update set
          token_hash = excluded.token_hash,
          expires_at = excluded.expires_at`,
        [
          databaseId(input.invitationId),
          databaseId(input.workspaceId),
          databaseId(input.projectId),
          input.email,
          input.invitationTokenHash,
          input.invitationExpiresAt,
          input.now,
        ],
      )
      await client.query('commit')
    } catch (error) {
      await client.query('rollback').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  }

  private itemValues(item: Item, projection: ItemProjection): unknown[] {
    return [
      databaseId(item.id),
      databaseId(item.workspaceId),
      databaseId(item.projectId),
      item.activityId ? databaseId(item.activityId) : null,
      databaseId(item.ownerUserId),
      databaseId(item.createdByUserId),
      item.title,
      item.summary,
      item.status,
      item.visibility,
      item.derivedKind ?? null,
      item.language,
      item.tags,
      json(projection),
      item.revision,
      item.createdAt,
      item.updatedAt,
      item.publishedAt ?? null,
      item.deletedAt ?? null,
    ]
  }

  private async publicationReview(client: PoolClient, item: Item): Promise<number | null> {
    if (item.status !== 'published') return null
    const { rows } = await client.query<ProjectTemplateRow>(
      'select template,revision from cesta.metadata_templates where project_id=$1',
      [databaseId(item.projectId)],
    )
    const template = rows[0]?.template
    return template && isPubliclyEligible(item, assertValidProjectTemplate(template))
      ? template.revision
      : null
  }

  private async persistUpdatedItem(client: PoolClient, input: SaveItemInput): Promise<void> {
    const values = this.itemValues(input.item, input.projection)
    const current = await client.query<{ revision: string | number }>(
      'select revision from cesta.items where id = $1 for update',
      [databaseId(input.item.id)],
    )
    if (!current.rows[0]) {
      throw new HostedError(404, 'item_not_found', 'The requested Item does not exist.')
    }
    if (Number(current.rows[0].revision) !== input.expectedRevision) {
      throw new RevisionConflictError(input.expectedRevision, Number(current.rows[0].revision))
    }
    const previous = await client.query<{ aggregate: Item }>(
      'select aggregate from cesta.item_private_records where item_id = $1',
      [databaseId(input.item.id)],
    )
    if (!previous.rows[0])
      throw new HostedError(409, 'history_unavailable', 'Cannot verify existing archive history.')
    assertPreservedItemHistory(assertValidItem(previous.rows[0].aggregate), input.item)
    await this.persistPrivateRecord(client, input.item)
    await this.syncLocations(client, input.item)
    await this.syncAssets(client, input.item)
    await this.syncAttachments(client, input.item)
    await this.syncEditRecipes(client, input.item)
    const result = await client.query(
      `update cesta.items set
        workspace_id = $2,
        project_id = $3,
        activity_id = $4,
        owner_user_id = $5,
        created_by_user_id = $6,
        title = $7,
        summary = $8,
        status = $9,
        visibility = $10,
        derived_kind = $11,
        language = $12,
        tags = $13,
        public_projection = $14::jsonb,
        revision = $15,
        created_at = $16,
        updated_at = $17,
        published_at = $18,
        deleted_at = $19,
        reviewed_item_revision = case when $22::boolean then $15 else reviewed_item_revision end,
        reviewed_template_revision = case when $22::boolean then $21::bigint else reviewed_template_revision end
       where id = $1 and revision = $20`,
      [
        ...values,
        input.expectedRevision,
        await this.publicationReview(client, input.item),
        input.audit.eventType === 'publication.published',
      ],
    )
    if (result.rowCount !== 1) {
      throw new RevisionConflictError(input.expectedRevision, Number(current.rows[0].revision))
    }
  }

  private async persistPrivateRecord(client: PoolClient, item: Item): Promise<void> {
    await client.query(
      `insert into cesta.item_private_records (
        item_id, project_id, owner_user_id, aggregate, revision, updated_at
      ) values ($1, $2, $3, $4::jsonb, $5, $6)
      on conflict (item_id) do update set
        project_id = excluded.project_id,
        owner_user_id = excluded.owner_user_id,
        aggregate = excluded.aggregate,
        revision = excluded.revision,
        updated_at = excluded.updated_at`,
      [
        databaseId(item.id),
        databaseId(item.projectId),
        databaseId(item.ownerUserId),
        json(item),
        item.revision,
        item.updatedAt,
      ],
    )
  }

  private async syncLocations(client: PoolClient, item: Item): Promise<void> {
    const locationIds = databaseIds(item.locations.map((location) => location.id))
    await client.query(
      'delete from cesta.item_locations where item_id = $1 and not (id = any($2::uuid[]))',
      [databaseId(item.id), locationIds],
    )
    for (const location of item.locations) {
      const written = await client.query(
        `insert into cesta.item_locations (
          id, item_id, project_id, role, label, privacy, source, public_geometry,
          municipality, administrative_area, country_code, created_at, updated_at
        ) values (
          $1, $2, $3, $4, $5, $6, $7,
          case when $8::jsonb is null then null else st_setsrid(st_geomfromgeojson($8::jsonb), 4326) end,
          $9, $10, $11, $12, $13
        ) on conflict (id) do update set
          item_id = excluded.item_id,
          project_id = excluded.project_id,
          role = excluded.role,
          label = excluded.label,
          privacy = excluded.privacy,
          source = excluded.source,
          public_geometry = excluded.public_geometry,
          municipality = excluded.municipality,
          administrative_area = excluded.administrative_area,
          country_code = excluded.country_code,
          updated_at = excluded.updated_at
        where cesta.item_locations.item_id = excluded.item_id
        returning id`,
        [
          databaseId(location.id),
          databaseId(item.id),
          databaseId(item.projectId),
          location.role,
          location.label,
          location.privacy,
          location.source,
          json(location.publicGeometry),
          location.municipality ?? null,
          location.administrativeArea ?? null,
          location.countryCode ?? null,
          location.createdAt,
          location.updatedAt,
        ],
      )
      if (!written.rowCount) {
        // The id belongs to a Location of another Item; never move or overwrite it.
        throw new HostedError(
          409,
          'location_id_conflict',
          'A Location id is already used by another Item.',
        )
      }
      if (location.geometry) {
        await client.query(
          `insert into cesta.item_location_secrets (
            location_id, item_id, project_id, owner_user_id, exact_geometry,
            accuracy_m, altitude_m, notes, updated_at
          ) values (
            $1, $2, $3, $4, st_setsrid(st_geomfromgeojson($5::jsonb), 4326),
            $6, $7, $8, $9
          ) on conflict (location_id) do update set
            item_id = excluded.item_id,
            project_id = excluded.project_id,
            owner_user_id = excluded.owner_user_id,
            exact_geometry = excluded.exact_geometry,
            accuracy_m = excluded.accuracy_m,
            altitude_m = excluded.altitude_m,
            notes = excluded.notes,
            updated_at = excluded.updated_at
          where cesta.item_location_secrets.item_id = excluded.item_id`,
          [
            databaseId(location.id),
            databaseId(item.id),
            databaseId(item.projectId),
            databaseId(item.ownerUserId),
            json(location.geometry),
            location.accuracyM ?? null,
            location.altitudeM ?? null,
            location.notes ?? null,
            location.updatedAt,
          ],
        )
      } else {
        await client.query('delete from cesta.item_location_secrets where location_id = $1', [
          databaseId(location.id),
        ])
      }
    }
  }

  private async syncAssets(client: PoolClient, item: Item): Promise<void> {
    const assetIds = databaseIds(item.audioAssets.map((asset) => asset.id))
    for (const asset of item.audioAssets) {
      await client.query(
        `insert into cesta.audio_assets (
          id, workspace_id, project_id, item_id, role, source_asset_id, edit_recipe_id, mime_type,
          file_size_bytes, sha256, duration_ms, sample_rate_hz, channels, ingest_status, created_at
        ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
        on conflict (id) do update set
          mime_type = excluded.mime_type,
          duration_ms = excluded.duration_ms,
          sample_rate_hz = excluded.sample_rate_hz,
          channels = excluded.channels,
          ingest_status = excluded.ingest_status`,
        [
          databaseId(asset.id),
          databaseId(item.workspaceId),
          databaseId(item.projectId),
          databaseId(item.id),
          asset.role,
          asset.sourceAssetId ? databaseId(asset.sourceAssetId) : null,
          asset.editRecipeId ? databaseId(asset.editRecipeId) : null,
          asset.mimeType,
          asset.fileSizeBytes,
          asset.sha256,
          asset.durationMs ?? null,
          asset.sampleRateHz ?? null,
          asset.channels ?? null,
          asset.ingestStatus,
          asset.createdAt,
        ],
      )
      if (asset.storageUri.startsWith('objects/sha256/')) {
        await client.query(
          `insert into cesta.asset_objects (
            asset_id, item_id, project_id, owner_user_id, object_key,
            original_filename, embedded_metadata, raw_extraction
          ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
          on conflict (asset_id) do update set
            embedded_metadata = excluded.embedded_metadata,
            raw_extraction = excluded.raw_extraction`,
          [
            databaseId(asset.id),
            databaseId(item.id),
            databaseId(item.projectId),
            databaseId(item.ownerUserId),
            asset.storageUri,
            asset.originalFilename,
            json(asset.embeddedMetadata),
            json(asset.rawExtraction),
          ],
        )
      }
    }
    await client.query(
      `delete from cesta.audio_assets
       where item_id = $1
         and not (id = any($2::uuid[]))
         and not exists (
           select 1 from cesta.uploads where completed_asset_id = audio_assets.id
         )`,
      [databaseId(item.id), assetIds],
    )
  }

  // Only attachments stored by the hosted API (content-addressed keys) have an object row; the
  // aggregate stays the source of their caption, order and visibility.
  private async syncAttachments(client: PoolClient, item: Item): Promise<void> {
    const stored = (item.attachments ?? []).filter((attachment) =>
      attachment.storageUri.startsWith('objects/sha256/'),
    )
    for (const attachment of stored) {
      await client.query(
        `insert into cesta.attachment_objects (
          attachment_id, item_id, project_id, owner_user_id, object_key, original_filename,
          mime_type, file_size_bytes, sha256, created_at
        ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        on conflict (attachment_id) do nothing`,
        [
          databaseId(attachment.id),
          databaseId(item.id),
          databaseId(item.projectId),
          databaseId(item.ownerUserId),
          attachment.storageUri,
          attachment.originalFilename,
          attachment.mimeType,
          attachment.fileSizeBytes,
          attachment.sha256,
          attachment.createdAt,
        ],
      )
    }
    await client.query(
      `delete from cesta.attachment_objects
       where item_id = $1 and not (attachment_id = any($2::uuid[]))`,
      [databaseId(item.id), databaseIds(stored.map((attachment) => attachment.id))],
    )
  }

  private async syncEditRecipes(client: PoolClient, item: Item): Promise<void> {
    const recipeIds = databaseIds((item.editRecipes ?? []).map((recipe) => recipe.id))
    const recipes = [...(item.editRecipes ?? [])].sort(
      (left, right) => left.familyId.localeCompare(right.familyId) || left.version - right.version,
    )
    for (const recipe of recipes) {
      await client.query(
        `insert into cesta.edit_recipes (
          id, family_id, item_id, project_id, source_asset_id, previous_version_id,
          version, name, operations, output, created_by_user_id, created_at
        ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12)
        on conflict (id) do nothing`,
        [
          databaseId(recipe.id),
          databaseId(recipe.familyId),
          databaseId(recipe.itemId),
          databaseId(item.projectId),
          databaseId(recipe.sourceAssetId),
          recipe.previousVersionId ? databaseId(recipe.previousVersionId) : null,
          recipe.version,
          recipe.name,
          json(recipe.operations),
          json(recipe.output),
          databaseId(recipe.createdByUserId),
          recipe.createdAt,
        ],
      )
    }
    await client.query(
      'delete from cesta.edit_recipes where item_id = $1 and not (id = any($2::uuid[]))',
      [databaseId(item.id), recipeIds],
    )
  }

  private async insertWorkerAsset(
    client: PoolClient,
    item: Item,
    asset: AudioAsset,
  ): Promise<void> {
    await client.query(
      `insert into cesta.audio_assets (
        id, workspace_id, project_id, item_id, role, source_asset_id, edit_recipe_id, mime_type,
        file_size_bytes, sha256, duration_ms, sample_rate_hz, channels, ingest_status, created_at
      ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        databaseId(asset.id),
        databaseId(item.workspaceId),
        databaseId(item.projectId),
        databaseId(item.id),
        asset.role,
        asset.sourceAssetId ? databaseId(asset.sourceAssetId) : null,
        asset.editRecipeId ? databaseId(asset.editRecipeId) : null,
        asset.mimeType,
        asset.fileSizeBytes,
        asset.sha256,
        asset.durationMs ?? null,
        asset.sampleRateHz ?? null,
        asset.channels ?? null,
        asset.ingestStatus,
        asset.createdAt,
      ],
    )
    await client.query(
      `insert into cesta.asset_objects (
        asset_id, item_id, project_id, owner_user_id, object_key,
        original_filename, embedded_metadata, raw_extraction
      ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
      [
        databaseId(asset.id),
        databaseId(item.id),
        databaseId(item.projectId),
        databaseId(item.ownerUserId),
        asset.storageUri,
        asset.originalFilename,
        json(asset.embeddedMetadata),
        json(asset.rawExtraction),
      ],
    )
  }

  private async insertJob(client: PoolClient, hostedJob: HostedJob): Promise<void> {
    const job = hostedJob.job
    await client.query(
      `insert into cesta.processing_jobs (
        id, project_id, type, resource_ids, state, payload, progress, attempt_count,
        error_code, error_message, tool_versions, output_artifact_ids,
        created_at, started_at, completed_at
      ) values (
        $1, $2, $3, $4::uuid[], $5, $6::jsonb, $7::jsonb, $8,
        $9, $10, $11::jsonb, $12::uuid[], $13, $14, $15
      )`,
      [
        databaseId(job.id),
        databaseId(hostedJob.projectId),
        job.type,
        databaseIds(job.resourceIds),
        job.state,
        json(job.payload),
        json(job.progress),
        job.attemptCount,
        job.errorCode ?? null,
        job.errorMessage ?? null,
        json(job.toolVersions),
        databaseIds(job.outputArtifactIds),
        job.createdAt,
        job.startedAt ?? null,
        job.completedAt ?? null,
      ],
    )
  }

  private async insertAudit(
    client: PoolClient,
    projectId: StableId,
    audit: AuditEvent,
  ): Promise<void> {
    await client.query(
      `insert into cesta.audit_events (
        id, project_id, entity_type, entity_id, event_type,
        actor_user_id, before_value, after_value, occurred_at
      ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)`,
      [
        databaseId(audit.id),
        databaseId(projectId),
        audit.entityType,
        databaseId(audit.entityId),
        audit.eventType,
        databaseId(audit.actorUserId),
        json(audit.before),
        json(audit.after),
        audit.occurredAt,
      ],
    )
  }
}
