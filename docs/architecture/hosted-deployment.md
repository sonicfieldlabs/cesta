# Hosted single-node deployment

Milestones 5–8 provide an API-first institutional pilot with a static web client, Fastify API,
PostgreSQL/PostGIS, one database-backed worker, a mounted filesystem object store, Caddy, and daily
database/media backups. It is intentionally one node: moving PostgreSQL or objects to managed
services later does not change the hosted workflow interfaces.

## Configuration and first invitation

On a new installation, copy `.env.example` to `.env` once. Replace every placeholder and keep
`.env` outside version control. Preserve an existing configuration.
The database password and bootstrap invitation token should be independently generated secrets.

```bash
cp .env.example .env
openssl rand -base64 48
docker compose config --quiet
docker compose up --build
```

The pinned upstream PostgreSQL 18/PostGIS 3.6 image currently publishes an amd64 manifest. The
Compose profile therefore defaults `CESTA_POSTGIS_PLATFORM` to `linux/amd64`; ARM hosts need Docker
emulation enabled and can override the value when an equivalent native image is available.

`CESTA_SITE_ADDRESS=:80` is the local HTTP profile. Set it to a DNS name such as
`cesta.example.org` only after that name points to the server and ports 80/443 are reachable; Caddy
then manages TLS. PostgreSQL has no published host port in the supplied Compose file.

The API creates one expiring administrator invitation from `CESTA_BOOTSTRAP_EMAIL` and stores only
the configured token's SHA-256. It does not print the token. Accept it once:

```bash
curl --fail-with-body \
  --request POST \
  --header 'content-type: application/json' \
  --data '{"token":"<bootstrap-token>","displayName":"Coordinator","locale":"en"}' \
  http://localhost/api/v1/auth/invitations/accept
```

The response returns the opaque bearer session once. Use it in `Authorization: Bearer <token>`.
After the first administrator accepts, restarts do not recreate the bootstrap invitation.
Coordinators and administrators can create later project invitations through
`POST /api/v1/projects/{projectId}/invitations`.

## Role boundary

| Role          | Primary hosted capabilities                                                           |
| ------------- | ------------------------------------------------------------------------------------- |
| Administrator | Server/project administration, sensitive reads, invitations, review, publication      |
| Coordinator   | Invitations, project-sensitive reads, review, publication                             |
| Facilitator   | Sensitive project review and pre-publication editing                                  |
| Contributor   | Create, upload to, edit, and submit owned drafts                                      |
| Cataloger     | Sensitive metadata access and editing/export preparation                              |
| Viewer        | Reduced permitted records only; no exact geometry, private sidecar, or original bytes |

The API checks these capabilities before a transition. PostgreSQL independently constrains rows
and sensitive tables after the connection applies `SET LOCAL ROLE cesta_api` and a transaction-local
actor ID. The worker similarly uses `cesta_worker`. Migrations, readiness, backups and aggregate
operational counters use the service login outside these application transactions.

## Upload and worker lifecycle

1. A contributor creates a draft Item.
2. The API creates an expiring upload record with expected size, SHA-256, and declared audio type.
3. Ordered binary parts stream to `uploads/…` keys under the mounted object-store root.
4. Completion assembles the parts, checks total bytes and checksum, sniffs WAV, FLAC, MP3, Ogg, or
   M4A/MP4 content, and atomically promotes verified bytes to `objects/sha256/<prefix>/<hash>`.
5. PostgreSQL attaches the original and queues typed jobs in the same transaction.
6. The worker claims supported jobs with `FOR UPDATE SKIP LOCKED`. It validates audio,
   extracts technical metadata, generates previews and waveform peaks and validates the
   sidecar. Explicit render requests create attributed derivatives using FFmpeg and ffprobe.
   The worker verifies the source and stores the output identifier in the same transaction as
   the Item update. A retry can reuse a committed result after a lost acknowledgement.

The worker image includes FFmpeg and ffprobe. Its `CESTA_OBJECT_ROOT` mount is the same writable
object volume used by the API. Job scratch directories live under `TMPDIR=/var/lib/cesta/tmp` on
the `worker_tmp` volume, sized like an upload, and directories older than six hours are removed
when the worker starts; `/tmp` itself is a small tmpfs.
Each claimed attempt has a monotonically increasing number. The worker heartbeats while rendering,
and both job settlement and Item artifact attachment reject an expired attempt. The recipe must
already belong to the queued Item and its source Asset; the worker cannot add an unrelated Asset or
mutate/delete the source.

Original object keys never enter the public projection. `GET /api/v1/assets/{id}/content` resolves
the object only after an owner/staff permission check.

## Attachments

Images and PDFs attach to an Item with
`POST /api/v1/items/{itemId}/attachments?expectedRevision=…&filename=…&mimeType=…` and the file as
an `application/octet-stream` body. The API accepts at most 25 MiB and only JPEG, PNG, WebP and
PDF, recognised from the bytes (the declared type must match). HEIC, GIF, SVG, video and text are
refused. JPEG, PNG and WebP are stored without their EXIF, XMP, IPTC and text blocks, and without
data after the image end, so a photo's GPS position does not reach the server's copy; pixels are
not re-encoded. The stored SHA-256 is that of the cleaned file. PDFs are stored as received.

A new attachment is visible to the Project unless the request sets another visibility. The bytes
are content-addressed like originals and mapped in `cesta.attachment_objects` (migration
`0010_item_attachments.sql`) with the same row-level security as Asset originals.
`GET /api/v1/attachments/{id}/content` streams them after that permission check.
`PATCH` and `DELETE` on `/api/v1/items/{itemId}/attachments/{attachmentId}` change the caption,
alt text, kind, cover flag or visibility, or remove the attachment from the Item (the stored object
is kept). The browser Shared Pool client does not upload attachments yet.

