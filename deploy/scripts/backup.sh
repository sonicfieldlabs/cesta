#!/bin/sh
set -eu

umask 077
export COPYFILE_DISABLE=1
scripts="$(cd "$(dirname "$0")" && pwd)"

backup_root="${CESTA_BACKUP_ROOT:-/backups}"
object_root="${CESTA_OBJECT_ROOT:-/objects}"
retention_days="${CESTA_BACKUP_RETENTION_DAYS:-30}"
interval_seconds="${CESTA_BACKUP_INTERVAL_SECONDS:-86400}"
run_once="${CESTA_BACKUP_ONCE:-false}"

case "$backup_root" in
  '' | /)
    echo 'CESTA_BACKUP_ROOT must name a dedicated directory.' >&2
    exit 64
    ;;
esac

if [ ! -d "$object_root" ]; then
  echo "Object root does not exist: $object_root" >&2
  exit 66
fi

mkdir -p "$backup_root"

stop_requested=0
active_partial=''

cleanup_partial() {
  if [ -n "$active_partial" ] && [ -d "$active_partial" ]; then
    rm -rf -- "$active_partial"
  fi
}

trap 'stop_requested=1' TERM INT
trap cleanup_partial EXIT

create_backup() {
  bundle_stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  created_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  bundle_name="cesta-$bundle_stamp"
  bundle_final="$backup_root/$bundle_name"
  active_partial="$backup_root/.$bundle_name.$$.partial"

  if [ -e "$bundle_final" ]; then
    echo "Backup bundle already exists: $bundle_final" >&2
    return 1
  fi

  if [ -n "${CESTA_GENERATION:-}" ]; then
    id="$(psql -XqAt -v ON_ERROR_STOP=1 -c 'select id from cesta.restore_identity')"
    test -n "$id" && test "$id" = "$(cat "$object_root/.cesta-restore")" || exit 65
  fi
  mkdir "$active_partial"
  database_dump="$active_partial/database.dump"
  object_archive="$active_partial/objects.tar.gz"

  # The exported snapshot remains valid only while this psql transaction is open.
  (
    cd "$active_partial"
    psql -XqAt -v ON_ERROR_STOP=1 -v refs="$scripts/references.sql" <<'SQL'
begin isolation level repeatable read read only;
select pg_export_snapshot() as snapshot \gset
\setenv CESTA_SNAPSHOT :snapshot
\! pg_dump --format=custom --snapshot="$CESTA_SNAPSHOT" --file=database.dump && touch dump.ok
\o migration
select version from cesta.schema_migrations order by version desc limit 1;
\o OBJECTS
\i :refs
\o
commit;
SQL
    test -f dump.ok
    rm dump.ok
  )
  pg_restore --list "$database_dump" >/dev/null
  latest_migration="$(cat "$active_partial/migration")"
  test -n "$latest_migration"
  index="$active_partial/OBJECTS"
  sh "$scripts/check-objects.sh" "$index"
  cut -c67- "$index" > "$active_partial/list"
  tar -czf "$object_archive" -C "$object_root" -T "$active_partial/list"
  # A concurrent finalization may have removed a part. Never publish a skewed pair.
  mkdir "$active_partial/verify"
  tar --no-same-owner -xzf "$object_archive" -C "$active_partial/verify"
  if [ -n "$(find "$active_partial/verify" ! -type d ! -type f -print -quit)" ]; then
    echo 'Backup contains non-regular objects.' >&2
    exit 65
  fi
  sh "$scripts/check-objects.sh" "$index" "$active_partial/verify"
  rm -rf -- "$active_partial/verify" "$active_partial/list" "$active_partial/migration"

  {
    printf '%s\n' 'format=cesta-backup-v2'
    printf 'created_at=%s\n' "$created_at"
    printf 'database=%s\n' "${PGDATABASE:-unknown}"
    printf 'latest_migration=%s\n' "$latest_migration"
  } > "$active_partial/MANIFEST"

  (
    cd "$active_partial"
    sha256sum database.dump objects.tar.gz MANIFEST OBJECTS > SHA256SUMS
  )

  mv "$active_partial" "$bundle_final"
  active_partial=''
  psql -Xq -v ON_ERROR_STOP=1 -v stamp="$created_at" <<'SQL'
update cesta.operations set backup_at = :'stamp'::timestamptz;
SQL
  echo "Created Cesta backup bundle: $bundle_final"

  find "$backup_root" \
    -mindepth 1 \
    -maxdepth 1 \
    -type d \
    -name 'cesta-20??????T??????Z' \
    -mtime "+$retention_days" \
    -exec rm -rf -- {} \;
}

while [ "$stop_requested" -eq 0 ]; do
  create_backup

  case "$run_once" in
    1 | true | TRUE | yes | YES)
      break
      ;;
  esac

  sleep "$interval_seconds" &
  wait $! || true
done
