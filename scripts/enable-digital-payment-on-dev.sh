#!/usr/bin/env bash
# Run ON the server: bash scripts/enable-digital-payment-on-dev.sh
# Or from Mac after: scp this file + the dist js, then ssh and run.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
JS="$ROOT/dist/utils/consumer/businessSettings.js"
if [[ ! -f "$JS" ]]; then
  echo "Missing $JS — run npm run build first"
  exit 1
fi

docker exec -i gizra-dev-postgres psql -U postgres -d gizra_db <<'SQL'
UPDATE business_settings SET value = '{"status":"1"}', updated_at = NOW() WHERE key = 'digital_payment';
UPDATE business_settings SET value = '1', updated_at = NOW() WHERE key IN ('wallet_status', 'add_fund_status', 'ref_earning_status');
SELECT key, value FROM business_settings WHERE key IN ('digital_payment','wallet_status','add_fund_status','ref_earning_status') ORDER BY key;
SQL

docker cp "$JS" gizra-dev-backend:/app/dist/utils/consumer/businessSettings.js
docker restart gizra-dev-backend
echo "Waiting for API…"
for i in $(seq 1 60); do
  if curl -sf http://127.0.0.1:3003/api/health/db >/dev/null 2>&1; then
    echo "OK — digital payment flag parser patched + settings enabled"
    exit 0
  fi
  sleep 1
done
echo "Backend restarted; health check timed out — check docker logs gizra-dev-backend"
