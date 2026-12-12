# Backup and restore runbook

Treat PostgreSQL data and referenced media as one recovery unit. Verify each bundle on a
fresh offline target before switching. Preserve the old database and object volume for rollback.

## Backup bundle

The Compose `backup` service creates one bundle per day under the `backup_data` volume:

```text
cesta-YYYYMMDDTHHMMSSZ/
├── database.dump
├── objects.tar.gz
├── OBJECTS
├── MANIFEST
└── SHA256SUMS
```

The v2 bundle uses an exported PostgreSQL snapshot for both `database.dump` and the ordered
`OBJECTS` checksum list. That list covers stored audio, previews, edits, waveform data,
attachments and pending upload parts. Unreferenced objects are omitted. A concurrent deletion
or a checksum mismatch fails the run before publication. Retry after the upload finishes.
Allow space for a temporary uncompressed verification copy alongside the archive.
`MANIFEST` records creation time, database name and migration. `SHA256SUMS` covers all four
files. Keep the backup root private and separate from object storage. The default 30 days
of local retention still require an independent off-site copy.

Create an additional bundle without waiting for the daily interval:

```bash
docker compose run --rm -e CESTA_BACKUP_ONCE=true backup
```

List and verify a selected bundle before copying it off the host:

```bash
docker compose exec backup find /backups -mindepth 1 -maxdepth 1 -type d -name 'cesta-*' -print
docker compose exec backup sh -c \
  'cd /backups/cesta-YYYYMMDDTHHMMSSZ && sha256sum --check SHA256SUMS'
```

Keep at least one encrypted copy on a separately administered system. Access to a bundle implies
access to private records, exact locations, authentication state, raw extractor evidence, and
original media.

## Restore safety contract

Use [restore.sh](../../deploy/scripts/restore.sh) only with a trusted backup from your own
system. Checksums detect damage but do not authenticate a database dump. Supply the explicit
host, role, database and a matching `CESTA_RESTORE_CONFIRM`. Use a fresh database created
from `template0` and an empty dedicated object volume. The script refuses an existing Cesta
schema, checks archive entry types and paths, extracts objects first and verifies v2 media.
It loads PostgreSQL in one transaction, recomputes the reference list from the restored
database and verifies every referenced hash before creating a matching restore identifier
in both targets. Older v1 bundles have no original reference list. Treat their post-restore
checks as partial evidence and verify the expected source inventory independently.

Discard a failed staging pair and use new empty targets. Never expose a partially restored
service. Keep the old installation intact until the recovered Library is accepted.

## Disposable restore drill

Never make the production database the first target for a backup. Copy a selected bundle into a
local drill directory and restore it to an explicitly named, disposable PostGIS container:

```bash
bundle=cesta-YYYYMMDDTHHMMSSZ
mkdir -p ".restore-drill/$bundle" .restore-drill/objects
docker compose cp "backup:/backups/$bundle/." ".restore-drill/$bundle"

docker network create cesta-restore-drill
docker run -d \
  --platform linux/amd64 \
  --name cesta-restore-db \
  --network cesta-restore-drill \
  -e POSTGRES_DB=postgres \
  -e POSTGRES_USER=cesta_owner \
  -e POSTGRES_PASSWORD='<drill-only-password>' \
  postgis/postgis:18-3.6
docker exec cesta-restore-db pg_isready -h localhost -U cesta_owner -d postgres
docker exec cesta-restore-db createdb -U cesta_owner -T template0 cesta

docker run --rm \
  --platform linux/amd64 \
  --network cesta-restore-drill \
  -e PGHOST=cesta-restore-db \
  -e PGPORT=5432 \
  -e PGDATABASE=cesta \
  -e PGUSER=cesta_owner \
  -e PGPASSWORD='<drill-only-password>' \
  -e CESTA_RESTORE_CONFIRM=cesta-restore-db:5432/cesta \
  -v "$PWD/deploy/scripts:/opt/cesta:ro" \
  -v "$PWD/.restore-drill/$bundle:/backup:ro" \
  -v "$PWD/.restore-drill/objects:/objects" \
  postgis/postgis:18-3.6 \
  sh /opt/cesta/restore.sh /backup /objects
```

Wait for `pg_isready` to succeed consistently during scripted drills: a newly initialized
PostgreSQL container briefly starts and stops an initialization server before its durable server
is ready.

Validate at minimum:

```bash
docker exec cesta-restore-db psql -U cesta_owner -d cesta -c \
  'select version, applied_at from cesta.schema_migrations order by version;'
docker exec cesta-restore-db psql -U cesta_owner -d cesta -c \
  "select pg_has_role(session_user, 'cesta_api', 'member'), pg_has_role(session_user, 'cesta_worker', 'member');"
```

Also compare a known Item and original checksum, start the API and worker against the restored
database/object directory, authenticate a test session, export a private sidecar, stream a
permitted original, and confirm that a public response remains reduced. Record the bundle name,
application revision, operator, target, checks performed, and result. Stop and remove the named
container and network after retaining the drill evidence.

## Compose cutover and rollback

Choose a unique suffix such as `_drill` for a fresh pair. The default project is `cesta`.
The suffix selects both `cesta_drill` and `cesta_object_data_drill`. Replace the volume prefix
if the Compose project name differs. Create the staging targets on the same isolated node.
Use a trusted, explicitly named bundle. The bundled API and worker run as UID 1000.

```bash
docker compose exec -T db createdb -U cesta_owner -T template0 cesta_drill
docker compose run --rm --no-deps --entrypoint sh \
  -v cesta_object_data_drill:/restore \
  -e PGDATABASE=cesta_drill -e CESTA_RESTORE_CONFIRM=db:5432/cesta_drill \
  backup -ec 'sh /opt/cesta/restore.sh /backups/cesta-YYYYMMDDTHHMMSSZ /restore && chown -R 1000:1000 /restore'
```

Keep traffic blocked. Stop `web worker api backup` before switching. Preserve the previous
environment file and replace it atomically with one setting `CESTA_GENERATION=_drill`.
Check that the shell does not override this value. Recreate the four services together with
`docker compose up -d --force-recreate --no-deps api worker backup web`. The new generation
requires the matching restore identifier. Inspect readiness, sign-in, sidecars, playback,
hashes and public access before admitting writes. A restarted worker can resume queued jobs.
Account for any writes newer than the backup before reopening the service.

To roll back, stop the same four services, restore the prior environment file (empty suffix
for the original pair), recreate the four services and repeat the checks. Do not delete
volumes or drop either database. Keep the appropriate application version for each schema.

## Earlier development drill

On 2026-08-10, the Milestone 6 scripts were exercised from a migrated PostgreSQL 18/PostGIS 3.6
source into a second clean PostgreSQL 18/PostGIS 3.6 container. The drill verified:

- all bundle checksums before mutation;
- restored migration `0004_batch_project_readiness.sql`;
- a known database probe value, `milestone-6-restored`;
- membership in both restricted runtime roles;
- one restored immutable object with SHA-256
  `bb2a91d1d22e0289b7e46663dfb9e9ed2cd665b8411c72bda1c0f94abc567702`.

The disposable containers, network, test object, and backup bundle were removed after the drill.
This verifies the repository recovery mechanism; it does not substitute for recurring drills of
an institution's real encrypted, off-site backups.
