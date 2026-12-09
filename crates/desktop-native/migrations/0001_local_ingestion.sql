CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  description TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS library_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  activity_id TEXT,
  owner_user_id TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  visibility TEXT NOT NULL,
  derived_kind TEXT,
  language TEXT NOT NULL,
  sidecar_json TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS items_project_updated_idx
ON items (project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS audio_assets (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  storage_uri TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  container TEXT,
  codec TEXT,
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes >= 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  duration_ms INTEGER,
  sample_rate_hz INTEGER,
  bit_depth INTEGER,
  channels INTEGER,
  channel_layout TEXT,
  embedded_metadata_json TEXT NOT NULL,
  raw_extraction_json TEXT NOT NULL,
  extractor_name TEXT,
  extractor_version TEXT,
  ingest_status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS audio_assets_object_idx
ON audio_assets (sha256, role);

CREATE TABLE IF NOT EXISTS capture_events (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES audio_assets(id) ON DELETE CASCADE,
  started_at_json TEXT,
  location_id TEXT,
  recordist_identity_ids_json TEXT NOT NULL,
  equipment_json TEXT NOT NULL,
  field_context TEXT,
  custom_fields_json TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  resource_ids_json TEXT NOT NULL,
  state TEXT NOT NULL,
  stage TEXT NOT NULL,
  completed_steps INTEGER NOT NULL DEFAULT 0,
  total_steps INTEGER NOT NULL,
  progress_percent REAL NOT NULL DEFAULT 0,
  attempt_count INTEGER NOT NULL DEFAULT 1,
  error_code TEXT,
  error_message TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  tool_versions_json TEXT NOT NULL DEFAULT '{}',
  output_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS jobs_state_created_idx
ON jobs (state, created_at DESC);

CREATE TABLE IF NOT EXISTS derivatives (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  source_asset_id TEXT NOT NULL REFERENCES audio_assets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  relative_uri TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes >= 0),
  tool_name TEXT NOT NULL,
  tool_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (source_asset_id, kind)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  occurred_at TEXT NOT NULL
);

