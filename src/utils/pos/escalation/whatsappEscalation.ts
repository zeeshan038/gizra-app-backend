import prisma from '../../../config/database';
import { enqueueWhatsappMessage } from '../../whatsapp/messages';
import { resolveRestaurantPhoneForWhatsapp } from '../../whatsapp/restaurantNotify';
import { loadRestaurantWhatsappOrderNotifySettings } from '../../whatsapp/incomingOrderWhatsappSettings';
import { isPosEscalationWhatsappEnabled } from './config';

export function restaurantOrderPanelLink(orderId: string): string {
  const base =
    process.env.GIZRA_RESTAURANT_PANEL_URL?.trim() ||
    process.env.WHATSAPP_E2E_RESTAURANT_PANEL_BASE?.trim() ||
    '';
  if (!base) return orderId;
  return `${base.replace(/\/$/, '')}/orders/detail/${orderId}`;
}

export function buildPosEscalationWhatsappVariables(input: {
  restaurantName: string;
  orderId: string;
}): Record<string, string> {
  const link = restaurantOrderPanelLink(input.orderId);
  return {
    '1': input.restaurantName,
    '2': input.orderId,
    '3': link,
  };
}

export async function dispatchPosEscalationWhatsapp(input: {
  orderId: string;
  restaurantId: number;
  toPhone: string;
  locale: 'he' | 'en';
  idempotencyKey: string;
}): Promise<{
  ok: boolean;
  sid?: string;
  skipped?: boolean;
  reason?: string;
  error?: string;
  ambiguous?: boolean;
}> {
  if (!isPosEscalationWhatsappEnabled()) {
    return { ok: false, skipped: true, reason: 'whatsapp_disabled' };
  }

  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(input.restaurantId) },
    select: { name: true },
  });
  const restaurantName = restaurant?.name?.trim() || 'Restaurant';

  const variables = buildPosEscalationWhatsappVariables({
    restaurantName,
    orderId: input.orderId,
  });

  const result = await enqueueWhatsappMessage({
    messageType: 'restaurant_pos_unacked_escalation',
    locale: input.locale,
    toPhone: input.toPhone,
    variables,
    idempotencyKey: input.idempotencyKey,
    orderId: BigInt(input.orderId),
    sendNow: true,
    requireMarketingOptIn: false,
  });

  if (result.skipped) {
    return { ok: false, skipped: true, reason: result.skipped };
  }
  if (result.status === 'queued' || result.status === 'sent' || result.status === 'failed') {
    if (result.id && result.id !== '0') {
      return { ok: true, sid: `wa:${result.id}` };
    }
  }
  return { ok: false, error: result.skipped ?? 'whatsapp_enqueue_failed' };
}

export async function resolveEscalationRecipients(restaurantId: number): Promise<
  Array<{ phone: string; locale: 'he' | 'en' }>
> {
  const settings = await loadRestaurantWhatsappOrderNotifySettings(restaurantId);
  if (settings?.enabled && settings.recipients.length) {
    return settings.recipients.map((r) => ({ phone: r.phone, locale: r.locale }));
  }
  const fallback = await resolveRestaurantPhoneForWhatsapp(restaurantId);
  if (fallback.phone) {
    return [{ phone: fallback.phone, locale: fallback.locale }];
  }
  return [];
}