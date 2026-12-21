#!/usr/bin/env bash
# Production Prisma baseline for brownfield DB (SQL patches, no _prisma_migrations).
#
# DO NOT use full schema.prisma diff on prod — it can DROP tables/indexes and fail on
# duplicates. This script applies each prisma/migrations/*/migration.sql in order,
# ignores benign "already exists" errors, then marks all migrations applied.
#
# Usage (VPS):
#   git pull origin main
#   chmod +x scripts/prod-prisma-baseline-and-catchup.sh
#   ./scripts/prod-prisma-baseline-and-catchup.sh
#   docker restart gizra-backend
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

BACKEND="${BACKEND_CONTAINER:-gizra-backend}"
POSTGRES="${POSTGRES_CONTAINER:-gizra-postgres}"

if ! docker inspect "$POSTGRES" >/dev/null 2>&1; then
  echo "Container $POSTGRES not running."
  exit 1
fi

apply_sql_file() {
  local path="$1"
  local name
  name="$(basename "$(dirname "$path")")"
  echo ""
  echo "=== migration: $name ==="
  # ON_ERROR_STOP=0: keep going (many objects already exist from SQL patches).
  docker exec -i "$POSTGRES" psql -U postgres -d gizra_db -v ON_ERROR_STOP=0 <"$path" 2>&1 |
    grep -E '^ERROR:|^NOTICE:' || true
}

echo "=== 1) Current _prisma_migrations ==="
docker exec "$POSTGRES" psql -U postgres -d gizra_db -c \
  "SELECT COUNT(*)::int AS applied FROM _prisma_migrations;" 2>/dev/null ||
  echo "(no _prisma_migrations yet — will be created by migrate resolve)"

echo ""
echo "=== 2) Apply migration SQL files (sorted) ==="
mapfile -t FILES < <(find "$ROOT/prisma/migrations" -name migration.sql | sort)
if [[ ${#FILES[@]} -eq 0 ]]; then
  echo "No migration.sql files under prisma/migrations"
  exit 1
fi
for f in "${FILES[@]}"; do
  apply_sql_file "$f"
done

if [[ ! -d "$ROOT/prisma/migrations" ]] || ! docker inspect "$BACKEND" >/dev/null 2>&1; then
  echo "WARN: $BACKEND not running — skip migrate resolve (run resolve after backend is up)."
else
  echo ""
  echo "=== 3) Mark all migrations as applied (baseline) ==="
  for dir in "$ROOT"/prisma/migrations/*/; do
    name="$(basename "$dir")"
    [[ -f "$dir/migration.sql" ]] || continue
    docker exec "$BACKEND" npx prisma migrate resolve --applied "$name" 2>/dev/null || true
  done
  echo ""
  docker exec "$BACKEND" npx prisma migrate status || true
fi

echo ""
echo "=== 4) Spot-check ==="
docker exec "$POSTGRES" psql -U postgres -d gizra_db -c \
  "SELECT to_regclass('public.promo_studio_ad_packages') AS packages,
          to_regclass('public.dm_operational_restrictions') AS dm_restrictions,
          to_regclass('public.hyp_payment_events') AS hyp_events,
          to_regclass('public.checkout_idempotency_keys') AS checkout_idem;"

docker exec "$POSTGRES" psql -U postgres -d gizra_db -c \
  "SELECT slug, name, credits FROM promo_studio_ad_packages ORDER BY sort_order;" 2>/dev/null ||
  echo "(promo_studio_ad_packages missing or empty — re-run phase5 migration SQL)"

echo ""
echo "Done. docker restart $BACKEND && curl -s http://127.0.0.1:3002/api/health/db"