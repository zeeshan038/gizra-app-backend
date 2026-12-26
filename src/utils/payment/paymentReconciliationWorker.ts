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
import { FULFILLMENT_DISPATCH_EXCLUDED_ORDER_STATUSES } from './marketplaceFulfillmentOutbox';
import { Prisma } from '@prisma/client';
import { hyperPayLog } from './hyperPayLogger';
import { recoverStuckPaidPendingPaymentOrder } from './confirmHyperPayPayment';
import {
  assessLegacyCheckoutRecoveryEligibility,
  recordManualReviewException,
} from './hypCheckoutRecoveryEligibility';
import {
  getNotificationOutboxRolloutCutoff,
  isNotificationOutboxRecoveryAllowed,
  logNotificationOutboxRolloutCutoffMissingOnce,
} from './notificationOutboxRollout';
import { recordWalletTopUpManualReview, WALLET_TOP_UP_ATTRIBUTE } from './hypWalletTopUpCommit';
import { reconcileWalletTopUps } from './walletTopUpReconciliation';
import { finishNativeWalletAttempt } from './hypNativeWalletAttempt';
import { activateVerifiedPaidOrderPayment } from './hypOrderPaymentActivation';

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
  const rolloutCutoff = await getNotificationOutboxRolloutCutoff();
  if (!isNotificationOutboxRecoveryAllowed(rolloutCutoff)) {
    logNotificationOutboxRolloutCutoffMissingOnce();
    return;
  }

  const rows = await prisma.$queryRaw<
    Array<{ order_id: string; payment_id: string }>
  >`
    SELECT o.id::text AS order_id, pr.id::text AS payment_id
    FROM orders o
    INNER JOIN payment_requests pr ON pr.attribute = 'order'
      AND pr.attribute_id = o.id::text
      AND pr.is_paid = true
    LEFT JOIN order_fulfillment_outbox f ON f.order_id = o.id::numeric
    WHERE o.payment_status = 'paid'
      AND o.order_status NOT IN (${Prisma.join([...FULFILLMENT_DISPATCH_EXCLUDED_ORDER_STATUSES])})
      AND f.id IS NULL
      AND COALESCE(o.confirmed, o.created_at) >= ${rolloutCutoff}
    ORDER BY o.updated_at ASC
    LIMIT ${limit}
  `;

  for (const row of rows) {
    try {
      await ensureFulfillmentOutboxRow(BigInt(row.order_id), row.payment_id);
    } catch (e) {
      hyperPayLog('reconcile_missing_outbox_failed', {
        order_id: row.order_id,
        payment_id: row.payment_id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

/** COD / wallet (and similar) orders that should use marketplace outbox but have no row. */
async function recoverMarketplaceOrdersMissingOutbox(limit = 20): Promise<void> {
  const { ensureMarketplaceFulfillmentOutboxRow } = await import('./marketplaceFulfillmentOutbox');
  const rolloutCutoff = await getNotificationOutboxRolloutCutoff();
  if (!isNotificationOutboxRecoveryAllowed(rolloutCutoff)) {
    logNotificationOutboxRolloutCutoffMissingOnce();
    return;
  }

  const rows = await prisma.$queryRaw<Array<{ order_id: string }>>`
    SELECT o.id::text AS order_id
    FROM orders o
    LEFT JOIN order_fulfillment_outbox f ON f.order_id = o.id::numeric
    WHERE f.id IS NULL
      AND o.order_status NOT IN (${Prisma.join([...FULFILLMENT_DISPATCH_EXCLUDED_ORDER_STATUSES])})
      AND o.payment_method IN ('cash_on_delivery', 'wallet')
      AND COALESCE(o.confirmed, o.created_at) >= ${rolloutCutoff}
      AND NOT EXISTS (
        SELECT 1 FROM payment_requests pr
        WHERE pr.attribute = 'order'
          AND pr.attribute_id = o.id::text
          AND pr.is_paid = true
      )
    ORDER BY o.updated_at ASC
    LIMIT ${limit}
  `;

  for (const row of rows) {
    try {
      await ensureMarketplaceFulfillmentOutboxRow(BigInt(row.order_id));
    } catch (e) {
      hyperPayLog('reconcile_missing_marketplace_outbox_failed', {
        order_id: row.order_id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

async function reconcileLegacyPaidCheckouts(limit = 20): Promise<void> {
  if (!(await isHypAutoCompleteCheckoutEnabled())) {
    return;
  }

  const orphanRows = await prisma.$queryRaw<Array<{ id: string; payer_id: string | null }>>`
    SELECT id::text AS id, payer_id
    FROM payment_requests
    WHERE is_paid = true
      AND attribute = 'order_checkout'
      AND updated_at >= NOW() - INTERVAL '7 days'
    ORDER BY updated_at ASC
    LIMIT ${limit}
  `;

  for (const row of orphanRows) {
    try {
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

      hyperPayLog('reconcile_orphan_checkout', { payment_id: payment.id, user_id: userId });
      await completePaidCheckoutSnapshot({ payment, userId });
    } catch (e) {
      hyperPayLog('reconcile_orphan_failed', {
        payment_id: row.id,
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
      AND pwd.order_id IS NOT NULL
      AND pwd.attempts >= ${maxAttempts}
      AND pwd.delivered_at IS NULL
    ORDER BY pwd.updated_at ASC
    LIMIT 10
  `;
  const now = new Date();
  for (const row of exhausted) {
    if (!row.order_id || !/^\d+$/.test(row.order_id)) continue;
    const pr = await prisma.$queryRaw<Array<{ id: string | null; restaurant_id: string; amount: number }>>`
      SELECT pr.id::text AS id, o.restaurant_id::text AS restaurant_id, o.order_amount::float AS amount
      FROM orders o
      LEFT JOIN payment_requests pr ON pr.attribute = 'order' AND pr.attribute_id = o.id::text AND pr.is_paid = true
      WHERE o.id = ${BigInt(row.order_id)}
      LIMIT 1
    `;
    const meta = pr[0];
    if (!meta?.restaurant_id) continue;
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_dispatch_admin_alerts (
          order_id, payment_request_id, restaurant_id, payment_amount,
          dispatch_status, attempt_count, last_error, alert_type, created_at, updated_at
        ) VALUES (
          CAST(${row.order_id} AS numeric),
          ${meta.id ?? null},
          CAST(${meta.restaurant_id} AS numeric),
          ${meta.amount ?? 0},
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
    } catch (e) {
      hyperPayLog('pos_exhausted_alert_failed', {
        order_id: row.order_id,
        error: e instanceof Error ? e.message : String(e),
      });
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
           f.payment_request_id::text AS payment_request_id,
           o.restaurant_id::text AS restaurant_id,
           o.order_amount::float AS payment_amount,
           COALESCE(f.attempts, d.attempts, 0) AS attempts,
           COALESCE(f.last_error, d.last_error) AS last_error,
           f.payment_confirmed_at
    FROM order_fulfillment_outbox f
    JOIN orders o ON o.id::numeric = f.order_id
    LEFT JOIN LATERAL (
      SELECT pwd.attempts, pwd.last_error
      FROM partner_webhook_deliveries pwd
      WHERE pwd.order_id = o.id::numeric AND pwd.event = 'order.created'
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
          CAST(${row.order_id} AS numeric),
          ${row.payment_request_id},
          CAST(${row.restaurant_id} AS numeric),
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

export async function reconcileUnresolvedNativeWalletAttempts(limit = 25): Promise<void> {
  const rows = await prisma.$queryRaw<
    Array<{
      attempt_id: bigint;
      payment_request_id: string;
      hyp_transaction_id: string | null;
    }>
  >`
    SELECT a.id AS attempt_id, a.payment_request_id, a.hyp_transaction_id
    FROM hyp_native_wallet_attempts a
    INNER JOIN payment_requests pr ON pr.id = a.payment_request_id
    WHERE a.attempt_status = 'unresolved'
    ORDER BY a.updated_at ASC
    LIMIT ${limit}
  `;

  for (const row of rows) {
    try {
      const payment = await findPaymentRequestById(row.payment_request_id);
      if (!payment) continue;
      const isTopUp = payment.attribute === WALLET_TOP_UP_ATTRIBUTE;
      if (payment.is_paid) {
        const orderId = isTopUp ? null : payment.attribute_id ?? null;
        await finishNativeWalletAttempt({
          attemptId: row.attempt_id,
          status: 'succeeded',
          hypTransactionId: payment.transaction_id ?? row.hyp_transaction_id,
          resultOrderId: orderId,
          clearChannel: true,
        });
        if (payment.attribute === 'order') {
          await activateVerifiedPaidOrderPayment(payment);
        }
        hyperPayLog('reconcile_native_wallet_paid', { payment_id: payment.id });
        continue;
      }
      if (isTopUp) {
        await recordWalletTopUpManualReview(
          payment,
          '',
          'Unresolved Apple Pay / Google Pay charge; check it with HYP'
        );
        continue;
      }
      await recordManualReviewException(
        payment,
        'Unresolved native wallet attempt — financial outcome unknown; checkout remains blocked'
      );
      hyperPayLog('reconcile_native_wallet_still_unresolved', {
        payment_id: payment.id,
        attempt_id: row.attempt_id.toString(),
      });
    } catch (e) {
      hyperPayLog('reconcile_native_wallet_failed', {
        payment_id: row.payment_request_id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

async function runReconciliationTask(task: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    hyperPayLog('reconcile_task_failed', { task, error: msg });
    console.error(`[payment-reconcile:${task}]`, e);
  }
}

export async function tickPaymentReconciliation(): Promise<void> {
  await runReconciliationTask('recoverStuckPendingPaymentOrders', () =>
    recoverStuckPendingPaymentOrders()
  );
  await runReconciliationTask('reconcileWalletTopUps', () => reconcileWalletTopUps());
  await runReconciliationTask('recoverPaidOrdersMissingOutbox', () =>
    recoverPaidOrdersMissingOutbox()
  );
  await runReconciliationTask('recoverMarketplaceOrdersMissingOutbox', () =>
    recoverMarketplaceOrdersMissingOutbox()
  );
  await runReconciliationTask('processDueFulfillmentOutbox', () =>
    processDueFulfillmentOutbox(20)
  );
  await runReconciliationTask('reconcileLegacyPaidCheckouts', () =>
    reconcileLegacyPaidCheckouts()
  );
  await runReconciliationTask('reconcileUnresolvedNativeWalletAttempts', () =>
    reconcileUnresolvedNativeWalletAttempts()
  );
  await runReconciliationTask('autoResolveDispatchAlerts', () =>
    autoResolveDispatchAlerts()
  );
  await runReconciliationTask('raiseDispatchAlerts', () =>
    raiseDispatchAlerts()
  );
  await runReconciliationTask('raiseExhaustedPosAlerts', () =>
    raiseExhaustedPosAlerts()
  );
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