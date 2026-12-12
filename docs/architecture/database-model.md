# Database model review through Milestone 8

Milestone 2 implements the local ingestion subset of the reviewed normalized model in SQLite.
Milestone 3 adds normalized Listening Record and Annotation persistence while retaining the JSON
sidecar as the portable aggregate. Milestone 4 adds normalized Location rows and separate exact
and public spatial indexes. The broader model below remains the forward contract for later
milestones. Milestone 5 implements the hosted authorization, upload, spatial, job, and audit subset
in PostgreSQL/PostGIS. Milestone 6 adds persisted local retry requests and hosted Project Template,
Activity, incomplete-record, bulk-update, and failed-job retry paths. Milestone 8 adds normalized
recipe identity/version lineage and explicit derivative-to-source/recipe relationships locally and
in the hosted profile.

Implemented local tables: `schema_migrations`, `library_state`, `items`, `audio_assets`,
`capture_events`, `listening_records`, `annotations`, `locations`, `location_exact_rtree`,
`location_public_rtree`, `derivatives`, `jobs`, and `audit_events`. Migration 4 adds the original
ingest request and retry parent to jobs, allowing a failed attempt to be retried without guessing
its inputs. Migration 5 adds `edit_recipes` and source/recipe lineage columns on audio assets.
Normalized rows support recovery and local operational queries. SQLite enables foreign keys, WAL
journaling, and full synchronous durability on every connection.

Core tables: `workspaces`, `users`, `workspace_memberships`, `projects`,
`project_memberships`, `activities`, `activity_participants`, `items`, `item_contributors`,
`audio_assets`, `capture_events`, `listening_records`, `annotations`, `locations`,
`location_links`, `tags`, `item_tags`, `rights_records`, `consent_records`, `edit_recipes`,
`derivatives`, `jobs`, `audit_events`, `metadata_templates`, and `schema_migrations`.

Normalized columns are required for authorization, filtering, joining, sorting, stable IDs,
revisions, visibility, date roles, and geometry bounding boxes. Project-specific fields use
validated JSON, never unrestricted entity-attribute-value rows. SQLite uses R-Tree for spatial
candidate queries; the hosted profile uses PostgreSQL full-text search and PostGIS.

Key guards:

- A submitted, reviewed, published, or archived Item has at least one Audio Asset or Listening
  Record.
- An original Audio Asset has a checksum and is immutable.
- Technical metadata belongs to the Asset; Listening text belongs to a Listening Record.
- Each Annotation remains linked to one Listening Record and one Audio Asset with a non-negative,
  ordered time range.
- Capture, listening, and publication locations are separate role-bearing assertions.
- Public geometry never replaces exact geometry.
- Hidden locations never enter the public R-Tree; generalized geometry enters only the public
  R-Tree.
- Every optimistic update checks the expected revision.
- Important publication, rights, location, and deletion changes produce audit events.
- Draft Items may remain incomplete; the active Project Template is enforced when an Item enters
  submission or publication readiness.
- Activity inheritance and bulk edits retain source-specific provenance and optimistic revisions.
- Every edit recipe targets an existing source Asset on the same Item; a successor keeps the same
  source and points to the preceding recipe version.
- Every edited derivative points to an existing source Asset and recipe, while retaining its own
  checksum, technical metadata, and renderer evidence.

