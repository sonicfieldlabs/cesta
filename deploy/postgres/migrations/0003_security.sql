do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cesta_api') then
    create role cesta_api nologin nosuperuser nocreatedb nocreaterole noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'cesta_worker') then
    create role cesta_worker nologin nosuperuser nocreatedb nocreaterole noinherit;
  end if;
  execute format('grant cesta_api, cesta_worker to %I', session_user);
end
$$;

revoke all on schema cesta from public;
revoke all on all tables in schema cesta from public;
revoke all on all functions in schema cesta from public;
alter default privileges in schema cesta revoke execute on functions from public;
grant usage on schema cesta to cesta_api, cesta_worker;

create or replace function cesta.current_user_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select nullif(current_setting('cesta.user_id', true), '')::uuid
$$;

create or replace function cesta.project_role(requested_project_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select membership.role
  from cesta.project_memberships as membership
  where membership.project_id = requested_project_id
    and membership.user_id = cesta.current_user_id()
$$;

create or replace function cesta.is_project_member(requested_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select cesta.project_role(requested_project_id) is not null
$$;

create or replace function cesta.is_project_staff(requested_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    cesta.project_role(requested_project_id) in ('administrator', 'coordinator', 'facilitator', 'cataloger'),
    false
  )
$$;

create or replace function cesta.can_read_sensitive(
  requested_project_id uuid,
  requested_owner_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select cesta.is_project_staff(requested_project_id)
    or requested_owner_user_id = cesta.current_user_id()
$$;

create or replace function cesta.can_read_item(
  requested_project_id uuid,
  requested_owner_user_id uuid,
  requested_visibility text,
  requested_status text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select cesta.can_read_sensitive(requested_project_id, requested_owner_user_id)
    or (
      cesta.is_project_member(requested_project_id)
      and (
        requested_visibility = 'project'
        or (requested_status = 'published' and requested_visibility = 'public')
      )
    )
$$;

create or replace function cesta.can_write_item(
  requested_project_id uuid,
  requested_owner_user_id uuid,
  requested_status text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select cesta.is_project_staff(requested_project_id)
    or (
      cesta.project_role(requested_project_id) = 'contributor'
      and requested_owner_user_id = cesta.current_user_id()
      and requested_status = 'draft'
    )
$$;

create or replace function cesta.can_store_contributor_item(
  requested_project_id uuid,
  requested_owner_user_id uuid,
  requested_status text,
  requested_visibility text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select cesta.is_project_staff(requested_project_id)
    or (
      cesta.project_role(requested_project_id) = 'contributor'
      and requested_owner_user_id = cesta.current_user_id()
      and requested_status in ('draft', 'submitted')
      and requested_visibility <> 'public'
    )
$$;

create or replace function cesta.is_workspace_member(requested_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from cesta.projects as project
    join cesta.project_memberships as membership on membership.project_id = project.id
    where project.workspace_id = requested_workspace_id
      and membership.user_id = cesta.current_user_id()
  )
$$;

create or replace function cesta.authenticate_session(
  requested_token_hash text,
  requested_now timestamptz
)
returns table (
  user_id uuid,
  actor_id uuid,
  workspace_id uuid,
  email text,
  display_name text,
  locale text
)
language sql
stable
security definer
set search_path = ''
as $$
  select users.id, users.actor_id, users.workspace_id, users.email, users.display_name, users.locale
  from cesta.auth_sessions as sessions
  join cesta.users as users on users.id = sessions.user_id
  where sessions.token_hash = requested_token_hash
    and sessions.revoked_at is null
    and sessions.expires_at > requested_now
    and users.status = 'active'
$$;

create or replace function cesta.revoke_session(
  requested_token_hash text,
  requested_revoked_at timestamptz
)
returns void
language sql
security definer
set search_path = ''
as $$
  update cesta.auth_sessions
  set revoked_at = requested_revoked_at
  where token_hash = requested_token_hash and revoked_at is null
$$;

create or replace function cesta.accept_invitation(
  requested_token_hash text,
  requested_display_name text,
  requested_locale text,
  requested_user_id uuid,
  requested_actor_id uuid,
  requested_session_id uuid,
  requested_session_hash text,
  requested_session_expires_at timestamptz,
  requested_accepted_at timestamptz,
  requested_audit_id uuid
)
returns table (
  user_id uuid,
  actor_id uuid,
  workspace_id uuid,
  email text,
  display_name text,
  locale text,
  project_id uuid,
  project_role text,
  session_id uuid,
  session_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation cesta.invitations%rowtype;
  accepted_user cesta.users%rowtype;
begin
  select * into invitation
  from cesta.invitations
  where token_hash = requested_token_hash
  for update;

  if invitation.id is null
    or invitation.accepted_at is not null
    or invitation.expires_at <= requested_accepted_at then
    raise exception 'invalid or expired invitation' using errcode = '22023';
  end if;

  select * into accepted_user
  from cesta.users as existing_user
  where existing_user.workspace_id = invitation.workspace_id
    and existing_user.email = invitation.email
  for update;

  if accepted_user.id is null then
    insert into cesta.users (
      id, workspace_id, actor_id, email, display_name, locale, status, created_at, updated_at
    ) values (
      requested_user_id, invitation.workspace_id, requested_actor_id, invitation.email,
      requested_display_name, requested_locale, 'active', requested_accepted_at, requested_accepted_at
    ) returning * into accepted_user;
  else
    update cesta.users
    set display_name = requested_display_name,
        locale = requested_locale,
        updated_at = requested_accepted_at
    where id = accepted_user.id
    returning * into accepted_user;
  end if;

  insert into cesta.project_memberships (project_id, user_id, role, created_at)
  values (invitation.project_id, accepted_user.id, invitation.role, requested_accepted_at)
  on conflict on constraint project_memberships_pkey do update set role = excluded.role;

  update cesta.projects
  set created_by_user_id = coalesce(created_by_user_id, accepted_user.id),
      updated_at = requested_accepted_at
  where id = invitation.project_id;

  update cesta.invitations
  set accepted_at = requested_accepted_at
  where id = invitation.id;

  insert into cesta.auth_sessions (id, user_id, token_hash, expires_at, created_at)
  values (
    requested_session_id, accepted_user.id, requested_session_hash,
    requested_session_expires_at, requested_accepted_at
  );

  insert into cesta.audit_events (
    id, project_id, entity_type, entity_id, event_type, actor_user_id, after_value, occurred_at
  ) values (
    requested_audit_id, invitation.project_id, 'invitation', invitation.id,
    'invitation.accepted', accepted_user.id,
    jsonb_build_object('projectId', 'urn:uuid:' || invitation.project_id::text, 'userId', 'urn:uuid:' || accepted_user.id::text),
    requested_accepted_at
  );

  return query select
    accepted_user.id,
    accepted_user.actor_id,
    accepted_user.workspace_id,
    accepted_user.email,
    accepted_user.display_name,
    accepted_user.locale,
    invitation.project_id,
    invitation.role,
    requested_session_id,
    requested_session_expires_at;
end
$$;

grant execute on function cesta.authenticate_session(text, timestamptz) to cesta_api;
grant execute on function cesta.revoke_session(text, timestamptz) to cesta_api;
grant execute on function cesta.accept_invitation(
  text, text, text, uuid, uuid, uuid, text, timestamptz, timestamptz, uuid
) to cesta_api;
grant execute on function cesta.current_user_id() to cesta_api, cesta_worker;
grant execute on function cesta.project_role(uuid) to cesta_api;
grant execute on function cesta.is_project_member(uuid) to cesta_api;
grant execute on function cesta.is_project_staff(uuid) to cesta_api;
grant execute on function cesta.can_read_sensitive(uuid, uuid) to cesta_api;
grant execute on function cesta.can_read_item(uuid, uuid, text, text) to cesta_api;
grant execute on function cesta.can_write_item(uuid, uuid, text) to cesta_api;
grant execute on function cesta.can_store_contributor_item(uuid, uuid, text, text) to cesta_api;
grant execute on function cesta.is_workspace_member(uuid) to cesta_api;

revoke all on function cesta.authenticate_session(text, timestamptz) from public;
revoke all on function cesta.revoke_session(text, timestamptz) from public;
revoke all on function cesta.accept_invitation(
  text, text, text, uuid, uuid, uuid, text, timestamptz, timestamptz, uuid
) from public;
revoke all on function cesta.current_user_id() from public;
revoke all on function cesta.project_role(uuid) from public;
revoke all on function cesta.is_project_member(uuid) from public;
revoke all on function cesta.is_project_staff(uuid) from public;
revoke all on function cesta.can_read_sensitive(uuid, uuid) from public;
revoke all on function cesta.can_read_item(uuid, uuid, text, text) from public;
revoke all on function cesta.can_write_item(uuid, uuid, text) from public;
revoke all on function cesta.can_store_contributor_item(uuid, uuid, text, text) from public;
revoke all on function cesta.is_workspace_member(uuid) from public;

grant select on cesta.workspaces, cesta.users, cesta.projects, cesta.project_memberships to cesta_api;
grant select, insert on cesta.invitations to cesta_api;
grant select, insert, update on cesta.items, cesta.item_private_records to cesta_api;
grant select, insert, update, delete on cesta.item_locations, cesta.item_location_secrets to cesta_api;
grant select, insert, update, delete on cesta.audio_assets, cesta.asset_objects to cesta_api;
grant select, insert, update on cesta.uploads, cesta.upload_parts to cesta_api;
grant select, insert on cesta.reviews, cesta.audit_events to cesta_api;
grant select, insert on cesta.processing_jobs to cesta_api;

grant select on cesta.items, cesta.item_private_records, cesta.audio_assets, cesta.asset_objects to cesta_worker;
grant select, update on cesta.processing_jobs to cesta_worker;
grant insert on cesta.audit_events to cesta_worker;

alter table cesta.workspaces enable row level security;
alter table cesta.users enable row level security;
alter table cesta.projects enable row level security;
alter table cesta.project_memberships enable row level security;
alter table cesta.invitations enable row level security;
alter table cesta.items enable row level security;
alter table cesta.item_private_records enable row level security;
alter table cesta.item_locations enable row level security;
alter table cesta.item_location_secrets enable row level security;
alter table cesta.audio_assets enable row level security;
alter table cesta.asset_objects enable row level security;
alter table cesta.uploads enable row level security;
alter table cesta.upload_parts enable row level security;
alter table cesta.reviews enable row level security;
alter table cesta.processing_jobs enable row level security;
alter table cesta.audit_events enable row level security;

alter table cesta.items force row level security;
alter table cesta.item_private_records force row level security;
alter table cesta.item_locations force row level security;
alter table cesta.item_location_secrets force row level security;
alter table cesta.audio_assets force row level security;
alter table cesta.asset_objects force row level security;
alter table cesta.uploads force row level security;
alter table cesta.upload_parts force row level security;
alter table cesta.reviews force row level security;
alter table cesta.processing_jobs force row level security;

create policy workspaces_member_select on cesta.workspaces
for select to cesta_api
using (cesta.is_workspace_member(id));

create policy users_self_or_workspace_select on cesta.users
for select to cesta_api
using (id = cesta.current_user_id() or cesta.is_workspace_member(workspace_id));

create policy projects_member_select on cesta.projects
for select to cesta_api
using (cesta.is_project_member(id));

create policy memberships_self_or_staff_select on cesta.project_memberships
for select to cesta_api
using (user_id = cesta.current_user_id() or cesta.is_project_staff(project_id));

create policy invitations_staff_select on cesta.invitations
for select to cesta_api
using (cesta.project_role(project_id) in ('administrator', 'coordinator'));
create policy invitations_staff_insert on cesta.invitations
for insert to cesta_api
with check (
  invited_by_user_id = cesta.current_user_id()
  and cesta.project_role(project_id) in ('administrator', 'coordinator')
);

create policy items_read on cesta.items
for select to cesta_api
using (
  (status = 'published' and visibility = 'public' and deleted_at is null)
  or cesta.can_read_item(project_id, owner_user_id, visibility, status)
);
create policy items_create on cesta.items
for insert to cesta_api
with check (
  owner_user_id = cesta.current_user_id()
  and coalesce(cesta.project_role(project_id) <> 'viewer', false)
);
create policy items_update on cesta.items
for update to cesta_api
using (cesta.can_write_item(project_id, owner_user_id, status))
with check (cesta.can_store_contributor_item(project_id, owner_user_id, status, visibility));

create policy private_items_sensitive_select on cesta.item_private_records
for select to cesta_api
using (cesta.can_read_sensitive(project_id, owner_user_id));
create policy private_items_sensitive_insert on cesta.item_private_records
for insert to cesta_api
with check (
  cesta.can_store_contributor_item(
    project_id, owner_user_id, aggregate ->> 'status', aggregate ->> 'visibility'
  )
);
create policy private_items_sensitive_update on cesta.item_private_records
for update to cesta_api
using (cesta.can_write_item(project_id, owner_user_id, aggregate ->> 'status'))
with check (
  cesta.can_store_contributor_item(
    project_id, owner_user_id, aggregate ->> 'status', aggregate ->> 'visibility'
  )
);
create policy private_items_sensitive_delete on cesta.item_private_records
for delete to cesta_api
using (cesta.is_project_staff(project_id));
create policy private_items_worker_select on cesta.item_private_records
for select to cesta_worker using (true);

create policy locations_read on cesta.item_locations
for select to cesta_api
using (
  exists (
    select 1 from cesta.items
    where items.id = item_locations.item_id
  )
);
create policy locations_write on cesta.item_locations
for all to cesta_api
using (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = item_locations.item_id)
)
with check (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = item_locations.item_id)
);

create policy location_secrets_sensitive_select on cesta.item_location_secrets
for select to cesta_api
using (cesta.can_read_sensitive(project_id, owner_user_id));
create policy location_secrets_sensitive_write on cesta.item_location_secrets
for all to cesta_api
using (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = item_location_secrets.item_id)
)
with check (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = item_location_secrets.item_id)
);

create policy audio_assets_read on cesta.audio_assets
for select to cesta_api
using (
  cesta.is_project_member(project_id)
  and exists (select 1 from cesta.items where items.id = audio_assets.item_id)
);
create policy audio_assets_write on cesta.audio_assets
for all to cesta_api
using (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = audio_assets.item_id)
)
with check (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = audio_assets.item_id)
);
create policy audio_assets_worker_select on cesta.audio_assets
for select to cesta_worker using (true);

create policy asset_objects_sensitive_select on cesta.asset_objects
for select to cesta_api
using (cesta.can_read_sensitive(project_id, owner_user_id));
create policy asset_objects_sensitive_write on cesta.asset_objects
for all to cesta_api
using (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = asset_objects.item_id)
)
with check (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = asset_objects.item_id)
);
create policy asset_objects_worker_select on cesta.asset_objects
for select to cesta_worker using (true);

