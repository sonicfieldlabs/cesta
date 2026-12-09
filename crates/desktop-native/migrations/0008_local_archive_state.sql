-- SQLite is authoritative for archive metadata and atomic Project restoration.
CREATE TABLE IF NOT EXISTS local_archive_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  document TEXT
);
