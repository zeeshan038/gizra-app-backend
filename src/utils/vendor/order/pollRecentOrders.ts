import { Prisma, orders } from '@prisma/client';
import prisma from '../../../config/database';
import { isSyntheticMarketplaceFulfillmentPaymentRequestId } from '../../payment/marketplaceFulfillmentOutbox';
import { restaurantOrdersBase } from './query';
import {
  buildPollOrderEventId,
  isOrderEligibleForPosPollUnackedRecovery,
  isOrderEligibleForVendorRecentPoll,
  VENDOR_RECENT_POLL_STATUSES,
} from './posPollRecovery';
import { mapOrderSummary } from './mapper';
import { findCustomerForOrder, loadCustomersForOrders } from './customers';
import { loadVendorOrderFoodImageUrls } from './listThumbnails';
import { recordPosTerminalHeartbeat } from '../../pos/terminal/heartbeat';

export type PollRecentOrdersInput = {
  restaurantId: number;
  vendorId?: number;
  after_id: number;
  limit: number;
  include_unacked: boolean;
  unacked_after_id: number;
  terminal_id?: string;
  app_version?: string;
};

export type PollOrderItem = ReturnType<typeof mapOrderSummary> & {
  event_id: string;
  event_type: 'new_order' | 'scheduled_order';
  pos_acknowledged: boolean;
  recovery?: boolean;
};

export type PollRecentOrdersResult = {
  orders: PollOrderItem[];
  latest_id: number;
  limit: number;
  unacked_returned?: number;
  unacked_has_more?: boolean;
  next_unacked_after_id?: number;
};

type OutboxSnap = {
  pos_delivery_eligible_at: Date | null;
  pos_acknowledged_at: Date | null;
  payment_request_id: string;
};

async function loadOutboxByOrderIds(orderIds: string[]): Promise<Map<string, OutboxSnap>> {
  const map = new Map<string, OutboxSnap>();
  for (const id of orderIds) {
    const rows = await prisma.$queryRaw<OutboxSnap[]>`
      SELECT pos_delivery_eligible_at, pos_acknowledged_at, payment_request_id::text AS payment_request_id
      FROM order_fulfillment_outbox
      WHERE order_id = CAST(${id} AS numeric)
      LIMIT 1
    `;
    if (rows[0]) map.set(id, rows[0]);
  }
  return map;
}

function hyperPayLinkedFromPaymentRequestId(paymentRequestId: string | undefined): boolean {
  if (!paymentRequestId) return false;
  return !isSyntheticMarketplaceFulfillmentPaymentRequestId(paymentRequestId);
}

async function enrichPollOrders(
  restaurantId: number,
  orderRows: orders[],
  recoveryOrderIds: Set<string>,
  outboxMap: Map<string, OutboxSnap>
): Promise<PollOrderItem[]> {
  const customers = await loadCustomersForOrders(orderRows);
  const foodImageUrls = await loadVendorOrderFoodImageUrls(orderRows);

  return orderRows.map((order) => {
    const id = order.id.toString();
    const outbox = outboxMap.get(id);
    const summary = mapOrderSummary(
      order,
      findCustomerForOrder(order, customers),
      foodImageUrls.get(Number(order.id)) ?? null
    );
    return {
      ...summary,
      event_id: buildPollOrderEventId(restaurantId, id, order),
      event_type: order.scheduled ? ('scheduled_order' as const) : ('new_order' as const),
      pos_acknowledged: Boolean(outbox?.pos_acknowledged_at),
      ...(recoveryOrderIds.has(id) ? { recovery: true as const } : {}),
    };
  });
}

async function fetchIncrementalOrders(
  restaurantId: number,
  after_id: number,
  limit: number
): Promise<orders[]> {
  const where: Prisma.ordersWhereInput = {
    ...restaurantOrdersBase(restaurantId),
    id: { gt: BigInt(after_id) },
    order_status: { in: [...VENDOR_RECENT_POLL_STATUSES] },
  };

  const rows = await prisma.orders.findMany({
    where,
    orderBy: { id: 'asc' },
    take: limit,
  });

  const outboxMap = await loadOutboxByOrderIds(rows.map((o) => o.id.toString()));
  return rows.filter((order) => {
    const outbox = outboxMap.get(order.id.toString());
    const hyperLinked = hyperPayLinkedFromPaymentRequestId(outbox?.payment_request_id);
    return isOrderEligibleForVendorRecentPoll(order, { hyperPayOrderLinked: hyperLinked });
  });
}

