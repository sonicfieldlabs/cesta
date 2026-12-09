-- Session renewal for invited members (Phase 4). A member who signed in with an invitation can
-- register a random per-device key; the key (stored only as a SHA-256 hash) later issues a new
-- 12-hour session without a new invitation. A key expires 30 days after its last use, and stops
-- working when it is revoked, when the user is disabled, or when the Project membership ends.

create table cesta.session_renewal_keys (
  key_hash text primary key check (key_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid not null references cesta.users(id) on delete cascade,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  created_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > created_at),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index session_renewal_keys_user_id_idx on cesta.session_renewal_keys (user_id);
create index session_renewal_keys_project_id_idx on cesta.session_renewal_keys (project_id);

alter table cesta.session_renewal_keys enable row level security;
alter table cesta.session_renewal_keys force row level security;

-- Members manage only their own keys; renewal itself goes through cesta.renew_session.
grant select, insert on cesta.session_renewal_keys to cesta_api;
grant update (expires_at, revoked_at) on cesta.session_renewal_keys to cesta_api;

create policy session_renewal_keys_own_select on cesta.session_renewal_keys
for select to cesta_api
using (user_id = cesta.current_user_id());

create policy session_renewal_keys_own_insert on cesta.session_renewal_keys
for insert to cesta_api
with check (
  user_id = cesta.current_user_id()
  and cesta.is_project_member(project_id)
  and revoked_at is null
);

create policy session_renewal_keys_own_update on cesta.session_renewal_keys
for update to cesta_api
using (user_id = cesta.current_user_id())
with check (user_id = cesta.current_user_id());

create or replace function cesta.renew_session(
  requested_key_hash text,
  requested_session_id uuid,
  requested_session_hash text,
  requested_session_expires_at timestamptz,
  requested_key_expires_at timestamptz,
  requested_renewed_at timestamptz,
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
  renewal cesta.session_renewal_keys%rowtype;
  renewed_user cesta.users%rowtype;
  member_role text;
begin
  select * into renewal
  from cesta.session_renewal_keys as renewal_key
  where renewal_key.key_hash = requested_key_hash
  for update;

  if renewal.key_hash is null
    or renewal.revoked_at is not null
    or renewal.expires_at <= requested_renewed_at then
    raise exception 'renewal key not valid' using errcode = 'CR401';
  end if;

  select * into renewed_user
  from cesta.users as member_user
  where member_user.id = renewal.user_id
    and member_user.status = 'active';
  if renewed_user.id is null then
    raise exception 'renewal key not valid' using errcode = 'CR401';
  end if;

  select membership.role into member_role
  from cesta.project_memberships as membership
  where membership.project_id = renewal.project_id
    and membership.user_id = renewal.user_id;
  if member_role is null then
    raise exception 'renewal key not valid' using errcode = 'CR401';
  end if;

  update cesta.session_renewal_keys as renewal_key
  set last_used_at = requested_renewed_at,
      expires_at = greatest(renewal_key.expires_at, requested_key_expires_at)
  where renewal_key.key_hash = requested_key_hash;

  insert into cesta.auth_sessions (id, user_id, token_hash, expires_at, created_at)
  values (
    requested_session_id, renewed_user.id, requested_session_hash,
    requested_session_expires_at, requested_renewed_at
  );

  insert into cesta.audit_events (
    id, project_id, entity_type, entity_id, event_type, actor_user_id, after_value, occurred_at
  ) values (
    requested_audit_id, renewal.project_id, 'project', renewal.project_id, 'session.renewed',
    renewed_user.id, jsonb_build_object('sessionId', requested_session_id), requested_renewed_at
  );

  return query
  select
    renewed_user.id,
    renewed_user.actor_id,
    renewed_user.workspace_id,
    renewed_user.email,
    renewed_user.display_name,
    renewed_user.locale,
    renewal.project_id,
    member_role,
    requested_session_id,
    requested_session_expires_at;
end;
$$;

revoke all on function cesta.renew_session(
  text, uuid, text, timestamptz, timestamptz, timestamptz, uuid
) from public;
grant execute on function cesta.renew_session(
  text, uuid, text, timestamptz, timestamptz, timestamptz, uuid
) to cesta_api;
