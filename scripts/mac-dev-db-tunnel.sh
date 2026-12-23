#!/usr/bin/env bash
# Forward Mac localhost:5435 → gizra-dev-postgres on the VPS (127.0.0.1:5435).
# This tunnel is development-only. Do not use mac-db-tunnel.sh / port 5434 for POS onboarding.
set -euo pipefail

HOST="${GIZRA_SSH_HOST:-root@167.233.245.44}"
LOCAL_PORT="${GIZRA_DEV_DB_LOCAL_PORT:-5435}"
REMOTE_BIND="${GIZRA_DEV_DB_REMOTE_BIND:-127.0.0.1:5435}"

echo "Dev DB tunnel: localhost:${LOCAL_PORT} → ${HOST} (${REMOTE_BIND})"
echo "Target container: gizra-dev-postgres"
echo "Refusing production bind 5434."
if [[ "${REMOTE_BIND}" == *":5434" ]]; then
  echo "FAIL: remote bind looks like production Postgres (5434)."
  exit 1
fi
echo "Leave this terminal open. Then set:"
echo "  export SANDBOX_ONBOARDING_DATABASE_URL=postgresql://postgres:PASSWORD@127.0.0.1:${LOCAL_PORT}/gizra_db"
echo ""

exec ssh -N \
  -o ExitOnForwardFailure=yes \
  -o ConnectTimeout=15 \
  -o ServerAliveInterval=30 \
  -o ServerAliveCountMax=3 \
  -L "${LOCAL_PORT}:${REMOTE_BIND}" \
  "$HOST"
