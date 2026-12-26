# Local Library backup and restore

[Compare profiles and exports](capabilities.md) · [Guía en español](capabilities.md#dónde-se-guarda-tu-trabajo)

Keep an independent copy of irreplaceable source files. Local archives and recovery exports
may contain names, exact positions and private text. Store them under your own access controls.

## Choose the copy you need

| Copy                 | Contents                                                                                                                                                                                                           | Recovery boundary                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project ZIP          | One Project, its template, Activities, Items and attribution. Complete mode adds available managed audio and Item attachments and refuses missing required media.                                                  | Use the file checklist in Projects. Workstation Notes, scores and preferences are outside the Project.                                                            |
| Browser backup       | All local Items, Projects, templates, Activities, attribution, Notes, scores and runtime, custom exercises, theme, playback and calibration preferences, and managed blobs including unlinked recovery candidates. | External files are listed by ID. Keep them separately. Pool credentials, pending work, browser permissions and recorder recovery takes stay outside the ZIP.      |
| Desktop Library copy | The entire closed folder including SQLite, the local archive, objects, derivatives and sidecars.                                                                                                                   | Copy legacy browser-backed Note attachments into the Library first. Preferences and any other data stored only in the desktop webview need separate preservation. |

## Browser

1. Save recorder takes and finish edits. Close other tabs. In **Settings → Backup and recovery**,
   resolve pending changes and choose **Check stored files**. Keep the private JSON inventory.
   Review missing, external and unlinked IDs before deleting anything.
2. Choose **Download verified backup**. Save `private-cesta-workstation.zip` outside the browser.
   The browser reopens the ZIP and checks record
   dependencies, byte sizes and SHA-256 digests. Use a trusted file from your own backup.
   Verification checks integrity only. The in-memory limits are 512 MiB per file and per ZIP,
   with 1 GiB total uncompressed. A device may run out of memory earlier.
3. Open the same application in a clean browser profile with unchanged starter data. Choose
   **Restore browser backup**, confirm the record counts, then reload and check the inventory,
   playback and Note attachments. Keep the original profile and ZIP until this succeeds.
   The browser backup format is `cesta-browser-backup@1`. Workstation envelopes 0.2 and 0.3
   are readable. The same control accepts a private score ZIP for its referenced materials.
   Use **Projects → Import bundle** for a Project ZIP. Restore each backup into its own clean
   profile. The operation replaces starter data and does not merge archives.
4. After an interruption, **Check interrupted restore** checks the committed records and bytes.
   If the replacement never committed, it restores prior preferences and removes only the
   attempt’s own unreferenced files. Retry from the preserved ZIP. Stop if verification fails.

### Recover records or exercises

A single Item sidecar requires an existing Project in the active workspace. Any Activity must
belong to that Project. An import conflict leaves the source file and saved records intact.
Check the IDs in the source archive. To transfer a whole Project with its managed media, use
a complete Project ZIP and a destination without conflicting IDs.

If an Activity conflict prevents startup, choose **Review original records and IDs**, then
**Download unverified records**. Settings also offers this review for unresolved Item references.
The private JSON includes the readable Items, any quarantined Item data reported by the repository,
the saved archive document when present, and available pending copies. It omits audio, attachment
bytes, preferences and recorder takes. Keep the original profile. This file is for inspection
and cannot be loaded through **Restore browser backup**.

When custom exercises block verification, Study pauses creation, editing, import and deletion.
Listening and JSON export remain available for readable entries only. Use
**Settings → Backup and recovery → Download raw exercises** to save the original text before
changing anything. Keep this unverified text file separately. It contains only the original exercise
list. **Quarantine unreadable exercises** asks for confirmation, preserves a local copy and
leaves the readable entries in Study. If the entire list is unreadable, the active list becomes
empty. Only active exercises go into the verified ZIP. **Undo exercise quarantine** restores the
original list while the retained entries are unchanged. After edits, compare the raw file manually
to preserve newer work.

### Verify the scope before removing anything

Use **Projects → Download file checklist** and compare the verified, external, missing and
mismatched entries with your source files. **Export metadata bundle** omits audio and attachment
bytes. **Export complete bundle (with audio)** checks the managed files for one Project.
Neither includes workstation Notes, scores, custom exercises or preferences. A private browser
backup should contain `archive.json`, `manifest.json` and the declared files under `media/`.
A checksum detects changed bytes. It cannot establish that every external file was included.

On the production web build, let the application finish its first online load. Reopen the restored
Library offline and play a recording stored by you. Check the restored Note attachments and
compare inventories. Demo media and remote tiles can require network access.

### Pending edits, cleanup and reset

A retry writes the current workstation revision. A recovery JSON export preserves a pending
metadata snapshot. Save it before discarding any edits. Only replay when the saved revision
matches and the original writer has stopped. Stale copies remain available for manual comparison.

Deleting a Note queues browser file cleanup with the saved edit. Other references and pending
copies protect the file. Use **Retry file cleanup** after resolving conflicts. An inventory
entry without a reference is a candidate for inspection. It may be the only surviving copy.

**Remove unchanged demo Items** keeps edited and referenced records. A browser reset replaces
the archive with starter data and removes managed browser files, custom exercises and all their
quarantined copies. Save the raw exercise files separately before resetting. Preferences,
recovery takes and conflicted Note drafts remain. Download or explicitly discard those drafts
in Notes before handing a profile to anyone else. They are excluded from the verified ZIP.
If cleanup stops, close other tabs and use **Resume reset** before
adding new material. Desktop reload only reads the selected Library.

## Desktop

Keep `library.json`, `cesta.sqlite`, `sidecars/`, `objects/`, `derivatives/` and hidden files
together. The internal `backups/` folder contains individual recovery copies.

1. In Settings check stored files and copy any legacy Note files into the Library. Confirm that
   the workstation has saved. Finish any audio import or render, then quit Cesta. Do not copy while another Cesta process has the Library open. SQLite uses write-ahead logging, and a live file-by-file copy can mix revisions.
2. Copy the entire Library folder to a different local location. On macOS, `ditto "/path/to/Cesta Library" "/path/to/Cesta Library backup"` preserves the folder contents and metadata. Keep the original untouched.
3. Restore by copying the backup to a **new empty folder**, then choose that folder in Cesta. Do not merge files into an existing Library. Check the Library ID, Item count, a few sidecars, and at least one original audio checksum or playback before relying on the restored copy.

The desktop file check reads managed objects under `objects/sha256`, computes their actual digests
and compares them with the stored references. Review unlinked and damaged objects in the private
inventory. An object may have multiple references or belong to an interrupted operation. The
scan leaves files in place. Keep the backup while investigating any discrepancy.

The native regression opens a copied Library and verifies the Library ID, Item count, original
audio and Note attachment SHA-256 values, sidecar and archive metadata. A file-by-file copy of
a live Library or a partially synced cloud directory can mix different revisions.

SQLite is authoritative for archive metadata and Project imports. Migration 8 reads an existing
`sidecars/local-archive.json` once. Later opens recover the mirror from SQLite and preserve
divergent content in `backups/`. Before the first open with migration 8, retain a closed-folder
backup. To roll back, open the pre-migration copy with the earlier application. Older writers
cannot coordinate the migrated archive table.
