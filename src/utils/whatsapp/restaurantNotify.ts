import prisma from '../../config/database';
import {
  isWhatsappRestaurantDailySalesEnabled,
  isWhatsappRestaurantNewOrderEnabled,
  restaurantWhatsappDefaultLocale,
} from './config';
import { isRestaurantWhatsappPanelGloballyEnabled } from './incomingOrderWhatsappSettings';
import { enqueueWhatsappMessage } from './messages';
import type { WhatsappLocale } from './types';

const ISRAEL_TZ = 'Asia/Jerusalem';

function formatIls(amount: number): string {
  const n = Number.isFinite(amount) ? amount : 0;
  return n.toFixed(2);
}

function localeParts(date: Date, timeZone: string) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
  };
}

export function israelYmd(date = new Date()): string {
  const p = localeParts(date, ISRAEL_TZ);
  return `${p.year}-${p.month}-${p.day}`;
}

export function israelMinutesOfDay(date = new Date()): number {
  const p = localeParts(date, ISRAEL_TZ);
  return p.hour * 60 + p.minute;
}

/** Start/end UTC for an Israel calendar day YYYY-MM-DD */
export function israelDayBoundsUtc(ymd: string): { start: Date; end: Date } {
  const [y, m, d] = ymd.split('-').map(Number);
  // Scan UTC hours around the civil day until Israel local is ymd 00:00
  let startMs: number | null = null;
  for (let utcH = -5; utcH <= 30 && startMs == null; utcH++) {
    for (let utcM = 0; utcM < 60; utcM += 1) {
      const cand = Date.UTC(y, m - 1, d, utcH, utcM, 0);
      const p = localeParts(new Date(cand), ISRAEL_TZ);
      const cur = `${p.year}-${p.month}-${p.day}`;
      if (cur === ymd && p.hour === 0 && p.minute === 0) {
        startMs = cand;
        break;
      }
    }
  }
  if (startMs == null) {
    // Fallback UTC midnight (imperfect DST) — better than crashing
    startMs = Date.UTC(y, m - 1, d, 22, 0, 0) - 24 * 3600_000;
  }
  const start = new Date(startMs);
  const nextDay = new Date(startMs + 36 * 3600_000);
  const nextYmd = israelYmd(nextDay);
  // Find next midnight
  let endMs = startMs + 24 * 3600_000;
  for (let i = 0; i < 36 * 60; i++) {
    const t = startMs + i * 60_000;
    if (israelYmd(new Date(t)) === nextYmd && israelMinutesOfDay(new Date(t)) === 0) {
      endMs = t;
      break;
    }
  }
  return { start, end: new Date(endMs) };
}

function closingMinutesFromDb(closeingTime: Date | null): number | null {
  if (!closeingTime) return null;
  // Prisma Time mapped as Date — use UTC hours/minutes from the time value
  const h = closeingTime.getUTCHours();
  const m = closeingTime.getUTCMinutes();
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

export async function resolveRestaurantPhoneForWhatsapp(restaurantId: number): Promise<{
  phone: string | null;
  name: string;
  locale: WhatsappLocale;
}> {
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { name: true, phone: true, vendor_id: true },
  });
  if (!restaurant) {
    return { phone: null, name: 'Restaurant', locale: restaurantWhatsappDefaultLocale() };
  }

  let phone = restaurant.phone?.trim() || null;
  if (!phone && restaurant.vendor_id != null) {
    const vendor = await prisma.vendors.findUnique({
      where: { id: BigInt(Number(restaurant.vendor_id)) },
      select: { phone: true },
    });
    phone = vendor?.phone?.trim() || null;
  }

  return {
    phone,
    name: restaurant.name?.trim() || 'Restaurant',
    locale: restaurantWhatsappDefaultLocale(),
  };
}

export type RestaurantNewOrderWhatsappEnqueueResult = {
  id: string;
  status: string;
  skipped?: string;
};

export type RestaurantNewOrderWhatsappDispatch = {
  /** When true, fulfillment outbox may set notify_whatsapp_at. */
  stampChannel: boolean;
  reason?: string;
};

