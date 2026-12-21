#!/usr/bin/env bash
# One-time (or rare) production Postgres catch-up when:
#   - prisma migrate deploy fails with P3005 (non-empty DB, no Prisma history), OR
#   - new tables missing (promo_studio_*, dm_*, wallet_credit_buckets, hyp_native_wallet_attempts).
#
# Safe approach: diff current DB → schema.prisma, apply only missing DDL, then mark all
# migrations as applied so future `prisma migrate deploy` works.
#
# Run on the VPS from repo root (after `git pull`):
#   chmod +x scripts/prod-prisma-baseline-and-catchup.sh
#   ./scripts/prod-prisma-baseline-and-catchup.sh
#
# Requires: gizra-backend + gizra-postgres containers up, .env + .env.compose prepared.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

BACKEND="${BACKEND_CONTAINER:-gizra-backend}"
POSTGRES="${POSTGRES_CONTAINER:-gizra-postgres}"

if ! docker inspect "$BACKEND" >/dev/null 2>&1; then
  echo "Container $BACKEND not running. Start stack first (npm run deploy:server)."
  exit 1
fi

echo "=== 1) Migration history in DB ==="
docker exec "$POSTGRES" psql -U postgres -d gizra_db -c \
  "SELECT COUNT(*) AS applied FROM _prisma_migrations;" 2>/dev/null || \
  echo "(table _prisma_migrations may not exist yet)"

echo ""
echo "=== 2) Generate DDL: current DB → prisma/schema.prisma ==="
CATCHUP="/tmp/gizra-prisma-catchup-$$.sql"
docker exec "$BACKEND" npx prisma migrate diff \
  --from-url "$(docker exec "$BACKEND" node -e 'console.log(process.env.DATABASE_URL)')" \
  --to-schema-datamodel /app/prisma/schema.prisma \
  --script >"$CATCHUP"

if [[ ! -s "$CATCHUP" ]]; then
  echo "Diff is empty — DB already matches schema.prisma."
else
  echo "Applying catch-up SQL ($(wc -l <"$CATCHUP" | tr -d ' ') lines)…"
  echo "Preview (first 40 lines):"
  head -40 "$CATCHUP"
  if [[ "${GIZRA_APPLY_CATCHUP:-}" != "1" ]]; then
    read -r -p "Apply this SQL to gizra_db? [y/N] " ans
    if [[ "${ans,,}" != "y" ]]; then
      echo "Aborted. SQL saved at $CATCHUP"
      echo "Re-run with: GIZRA_APPLY_CATCHUP=1 $0"
      exit 1
    fi
  fi
  docker exec -i "$POSTGRES" psql -U postgres -d gizra_db -v ON_ERROR_STOP=1 <"$CATCHUP"
  echo "Catch-up SQL applied."
fi

echo ""
echo "=== 3) Mark all repo migrations as applied (baseline history) ==="
for dir in "$ROOT"/prisma/migrations/*/; do
  name="$(basename "$dir")"
  [[ "$name" == *"migration.sql" ]] && continue
  docker exec "$BACKEND" npx prisma migrate resolve --applied "$name" 2>/dev/null || true
done

echo ""
echo "=== 4) Verify ==="
docker exec "$BACKEND" npx prisma migrate status || true
echo ""
echo "Spot-check tables:"
docker exec "$POSTGRES" psql -U postgres -d gizra_db -c "\dt promo_studio_ad_packages" 2>/dev/null | head -5
docker exec "$POSTGRES" psql -U postgres -d gizra_db -c "\dt dm_operational_restrictions" 2>/dev/null | head -5
docker exec "$POSTGRES" psql -U postgres -d gizra_db -c "SELECT slug, name FROM promo_studio_ad_packages ORDER BY sort_order;" 2>/dev/null || true

echo ""
echo "Restart backend: docker restart $BACKEND"
echo "Then: curl -s https://backend-prod.gizra.app/api/health/db"