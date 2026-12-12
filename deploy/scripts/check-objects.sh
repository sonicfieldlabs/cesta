#!/bin/sh
set -eu
# Only database-owned storage keys may reach tar -T or sha256sum -c.
if grep -Evq '^[a-f0-9]{64}  (objects/sha256/[a-f0-9]{2}/[a-f0-9]{64}|uploads/[a-f0-9-]{36}/parts/[0-9]+-[a-f0-9-]{36})$' "$1"; then
  echo "Invalid backup object reference." >&2
  exit 65
fi
if [ "$#" -eq 2 ] && [ -s "$1" ]; then
  (cd "$2" && sha256sum -c - >/dev/null) < "$1"
fi
