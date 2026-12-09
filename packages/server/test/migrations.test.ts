import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

async function migration(name: string): Promise<string> {
  return readFile(resolve('../../deploy/postgres/migrations', name), 'utf8')
}

describe('PostgreSQL/PostGIS migrations', () => {
  it('separates public and exact geometry with indexed PostGIS columns', async () => {
    const sql = await migration('0001_core.sql')
    expect(sql).toContain('public_geometry geometry(Geometry, 4326)')
    expect(sql).toContain('create table cesta.item_location_secrets')
    expect(sql).toContain('exact_geometry geometry(Geometry, 4326) not null')
    expect(sql).toContain('using gist (public_geometry)')
    expect(sql).toContain('using gist (exact_geometry)')
  })

  it('indexes foreign keys, filtered access paths, jobs, and audit history', async () => {
    const sql = await migration('0002_media_jobs_audit.sql')
    expect(sql).toContain('audio_assets_item_id_idx')
    expect(sql).toContain('uploads_project_state_idx')
    expect(sql).toContain("where state = 'queued'")
    expect(sql).toContain('audit_events_project_occurred_idx')
  })

  it('uses restricted roles, RLS, secret-table policies, and worker isolation', async () => {
    const sql = await migration('0003_security.sql')
    expect(sql).toContain('create role cesta_api nologin nosuperuser')
    expect(sql).toContain('alter table cesta.item_private_records force row level security')
    expect(sql).toContain('create policy location_secrets_sensitive_select')
    expect(sql).toContain('create policy asset_objects_sensitive_select')
    expect(sql).toContain('cesta.can_write_item(project_id, owner_user_id, status)')
    expect(sql).toContain('create policy jobs_worker_update')
    expect(sql).toContain('revoke all on function cesta.accept_invitation')
  })

  it('claims queue rows without blocking another worker', async () => {
    const source = await readFile(resolve('src/postgres.ts'), 'utf8')
    expect(source).toContain('for update skip locked')
  })

  it('adds project templates, activities, incomplete-record indexes, and guarded retries', async () => {
    const sql = await migration('0004_batch_project_readiness.sql')
    expect(sql).toContain('create table cesta.metadata_templates')
    expect(sql).toContain('create table cesta.activities')
    expect(sql).toContain('items_project_incomplete_idx')
    expect(sql).toContain("where state = 'failed'")
    expect(sql).toContain('metadata_templates_coordinator_update')
    expect(sql).toContain('activities_staff_insert')
    expect(sql).toContain('jobs_staff_retry')
  })

  it('indexes public catalog reads and grants only publication derivative policies', async () => {
    const sql = await migration('0005_public_exports.sql')
    expect(sql).toContain('items_public_project_idx')
    expect(sql).toContain("status = 'published'")
    expect(sql).toContain("role in ('web_preview', 'excerpt')")
    expect(sql).toContain('"publicationAllowed":true')
    expect(sql).toContain('projects_public_select')
    expect(sql).toContain('audio_assets_public_select')
    expect(sql).toContain('asset_objects_public_select')
  })

  it('stores immutable recipe versions and limits the render worker to derivative appends', async () => {
    const sql = await migration('0006_audio_editing.sql')
    expect(sql).toContain('create table cesta.edit_recipes')
    expect(sql).toContain('unique (family_id, version)')
    expect(sql).toContain('add column edit_recipe_id uuid')
    expect(sql).toContain('grant update on cesta.items, cesta.item_private_records to cesta_worker')
    expect(sql).toContain('create policy audio_assets_worker_insert')
    expect(sql).not.toContain('grant delete on cesta.audio_assets')
  })

  it('accepts media-only Items with every kind the domain derives', async () => {
    const sql = await migration('0009_media_derived_kind.sql')
    expect(sql).toContain('drop constraint if exists items_derived_kind_check')
    for (const kind of ['recording', 'listening', 'media', 'mixed']) {
      expect(sql).toContain(`'${kind}'`)
    }
  })

  it('maps hosted attachments to objects under RLS with a public read limited to the projection', async () => {
    const sql = await migration('0010_item_attachments.sql')
    expect(sql).toContain('create table cesta.attachment_objects')
    expect(sql).toContain("check (object_key like 'objects/sha256/%')")
    expect(sql).toContain('alter table cesta.attachment_objects force row level security')
    expect(sql).toContain('cesta.can_read_sensitive(project_id, owner_user_id)')
    expect(sql).toContain("public_projection -> 'attachments' @> jsonb_build_array(")
    expect(sql).not.toMatch(/to cesta_worker/u)
  })

  it('renews sessions only through a security-definer function over hashed device keys', async () => {
    const sql = await migration('0011_session_renewal_keys.sql')
    expect(sql).toContain("key_hash text primary key check (key_hash ~ '^[a-f0-9]{64}$')")
    expect(sql).toContain('alter table cesta.session_renewal_keys force row level security')
    expect(sql).toContain('security definer')
    expect(sql).toContain("set search_path = ''")
    expect(sql).toContain("member_user.status = 'active'")
    expect(sql).toContain('revoke all on function cesta.renew_session(')
  })
})