const INCOMING_ORDER_WHATSAPP_INTENTIONAL_SKIPS = new Set([
  'restaurant_new_order_disabled',
  'restaurant_whatsapp_admin_disabled',
  'super_admin_new_order_disabled',
  'restaurant_order_cancelled_disabled',
  'super_admin_order_cancelled_disabled',
  'restaurant_cancel_ineligible_order',
  'order_not_open_for_incoming_whatsapp',
]);

const DURABLE_WHATSAPP_QUEUE_STATUSES = new Set([
  'queued',
  'sent',
  'failed',
  'delivered',
  'read',
  'undelivered',
]);

/**
 * Classify enqueue outcome for fulfillment outbox (pure — unit tested).
 * Durable row + worker retry counts as successful handoff; immediate Twilio failure included.
 */
export function interpretRestaurantNewOrderWhatsappEnqueue(
  result: RestaurantNewOrderWhatsappEnqueueResult
): RestaurantNewOrderWhatsappDispatch {
  if (result.skipped) {
    if (INCOMING_ORDER_WHATSAPP_INTENTIONAL_SKIPS.has(result.skipped)) {
      return { stampChannel: true, reason: result.skipped };
    }
    return { stampChannel: false, reason: result.skipped };
  }

  const id = result.id?.trim();
  if (!id || id === '0') {
    return { stampChannel: false, reason: 'whatsapp_enqueue_failed' };
  }

  if (DURABLE_WHATSAPP_QUEUE_STATUSES.has(result.status)) {
    return { stampChannel: true, reason: `handed_off:${result.status}` };
  }

  return { stampChannel: false, reason: `unexpected_whatsapp_status:${result.status}` };
}

export function aggregateIncomingOrderWhatsappLeg(
  results: RestaurantNewOrderWhatsappDispatch[]
): RestaurantNewOrderWhatsappDispatch {
  if (!results.length) {
    return { stampChannel: false, reason: 'whatsapp_no_recipients' };
  }
  if (results.every((r) => r.stampChannel)) {
    return { stampChannel: true };
  }
  const failed = results.find((r) => !r.stampChannel);
  return failed ?? { stampChannel: false, reason: 'whatsapp_partial_failure' };
}

/**
 * V2 template path (default until WHATSAPP_RESTAURANT_NEW_ORDER_V3_ENABLED).
 * Idempotent: restaurant_new_order:{orderId}
 */
export async function notifyRestaurantNewOrderWhatsappV2(input: {
  orderId: string | number | bigint;
  restaurantId: number;
  orderAmount: number;
}): Promise<RestaurantNewOrderWhatsappDispatch> {
  if (!isWhatsappRestaurantNewOrderEnabled()) {
    return interpretRestaurantNewOrderWhatsappEnqueue({
      id: '0',
      status: 'skipped',
      skipped: 'restaurant_new_order_disabled',
    });
  }
  if (!(await isRestaurantWhatsappPanelGloballyEnabled())) {
    return interpretRestaurantNewOrderWhatsappEnqueue({
      id: '0',
      status: 'skipped',
      skipped: 'restaurant_whatsapp_admin_disabled',
    });
  }

  const { phone, name, locale } = await resolveRestaurantPhoneForWhatsapp(input.restaurantId);
  if (!phone) {
    return { stampChannel: false, reason: 'restaurant_phone_missing' };
  }

  const orderNo = String(input.orderId);
  // v2 templates: {{4}} = order id only (Twilio button:
  // https://restaurant.gizra.app/orders/detail/{{4}})
  const result = await enqueueWhatsappMessage({
    messageType: 'restaurant_new_order',
    locale,
    toPhone: phone,
    variables: {
      '1': name,
      '2': orderNo,
      '3': formatIls(Number(input.orderAmount) || 0),
      '4': orderNo,
    },
    idempotencyKey: `restaurant_new_order:${orderNo}`,
    orderId: typeof input.orderId === 'bigint' ? input.orderId : BigInt(String(input.orderId)),
    requireMarketingOptIn: false,
  });

  return interpretRestaurantNewOrderWhatsappEnqueue(result);
}