async function fetchUnackedRecoveryCandidates(
  restaurantId: number,
  unacked_after_id: number,
  limit: number
): Promise<{ orders: orders[]; has_more: boolean; last_unacked_id: number }> {
  const afterId = BigInt(unacked_after_id);
  const rows = await prisma.$queryRaw<Array<{ order_id: string }>>`
    SELECT o.id::text AS order_id
    FROM order_fulfillment_outbox f
    INNER JOIN orders o ON o.id::numeric = f.order_id
    WHERE o.restaurant_id = ${new Prisma.Decimal(restaurantId)}
      AND o.id > ${afterId}
      AND o.order_type <> 'pos'
      AND o.order_status IN ('pending', 'confirmed')
      AND f.pos_delivery_eligible_at IS NOT NULL
      AND f.pos_acknowledged_at IS NULL
    ORDER BY o.id ASC
    LIMIT ${limit + 1}
  `;

  const has_more = rows.length > limit;
  const page = has_more ? rows.slice(0, limit) : rows;
  const ids = page
    .map((r) => r.order_id)
    .filter((id) => /^\d+$/.test(id))
    .map((id) => BigInt(id));

  if (ids.length === 0) {
    return { orders: [], has_more: false, last_unacked_id: unacked_after_id };
  }

  const raw = await prisma.orders.findMany({
    where: { id: { in: ids } },
    orderBy: { id: 'asc' },
  });

  const outboxMap = await loadOutboxByOrderIds(ids.map((id) => id.toString()));
  const ordersFiltered = raw.filter((order) => {
    if (Number(order.restaurant_id) !== restaurantId) return false;
    const outbox = outboxMap.get(order.id.toString());
    if (!outbox) return false;
    return isOrderEligibleForPosPollUnackedRecovery(
      order,
      { hyperPayOrderLinked: hyperPayLinkedFromPaymentRequestId(outbox.payment_request_id) },
      {
        pos_delivery_eligible_at: outbox.pos_delivery_eligible_at,
        pos_acknowledged_at: outbox.pos_acknowledged_at,
      }
    );
  });

  const last_unacked_id = ordersFiltered.length
    ? Math.max(...ordersFiltered.map((o) => Number(o.id)))
    : unacked_after_id;
  return { orders: ordersFiltered, has_more, last_unacked_id };
}

function resolveLatestIncrementalId(
  after_id: number,
  incremental: orders[],
  returnedOrderIds: Set<string>
): number {
  let latest_id = after_id;
  for (const row of incremental) {
    const id = row.id.toString();
    if (!returnedOrderIds.has(id)) continue;
    latest_id = Math.max(latest_id, Number(row.id));
  }
  return latest_id;
}

export async function executePollRecentOrders(input: PollRecentOrdersInput): Promise<PollRecentOrdersResult> {
  if (input.terminal_id && input.vendorId) {
    await recordPosTerminalHeartbeat({
      restaurantId: input.restaurantId,
      vendorId: input.vendorId,
      terminalId: input.terminal_id,
      appVersion: input.app_version,
    });
  }

  const recoverySet = new Set<string>();
  const incremental = await fetchIncrementalOrders(input.restaurantId, input.after_id, input.limit);

  if (!input.include_unacked) {
    const returnedIds = new Set(incremental.map((o) => o.id.toString()));
    const latest_id = resolveLatestIncrementalId(input.after_id, incremental, returnedIds);
    const outboxMap = await loadOutboxByOrderIds(incremental.map((o) => o.id.toString()));
    const enriched = await enrichPollOrders(input.restaurantId, incremental, recoverySet, outboxMap);
    return {
      orders: enriched,
      latest_id,
      limit: input.limit,
    };
  }

  const {
    orders: unackedOrders,
    has_more: unacked_has_more,
    last_unacked_id,
  } = await fetchUnackedRecoveryCandidates(
    input.restaurantId,
    input.unacked_after_id,
    input.limit
  );

  for (const o of unackedOrders) recoverySet.add(o.id.toString());

  const mergedById = new Map<string, orders>();
  for (const o of unackedOrders) mergedById.set(o.id.toString(), o);
  for (const o of incremental) {
    mergedById.set(o.id.toString(), o);
  }

  const merged = [...mergedById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const capped = merged.slice(0, input.limit);
  const returnedIds = new Set(capped.map((o) => o.id.toString()));
  const latest_id = resolveLatestIncrementalId(input.after_id, incremental, returnedIds);

  const allIds = [...new Set([...capped.map((o) => o.id.toString()), ...incremental.map((o) => o.id.toString())])];
  const outboxMap = await loadOutboxByOrderIds(allIds);
  const enriched = await enrichPollOrders(input.restaurantId, capped, recoverySet, outboxMap);

  return {
    orders: enriched,
    latest_id,
    limit: input.limit,
    unacked_returned: unackedOrders.length,
    unacked_has_more,
    next_unacked_after_id: unacked_has_more ? last_unacked_id : undefined,
  };
}