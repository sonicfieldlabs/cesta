create table cesta.audio_assets (
  id uuid primary key,
  workspace_id uuid not null references cesta.workspaces(id) on delete restrict,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  item_id uuid not null references cesta.items(id) on delete cascade,
  role text not null check (
    role in (
      'original', 'preservation_master', 'alternate', 'attachment', 'edited_derivative',
      'web_preview', 'channel_preview', 'excerpt', 'external_reference'
    )
  ),
  source_asset_id uuid references cesta.audio_assets(id) on delete restrict,
  mime_type text not null,
  file_size_bytes bigint not null check (file_size_bytes >= 0),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  duration_ms bigint check (duration_ms is null or duration_ms >= 0),
  sample_rate_hz integer check (sample_rate_hz is null or sample_rate_hz > 0),
  channels integer check (channels is null or channels > 0),
  ingest_status text not null check (
    ingest_status in ('metadata_only', 'selected', 'processing', 'ready', 'error')
  ),
  created_at timestamptz not null
);

create index audio_assets_item_id_idx on cesta.audio_assets (item_id);
create index audio_assets_project_id_idx on cesta.audio_assets (project_id);
create index audio_assets_source_asset_id_idx on cesta.audio_assets (source_asset_id)
where source_asset_id is not null;
create index audio_assets_workspace_sha256_idx on cesta.audio_assets (workspace_id, sha256);

create table cesta.asset_objects (
  asset_id uuid primary key references cesta.audio_assets(id) on delete cascade,
  item_id uuid not null references cesta.items(id) on delete cascade,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  owner_user_id uuid not null references cesta.users(id) on delete restrict,
  object_key text not null check (object_key like 'objects/sha256/%'),
  original_filename text not null,
  embedded_metadata jsonb not null default '{}',
  raw_extraction jsonb not null default '{}',
  unique (object_key, asset_id)
);

create index asset_objects_item_id_idx on cesta.asset_objects (item_id);
create index asset_objects_project_id_idx on cesta.asset_objects (project_id);
create index asset_objects_owner_user_id_idx on cesta.asset_objects (owner_user_id);

create table cesta.uploads (
  id uuid primary key,
  item_id uuid not null references cesta.items(id) on delete cascade,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  created_by_user_id uuid not null references cesta.users(id) on delete restrict,
  original_filename text not null,
  declared_mime_type text not null,
  expected_size_bytes bigint not null check (expected_size_bytes > 0),
  expected_sha256 text not null check (expected_sha256 ~ '^[a-f0-9]{64}$'),
  state text not null check (state in ('pending', 'uploading', 'complete', 'failed', 'expired')),
  created_at timestamptz not null,
  expires_at timestamptz not null,
  completed_asset_id uuid references cesta.audio_assets(id) on delete restrict,
  failure_code text
);

create index uploads_item_id_idx on cesta.uploads (item_id);
create index uploads_project_state_idx on cesta.uploads (project_id, state, created_at);
create index uploads_created_by_user_id_idx on cesta.uploads (created_by_user_id);
create index uploads_expiry_idx on cesta.uploads (expires_at)
where state in ('pending', 'uploading');

create table cesta.upload_parts (
  upload_id uuid not null references cesta.uploads(id) on delete cascade,
  part_number integer not null check (part_number between 1 and 10000),
  object_key text not null check (object_key like 'uploads/%'),
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null,
  primary key (upload_id, part_number)
);

create table cesta.reviews (
  id uuid primary key,
  item_id uuid not null references cesta.items(id) on delete cascade,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  reviewer_user_id uuid not null references cesta.users(id) on delete restrict,
  decision text not null check (decision in ('approved', 'changes_requested')),
  note text,
  created_at timestamptz not null
);

create index reviews_item_created_idx on cesta.reviews (item_id, created_at desc);
create index reviews_project_id_idx on cesta.reviews (project_id);
create index reviews_reviewer_user_id_idx on cesta.reviews (reviewer_user_id);

create table cesta.processing_jobs (
  id uuid primary key,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  type text not null,
  resource_ids uuid[] not null default '{}',
  state text not null check (state in ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  payload jsonb not null default '{}',
  progress jsonb,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  error_code text,
  error_message text,
  tool_versions jsonb not null default '{}',
  output_artifact_ids uuid[] not null default '{}',
  worker_id text,
  created_at timestamptz not null,
  started_at timestamptz,
  completed_at timestamptz
);

create index processing_jobs_project_id_idx on cesta.processing_jobs (project_id, created_at desc);
create index processing_jobs_pending_idx on cesta.processing_jobs (created_at, id)
where state = 'queued';

create table cesta.audit_events (
  id uuid primary key,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  entity_type text not null,
  entity_id uuid not null,
  event_type text not null,
  actor_user_id uuid not null references cesta.users(id) on delete restrict,
  before_value jsonb,
  after_value jsonb,
  occurred_at timestamptz not null
);

create index audit_events_project_occurred_idx
on cesta.audit_events (project_id, occurred_at desc, id);
create index audit_events_entity_idx on cesta.audit_events (entity_type, entity_id, occurred_at desc);
create index audit_events_actor_user_id_idx on cesta.audit_events (actor_user_id);
