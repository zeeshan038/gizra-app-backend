import type { orders } from '@prisma/client';
import prisma from '../../config/database';
import { getBusinessSetting } from '../consumer/businessSettings';
import {
  isValidStoreUrl,
  isWhatsappAppReviewAutomationActive,
  loadAppReviewPanelSettings,
} from './appReviewSettings';
import { resolveWhatsappLocale } from './locale';
import { enqueueWhatsappMessage } from './messages';
import { normalizePhoneE164 } from './phone';

const TERMINAL_ORDER_STATUSES = new Set([
  'canceled',
  'failed',
  'refunded',
  'refund_requested',
  'refund_request_canceled',
]);

export type CustomerPlatform = 'ios' | 'android' | 'unknown';

export async function resolveCustomerPlatform(userId: number): Promise<CustomerPlatform> {
  const uid = BigInt(userId);
  const prompt = await prisma.app_review_prompts.findFirst({
    where: { user_id: uid },
    orderBy: { prompted_at: 'desc' },
    select: { platform: true },
  });
  if (prompt?.platform) {
    const p = prompt.platform.toLowerCase();
    if (p.includes('ios') || p.includes('iphone') || p === 'apple') return 'ios';
    if (p.includes('android')) return 'android';
  }
  const feedback = await prisma.app_feedback.findUnique({
    where: { user_id: uid },
    select: { platform: true },
  });
  if (feedback?.platform) {
    const p = feedback.platform.toLowerCase();
    if (p.includes('ios') || p.includes('iphone') || p === 'apple') return 'ios';
    if (p.includes('android')) return 'android';
  }
  return 'unknown';
}

function customerDisplayName(
  fName: string | null | undefined,
  locale: 'he' | 'en'
): string {
  const n = fName?.trim();
  if (n) return n;
  return locale === 'he' ? 'לקוח/ה יקר/ה' : 'there';
}

export async function buildAppStoreReviewVariables(input: {
  userId: number;
  restaurantName: string;
  customerFirstName: string | null;
  locale: 'he' | 'en';
  platform: CustomerPlatform;
}): Promise<Record<string, string>> {
  const [iosUrl, androidUrl] = await Promise.all([
    getBusinessSetting('app_url_ios'),
    getBusinessSetting('app_url_android'),
  ]);
  const ios = isValidStoreUrl(iosUrl) ? iosUrl!.trim() : '';
  const android = isValidStoreUrl(androidUrl) ? androidUrl!.trim() : '';
  const name = customerDisplayName(input.customerFirstName, input.locale);
  const restaurant = input.restaurantName?.trim() || (input.locale === 'he' ? 'המסעדה' : 'your restaurant');

  let linkPrimary = '';
  let linkSecondary = '';
  if (input.platform === 'ios') {
    linkPrimary = ios || android;
    linkSecondary = android && android !== linkPrimary ? android : '';
  } else if (input.platform === 'android') {
    linkPrimary = android || ios;
    linkSecondary = ios && ios !== linkPrimary ? ios : '';
  } else {
    linkPrimary = ios || android;
    linkSecondary = android && android !== linkPrimary ? android : ios && ios !== linkPrimary ? ios : '';
  }

  return {
    '1': name,
    '2': restaurant,
    '3': linkPrimary || linkSecondary || (input.locale === 'he' ? 'https://gizra.app' : 'https://gizra.app'),
    '4': linkSecondary || linkPrimary || '',
  };
}

/**
 * Schedule post-delivery app store review WhatsApp (does not alter order_delivered template).
 * Call only when order has just reached delivered.
 */
export async function scheduleAppStoreReviewWhatsapp(orderInput: orders | bigint): Promise<void> {
  if (!(await isWhatsappAppReviewAutomationActive())) return;

  const order =
    typeof orderInput === 'bigint'
      ? await prisma.orders.findUnique({ where: { id: orderInput } })
      : orderInput;
  if (!order || order.is_guest || order.user_id == null) return;
  if (order.order_status !== 'delivered') return;

  const panel = await loadAppReviewPanelSettings();
  const deliveredAt = order.delivered ?? order.updated_at ?? new Date();
  if (panel.panel_started_at) {
    const started = new Date(panel.panel_started_at);
    if (!Number.isNaN(started.getTime()) && deliveredAt < started) {
      return;
    }
  }

  const userId = Number(order.user_id);
  if (!Number.isFinite(userId)) return;

  const user = await prisma.users.findUnique({
    where: { id: BigInt(userId) },
    select: {
      id: true,
      phone: true,
      f_name: true,
      current_language_key: true,
      whatsapp_marketing_opt_in: true,
    },
  });
  if (!user?.phone?.trim() || !normalizePhoneE164(user.phone)) return;
  if (!user.whatsapp_marketing_opt_in) return;

  const delayMs = panel.delay_minutes * 60_000;
  const sendAt = new Date(deliveredAt.getTime() + delayMs);

  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(Number(order.restaurant_id)) },
    select: { name: true },
  });

  const locale = resolveWhatsappLocale(user.current_language_key);
  const platform = await resolveCustomerPlatform(userId);
  const variables = await buildAppStoreReviewVariables({
    userId,
    restaurantName: restaurant?.name ?? '',
    customerFirstName: user.f_name,
    locale,
    platform,
  });

  const idempotencyKey = `app_store_review:order:${order.id}`;
  const existing = await prisma.whatsapp_messages.findUnique({
    where: { idempotency_key: idempotencyKey },
  });
  if (
    existing &&
    ['sent', 'delivered', 'read', 'queued'].includes(existing.status)
  ) {
    return;
  }

  await enqueueWhatsappMessage({
    messageType: 'app_store_review',
    locale,
    toPhone: user.phone,
    variables,
    idempotencyKey,
    userId: user.id,
    orderId: order.id,
    requireMarketingOptIn: true,
    sendNow: false,
    nextAttemptAt: sendAt,
  });
}

