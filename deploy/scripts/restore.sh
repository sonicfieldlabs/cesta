#!/bin/sh
set -eu
umask 077
scripts="$(cd "$(dirname "$0")" && pwd)"

usage() {
  cat >&2 <<'EOF'
Usage: restore.sh BACKUP_BUNDLE EMPTY_OBJECT_DIRECTORY

Required environment:
  PGHOST, PGDATABASE, PGUSER, and optionally PGPORT/PGPASSWORD
  CESTA_RESTORE_CONFIRM=<PGHOST>:<PGPORT>/<PGDATABASE>

Use a fresh, offline database and an empty, isolated object volume. Never target the active pair.
EOF
}

if [ "$#" -ne 2 ]; then
  usage
  exit 64
fi

: "${PGHOST:?Set PGHOST to the explicit restore target}"
: "${PGDATABASE:?Set PGDATABASE to the explicit restore database}"
: "${PGUSER:?Set PGUSER to a restore-capable role}"

bundle=$1
object_target=$2
target_label="$PGHOST:${PGPORT:-5432}/$PGDATABASE"

if [ "${CESTA_RESTORE_CONFIRM:-}" != "$target_label" ]; then
  echo "Restore confirmation does not match target: $target_label" >&2
  echo "Set CESTA_RESTORE_CONFIRM=$target_label only after verifying the target." >&2
  exit 65
fi

case "$object_target" in
  '' | /)
    echo 'The object restore target must be a dedicated directory.' >&2
    exit 64
    ;;
esac

if [ ! -d "$bundle" ]; then
  echo "Backup bundle does not exist: $bundle" >&2
  exit 66
fi
if [ ! -d "$object_target" ] || [ -L "$object_target" ]; then
  echo "Object restore target does not exist: $object_target" >&2
  exit 66
fi
first_entry="$(find "$object_target" -mindepth 1 -maxdepth 1 -print -quit)"
if [ -n "$first_entry" ]; then
  echo "Object restore target must be empty: $object_target" >&2
  exit 65
fi

database_dump="$bundle/database.dump"
object_archive="$bundle/objects.tar.gz"
manifest="$bundle/MANIFEST"
checksums="$bundle/SHA256SUMS"

for required_file in "$database_dump" "$object_archive" "$manifest" "$checksums"; do
  if [ ! -f "$required_file" ]; then
    echo "Backup bundle is incomplete: $required_file" >&2
    exit 66
  fi
done

case "$PGDATABASE" in
  postgres | template0 | template1 | *[!a-zA-Z0-9_]*)
    echo 'Use a dedicated restore database.' >&2
    exit 65 ;;
esac
if [ "$(psql -XqAt -v ON_ERROR_STOP=1 -c "select count(*) from (
  select oid from pg_namespace where nspname !~ '^pg_' and nspname not in ('information_schema','public')
  union all select oid from pg_class where relnamespace='public'::regnamespace
) objects")" != 0 ]; then
  echo 'Restore database must be fresh.' >&2
  exit 65
fi

if ! grep -Eq '^format=cesta-backup-v[12]$' "$manifest"; then
  echo 'Unsupported Cesta backup format.' >&2
  exit 65
fi

listing_dir="$(mktemp -d)"
trap 'rm -rf -- "$listing_dir"' EXIT
(
  cd "$bundle"
  set -- database.dump objects.tar.gz MANIFEST
  if grep -qx 'format=cesta-backup-v2' MANIFEST; then
    set -- "$@" OBJECTS
  fi
  sha256sum "$@" > "$listing_dir/expected"
  if ! cmp -s "$listing_dir/expected" SHA256SUMS; then
    echo 'Backup checksums are missing, incomplete, or do not match the bundle.' >&2
    exit 65
  fi
)
pg_restore --list "$database_dump" >/dev/null

tar -tvzf "$object_archive" > "$listing_dir/types"
tar -tzf "$object_archive" > "$listing_dir/paths"
if grep -Eq '^[^d-]' "$listing_dir/types"; then
  echo 'Object archive contains a link or special filesystem entry.' >&2
  exit 65
fi
while IFS= read -r entry; do
  case "$entry" in
    /* | .. | ../* | */.. | */../*)
      echo "Unsafe object archive path: $entry" >&2
      exit 65
      ;;
  esac
done < "$listing_dir/paths"

# Complete extraction before touching any schema. Only the offline pair is staged.
tar --no-same-owner -xzf "$object_archive" -C "$object_target"
if grep -qx 'format=cesta-backup-v2' "$manifest"; then
  sh "$scripts/check-objects.sh" "$bundle/OBJECTS" "$object_target"
fi

psql -X --dbname="$PGDATABASE" --set=ON_ERROR_STOP=1 <<'SQL'
do $cesta_restore$
begin
  if not exists (select 1 from pg_roles where rolname = 'cesta_api') then
    create role cesta_api nologin nosuperuser nocreatedb nocreaterole noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'cesta_worker') then
    create role cesta_worker nologin nosuperuser nocreatedb nocreaterole noinherit;
  end if;
  execute format('grant cesta_api, cesta_worker to %I', session_user);
end
$cesta_restore$;
SQL

pg_restore \
  --single-transaction \
  --exit-on-error \
  --no-owner \
  --dbname="$PGDATABASE" \
  "$database_dump"

psql -XqAt -v ON_ERROR_STOP=1 -f "$scripts/references.sql" > "$listing_dir/restored"
if grep -qx 'format=cesta-backup-v2' "$manifest"; then
  cmp "$listing_dir/restored" "$bundle/OBJECTS"
fi
sh "$scripts/check-objects.sh" "$listing_dir/restored" "$object_target"

expected_migration="$(sed -n 's/^latest_migration=//p' "$manifest")"
actual_migration="$(psql -X --dbname="$PGDATABASE" --tuples-only --no-align --set=ON_ERROR_STOP=1 \
  --command 'select version from cesta.schema_migrations order by version desc limit 1')"
if [ "$expected_migration" != 'unknown' ] && [ "$actual_migration" != "$expected_migration" ]; then
  echo "Restored migration mismatch: expected $expected_migration, received $actual_migration" >&2
  exit 65
fi

# The restore identifier is rotated even when the dump came from an earlier recovery.
# Create the volume marker last. The API and worker reject incomplete or mismatched pairs.
psql -XqAt -v ON_ERROR_STOP=1 <<'SQL' > "$listing_dir/identity"
begin;
create table if not exists cesta.restore_identity (id uuid primary key);
truncate cesta.restore_identity;
insert into cesta.restore_identity values (gen_random_uuid()) returning id;
commit;
SQL
test -s "$listing_dir/identity"
cp "$listing_dir/identity" "$object_target/.cesta-restore"
object_count="$(find "$object_target" -type f ! -name .cesta-restore | wc -l | tr -d ' ')"
echo "Restored Cesta backup to $target_label with migration $actual_migration and $object_count object files."
