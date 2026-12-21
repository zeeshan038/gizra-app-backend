#!/usr/bin/env bash
# Grant Promo Studio ad credits (manual_bonus ledger) by restaurant email.
#
# Usage:
#   ./scripts/grant-promo-studio-bonus-by-email.sh wondertripai@gmail.com 10
#   POSTGRES_CONTAINER=gizra-postgres ./scripts/grant-promo-studio-bonus-by-email.sh wondertripai@gmail.com 10 "Ops grant"
set -euo pipefail

EMAIL="${1:?Usage: $0 <restaurant-email> [amount=10] [note]}"
AMOUNT="${2:-10}"
NOTE="${3:-Manual bonus grant (ops)}"
CONTAINER="${POSTGRES_CONTAINER:-gizra-postgres}"

if [[ ! "$EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]; then
  echo "Invalid email: $EMAIL" >&2
  exit 1
fi
if [[ ! "$AMOUNT" =~ ^[0-9]+$ ]] || [[ "$AMOUNT" -lt 1 ]]; then
  echo "Amount must be a positive integer" >&2
  exit 1
fi

sql_escape() {
  printf "%s" "$1" | sed "s/'/''/g"
}

EMAIL_SQL="$(sql_escape "$(echo "$EMAIL" | tr '[:upper:]' '[:lower:]')")"
NOTE_SQL="$(sql_escape "$NOTE")"
IDEM_SQL="$(sql_escape "manual:bonus:${EMAIL_SQL}:$(date -u +%Y%m%dT%H%M%SZ)")"

docker exec -i "$CONTAINER" psql -U postgres -d gizra_db -v ON_ERROR_STOP=1 <<SQL
DO \$grant\$
DECLARE
  v_email text := '${EMAIL_SQL}';
  r_id bigint;
  acc_id bigint;
  avail int;
  res int;
  amt int := ${AMOUNT};
  note text := '${NOTE_SQL}';
  idem text := '${IDEM_SQL}';
BEGIN
  IF EXISTS (SELECT 1 FROM restaurant_ad_credit_transactions WHERE idempotency_key = idem) THEN
    RAISE NOTICE 'Idempotent replay — already granted with key %', idem;
    RETURN;
  END IF;

  SELECT id INTO r_id
  FROM restaurants
  WHERE lower(email) = v_email
  ORDER BY id
  LIMIT 1;

  IF r_id IS NULL THEN
    RAISE EXCEPTION 'No restaurant with email %', v_email;
  END IF;

  INSERT INTO restaurant_ad_credit_accounts (
    restaurant_id, available_credits, reserved_credits, free_trial_granted, created_at, updated_at
  ) VALUES (r_id, 0, 0, false, NOW(), NOW())
  ON CONFLICT (restaurant_id) DO NOTHING;

  SELECT id, available_credits, reserved_credits
  INTO acc_id, avail, res
  FROM restaurant_ad_credit_accounts
  WHERE restaurant_id = r_id
  FOR UPDATE;

  UPDATE restaurant_ad_credit_accounts
  SET available_credits = available_credits + amt, updated_at = NOW()
  WHERE id = acc_id;

  INSERT INTO restaurant_ad_credit_transactions (
    account_id,
    restaurant_id,
    kind,
    amount,
    available_after,
    reserved_after,
    idempotency_key,
    created_by_type,
    note,
    created_at
  ) VALUES (
    acc_id,
    r_id,
    'manual_bonus',
    amt,
    avail + amt,
    res,
    idem,
    'admin',
    note,
    NOW()
  );

  RAISE NOTICE 'Granted % credits to restaurant_id=% (email=%). Available now: %',
    amt, r_id, v_email, avail + amt;
END \$grant\$;

SELECT r.id AS restaurant_id, r.name, r.email,
       a.available_credits, a.reserved_credits
FROM restaurants r
JOIN restaurant_ad_credit_accounts a ON a.restaurant_id = r.id
WHERE lower(r.email) = '${EMAIL_SQL}';
SQL

echo "OK ($CONTAINER)"