-- Read-only preflight before HYP reliability migrations. Run manually with psql.

-- Existing unpaid order attempts that the hardening migration will supersede.
SELECT attribute_id, COUNT(*) AS unpaid_attempts
FROM payment_requests
WHERE attribute = 'order' AND is_paid = false AND attribute_id IS NOT NULL
GROUP BY attribute_id
HAVING COUNT(*) > 1
ORDER BY unpaid_attempts DESC, attribute_id;

-- Duplicate gateway transaction IDs on paid rows
SELECT transaction_id, COUNT(*) AS cnt
FROM payment_requests
WHERE transaction_id IS NOT NULL
  AND transaction_id <> ''
  AND is_paid = true
GROUP BY transaction_id
HAVING COUNT(*) > 1;

-- Paid payments linked to multiple orders (attribute=order)
SELECT id, attribute_id, payer_id, payment_amount, updated_at
FROM payment_requests
WHERE is_paid = true
  AND attribute = 'order'
  AND attribute_id IS NOT NULL
ORDER BY updated_at DESC
LIMIT 500;

-- Paid order_checkout without orders (candidate legacy recovery)
SELECT pr.id, pr.payer_id, pr.payment_amount, pr.updated_at
FROM payment_requests pr
LEFT JOIN orders o ON o.id::text = pr.attribute_id AND pr.attribute = 'order'
WHERE pr.is_paid = true
  AND pr.attribute = 'order_checkout'
ORDER BY pr.updated_at DESC
LIMIT 200;

-- Orders stuck in pending_payment with paid payment
SELECT o.id, o.user_id, pr.id AS payment_id, o.updated_at
FROM orders o
JOIN payment_requests pr ON pr.attribute = 'order' AND pr.attribute_id = o.id::text AND pr.is_paid = true
WHERE o.order_status = 'pending_payment';

-- Duplicate idempotency keys across users (before user-scoped unique index)
SELECT to_regclass('public.checkout_idempotency_keys') IS NOT NULL AS has_checkout_idempotency_keys \gset
\if :has_checkout_idempotency_keys
SELECT idempotency_key, COUNT(DISTINCT user_id) AS user_cnt
FROM public.checkout_idempotency_keys
GROUP BY idempotency_key
HAVING COUNT(DISTINCT user_id) > 1;
\else
\echo 'Skipping idempotency check because the first HYP migration has not created the table yet.'
\endif