create policy uploads_sensitive_select on cesta.uploads
for select to cesta_api
using (cesta.can_read_sensitive(project_id, created_by_user_id));
create policy uploads_sensitive_write on cesta.uploads
for all to cesta_api
using (
  cesta.is_project_staff(project_id)
  or (
    created_by_user_id = cesta.current_user_id()
    and exists (
      select 1 from cesta.items
      where items.id = uploads.item_id and items.status = 'draft'
    )
  )
)
with check (
  cesta.is_project_staff(project_id)
  or (
    created_by_user_id = cesta.current_user_id()
    and exists (
      select 1 from cesta.items
      where items.id = uploads.item_id and items.status = 'draft'
    )
  )
);
create policy upload_parts_sensitive on cesta.upload_parts
for all to cesta_api
using (
  exists (select 1 from cesta.uploads where uploads.id = upload_parts.upload_id)
)
with check (
  exists (select 1 from cesta.uploads where uploads.id = upload_parts.upload_id)
);

create policy reviews_member_select on cesta.reviews
for select to cesta_api
using (cesta.is_project_member(project_id));
create policy reviews_staff_insert on cesta.reviews
for insert to cesta_api
with check (reviewer_user_id = cesta.current_user_id() and cesta.is_project_staff(project_id));

create policy jobs_member_select on cesta.processing_jobs
for select to cesta_api
using (cesta.is_project_member(project_id));
create policy jobs_sensitive_insert on cesta.processing_jobs
for insert to cesta_api
with check (cesta.is_project_member(project_id));
create policy jobs_worker_select on cesta.processing_jobs
for select to cesta_worker using (true);
create policy jobs_worker_update on cesta.processing_jobs
for update to cesta_worker using (true) with check (true);

create policy audit_staff_select on cesta.audit_events
for select to cesta_api
using (cesta.is_project_staff(project_id));
create policy audit_actor_insert on cesta.audit_events
for insert to cesta_api
with check (actor_user_id = cesta.current_user_id() and cesta.is_project_member(project_id));
create policy audit_worker_insert on cesta.audit_events
for insert to cesta_worker with check (true);
