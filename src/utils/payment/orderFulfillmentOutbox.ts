import { createHash, randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import {
  dispatchIncompleteFulfillmentChannels,
  summarizeFulfillmentChannelErrors,
  type FulfillmentChannelTimestamps,
} from './fulfillmentChannelDispatch';
import {
  applyLegacyCustomerLegToChannels,
  isOutboxDispatchClosed,
  resolveLegacyOutboxCustomerLeg,
} from './legacyOutboxCustomerLeg';
import {
  FULFILLMENT_DISPATCH_EXCLUDED_ORDER_STATUSES,
  isOrderEligibleForFulfillmentDispatch,
} from './marketplaceFulfillmentOutbox';
import {
  evaluateNotificationOutboxRolloutForOrder,
  type FulfillmentOutboxDispatchSource,
  isNotificationOutboxRecoveryAllowed,
  logNotificationOutboxRolloutCutoffMissingOnce,
  getNotificationOutboxRolloutCutoff,
} from './notificationOutboxRollout';
import { closeOutboxForRolloutExclusion } from './notificationOutboxRolloutClosure';

const CLAIM_LEASE_MS = 120_000;

function claimOwner(): string {
  const host = process.env.HOSTNAME ?? 'local';
  return `${host}:${process.pid}:${randomUUID()}`;
}

export async function ensureFulfillmentOutboxRow(
  orderId: bigint,
  paymentRequestId: string
): Promise<void> {
  const now = new Date();
  await prisma.$executeRaw`
    INSERT INTO order_fulfillment_outbox (order_id, payment_request_id, status, created_at, updated_at)
    VALUES (CAST(${orderId.toString()} AS numeric), ${paymentRequestId}, 'pending', ${now}, ${now})
    ON CONFLICT (order_id) DO NOTHING
  `;
}

export async function runFulfillmentOutboxOnce(
  orderId: bigint,
  paymentRequestId: string,
  source: FulfillmentOutboxDispatchSource = 'immediate'
): Promise<void> {
  await processSingleOutboxRow(orderId.toString(), paymentRequestId, source);
}

/** Best-effort immediate dispatch — errors are logged; never throws to order-placement callers. */
export function triggerFulfillmentOutboxDispatchSafe(
  orderId: bigint,
  paymentRequestId: string
): void {
  void runFulfillmentOutboxOnce(orderId, paymentRequestId, 'immediate').catch((e) => {
    console.error(
      '[fulfillment] outbox dispatch failed',
      orderId.toString(),
      e instanceof Error ? e.message : String(e)
    );
  });
}

async function loadChannelState(orderId: string): Promise<
  (FulfillmentChannelTimestamps & { status: string; completed_at: Date | null }) | null
> {
  const rows = await prisma.$queryRaw<
    Array<{
      status: string;
      completed_at: Date | null;
      notify_socket_at: Date | null;
      notify_fcm_at: Date | null;
      notify_customer_order_at: Date | null;
      notify_whatsapp_at: Date | null;
      notify_whatsapp_restaurant_at: Date | null;
      notify_whatsapp_admin_at: Date | null;
      pos_enqueued_at: Date | null;
    }>
  >`
    SELECT status, completed_at, notify_socket_at, notify_fcm_at, notify_customer_order_at,
           notify_whatsapp_at, notify_whatsapp_restaurant_at, notify_whatsapp_admin_at,
           pos_enqueued_at
    FROM order_fulfillment_outbox
    WHERE order_id = CAST(${orderId} AS numeric)
    LIMIT 1
  `;
  return rows[0] ?? null;
}

async function processSingleOutboxRow(
  orderId: string,
  paymentRequestId: string,
  source: FulfillmentOutboxDispatchSource = 'reconciliation_worker'
): Promise<void> {
  const order = await prisma.orders.findUnique({ where: { id: BigInt(orderId) } });
  if (!order) {
    return;
  }
  const eligible = await isOrderEligibleForFulfillmentDispatch(
    {
      order_status: order.order_status,
      payment_status: order.payment_status,
      payment_method: order.payment_method,
    },
    paymentRequestId
  );
  if (!eligible) {
    return;
  }

  const rollout = await evaluateNotificationOutboxRolloutForOrder(
    {
      confirmed: order.confirmed,
      created_at: order.created_at,
    },
    source
  );
  if (!rollout.eligible) {
    if (rollout.reason === 'before_rollout_cutoff' || rollout.reason === 'rollout_cutoff_missing_stale_order') {
      await closeOutboxForRolloutExclusion(orderId);
    }
    return;
  }

  const outboxRow = await loadChannelState(orderId);
  if (outboxRow && isOutboxDispatchClosed(outboxRow)) {
    return;
  }

  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(Number(order.restaurant_id)) },
    select: { vendor_id: true },
  });
  if (!restaurant?.vendor_id) {
    return;
  }

  const legacyCustomer = resolveLegacyOutboxCustomerLeg({
    status: outboxRow?.status ?? 'pending',
    completed_at: outboxRow?.completed_at ?? null,
    notify_fcm_at: outboxRow?.notify_fcm_at ?? null,
    notify_customer_order_at: outboxRow?.notify_customer_order_at ?? null,
  });

  if (legacyCustomer.shouldBackfillCustomerLeg && legacyCustomer.notify_customer_order_at) {
    await prisma.$executeRaw`
      UPDATE order_fulfillment_outbox
      SET notify_customer_order_at = ${legacyCustomer.notify_customer_order_at},
          updated_at = NOW()
      WHERE order_id = CAST(${orderId} AS numeric)
        AND notify_customer_order_at IS NULL
        AND notify_fcm_at IS NOT NULL
    `;
  }

  const channels: FulfillmentChannelTimestamps = applyLegacyCustomerLegToChannels(
    {
      notify_socket_at: outboxRow?.notify_socket_at ?? null,
      notify_fcm_at: outboxRow?.notify_fcm_at ?? null,
      notify_customer_order_at: outboxRow?.notify_customer_order_at ?? null,
      notify_whatsapp_at: outboxRow?.notify_whatsapp_at ?? null,
      notify_whatsapp_restaurant_at: outboxRow?.notify_whatsapp_restaurant_at ?? null,
      notify_whatsapp_admin_at: outboxRow?.notify_whatsapp_admin_at ?? null,
      pos_enqueued_at: outboxRow?.pos_enqueued_at ?? null,
    },
    legacyCustomer
  );

  const now = new Date();
  const { errors, allComplete } = await dispatchIncompleteFulfillmentChannels(orderId, {
    order_id: orderId,
    restaurant_id: Number(order.restaurant_id),
    vendor_id: Number(restaurant.vendor_id),
    order_type: order.order_type ?? 'delivery',
    payment_method: order.payment_method,
    order_amount: Number(order.order_amount) || 0,
    scheduled: Boolean(order.scheduled),
    schedule_at: order.schedule_at?.toISOString() ?? null,
  }, channels);

  if (allComplete) {
    await prisma.$executeRaw`
      UPDATE order_fulfillment_outbox
      SET status = 'completed',
          completed_at = ${now},
          claim_owner = NULL,
          claim_until = NULL,
          last_error = NULL,
          updated_at = ${now}
      WHERE order_id = CAST(${orderId} AS numeric)
    `;
    return;
  }

  const errSummary = summarizeFulfillmentChannelErrors(errors);
  const attemptRows = await prisma.$queryRaw<Array<{ attempts: number }>>`
    SELECT COALESCE(attempts, 0) AS attempts FROM order_fulfillment_outbox WHERE order_id = CAST(${orderId} AS numeric) LIMIT 1
  `;
  const attempts = attemptRows[0]?.attempts ?? 1;
  const backoffSec = Math.min(attempts * 30, 300);
  const nextAttempt = new Date(Date.now() + backoffSec * 1000);

  await prisma.$executeRaw`
    UPDATE order_fulfillment_outbox
    SET claim_owner = NULL,
        claim_until = NULL,
        last_error = ${errSummary || 'channel_dispatch_incomplete'},
        next_attempt_at = ${nextAttempt},
        updated_at = ${now}
    WHERE order_id = CAST(${orderId} AS numeric) AND status = 'pending'
  `;

  if (errors.length) {
    throw new Error(errSummary);
  }
}