## Cross-origin calls

The web app served by Caddy calls the API on the same origin and needs no configuration. Another
browser origin, such as the desktop app (`tauri://localhost`) or a Cesta web app served elsewhere,
must be listed in `CESTA_CORS_ORIGINS` (comma-separated exact origins). Listed origins get CORS
headers without credentials, since the API uses bearer tokens and no cookies; preflights from any
other origin get `403`.

## Offline shell

The web build includes `manifest.webmanifest` and a service worker, `sw.js`, which Caddy serves
from `/srv` like the other static files. The archive application registers it; public project
pages and embeds do not. On install it stores `index.html` and the hashed files under `/assets/`
(about 1.8 MB), except the map and TensorFlow.js runtimes, which it stores the first time they
load. Navigations go to the network first and fall back to the stored `index.html` offline. It
does not store or answer `/api/` requests, media, map tiles or anything from another origin. A new
deploy installs a new cache, which replaces the old one once every open tab has closed.

## Public read-only surface

Published material is available without a bearer session only through these reduced routes:

```text
GET /api/v1/public/items/{itemId}
GET /api/v1/public/projects/{projectId}
GET /api/v1/public/projects/{projectId}/items
GET /api/v1/public/projects/{projectId}/dataset.json
GET /api/v1/public/projects/{projectId}/items.csv
GET /api/v1/public/projects/{projectId}/locations.geojson
GET /api/v1/public/projects/{projectId}/dataset.zip
GET /api/v1/public/assets/{assetId}/content
GET /api/v1/public/attachments/{attachmentId}/content
```

The first seven routes derive data from the public projection. Migration 0012 also requires
a current Item and template review. Earlier publications need individual review and
republication. Withdrawal returns the server Item to a private draft. Cached responses must
be revalidated, and copies already downloaded remain outside server control.
The attachment route serves only an
attachment whose own visibility is public, on a published, public Item that allows publication,
and does not name the uploaded file. The Asset route admits only a ready
`web_preview` or `excerpt` attached to a published/public Item. Original bytes remain available
only through the authenticated route. PostgreSQL migration `0005_public_exports.sql` repeats this
boundary with partial indexes and RLS policies. The web embed is
`/public/projects/{projectId}`; deployments must route that browser path to the web application and
keep `/api` proxied to Fastify. Authenticated editors create recipes with
`POST /api/v1/items/{itemId}/edit-recipes` and queue a render with
`POST /api/v1/items/{itemId}/edit-recipes/{recipeId}/render`.

Caddy allows microphone capture on the private workstation. Private pages reject framing. To
embed public project pages on another site, set `CESTA_PUBLIC_EMBED_ORIGIN` to that site's exact
HTTPS origin (for example, `https://archive.example.org`). The default non-routable origin allows
same-origin frames only. Public pages never receive microphone permission. Both private and public
Asset routes support single byte ranges for seeking; access checks run before object reads.
Public audio responses require revalidation so the API can apply current publication permissions.

## Migrations and operations

The API applies sorted files from `deploy/postgres/migrations` under an advisory transaction lock.
`schema_migrations` records the SHA-256 of every applied file and rejects rewritten history. The
schema uses PostGIS GiST indexes, full-text/tag GIN indexes, composite and partial operational
indexes, indexed foreign keys, separate secret tables, minimal grants, and RLS.

Useful checks:

```bash
docker compose config --quiet
docker compose ps
curl --fail http://localhost/api/v1/health
curl --fail http://localhost/api/v1/ready
curl --fail http://localhost/api/v1/openapi.json
docker compose exec db psql -U cesta_owner -d cesta -c 'select version, applied_at from cesta.schema_migrations order by version;'
```

Use `health` for liveness. Require `ready` for traffic. It checks the database, all migration
hashes and object storage. Compose also requires recent worker progress. See the
[operations guide](../operations/hosted-qualification.md) for failure drills and metrics.

Use `docker compose logs api worker` for bounded service logs. Tokens, passwords, raw request
bodies, exact geometry, and object keys should not be added to log statements.

## Backups and restore drills

The backup service writes one checksummed bundle containing a PostgreSQL custom-format dump,
compressed referenced objects, an object hash list and a manifest each day into `backup_data`, retaining 30 days
by default. Caddy certificate state, PostgreSQL data, objects, backups, and Caddy configuration each
have distinct named volumes.

A backup is not verified merely because files exist. On a separate disposable host or explicitly
named test Compose project:

1. copy one complete timestamped bundle out of `backup_data` and verify `SHA256SUMS`;
2. create empty PostGIS and object-store volumes;
3. run the guarded restore script only against that disposable database and empty object target;
4. confirm restored migration history, runtime roles, known database records, and object checksums;
5. start API and worker, verify migration history, authenticate a test invitation/session, export a
   known sidecar, stream a permitted original, and confirm a public projection remains reduced;
6. record the tested backup timestamps and application version.

An exported PostgreSQL snapshot supplies both the dump and the reference inventory.
The archive must pass re-extraction and digest checks before publication. Follow the
[recovery runbook](../operations/backup-restore.md) for offline staging, a matched generation
switch and rollback. Do not change one half of the active pair in isolation.

## Current boundary

The archive application uses local repositories even when served by Caddy. Shared Pool is
an explicit metadata client of the authenticated API. Public catalog links use anonymous,
reduced endpoints. Hosted administration, media upload and review workflows remain API-first.
The client does not continuously replicate the workstation. OIDC, S3 multipart signing,
general traffic and quota controls, governed purge and off-site recovery governance need
separate work. Workshop join attempts already have a dedicated limit.