export async function userWithinAppReviewCooldown(
  userId: number,
  cooldownDays: number,
  excludeMessageId?: bigint
): Promise<{ blocked: boolean; lastSentAt: Date | null }> {
  const since = new Date(Date.now() - cooldownDays * 24 * 60 * 60 * 1000);
  const row = await prisma.whatsapp_messages.findFirst({
    where: {
      user_id: userId,
      message_type: 'app_store_review',
      status: { in: ['sent', 'delivered', 'read'] },
      ...(excludeMessageId != null ? { id: { not: excludeMessageId } } : {}),
      OR: [
        { sent_at: { gte: since } },
        { delivered_at: { gte: since } },
      ],
    },
    orderBy: [{ sent_at: 'desc' }, { queued_at: 'desc' }],
    select: { sent_at: true, queued_at: true, status: true },
  });
  if (!row) return { blocked: false, lastSentAt: null };
  const lastSentAt = row.sent_at ?? row.queued_at;
  return { blocked: true, lastSentAt };
}

export async function revalidateAppStoreReviewWhatsappRow(row: {
  id: bigint;
  order_id: number | null;
  user_id: number | null;
  twilio_sid: string | null;
}): Promise<{ ok: boolean; reason?: string }> {
  if (!(await isWhatsappAppReviewAutomationActive())) {
    await prisma.whatsapp_messages.update({
      where: { id: row.id },
      data: {
        status: 'skipped',
        error_message: 'app_review_disabled',
        updated_at: new Date(),
      },
    });
    return { ok: false, reason: 'app_review_disabled' };
  }

  const panel = await loadAppReviewPanelSettings();
  if (row.user_id != null) {
    const peerSending = await prisma.whatsapp_messages.findFirst({
      where: {
        user_id: row.user_id,
        message_type: 'app_store_review',
        status: { in: ['sent', 'delivered', 'read'] },
        id: { not: row.id },
        sent_at: { gte: new Date(Date.now() - 5 * 60_000) },
      },
    });
    if (peerSending) {
      await prisma.whatsapp_messages.update({
        where: { id: row.id },
        data: {
          status: 'skipped',
          error_message: 'duplicate_in_flight',
          updated_at: new Date(),
        },
      });
      return { ok: false, reason: 'duplicate_in_flight' };
    }

    const cooldown = await userWithinAppReviewCooldown(
      row.user_id,
      panel.cooldown_days,
      row.id
    );
    if (cooldown.blocked) {
      await prisma.whatsapp_messages.update({
        where: { id: row.id },
        data: {
          status: 'skipped',
          error_message: 'cooldown_active',
          updated_at: new Date(),
        },
      });
      return { ok: false, reason: 'cooldown_active' };
    }
  }

  if (row.order_id == null) {
    return { ok: false, reason: 'missing_order' };
  }

  const order = await prisma.orders.findUnique({
    where: { id: BigInt(row.order_id) },
    select: {
      order_status: true,
      refunded: true,
      refund_requested: true,
      canceled: true,
      is_guest: true,
      user_id: true,
    },
  });
  if (!order || order.order_status !== 'delivered') {
    await prisma.whatsapp_messages.update({
      where: { id: row.id },
      data: {
        status: 'skipped',
        error_message: 'order_not_delivered',
        updated_at: new Date(),
      },
    });
    return { ok: false, reason: 'order_not_delivered' };
  }
  if (
    TERMINAL_ORDER_STATUSES.has(order.order_status) ||
    order.refunded != null ||
    order.refund_requested != null ||
    order.canceled != null
  ) {
    await prisma.whatsapp_messages.update({
      where: { id: row.id },
      data: {
        status: 'skipped',
        error_message: 'order_refunded_or_cancelled',
        updated_at: new Date(),
      },
    });
    return { ok: false, reason: 'order_refunded_or_cancelled' };
  }

  const userId = order.user_id != null ? Number(order.user_id) : null;
  if (userId == null) {
    return { ok: false, reason: 'missing_user' };
  }
  const user = await prisma.users.findUnique({
    where: { id: BigInt(userId) },
    select: { phone: true, whatsapp_marketing_opt_in: true },
  });
  if (!user?.whatsapp_marketing_opt_in) {
    await prisma.whatsapp_messages.update({
      where: { id: row.id },
      data: {
        status: 'skipped',
        error_message: 'marketing_opt_out',
        updated_at: new Date(),
      },
    });
    return { ok: false, reason: 'marketing_opt_out' };
  }
  if (!user.phone?.trim() || !normalizePhoneE164(user.phone)) {
    await prisma.whatsapp_messages.update({
      where: { id: row.id },
      data: {
        status: 'skipped',
        error_message: 'invalid_phone',
        updated_at: new Date(),
      },
    });
    return { ok: false, reason: 'invalid_phone' };
  }

  return { ok: true };
}