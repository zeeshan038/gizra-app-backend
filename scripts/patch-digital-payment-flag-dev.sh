#!/usr/bin/env bash
# Run on SERVER after copying dist/utils/consumer/businessSettings.js next to this script's repo.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
JS="$ROOT/dist/utils/consumer/businessSettings.js"
test -f "$JS"
grep -q parseBusinessSettingFlagValue "$JS"
docker exec gizra-dev-postgres psql -U postgres -d gizra_db -v ON_ERROR_STOP=1 -c "UPDATE business_settings SET value = '1', updated_at = NOW() WHERE key IN ('wallet_status','add_fund_status','ref_earning_status'); UPDATE business_settings SET value = '{\"status\":\"1\"}', updated_at = NOW() WHERE key = 'digital_payment';"
docker cp "$JS" gizra-dev-backend:/app/dist/utils/consumer/businessSettings.js
docker restart gizra-dev-backend
echo "Patched. Retry Add Fund in the app."