/** Claim pending rows with SKIP LOCKED — safe across multiple app instances. */
export async function processDueFulfillmentOutbox(limit = 10): Promise<number> {
  const rolloutCutoff = await getNotificationOutboxRolloutCutoff();
  if (!isNotificationOutboxRecoveryAllowed(rolloutCutoff)) {
    logNotificationOutboxRolloutCutoffMissingOnce();
    return 0;
  }

  const owner = claimOwner();
  const leaseUntil = new Date(Date.now() + CLAIM_LEASE_MS);
  let processed = 0;

  for (let i = 0; i < limit; i += 1) {
    const claimed = await prisma.$transaction(async (tx) => {
      const picked = await tx.$queryRaw<
        Array<{ order_id: string; payment_request_id: string }>
      >`
        SELECT f.order_id::text AS order_id, f.payment_request_id::text AS payment_request_id
        FROM order_fulfillment_outbox f
        INNER JOIN orders ord ON ord.id::numeric = f.order_id
        WHERE f.status = 'pending'
          AND (f.claim_until IS NULL OR f.claim_until < NOW())
          AND (f.next_attempt_at IS NULL OR f.next_attempt_at <= NOW())
          AND ord.order_status NOT IN (${Prisma.join([...FULFILLMENT_DISPATCH_EXCLUDED_ORDER_STATUSES])})
          AND (
            (
              EXISTS (
                SELECT 1 FROM payment_requests pr
                WHERE pr.id::text = f.payment_request_id::text
                  AND pr.attribute = 'order'
              )
              AND ord.payment_status = 'paid'
            )
            OR NOT EXISTS (
              SELECT 1 FROM payment_requests pr
              WHERE pr.id::text = f.payment_request_id::text
                AND pr.attribute = 'order'
            )
          )
        ORDER BY f.id ASC
        FOR UPDATE OF f SKIP LOCKED
        LIMIT 1
      `;
      if (!picked.length) return null;
      const row = picked[0];
      await tx.$executeRaw`
        UPDATE order_fulfillment_outbox
        SET claim_owner = ${owner},
            claim_until = ${leaseUntil},
            attempts = COALESCE(attempts, 0) + 1,
            processing_started_at = COALESCE(processing_started_at, NOW()),
            updated_at = NOW()
        WHERE order_id = CAST(${row.order_id} AS numeric)
      `;
      return row;
    });

    if (!claimed) break;

    const { order_id: orderId, payment_request_id: paymentRequestId } = claimed;
    try {
      await processSingleOutboxRow(orderId, paymentRequestId, 'reconciliation_worker');
      processed += 1;
    } catch {
      /* last_error + next_attempt_at set in processSingleOutboxRow */
    }
  }

  return processed;
}

export function stablePosEventId(orderId: string, paymentRequestId: string): string {
  return createHash('sha256').update(`${orderId}:${paymentRequestId}:order.created`).digest('hex').slice(0, 32);
}