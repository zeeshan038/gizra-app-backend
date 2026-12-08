#!/usr/bin/env bash
# Read-only prod investigation: driver pool for specific order IDs.
# Usage on VPS: bash scripts/investigate-driver-pool-prod-orders.sh 101251 101253
set -euo pipefail

ORDER_IDS="${*:-101251 101253}"
PG_CONTAINER="${PG_CONTAINER:-gizra-postgres}"
API_CONTAINER="${API_CONTAINER:-gizra-backend}"
API_BASE="${API_BASE:-http://127.0.0.1:3002}"

psql_q() {
  docker exec -i "$PG_CONTAINER" psql -U postgres -d gizra_db -v ON_ERROR_STOP=1 -At -F $'\t' -c "$1"
}

echo "=== 1) Production backend — driver pool fix markers ==="
docker exec "$API_CONTAINER" sh -c '
  if [ -f /app/dist/utils/deliveryman/driverPoolDispatch.js ]; then
    echo "driverPoolDispatch.js: PRESENT"
    grep -c dispatch_rejected /app/dist/utils/deliveryman/driverPoolDispatch.js || true
    grep -E "passesDriverPoolSchedulePolicy|isMarketplaceDeliveryPreorder" /app/dist/utils/deliveryman/orderHelpers.js | head -3 || true
  else
    echo "driverPoolDispatch.js: MISSING (pre Driver Fix deploy)"
  fi
  if grep -q logDriverPoolDispatchRejection /app/dist/sockets/orderRealtime.js 2>/dev/null; then
    echo "orderRealtime: uses logDriverPoolDispatchRejection"
  else
    echo "orderRealtime: OLD silent rejection path (no dispatch_rejected logs)"
  fi
'

echo
echo "=== 2) Orders ==="
IDS_CSV=$(echo "$ORDER_IDS" | tr ' ' ',')
psql_q "
SELECT id, order_status, order_type, scheduled,
       to_char(schedule_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS schedule_at,
       to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS created_at,
       extract(epoch from (schedule_at - created_at))::int AS lead_sec,
       zone_id, payment_method, payment_status, delivery_man_id,
       restaurant_id, vehicle_id, is_manual_dispatch, driver_broadcast_sent_at
FROM orders WHERE id IN ($IDS_CSV)
ORDER BY id;
"

echo
echo "=== 3) Restaurants (platform vs self-delivery) ==="
psql_q "
SELECT r.id, r.name, r.zone_id, r.restaurant_model, r.self_delivery_system
FROM restaurants r
WHERE r.id IN (SELECT DISTINCT restaurant_id FROM orders WHERE id IN ($IDS_CSV));
"

echo
echo "=== 4) Notification & confirmation settings ==="
psql_q "
SELECT key, value FROM business_settings
WHERE key IN ('order_confirmation_model','deliveryman_order_notification')
ORDER BY key;
"
psql_q "
SELECT type, key, push_notification_status FROM notification_settings
WHERE (type = 'deliveryman' AND key = 'deliveryman_order_notification')
   OR key = 'order_confirmation_model'
ORDER BY type, key;
"

for OID in $ORDER_IDS; do
  echo
  echo "=== 5) Zone drivers for order $OID ==="
  psql_q "
  WITH o AS (
    SELECT id, zone_id, restaurant_id, vehicle_id FROM orders WHERE id = $OID
  )
  SELECT dm.id, dm.f_name, dm.l_name, dm.type, dm.zone_id, dm.restaurant_id,
         dm.status, dm.active, dm.application_status, dm.vehicle_id,
         CASE WHEN dm.fcm_token IS NULL OR dm.fcm_token = '' THEN 'no' ELSE 'yes' END AS has_fcm,
         dm.is_notification_on
  FROM delivery_men dm, o
  WHERE dm.application_status = 'approved' AND dm.status = true
    AND (
      (dm.type = 'zone_wise' AND dm.zone_id = o.zone_id)
      OR (dm.type = 'restaurant_wise' AND dm.restaurant_id = o.restaurant_id)
    )
  ORDER BY dm.type, dm.id
  LIMIT 50;
  "
done

echo
echo "=== 6) Runtime logs (order + driver-pool) ==="
docker logs "$API_CONTAINER" 2>&1 | grep -E "order=10125[13]|101251|101253|driver-pool|order_request.*10125" | tail -80 || true

echo
echo "=== 7) GET /api/delivery-man/orders/latest (first zone-wise DM with token, per order zone) ==="
for OID in $ORDER_IDS; do
  ZONE=$(psql_q "SELECT zone_id::text FROM orders WHERE id = $OID LIMIT 1;" | head -1)
  DM_ROW=$(psql_q "
    SELECT id::text || E'\t' || coalesce(auth_token,'')
    FROM delivery_men
    WHERE type = 'zone_wise' AND zone_id = $ZONE::numeric
      AND application_status = 'approved' AND status = true AND active = true
      AND auth_token IS NOT NULL AND auth_token <> ''
    ORDER BY id LIMIT 1;
  " | head -1 || true)
  if [[ -z "${DM_ROW:-}" ]]; then
    echo "order $OID zone=$ZONE: no DM with auth_token for curl test"
    continue
  fi
  DM_ID="${DM_ROW%%$'\t'*}"
  TOKEN="${DM_ROW#*$'\t'}"
  echo "--- order $OID zone=$ZONE dm=$DM_ID ---"
  curl -sS -H "Authorization: Bearer ${TOKEN}" \
    "${API_BASE}/api/delivery-man/orders/latest" | head -c 4000
  echo
done