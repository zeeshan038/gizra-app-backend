import prisma from '../../config/database';
import {
  isHypAutoCompleteCheckoutEnabled,
  isPaymentReconciliationWorkerEnabled,
  PAYMENT_RECONCILE_INTERVAL_MS,
  POS_ACK_ALERT_AFTER_MS,
} from './hypPaymentReliabilityConfig';
import { findPaymentRequestById } from './paymentRequestRepository';
import { completePaidCheckoutSnapshot } from './completePaidCheckoutSnapshot';
import { processDueFulfillmentOutbox, ensureFulfillmentOutboxRow } from './orderFulfillmentOutbox';
import { hyperPayLog } from './hyperPayLogger';
import { recoverStuckPaidPendingPaymentOrder } from './confirmHyperPayPayment';
import {
  assessLegacyCheckoutRecoveryEligibility,
  recordManualReviewException,
} from './hypCheckoutRecoveryEligibility';

let timer: NodeJS.Timeout | null = null;
let running = false;

async function recoverStuckPendingPaymentOrders(limit = 20): Promise<void> {
  const rows = await prisma.$queryRaw<Array<{ payment_id: string }>>`
    SELECT pr.id::text AS payment_id
    FROM payment_requests pr
    INNER JOIN orders o ON o.id::text = pr.attribute_id
    WHERE pr.is_paid = true
      AND pr.attribute = 'order'
      AND o.order_status = 'pending_payment'
      AND pr.updated_at >= NOW() - INTERVAL '14 days'
    ORDER BY pr.updated_at ASC
    LIMIT ${limit}
  `;

  for (const row of rows) {
    try {
      hyperPayLog('reconcile_stuck_pending_order', { payment_id: row.payment_id });
      await recoverStuckPaidPendingPaymentOrder(row.payment_id);
    } catch (e) {
      hyperPayLog('reconcile_stuck_pending_failed', {
        payment_id: row.payment_id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

async function recoverPaidOrdersMissingOutbox(limit = 20): Promise<void> {
  const rows = await prisma.$queryRaw<
    Array<{ order_id: string; payment_id: string }>
  >`
    SELECT o.id::text AS order_id, pr.id::text AS payment_id
    FROM orders o
    INNER JOIN payment_requests pr ON pr.attribute = 'order'
      AND pr.attribute_id = o.id::text
      AND pr.is_paid = true
    LEFT JOIN order_fulfillment_outbox f ON f.order_id = o.id::text
    WHERE o.payment_status = 'paid'
      AND o.order_status <> 'pending_payment'
      AND f.id IS NULL
    ORDER BY o.updated_at ASC
    LIMIT ${limit}
  `;

  for (const row of rows) {
    await ensureFulfillmentOutboxRow(BigInt(row.order_id), row.payment_id);
  }
}

async function reconcileLegacyPaidCheckouts(limit = 20): Promise<void> {
  if (!(await isHypAutoCompleteCheckoutEnabled())) {
    return;
  }

  const orphanRows = await prisma.$queryRaw<Array<{ id: string; payer_id: string | null }>>`
    SELECT id, payer_id
    FROM payment_requests
    WHERE is_paid = true
      AND attribute = 'order_checkout'
      AND updated_at >= NOW() - INTERVAL '7 days'
    ORDER BY updated_at ASC
    LIMIT ${limit}
  `;

  for (const row of orphanRows) {
    const payment = await findPaymentRequestById(row.id);
    if (!payment) continue;
    const userId = Number(payment.payer_id);
    if (!Number.isFinite(userId) || userId <= 0) continue;

    const eligibility = await assessLegacyCheckoutRecoveryEligibility(payment);
    if (!eligibility.eligible) {
      if (eligibility.manualReview) {
        await recordManualReviewException(payment, eligibility.reason);
      }
      continue;
    }

    try {
      hyperPayLog('reconcile_orphan_checkout', { payment_id: payment.id, user_id: userId });
      await completePaidCheckoutSnapshot({ payment, userId });
    } catch (e) {
      hyperPayLog('reconcile_orphan_failed', {
        payment_id: payment.id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

async function autoResolveDispatchAlerts(): Promise<void> {
  const now = new Date();
  await prisma.$executeRaw`
    UPDATE payment_dispatch_admin_alerts a
    SET dispatch_status = 'resolved',
        resolved_at = ${now},
        resolved_by = 'system',
        updated_at = ${now}
  WHERE a.dispatch_status = 'open'
    AND EXISTS (
      SELECT 1 FROM order_fulfillment_outbox f
      WHERE f.order_id = a.order_id AND f.status = 'completed'
    )
  `;
}

async function raiseExhaustedPosAlerts(): Promise<void> {
  const maxAttempts = (await import('../pos/webhook/publisher')).maxPosWebhookAttempts();
  const exhausted = await prisma.$queryRaw<
    Array<{ order_id: string; attempts: number; last_error: string | null }>
  >`
    SELECT pwd.order_id::text AS order_id, pwd.attempts, pwd.last_error
    FROM partner_webhook_deliveries pwd
    WHERE pwd.event = 'order.created'
      AND pwd.attempts >= ${maxAttempts}
      AND pwd.delivered_at IS NULL
    ORDER BY pwd.updated_at ASC
    LIMIT 10
  `;
  const now = new Date();
  for (const row of exhausted) {
    const pr = await prisma.$queryRaw<Array<{ id: string; restaurant_id: string; amount: number }>>`
      SELECT pr.id, o.restaurant_id::text, o.order_amount::float AS amount
      FROM orders o
      LEFT JOIN payment_requests pr ON pr.attribute = 'order' AND pr.attribute_id = o.id::text AND pr.is_paid = true
      WHERE o.id::text = ${row.order_id}
      LIMIT 1
    `;
    const meta = pr[0];
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_dispatch_admin_alerts (
          order_id, payment_request_id, restaurant_id, payment_amount,
          dispatch_status, attempt_count, last_error, alert_type, created_at, updated_at
        ) VALUES (
          ${row.order_id},
          ${meta?.id ?? null},
          ${meta?.restaurant_id ?? null},
          ${meta?.amount ?? 0},
          'open',
          ${row.attempts},
          ${row.last_error},
          'pos_retries_exhausted',
          ${now},
          ${now}
        )
        ON CONFLICT (order_id, dispatch_status) DO UPDATE SET
          attempt_count = EXCLUDED.attempt_count,
          last_error = EXCLUDED.last_error,
          alert_type = EXCLUDED.alert_type,
          updated_at = ${now}
      `;
    } catch {
      /* ignore */
    }
  }
}

async function raiseDispatchAlerts(): Promise<void> {
  const stale = await prisma.$queryRaw<
    Array<{
      order_id: string;
      payment_request_id: string;
      restaurant_id: string;
      payment_amount: number;
      attempts: number;
      last_error: string | null;
      payment_confirmed_at: Date | null;
    }>
  >`
    SELECT o.id::text AS order_id,
           f.payment_request_id,
           o.restaurant_id::text AS restaurant_id,
           o.order_amount::float AS payment_amount,
           COALESCE(f.attempts, d.attempts, 0) AS attempts,
           COALESCE(f.last_error, d.last_error) AS last_error,
           f.payment_confirmed_at
    FROM order_fulfillment_outbox f
    JOIN orders o ON o.id::text = f.order_id
    LEFT JOIN LATERAL (
      SELECT pwd.attempts, pwd.last_error
      FROM partner_webhook_deliveries pwd
      WHERE pwd.order_id = o.id AND pwd.event = 'order.created'
      ORDER BY pwd.id DESC
      LIMIT 1
    ) d ON true
    WHERE f.status = 'pending'
      AND o.payment_status = 'paid'
      AND (
        (f.payment_confirmed_at IS NOT NULL AND f.payment_confirmed_at < NOW() - INTERVAL '60 seconds')
        OR (f.payment_confirmed_at IS NULL AND f.updated_at < NOW() - INTERVAL '60 seconds')
      )
    LIMIT 10
  `;

  const now = new Date();
  for (const row of stale) {
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_dispatch_admin_alerts (
          order_id, payment_request_id, restaurant_id, payment_amount,
          dispatch_status, attempt_count, last_error, alert_type, created_at, updated_at
        ) VALUES (
          ${row.order_id},
          ${row.payment_request_id},
          ${row.restaurant_id},
          ${row.payment_amount},
          'open',
          ${row.attempts},
          ${row.last_error},
          'dispatch_delayed',
          ${now},
          ${now}
        )
        ON CONFLICT (order_id, dispatch_status) DO UPDATE SET
          attempt_count = EXCLUDED.attempt_count,
          last_error = EXCLUDED.last_error,
          updated_at = ${now}
      `;
    } catch (e) {
      hyperPayLog('dispatch_alert_failed', {
        order_id: row.order_id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  void POS_ACK_ALERT_AFTER_MS;
}

async function tickPaymentReconciliation(): Promise<void> {
  await recoverStuckPendingPaymentOrders();
  await recoverPaidOrdersMissingOutbox();
  await processDueFulfillmentOutbox(20);
  await reconcileLegacyPaidCheckouts();
  await autoResolveDispatchAlerts();
  await raiseDispatchAlerts();
  await raiseExhaustedPosAlerts();
}

export function startPaymentReconciliationWorker(intervalMs = PAYMENT_RECONCILE_INTERVAL_MS): void {
  if (!isPaymentReconciliationWorkerEnabled()) return;
  if (timer) return;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    tickPaymentReconciliation()
      .catch((e) => console.error('[payment-reconcile]', e))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  console.log('[payment-reconcile-worker] started');
}