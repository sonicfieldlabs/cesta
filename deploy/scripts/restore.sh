#!/bin/sh
set -eu

usage() {
  cat >&2 <<'EOF'
Usage: restore.sh BACKUP_BUNDLE EMPTY_OBJECT_DIRECTORY

Required environment:
  PGHOST, PGDATABASE, PGUSER, and optionally PGPORT/PGPASSWORD
  CESTA_RESTORE_CONFIRM=<PGHOST>:<PGPORT>/<PGDATABASE>

The command replaces the target database schema and requires an empty object directory.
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
if [ ! -d "$object_target" ]; then
  echo "Object restore target does not exist: $object_target" >&2
  exit 66
fi
if find "$object_target" -mindepth 1 -maxdepth 1 -print -quit | grep -q .; then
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

if ! grep -qx 'format=cesta-backup-v1' "$manifest"; then
  echo 'Unsupported Cesta backup format.' >&2
  exit 65
fi

(
  cd "$bundle"
  if ! sha256sum database.dump objects.tar.gz MANIFEST | cmp -s - SHA256SUMS; then
    echo 'Backup checksums are missing, incomplete, or do not match the bundle.' >&2
    exit 65
  fi
)
pg_restore --list "$database_dump" >/dev/null

listing_dir="$(mktemp -d)"
trap 'rm -rf -- "$listing_dir"' EXIT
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

psql --dbname="$PGDATABASE" --set=ON_ERROR_STOP=1 <<'SQL'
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
  --clean \
  --if-exists \
  --single-transaction \
  --exit-on-error \
  --no-owner \
  --dbname="$PGDATABASE" \
  "$database_dump"

tar --no-same-owner -xzf "$object_archive" -C "$object_target"

expected_migration="$(sed -n 's/^latest_migration=//p' "$manifest")"
actual_migration="$(psql --dbname="$PGDATABASE" --tuples-only --no-align --set=ON_ERROR_STOP=1 \
  --command 'select version from cesta.schema_migrations order by version desc limit 1')"
if [ "$expected_migration" != 'unknown' ] && [ "$actual_migration" != "$expected_migration" ]; then
  echo "Restored migration mismatch: expected $expected_migration, received $actual_migration" >&2
  exit 65
fi

object_count="$(find "$object_target" -type f | wc -l | tr -d ' ')"
echo "Restored Cesta backup to $target_label with migration $actual_migration and $object_count object files."
