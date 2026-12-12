#!/bin/sh
set -eu
set -f
extras=${CESTA_CONNECT_ORIGINS:-}
# Caddy expands environment variables before parsing. Accept only exact HTTPS origins.
for origin in $extras; do
  if ! printf '%s\n' "$origin" | grep -Eq '^https://[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?(:[1-9][0-9]{0,4})?$'; then
    echo 'CESTA_CONNECT_ORIGINS requires space-separated exact HTTPS origins.' >&2
    exit 64
  fi
  case "${origin#https://}" in
    *:*) test "${origin##*:}" -le 65535 || exit 64 ;;
  esac
done
# Reconstruct from tokens, excluding control characters and repeated whitespace.
set -- $extras
export CESTA_CONNECT_ORIGINS="$*"
CESTA_PRIVATE_SOURCES="https://tiles.openfreemap.org https://nominatim.openstreetmap.org https://raw.githubusercontent.com $*"
sed "s|</head>|<meta name=\"cesta-connect\" content=\"$CESTA_PRIVATE_SOURCES\"></head>|" /etc/caddy/index.template > /srv/index.html
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
