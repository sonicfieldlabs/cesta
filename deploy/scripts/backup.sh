#!/bin/sh
set -eu

umask 077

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

  mkdir "$active_partial"
  database_dump="$active_partial/database.dump"
  object_archive="$active_partial/objects.tar.gz"

  pg_dump --format=custom --file="$database_dump"
  tar -czf "$object_archive" -C "$object_root" .

  latest_migration="$({
    psql --tuples-only --no-align --command \
      'select version from cesta.schema_migrations order by version desc limit 1' 2>/dev/null
  } || printf '%s' 'unknown')"
  [ -n "$latest_migration" ] || latest_migration='unknown'

  {
    printf '%s\n' 'format=cesta-backup-v1'
    printf 'created_at=%s\n' "$created_at"
    printf 'database=%s\n' "${PGDATABASE:-unknown}"
    printf 'latest_migration=%s\n' "$latest_migration"
  } > "$active_partial/MANIFEST"

  (
    cd "$active_partial"
    sha256sum database.dump objects.tar.gz MANIFEST > SHA256SUMS
  )

  mv "$active_partial" "$bundle_final"
  active_partial=''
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
