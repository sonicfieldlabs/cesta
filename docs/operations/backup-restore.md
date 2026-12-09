# Backup and restore runbook

Milestone 6 treats PostgreSQL data and immutable object bytes as one named recovery bundle. A
bundle is evidence only after its checksums pass and it has been restored into a clean target.

## Backup bundle

The Compose `backup` service creates one bundle per day under the `backup_data` volume:

```text
cesta-YYYYMMDDTHHMMSSZ/
├── database.dump
├── objects.tar.gz
├── MANIFEST
└── SHA256SUMS
```

`database.dump` is a PostgreSQL custom-format archive. `objects.tar.gz` contains the object-store
tree from the same backup run. `MANIFEST` records the format, UTC creation time, database name, and
latest recorded migration. `SHA256SUMS` covers all three files. The service retains 30 days by
default; retention on the single node is not an off-site backup.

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

[`restore.sh`](../../deploy/scripts/restore.sh) is intentionally destructive to the selected
database schema. It proceeds only when all of these conditions hold:

- `PGHOST`, `PGDATABASE`, and `PGUSER` explicitly name the target;
- `CESTA_RESTORE_CONFIRM` exactly matches `<PGHOST>:<PGPORT>/<PGDATABASE>`;
- the bundle format and every SHA-256 checksum pass;
- `pg_restore` can read the database archive;
- the object archive contains no links, special entries, absolute paths, or parent traversal;
- the object restore directory exists and is empty.

The script creates the non-login `cesta_api` and `cesta_worker` roles on a fresh cluster before
restoring row-security policies and grants. It then uses `pg_restore --clean --if-exists
--single-transaction --exit-on-error --no-owner`, extracts objects without preserving archive ownership, and checks the
restored migration against the manifest. This follows PostgreSQL's custom archive and selective
restore model documented for
[`pg_dump`](https://www.postgresql.org/docs/current/app-pgdump.html) and
[`pg_restore`](https://www.postgresql.org/docs/current/app-pgrestore.html).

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
  -e POSTGRES_DB=cesta \
  -e POSTGRES_USER=cesta_owner \
  -e POSTGRES_PASSWORD='<drill-only-password>' \
  postgis/postgis:18-3.6
docker exec cesta-restore-db pg_isready -U cesta_owner -d cesta

docker run --rm \
  --platform linux/amd64 \
  --network cesta-restore-drill \
  -e PGHOST=cesta-restore-db \
  -e PGPORT=5432 \
  -e PGDATABASE=cesta \
  -e PGUSER=cesta_owner \
  -e PGPASSWORD='<drill-only-password>' \
  -e CESTA_RESTORE_CONFIRM=cesta-restore-db:5432/cesta \
  -v "$PWD/deploy/scripts/restore.sh:/opt/cesta/restore.sh:ro" \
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

## Verified development drill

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
