CREATE TABLE IF NOT EXISTS listening_records (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,
  target_asset_id TEXT REFERENCES audio_assets(id) ON DELETE SET NULL,
  target_start_ms INTEGER CHECK (target_start_ms IS NULL OR target_start_ms >= 0),
  target_end_ms INTEGER CHECK (
    target_end_ms IS NULL OR (
      target_end_ms >= 0 AND
      (target_start_ms IS NULL OR target_end_ms >= target_start_ms)
    )
  ),
  author_identity_id TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  title TEXT,
  body TEXT NOT NULL,
  language TEXT NOT NULL,
  listened_at_json TEXT,
  location_id TEXT,
  method TEXT,
  context TEXT,
  visibility TEXT NOT NULL,
  epistemic_summary_json TEXT,
  agent_provenance_json TEXT,
  statements_json TEXT NOT NULL,
  custom_fields_json TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS listening_records_item_updated_idx
ON listening_records (item_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS listening_records_author_date_idx
ON listening_records (author_identity_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  listening_record_id TEXT NOT NULL REFERENCES listening_records(id) ON DELETE CASCADE,
  target_asset_id TEXT NOT NULL REFERENCES audio_assets(id) ON DELETE CASCADE,
  start_ms INTEGER NOT NULL CHECK (start_ms >= 0),
  end_ms INTEGER CHECK (end_ms IS NULL OR end_ms >= start_ms),
  body TEXT NOT NULL,
  motivation TEXT NOT NULL,
  epistemic_status TEXT NOT NULL,
  confidence REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  tags_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS annotations_record_time_idx
ON annotations (listening_record_id, start_ms, end_ms);

