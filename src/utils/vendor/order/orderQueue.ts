import { Prisma } from '@prisma/client';
import {
  OrderListStatus,
  buildStatusFilter,
  restaurantOrdersBase,
} from './query';

/** Align with vendor prep reminder — pre-orders leave Scheduled tab inside this window. */
export const VENDOR_SCHEDULED_QUEUE_LEAD_MINUTES = 45;

const VENDOR_TERMINAL_STATUSES = [
  'canceled',
  'delivered',
  'refunded',
  'refund_requested',
  'failed',
] as const;

export const VENDOR_ORDER_QUEUE_TYPES = ['scheduled', 'active'] as const;
export type VendorOrderQueueType = (typeof VENDOR_ORDER_QUEUE_TYPES)[number];

/** Operational tabs — hide future pre-orders so kitchen does not prep early. */
const OPERATIONAL_LIST_STATUSES = new Set<OrderListStatus>([
  'pending',
  'confirmed',
  'accepted',
  'cooking',
  'ready_for_delivery',
  'food_on_the_way',
]);

/** True pre-order: scheduled flag and delivery time later than placement (not ASAP disguised). */
export function isVendorPreorderRow(row: {
  scheduled: boolean;
  schedule_at: Date | null;
  created_at: Date | null;
}): boolean {
  if (!row.scheduled || !row.schedule_at) return false;
  if (!row.created_at) return true;
  return row.schedule_at.getTime() > row.created_at.getTime() + 60_000;
}

/** Dedicated Scheduled tab — not yet in kitchen prep window. */
export function vendorScheduledQueueWhere(
  leadMinutes = VENDOR_SCHEDULED_QUEUE_LEAD_MINUTES
): Prisma.ordersWhereInput {
  const kitchenActiveAt = new Date(Date.now() + leadMinutes * 60_000);
  return {
    scheduled: true,
    schedule_at: { not: null, gt: kitchenActiveAt },
    order_status: { notIn: [...VENDOR_TERMINAL_STATUSES] },
  };
}

export function vendorActiveQueueExclusionWhere(
  leadMinutes = VENDOR_SCHEDULED_QUEUE_LEAD_MINUTES
): Prisma.ordersWhereInput {
  return {
    NOT: vendorScheduledQueueWhere(leadMinutes),
  };
}

function resolveQueueType(
  status: OrderListStatus,
  type?: VendorOrderQueueType
): VendorOrderQueueType | undefined {
  if (type) return type;
  if (status === 'scheduled') return 'scheduled';
  if (OPERATIONAL_LIST_STATUSES.has(status)) return 'active';
  return undefined;
}

export function buildVendorOrderListWhere(input: {
  restaurantId: number;
  status: OrderListStatus;
  queueType?: VendorOrderQueueType;
}): Prisma.ordersWhereInput {
  const queue = resolveQueueType(input.status, input.queueType);
  const parts: Prisma.ordersWhereInput[] = [
    restaurantOrdersBase(input.restaurantId),
    buildStatusFilter(input.status === 'scheduled' ? 'all' : input.status),
  ];

  if (queue === 'scheduled') {
    parts.push(vendorScheduledQueueWhere());
  } else if (queue === 'active') {
    parts.push(vendorActiveQueueExclusionWhere());
  }

  return { AND: parts };
}

export function vendorOrderListOrderBy(
  status: OrderListStatus,
  queueType?: VendorOrderQueueType
): Prisma.ordersOrderByWithRelationInput {
  const queue = resolveQueueType(status, queueType);
  if (queue === 'scheduled' || status === 'scheduled') {
    return { schedule_at: 'asc' };
  }
  return { id: 'desc' };
}

export function vendorScheduledTabCountWhere(restaurantId: number): Prisma.ordersWhereInput {
  return {
    AND: [restaurantOrdersBase(restaurantId), vendorScheduledQueueWhere()],
  };
}