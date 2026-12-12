# Local use and optional attribution

Cesta's browser and installed desktop applications are account-free. Opening an archive does not
require registration, email, a password, a session, or a server. The previous local administrator
login, profile connections, account roles, and artificial per-account storage quota have been
removed from the shared application UI.

## Attribution is archival metadata

The optional Attribution screen supplies a display name for new records and export snapshots.
Leaving the name blank selects a generic local-contributor name. There is no public profile or
account registration. Existing author, actor, owner, and creator IDs remain in the portable domain
format for backward compatibility and provenance; they are not local access-control credentials.

A fresh installation creates separate local contributor IDs rather than renaming a seed author.
The current attribution record lives in the revisioned local archive document: IndexedDB in the
browser and desktop preview, or SQLite inside the selected native Library. Migration 8 imports
the earlier `sidecars/local-archive.json` once. Later opens can repair this mirror from SQLite. The former
`cesta.ui.attribution.v0.1` browser key is a migration source only. An existing legacy
`cesta.ui.identity.v0.1` record can contribute its selected (or first) profile's archival IDs,
display name, and locale without requiring a session. Email, passwords, usernames, connections,
roles, and quotas are not copied into the new record. The old envelope is retained unchanged for
non-destructive migration; the application no longer authenticates against it. The first selected
native Library may import legacy browser attribution and Workstation data once. Later Libraries
begin with separate local state and attribution.

The web app requires IndexedDB for durable editing and reports an unavailable archive if it cannot
open the store. The native app requires a selected Library before editing. Notes and Scores are
stored alongside Projects and attribution in that Library's atomic local archive document; the envelope
is stored as one revisioned value. Local tabs invalidate stale views. Optional Shared Pool sync
uses a separate hosted identity and does not transfer workstation state.

## Existing archives and history

Removing accounts does not rewrite recorded authorship. Machine-produced and superseded
Listening Records remain immutable evidence; human responses and revisions are additive.
Original asset identity cannot be changed through whole-Item saves. A direct sidecar import
cannot replace an existing non-identical Item, regardless of revision number. Conflicts are
reported while retaining the current archive; a reviewed import-merge UI remains future work.

Optional attribution exports no longer require a username. Existing export envelopes with
user/actor IDs and usernames remain readable. The schema's historical `UserProfile` and
`ownerUserId` names are retained until a separately versioned compatibility migration is designed.

## Local application direction

The account-free web UI is shared with desktop and is the starting point for mobile adaptation.
This is not yet a native mobile build or app-store release. Local preservation, file access,
microphone permissions, suspension/resume, storage capacity, and backup/restore must be qualified
on each target operating system.

Shared Pool sign-in is optional. Invitation and workshop sessions belong to the hosted
workflow. The client stores session details, device keys and sync receipts in the browser or
WebView. They are excluded from workstation backups. See the [workshop guide](../lan-workshop-hosting.md)
for disconnection, revocation and shared-device cleanup.
