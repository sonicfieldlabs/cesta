CREATE TABLE IF NOT EXISTS locations (
  spatial_id INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  exact_geometry_type TEXT,
  exact_geometry_json TEXT,
  public_geometry_type TEXT,
  public_geometry_json TEXT,
  label TEXT NOT NULL,
  accuracy_m REAL CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
  altitude_m REAL,
  source TEXT NOT NULL,
  privacy TEXT NOT NULL,
  municipality TEXT,
  administrative_area TEXT,
  country_code TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS locations_item_role_idx
ON locations (item_id, role);

CREATE INDEX IF NOT EXISTS locations_role_exact_type_idx
ON locations (role, exact_geometry_type);

CREATE INDEX IF NOT EXISTS locations_role_public_type_idx
ON locations (role, public_geometry_type);

CREATE VIRTUAL TABLE IF NOT EXISTS location_exact_rtree USING rtree(
  spatial_id,
  min_longitude,
  max_longitude,
  min_latitude,
  max_latitude
);

CREATE VIRTUAL TABLE IF NOT EXISTS location_public_rtree USING rtree(
  spatial_id,
  min_longitude,
  max_longitude,
  min_latitude,
  max_latitude
);

CREATE TRIGGER IF NOT EXISTS locations_delete_spatial_indexes
AFTER DELETE ON locations
BEGIN
  DELETE FROM location_exact_rtree WHERE spatial_id = OLD.spatial_id;
  DELETE FROM location_public_rtree WHERE spatial_id = OLD.spatial_id;
END;
