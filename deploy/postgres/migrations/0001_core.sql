create extension if not exists postgis;

create schema if not exists cesta;

create table if not exists cesta.schema_migrations (
  version text primary key,
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  applied_at timestamptz not null default now()
);

create table cesta.workspaces (
  id uuid primary key,
  name jsonb not null check (jsonb_typeof(name) = 'object'),
  default_language text not null check (default_language in ('en', 'es')),
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create table cesta.users (
  id uuid primary key,
  workspace_id uuid not null references cesta.workspaces(id) on delete restrict,
  actor_id uuid not null unique,
  email text not null check (email = lower(email)),
  display_name text not null check (length(trim(display_name)) between 2 and 120),
  locale text not null check (locale in ('en', 'es')),
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (workspace_id, email)
);

create index users_workspace_id_idx on cesta.users (workspace_id);

create table cesta.projects (
  id uuid primary key,
  workspace_id uuid not null references cesta.workspaces(id) on delete restrict,
  slug text not null,
  title jsonb not null check (jsonb_typeof(title) = 'object'),
  description jsonb check (description is null or jsonb_typeof(description) = 'object'),
  status text not null check (status in ('active', 'archived')),
  default_language text not null check (default_language in ('en', 'es')),
  default_visibility text not null check (
    default_visibility in ('private', 'project', 'link', 'public', 'restricted')
  ),
  default_location_privacy text not null check (
    default_location_privacy in ('exact', 'blurred', 'area_only', 'hidden')
  ),
  created_by_user_id uuid references cesta.users(id) on delete restrict,
  revision bigint not null check (revision > 0),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (workspace_id, slug)
);

create index projects_workspace_id_idx on cesta.projects (workspace_id);
create index projects_created_by_user_id_idx on cesta.projects (created_by_user_id)
where created_by_user_id is not null;

create table cesta.project_memberships (
  project_id uuid not null references cesta.projects(id) on delete cascade,
  user_id uuid not null references cesta.users(id) on delete cascade,
  role text not null check (
    role in ('administrator', 'coordinator', 'facilitator', 'contributor', 'cataloger', 'viewer')
  ),
  created_at timestamptz not null,
  primary key (project_id, user_id)
);

create index project_memberships_user_project_idx
on cesta.project_memberships (user_id, project_id);

create table cesta.invitations (
  id uuid primary key,
  workspace_id uuid not null references cesta.workspaces(id) on delete cascade,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  email text not null check (email = lower(email)),
  role text not null check (
    role in ('administrator', 'coordinator', 'facilitator', 'contributor', 'cataloger', 'viewer')
  ),
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  invited_by_user_id uuid references cesta.users(id) on delete restrict,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null
);

create index invitations_project_id_idx on cesta.invitations (project_id);
create index invitations_invited_by_user_id_idx on cesta.invitations (invited_by_user_id)
where invited_by_user_id is not null;
create unique index invitations_active_project_email_idx
on cesta.invitations (project_id, email)
where accepted_at is null;

create table cesta.auth_sessions (
  id uuid primary key,
  user_id uuid not null references cesta.users(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  created_at timestamptz not null,
  revoked_at timestamptz
);

create index auth_sessions_user_id_idx on cesta.auth_sessions (user_id);
create index auth_sessions_active_token_idx on cesta.auth_sessions (token_hash, expires_at)
where revoked_at is null;

create table cesta.items (
  id uuid primary key,
  workspace_id uuid not null references cesta.workspaces(id) on delete restrict,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  activity_id uuid,
  owner_user_id uuid not null references cesta.users(id) on delete restrict,
  created_by_user_id uuid not null references cesta.users(id) on delete restrict,
  title text not null check (length(trim(title)) between 1 and 500),
  summary text not null default '',
  status text not null check (status in ('draft', 'submitted', 'reviewed', 'published', 'archived')),
  visibility text not null check (visibility in ('private', 'project', 'link', 'public', 'restricted')),
  derived_kind text check (derived_kind is null or derived_kind in ('recording', 'listening', 'mixed')),
  language text not null check (language in ('en', 'es')),
  tags text[] not null default '{}',
  public_projection jsonb not null check (jsonb_typeof(public_projection) = 'object'),
  revision bigint not null check (revision > 0),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  published_at timestamptz,
  deleted_at timestamptz,
  search_document tsvector generated always as (
    to_tsvector('simple'::regconfig, coalesce(title, '') || ' ' || coalesce(summary, ''))
  ) stored
);

create index items_project_status_updated_idx
on cesta.items (project_id, status, updated_at desc, id)
where deleted_at is null;
create index items_project_visibility_updated_idx
on cesta.items (project_id, visibility, updated_at desc, id)
where deleted_at is null;
create index items_owner_user_id_idx on cesta.items (owner_user_id, updated_at desc)
where deleted_at is null;
create index items_created_by_user_id_idx on cesta.items (created_by_user_id);
create index items_activity_id_idx on cesta.items (activity_id)
where activity_id is not null and deleted_at is null;
create index items_tags_gin_idx on cesta.items using gin (tags);
create index items_search_document_gin_idx on cesta.items using gin (search_document);

create table cesta.item_private_records (
  item_id uuid primary key references cesta.items(id) on delete cascade,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  owner_user_id uuid not null references cesta.users(id) on delete restrict,
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  revision bigint not null check (revision > 0),
  updated_at timestamptz not null
);

create index item_private_records_project_id_idx on cesta.item_private_records (project_id);
create index item_private_records_owner_user_id_idx on cesta.item_private_records (owner_user_id);

create table cesta.item_locations (
  id uuid primary key,
  item_id uuid not null references cesta.items(id) on delete cascade,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  role text not null check (
    role in ('capture', 'listening', 'activity_route', 'representative', 'publication', 'source_described', 'other')
  ),
  label text not null,
  privacy text not null check (privacy in ('exact', 'blurred', 'area_only', 'hidden')),
  source text not null check (source in ('manual', 'device', 'embedded', 'inherited', 'import')),
  public_geometry geometry(Geometry, 4326),
  municipality text,
  administrative_area text,
  country_code text check (country_code is null or length(country_code) = 2),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (item_id, id),
  check (public_geometry is null or (not st_isempty(public_geometry) and st_isvalid(public_geometry))),
  check (privacy <> 'hidden' or public_geometry is null)
);

create index item_locations_item_id_idx on cesta.item_locations (item_id);
create index item_locations_project_role_idx on cesta.item_locations (project_id, role);
create index item_locations_public_geometry_gist_idx
on cesta.item_locations using gist (public_geometry)
where public_geometry is not null;

create table cesta.item_location_secrets (
  location_id uuid primary key references cesta.item_locations(id) on delete cascade,
  item_id uuid not null references cesta.items(id) on delete cascade,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  owner_user_id uuid not null references cesta.users(id) on delete restrict,
  exact_geometry geometry(Geometry, 4326) not null,
  accuracy_m double precision check (accuracy_m is null or accuracy_m >= 0),
  altitude_m double precision,
  notes text,
  updated_at timestamptz not null,
  check (not st_isempty(exact_geometry) and st_isvalid(exact_geometry))
);

create index item_location_secrets_item_id_idx on cesta.item_location_secrets (item_id);
create index item_location_secrets_project_id_idx on cesta.item_location_secrets (project_id);
create index item_location_secrets_exact_geometry_gist_idx
on cesta.item_location_secrets using gist (exact_geometry);
