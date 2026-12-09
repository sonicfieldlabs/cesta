# Local Library backup and restore

A Cesta Library is one portable folder. Its `library.json`, `cesta.sqlite` database, `sidecars/`, `objects/`, `derivatives/`, and local archive state belong together. The `backups/` folder inside it holds recovery copies made by individual operations; it is **not** a backup of the whole Library.

For a macOS desktop Library, use a **cold copy**:

1. Finish any audio import or render, then quit Cesta. Do not copy while another Cesta process has the Library open. SQLite uses write-ahead logging, and a live file-by-file copy can mix revisions.
2. Copy the entire Library folder to a different local location. On macOS, `ditto "/path/to/Cesta Library" "/path/to/Cesta Library backup"` preserves the folder contents and metadata. Keep the original untouched.
3. Restore by copying the backup to a **new empty folder**, then choose that folder in Cesta. Do not merge files into an existing Library. Check the Library ID, Item count, a few sidecars, and at least one original audio checksum or playback before relying on the restored copy.

The native regression test performs that closed-folder copy with an ingested original and local archive metadata, opens the copy as a Library, and verifies the Library ID, Item count, original SHA-256, and sidecar/state content. It does not prove that an interrupted live copy, a partially synced cloud folder, or damaged storage is recoverable. An in-app snapshot/restore flow would need to coordinate all writers and use SQLite's backup API before it could promise a live backup.

Keep backup copies under your own access controls. Cesta does not upload them or require an account.

Archive metadata and Project bundle imports use SQLite as the authoritative store. Migration 8
imports an existing `sidecars/local-archive.json` once; later opens recover that mirror from SQLite
and preserve divergent content in `backups/`. A Project bundle is a metadata interchange file,
not a full Library backup: keep originals and derivatives with the complete folder copy.

Before the first open with migration 8, retain a closed-folder backup. Rollback uses that pre-migration copy with the older application; do not use an older writer against the migrated Library, because it does not coordinate the authoritative archive table. Project bundle import does not copy or replace the original audio objects.