The first migration lives at `crates/desktop-native/migrations/0001_local_ingestion.sql`; the
Listening Record and Annotation tables are added by
`crates/desktop-native/migrations/0002_listening_records.sql`. Normalized locations and their two
R-Tree indexes are added by `crates/desktop-native/migrations/0003_spatial_index.sql`. Retained
requests and retry lineage are added by `crates/desktop-native/migrations/0004_batch_jobs.sql`.
Versioned recipes and edited-derivative lineage are added by
`crates/desktop-native/migrations/0005_audio_editing.sql`. Migrations 6 and 7 cover per-Item
Asset identity and listening authorship. Migration 8 makes SQLite authoritative for the
revisioned archive document, including attribution, Projects, Notes and scores. The JSON mirror
is recoverable. See [closed-folder restore](local-backup-restore.md#desktop).

A native viewport query starts at the scope-specific R-Tree, joins only matching Location and Item
rows, and applies role, geometry-type, and text filters in SQLite. The UI then rechecks the returned
point, line, polygon, or multipolygon against the precise viewport before rendering it. Existing
sidecars are backfilled into the normalized spatial tables when migration 3 is first applied.

FTS5 and destructive deletion workflows remain unclaimed. Hosted authorization and PostGIS begin
with the Milestone 5 schema below.

Hosted tables: `workspaces`, `users`, `projects`, `project_memberships`, `invitations`,
`auth_sessions`, `items`, `item_private_records`, `item_locations`, `item_location_secrets`,
`audio_assets`, `asset_objects`, `attachment_objects`, `uploads`, `upload_parts`, `reviews`,
`processing_jobs`, `audit_events`, `metadata_templates`, `activities`, `workshop_codes`,
`workshop_participants`, `session_renewal_keys`, and `schema_migrations`.

Migration `0008_shared_pool.sql` stores workshop codes and participant device keys as hashes.
`0009_media_derived_kind.sql` lets an Item be media-only. `0010_item_attachments.sql` maps hosted
attachments to their content-addressed objects with the same sensitive-item policy as originals,
plus a public read limited to attachments in a published Item's public projection.
`0011_session_renewal_keys.sql` stores hashed per-device keys that renew an invited member's
session through `cesta.renew_session`. Migration 0012 binds publication to current review.
Migration 0013 stores aggregate backup and checksum metrics in `cesta.operations`. Migration 0014
permits the worker to update technical audio columns and extraction metadata. On staged restore,
`cesta.restore_identity` binds the database to the object volume.

Hosted migration `0006_audio_editing.sql` adds the normalized recipe table, audio source/recipe
foreign keys, API policies, and a deliberately narrow worker write path. The worker may append one
attributed edited derivative and update the corresponding private/public Item projection; it has no
permission to overwrite or delete an original.

The hosted model deliberately splits sensitive values:

- `items.public_projection` contains the reduced API value; `item_private_records.aggregate`
  contains the complete validated domain Item.
- `item_locations.public_geometry` is independently indexed; exact geometry, accuracy, altitude,
  and private notes live in `item_location_secrets` behind a stricter RLS policy.
- `audio_assets` contains filterable technical metadata; the object key, original filename, and raw
  extraction reports live in `asset_objects` behind the sensitive-item policy.
- invitation and session secrets are stored only as SHA-256 hashes of high-entropy opaque tokens.

PostgreSQL uses B-tree composite and partial indexes for project/status/date, active invitations,
pending uploads, queued/failed jobs, and incomplete records; GIN for tags and full text; and GiST
for both public and exact PostGIS geometry. Every foreign-key access path used by joins or cascades
has a corresponding index. Worker claims use one atomic `UPDATE` around `FOR UPDATE SKIP LOCKED`.

Project Templates retain their validated aggregate together with queryable project identity and
revision. Activities retain their aggregate plus project, municipality, author, and revision.
Coordinators manage templates; staff manage Activities and retry failed jobs. Batch metadata saves
run in one PostgreSQL transaction so a revision conflict prevents a partially applied hosted edit.

Application transactions apply `SET LOCAL ROLE cesta_api` or `cesta_worker`. Startup migrations,
readiness checks, aggregate operational counters and backups use the configured service login. Project membership, public
visibility, owner/staff sensitive access, exact geometry, original object references, jobs, and
audit history are then constrained by RLS. Security-definer invitation/session functions expose
only bounded operations and are not executable by `PUBLIC`.

The hosted migrations live under `deploy/postgres/migrations`. Applied filenames and SHA-256
values are recorded so a previously applied migration cannot be silently rewritten. Governed
purge and continuous local/hosted synchronization remain later milestones.
