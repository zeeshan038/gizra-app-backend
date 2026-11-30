import prisma from '../../config/database';
import { isWhatsappCouponEnabled, isWhatsappMarketingEnabled } from './config';
import { resolveWhatsappLocale } from './locale';
import { enqueueWhatsappMessage } from './messages';
import type { WhatsappLocale } from './types';

export type BroadcastAudience = 'all' | 'specific';

export async function previewWhatsappBroadcastAudience(input: {
  zoneId?: number | null;
  customerIds?: number[];
  audience: BroadcastAudience;
}): Promise<{
  recipient_count: number;
  opted_in_count: number;
  sample: Array<{ id: string; name: string; phone: string | null }>;
}> {
  const where: Record<string, unknown> = {
    status: true,
    phone: { not: null },
    whatsapp_marketing_opt_in: true,
  };
  if (input.audience === 'specific' && input.customerIds?.length) {
    where.id = { in: input.customerIds.map((id) => BigInt(id)) };
  } else if (input.zoneId != null && Number.isFinite(input.zoneId)) {
    where.zone_id = input.zoneId;
  }

  const [optedInCount, sample] = await Promise.all([
    prisma.users.count({ where }),
    prisma.users.findMany({
      where,
      select: { id: true, f_name: true, l_name: true, phone: true },
      take: 5,
      orderBy: { id: 'desc' },
    }),
  ]);

  return {
    recipient_count: optedInCount,
    opted_in_count: optedInCount,
    sample: sample.map((u) => ({
      id: u.id.toString(),
      name: `${u.f_name ?? ''} ${u.l_name ?? ''}`.trim(),
      phone: u.phone,
    })),
  };
}

export async function createWhatsappBroadcast(input: {
  adminId?: number | null;
  locale?: string | null;
  promotionalText: string;
  couponCode?: string | null;
  expiryDate?: string | null;
  mediaUrl?: string | null;
  zoneId?: number | null;
  audience: BroadcastAudience;
  customerIds?: number[];
}): Promise<{ broadcastId: string; recipient_count: number }> {
  if (!isWhatsappMarketingEnabled()) {
    throw new Error('whatsapp_marketing_disabled');
  }

  const locale: WhatsappLocale = resolveWhatsappLocale(input.locale);
  const preview = await previewWhatsappBroadcastAudience({
    zoneId: input.zoneId,
    customerIds: input.customerIds,
    audience: input.audience,
  });

  const broadcast = await prisma.whatsapp_broadcasts.create({
    data: {
      created_by_admin: input.adminId ?? null,
      message_type: 'marketing_broadcast',
      locale,
      status: 'queued',
      promotional_text: input.promotionalText,
      coupon_code: input.couponCode?.trim() || null,
      expiry_date: input.expiryDate?.trim() || null,
      media_url: input.mediaUrl?.trim() || null,
      zone_id: input.zoneId ?? null,
      audience: input.audience,
      customer_ids_json:
        input.audience === 'specific'
          ? JSON.stringify(input.customerIds ?? [])
          : null,
      recipient_count: preview.recipient_count,
      created_at: new Date(),
      updated_at: new Date(),
    },
  });

  return {
    broadcastId: broadcast.id.toString(),
    recipient_count: preview.recipient_count,
  };
}

/** Expand broadcast into per-recipient queued messages (worker sends). */
export async function enqueueBroadcastRecipients(broadcastId: bigint): Promise<number> {
  const broadcast = await prisma.whatsapp_broadcasts.findUnique({
    where: { id: broadcastId },
  });
  if (!broadcast || broadcast.status === 'completed') return 0;

  await prisma.whatsapp_broadcasts.update({
    where: { id: broadcastId },
    data: { status: 'sending', updated_at: new Date() },
  });

  const where: Record<string, unknown> = {
    status: true,
    phone: { not: null },
    whatsapp_marketing_opt_in: true,
  };
  if (broadcast.audience === 'specific' && broadcast.customer_ids_json) {
    try {
      const ids = JSON.parse(broadcast.customer_ids_json) as number[];
      where.id = { in: ids.map((id) => BigInt(id)) };
    } catch {
      /* ignore */
    }
  } else if (broadcast.zone_id != null) {
    where.zone_id = Number(broadcast.zone_id);
  }

  const users = await prisma.users.findMany({
    where,
    select: { id: true, phone: true, f_name: true, current_language_key: true },
    take: 50000,
  });

  const locale = resolveWhatsappLocale(broadcast.locale);
  let queued = 0;
  let skipped = 0;

  for (const user of users) {
    if (!user.phone?.trim()) {
      skipped += 1;
      continue;
    }
    const result = await enqueueWhatsappMessage({
      messageType: 'marketing_broadcast',
      locale,
      toPhone: user.phone,
      variables: {
        '1': broadcast.promotional_text || '',
        '2': broadcast.coupon_code || '-',
        '3': broadcast.expiry_date || '-',
      },
      idempotencyKey: `broadcast:${broadcast.id}:user:${user.id}`,
      userId: user.id,
      broadcastId: broadcast.id,
      mediaUrl: broadcast.media_url,
      requireMarketingOptIn: true,
      sendNow: false,
    });
    if (result.skipped) skipped += 1;
    else queued += 1;
  }

  await prisma.whatsapp_broadcasts.update({
    where: { id: broadcastId },
    data: {
      recipient_count: users.length,
      skipped_count: skipped,
      updated_at: new Date(),
    },
  });

  return queued;
}

export async function sendCouponWinnerWhatsapp(input: {
  userId: number;
  couponId: number;
  locale?: string | null;
}): Promise<{ sent: boolean; reason?: string; messageId?: string }> {
  if (!isWhatsappCouponEnabled()) {
    return { sent: false, reason: 'whatsapp_coupon_disabled' };
  }

  const [user, coupon] = await Promise.all([
    prisma.users.findUnique({
      where: { id: BigInt(input.userId) },
      select: {
        id: true,
        phone: true,
        f_name: true,
        current_language_key: true,
        whatsapp_marketing_opt_in: true,
      },
    }),
    prisma.coupons.findUnique({ where: { id: BigInt(input.couponId) } }),
  ]);

  if (!user?.phone) return { sent: false, reason: 'user_or_phone_missing' };
  if (!coupon || !coupon.status || !coupon.code) {
    return { sent: false, reason: 'coupon_invalid' };
  }
  if (!user.whatsapp_marketing_opt_in) {
    return { sent: false, reason: 'marketing_opt_out' };
  }

  const locale = resolveWhatsappLocale(input.locale ?? user.current_language_key);
  const name = user.f_name?.trim() || (locale === 'he' ? 'לקוח/ה' : 'Customer');
  const value =
    coupon.discount_type === 'percent' || coupon.discount_type === 'percentage'
      ? `${Number(coupon.discount)}%`
      : `₪${Number(coupon.discount)}`;
  const expiry = coupon.expire_date
    ? coupon.expire_date.toISOString().slice(0, 10)
    : '-';

  const result = await enqueueWhatsappMessage({
    messageType: 'coupon_winner',
    locale,
    toPhone: user.phone,
    variables: {
      '1': name,
      '2': coupon.code,
      '3': value,
      '4': expiry,
    },
    idempotencyKey: `coupon_winner:${coupon.id}:user:${user.id}`,
    userId: user.id,
    couponId: coupon.id,
    requireMarketingOptIn: true,
  });

  if (result.skipped) return { sent: false, reason: result.skipped };
  return {
    sent: result.status === 'sent' || result.status === 'queued',
    messageId: result.id,
  };
}
