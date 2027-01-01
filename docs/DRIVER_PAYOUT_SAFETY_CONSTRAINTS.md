# Driver payout safety: database constraints

The application code does not depend on these constraints. They are a second line of defence and
are **not** in `prisma/migrations` on purpose: a deploy would apply them automatically and fail if
production already holds duplicate rows.

## 1. Check for existing duplicates (read-only)

```sql
-- More than one wallet for a driver
SELECT delivery_man_id, COUNT(*), array_agg(id ORDER BY id) AS wallet_ids
FROM delivery_man_wallets GROUP BY delivery_man_id HAVING COUNT(*) > 1;

-- More than one settlement for an order
SELECT order_id, COUNT(*), array_agg(id ORDER BY id) AS ids
FROM order_transactions GROUP BY order_id HAVING COUNT(*) > 1;

-- A disbursement detail recorded as paid more than once
SELECT delivery_man_id, ref, COUNT(*), SUM(amount)
FROM provide_d_m_earnings
WHERE ref ~ '^[0-9]+$'
GROUP BY delivery_man_id, ref HAVING COUNT(*) > 1;

-- Possible double bonus or incentive credits (review by hand)
SELECT delivery_man_id, transaction_type, credit, reference,
       date_trunc('minute', created_at) AS minute, COUNT(*)
FROM wallet_transactions
WHERE transaction_type IN ('dm_admin_bonus', 'incentive')
GROUP BY 1, 2, 3, 4, 5 HAVING COUNT(*) > 1;

-- Reserved balance that does not match open requests (review by hand)
SELECT w.delivery_man_id, w.pending_withdraw,
       COALESCE((SELECT SUM(amount) FROM withdraw_requests r
                 WHERE r.delivery_man_id = w.delivery_man_id AND r.approved::int = 0), 0)
     + COALESCE((SELECT SUM(disbursement_amount) FROM disbursement_details d
                 WHERE d.delivery_man_id = w.delivery_man_id AND d.status = 'pending'), 0)
       AS expected
FROM delivery_man_wallets w
WHERE w.pending_withdraw > 0;
```

Any rows must be reconciled by a person first. Merging wallets or removing settlements changes
what drivers are owed.

## 2. Constraints to add once the checks are clean

```sql
CREATE UNIQUE INDEX CONCURRENTLY delivery_man_wallets_delivery_man_id_unique
  ON delivery_man_wallets (delivery_man_id);

CREATE UNIQUE INDEX CONCURRENTLY order_transactions_order_id_unique
  ON order_transactions (order_id);

-- `ref` holds the disbursement detail id for disbursements, but free text for manual payments,
-- so confirm manual references are never purely numeric before adding this one.
CREATE UNIQUE INDEX CONCURRENTLY provide_d_m_earnings_disbursement_ref_unique
  ON provide_d_m_earnings (delivery_man_id, ref)
  WHERE ref ~ '^[0-9]+$';
```

`CREATE INDEX CONCURRENTLY` cannot run inside a transaction, so run each statement on its own.
Add matching `@@unique` entries to `schema.prisma` for the first two (Prisma cannot express the
partial index).

`order_transactions` also holds restaurant settlements, so the second index covers every order,
not only driver deliveries.

## 3. Later: idempotency keys

Manual bonuses, driver payments and cash collection are protected against double submits by a
60-second identical-request window. A permanent guarantee needs the admin panel to send a unique
request id, stored in a column with a unique index.
