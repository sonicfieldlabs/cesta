-- Shared Pool workshop codes and participants (Phase 2, decision D4).
-- Codes and device keys are stored only as SHA-256 hashes. Joining goes through
-- cesta.join_workshop, which validates the code and its issuer in one transaction.

create table cesta.workshop_codes (
  code_hash text primary key check (code_hash ~ '^[a-f0-9]{64}$'),
  project_id uuid not null references cesta.projects(id) on delete cascade,
  label text check (label is null or length(label) <= 120),
  issued_by_user_id uuid not null references cesta.users(id) on delete cascade,
  max_uses integer not null check (max_uses between 1 and 200),
  uses integer not null default 0 check (uses >= 0 and uses <= max_uses),
  expires_at timestamptz not null,
  created_at timestamptz not null,
  revoked_at timestamptz
);

create index workshop_codes_project_id_idx on cesta.workshop_codes (project_id);
create index workshop_codes_issued_by_user_id_idx on cesta.workshop_codes (issued_by_user_id);

create table cesta.workshop_participants (
  project_id uuid not null references cesta.projects(id) on delete cascade,
  device_key_hash text not null check (device_key_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid not null references cesta.users(id) on delete cascade,
  created_at timestamptz not null,
  last_joined_at timestamptz not null,
  constraint workshop_participants_pkey primary key (project_id, device_key_hash)
);

create index workshop_participants_user_id_idx on cesta.workshop_participants (user_id);

alter table cesta.workshop_codes enable row level security;
alter table cesta.workshop_participants enable row level security;

-- Coordinators issue and revoke codes through the API role; only revoked_at is updatable.
grant select, insert on cesta.workshop_codes to cesta_api;
grant update (revoked_at) on cesta.workshop_codes to cesta_api;

create policy workshop_codes_coordinator_select on cesta.workshop_codes
for select to cesta_api
using (cesta.project_role(project_id) in ('administrator', 'coordinator'));

create policy workshop_codes_coordinator_insert on cesta.workshop_codes
for insert to cesta_api
with check (
  issued_by_user_id = cesta.current_user_id()
  and cesta.project_role(project_id) in ('administrator', 'coordinator')
  and uses = 0
  and revoked_at is null
);

create policy workshop_codes_coordinator_revoke on cesta.workshop_codes
for update to cesta_api
using (cesta.project_role(project_id) in ('administrator', 'coordinator'))
with check (cesta.project_role(project_id) in ('administrator', 'coordinator'));

-- Participants are written only by cesta.join_workshop (security definer); the API role
-- has no direct grant on cesta.workshop_participants.

create or replace function cesta.join_workshop(
  requested_code_hash text,
  requested_device_key_hash text,
  requested_display_name text,
  requested_locale text,
  requested_user_id uuid,
  requested_actor_id uuid,
  requested_email text,
  requested_session_id uuid,
  requested_session_hash text,
  requested_session_expires_at timestamptz,
  requested_joined_at timestamptz,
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
  session_expires_at timestamptz,
  rejoined boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  code cesta.workshop_codes%rowtype;
  issuer_role text;
  project_workspace_id uuid;
  participant_user_id uuid;
  participant_role text;
  joined_user cesta.users%rowtype;
  joined_role text;
  is_rejoin boolean := false;
begin
  select * into code
  from cesta.workshop_codes as workshop_code
  where workshop_code.code_hash = requested_code_hash
  for update;

  if code.code_hash is null or code.revoked_at is not null then
    raise exception 'workshop code not found' using errcode = 'CW404';
  end if;
  if code.expires_at <= requested_joined_at then
    raise exception 'workshop code expired' using errcode = 'CW410';
  end if;

  -- The code is only as good as its issuer: a coordinator who was removed, demoted or
  -- disabled can no longer let people in.
  select membership.role into issuer_role
  from cesta.project_memberships as membership
  join cesta.users as issuer on issuer.id = membership.user_id
  where membership.project_id = code.project_id
    and membership.user_id = code.issued_by_user_id
    and issuer.status = 'active';
  if issuer_role is null or issuer_role not in ('administrator', 'coordinator') then
    raise exception 'workshop code issuer inactive' using errcode = 'CW403';
  end if;

  select project.workspace_id into project_workspace_id
  from cesta.projects as project
  where project.id = code.project_id;

  if requested_device_key_hash is not null then
    select participant.user_id into participant_user_id
    from cesta.workshop_participants as participant
    where participant.project_id = code.project_id
      and participant.device_key_hash = requested_device_key_hash
    for update;
  end if;

  if participant_user_id is not null then
    select membership.role into participant_role
    from cesta.project_memberships as membership
    where membership.project_id = code.project_id
      and membership.user_id = participant_user_id;
  end if;

  if participant_user_id is not null and participant_role is not null then
    update cesta.users as existing_user
    set display_name = requested_display_name,
        locale = requested_locale,
        updated_at = requested_joined_at
    where existing_user.id = participant_user_id
      and existing_user.status = 'active'
    returning * into joined_user;
    if joined_user.id is null then
      raise exception 'workshop participant disabled' using errcode = 'CW401';
    end if;
    update cesta.workshop_participants as participant
    set last_joined_at = requested_joined_at
    where participant.project_id = code.project_id
      and participant.device_key_hash = requested_device_key_hash;
    joined_role := participant_role;
    is_rejoin := true;
  else
    if code.uses >= code.max_uses then
      raise exception 'workshop code exhausted' using errcode = 'CW409';
    end if;
    insert into cesta.users (
      id, workspace_id, actor_id, email, display_name, locale, status, created_at, updated_at
    ) values (
      requested_user_id, project_workspace_id, requested_actor_id, requested_email,
      requested_display_name, requested_locale, 'active', requested_joined_at, requested_joined_at
    ) returning * into joined_user;
    joined_role := 'contributor';
    insert into cesta.project_memberships (project_id, user_id, role, created_at)
    values (code.project_id, joined_user.id, joined_role, requested_joined_at);
    if requested_device_key_hash is not null then
      insert into cesta.workshop_participants (
        project_id, device_key_hash, user_id, created_at, last_joined_at
      ) values (
        code.project_id, requested_device_key_hash, joined_user.id,
        requested_joined_at, requested_joined_at
      )
      on conflict on constraint workshop_participants_pkey do update
      set user_id = excluded.user_id,
          last_joined_at = excluded.last_joined_at;
    end if;
    update cesta.workshop_codes as workshop_code
    set uses = workshop_code.uses + 1
    where workshop_code.code_hash = code.code_hash;
  end if;

  insert into cesta.auth_sessions (id, user_id, token_hash, expires_at, created_at)
  values (
    requested_session_id, joined_user.id, requested_session_hash,
    requested_session_expires_at, requested_joined_at
  );

  insert into cesta.audit_events (
    id, project_id, entity_type, entity_id, event_type, actor_user_id, after_value, occurred_at
  ) values (
    requested_audit_id, code.project_id, 'project', code.project_id, 'workshop.joined',
    joined_user.id,
    jsonb_build_object(
      'userId', 'urn:uuid:' || joined_user.id::text,
      'rejoined', is_rejoin
    ),
    requested_joined_at
  );

  return query select
    joined_user.id,
    joined_user.actor_id,
    joined_user.workspace_id,
    joined_user.email,
    joined_user.display_name,
    joined_user.locale,
    code.project_id,
    joined_role,
    requested_session_id,
    requested_session_expires_at,
    is_rejoin;
end
$$;

revoke all on function cesta.join_workshop(
  text, text, text, text, uuid, uuid, text, uuid, text, timestamptz, timestamptz, uuid
) from public;
grant execute on function cesta.join_workshop(
  text, text, text, text, uuid, uuid, text, uuid, text, timestamptz, timestamptz, uuid
) to cesta_api;
