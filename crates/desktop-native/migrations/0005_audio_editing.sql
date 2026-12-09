ALTER TABLE audio_assets ADD COLUMN source_asset_id TEXT REFERENCES audio_assets(id) ON DELETE RESTRICT;
ALTER TABLE audio_assets ADD COLUMN edit_recipe_id TEXT;

CREATE TABLE edit_recipes (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  source_asset_id TEXT NOT NULL REFERENCES audio_assets(id) ON DELETE RESTRICT,
  previous_version_id TEXT REFERENCES edit_recipes(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK (version >= 1),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  recipe_json TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (family_id, version)
);

CREATE INDEX edit_recipes_item_created_idx
ON edit_recipes (item_id, created_at DESC, id);

CREATE INDEX edit_recipes_source_idx
ON edit_recipes (source_asset_id, family_id, version DESC);