/** @deprecated Prefer dispatchIncomingOrderWhatsappFulfillment for outbox (restaurant + admin legs). */
export async function notifyRestaurantNewOrderWhatsapp(input: {
  orderId: string | number | bigint;
  restaurantId: number;
  orderAmount: number;
}): Promise<RestaurantNewOrderWhatsappDispatch> {
  const { restaurant } = await import('./incomingOrderWhatsapp').then((m) =>
    m.dispatchIncomingOrderWhatsappFulfillment({
      orderId: String(input.orderId),
      restaurantId: input.restaurantId,
      orderAmount: input.orderAmount,
    })
  );
  return restaurant;
}

export async function sendRestaurantDailySalesWhatsapp(input: {
  restaurantId: number;
  reportDateYmd: string;
}): Promise<{ sent: boolean; reason?: string }> {
  if (!isWhatsappRestaurantDailySalesEnabled()) {
    return { sent: false, reason: 'daily_sales_disabled' };
  }
  if (!(await isRestaurantWhatsappPanelGloballyEnabled())) {
    return { sent: false, reason: 'restaurant_whatsapp_admin_disabled' };
  }

  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(input.restaurantId) },
    select: { id: true, name: true, phone: true, vendor_id: true, status: true, active: true },
  });
  if (!restaurant || !restaurant.status || !restaurant.active) {
    return { sent: false, reason: 'restaurant_inactive' };
  }

  const { phone, name, locale } = await resolveRestaurantPhoneForWhatsapp(input.restaurantId);
  if (!phone) return { sent: false, reason: 'restaurant_phone_missing' };

  const { start, end } = israelDayBoundsUtc(input.reportDateYmd);
  const rows = await prisma.orders.findMany({
    where: {
      restaurant_id: input.restaurantId,
      order_status: 'delivered',
      delivered: { gte: start, lt: end },
    },
    select: { order_amount: true },
  });

  const count = rows.length;
  const total = rows.reduce((sum, o) => sum + (Number(o.order_amount) || 0), 0);

  const result = await enqueueWhatsappMessage({
    messageType: 'restaurant_daily_sales',
    locale,
    toPhone: phone,
    variables: {
      '1': name,
      '2': input.reportDateYmd,
      '3': String(count),
      '4': formatIls(total),
    },
    idempotencyKey: `restaurant_daily_sales:${input.restaurantId}:${input.reportDateYmd}`,
    requireMarketingOptIn: false,
  });

  if (result.skipped) return { sent: false, reason: result.skipped };
  return { sent: result.status === 'sent' || result.status === 'queued' };
}

export function shouldSendDailySalesNow(input: {
  mode: 'closing' | 'midnight';
  closeingTime: Date | null;
  now?: Date;
}): { due: boolean; reportDateYmd: string } {
  const now = input.now ?? new Date();
  const ymdToday = israelYmd(now);
  const mins = israelMinutesOfDay(now);

  if (input.mode === 'midnight') {
    // 00:00–00:20 Israel → previous day
    if (mins <= 20) {
      const prev = new Date(now.getTime() - 24 * 60 * 60_000);
      return { due: true, reportDateYmd: israelYmd(prev) };
    }
    return { due: false, reportDateYmd: ymdToday };
  }

  const closeMins = closingMinutesFromDb(input.closeingTime);
  if (closeMins == null) {
    // Fallback: midnight window
    if (mins <= 20) {
      const prev = new Date(now.getTime() - 24 * 60 * 60_000);
      return { due: true, reportDateYmd: israelYmd(prev) };
    }
    return { due: false, reportDateYmd: ymdToday };
  }

  // Within 25 minutes after closing → report for today (Israel)
  const windowEnd = closeMins + 25;
  if (mins >= closeMins && mins <= windowEnd) {
    return { due: true, reportDateYmd: ymdToday };
  }
  // Closing after midnight (e.g. 01:30): still same calendar "service" day = yesterday if before noon
  if (closeMins < 5 * 60 && mins >= closeMins && mins <= windowEnd) {
    const prev = new Date(now.getTime() - 24 * 60 * 60_000);
    return { due: true, reportDateYmd: israelYmd(prev) };
  }

  return { due: false, reportDateYmd: ymdToday };
}
