#!/usr/bin/env bash
# Recreate payment tables accidentally dropped by a bad schema diff on prod.
# Safe to re-run (uses IF NOT EXISTS in 20261203120000_hyp_payment_reliability).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
POSTGRES="${POSTGRES_CONTAINER:-gizra-postgres}"
SQL="$ROOT/prisma/migrations/20261203120000_hyp_payment_reliability/migration.sql"
test -f "$SQL"
echo "Applying $SQL …"
docker exec -i "$POSTGRES" psql -U postgres -d gizra_db -v ON_ERROR_STOP=0 <"$SQL"
docker exec "$POSTGRES" psql -U postgres -d gizra_db -c "
SELECT to_regclass('public.hyp_payment_events') AS hyp_events,
       to_regclass('public.checkout_idempotency_keys') AS checkout_idem,
       to_regclass('public.order_fulfillment_outbox') AS outbox,
       to_regclass('public.payment_dispatch_admin_alerts') AS dispatch_alerts;
"