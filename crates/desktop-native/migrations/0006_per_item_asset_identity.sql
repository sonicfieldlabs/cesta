-- The original audio_assets_object_idx was UNIQUE (sha256, role) across the
-- whole library, so importing the same original into a second Item (or two
-- byte-identical derivatives) failed with an opaque constraint error. The
-- content-addressed object store already deduplicates the bytes; asset rows
-- only need to be unique within their Item.
DROP INDEX IF EXISTS audio_assets_object_idx;

CREATE UNIQUE INDEX IF NOT EXISTS audio_assets_object_idx
ON audio_assets (item_id, sha256, role);
