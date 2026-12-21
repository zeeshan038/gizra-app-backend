import { Request, Response } from 'express';
import prisma from '../../config/database';
import {
  adminWhatsappBroadcastPreviewSchema,
  adminWhatsappBroadcastSendSchema,
  adminWhatsappCouponWinnerSchema,
} from '../../schemas/admin/Whatsapp';
import {
  createWhatsappBroadcast,
  previewWhatsappBroadcastAudience,
  sendCouponWinnerWhatsapp,
} from '../../utils/whatsapp/broadcast';
import {
  isWhatsappCouponEnabled,
  isWhatsappMarketingEnabled,
  isWhatsappMasterEnabled,
  isWhatsappRestaurantDailySalesEnabled,
  isWhatsappRestaurantNewOrderEnabled,
  isWhatsappRestaurantNewOrderV3Enabled,
  isWhatsappRestaurantOrderCancelledEnabled,
  isWhatsappSuperAdminNewOrderEnabled,
  isWhatsappSuperAdminOrderCancelledEnabled,
  isWhatsappSuperAdminStuckOrderEnabled,
  isWhatsappDriverNewOrderEnabled,
  resolveContentSid,
  twilioCredentialsReady,
} from '../../utils/whatsapp/config';
import {
  isWhatsappAppReviewEnvFlagOn,
  loadAppReviewPanelSettings,
  upsertAppReviewPanelSettings,
} from '../../utils/whatsapp/appReviewSettings';
import { adminWhatsappAppReviewSettingsSchema } from '../../schemas/admin/Whatsapp';
import type { WhatsappMessageType } from '../../utils/whatsapp/types';

function adminId(req: Request): number | null {
  const id = (req as any).admin?.id ?? (req as any).user?.id;
  const n = Number(id);
  return Number.isFinite(n) ? n : null;
}

/**
 * @Route GET /api/admin/whatsapp/status
 */
export const getWhatsappStatus = async (_req: Request, res: Response): Promise<any> => {
  const types: WhatsappMessageType[] = [
    'login_otp',
    'order_confirmed',
    'out_for_delivery',
    'order_delivered',
    'order_cancelled',
    'abandoned_cart',
    'coupon_winner',
    'marketing_broadcast',
    'restaurant_new_order',
    'restaurant_new_order_v3',
    'super_admin_new_order',
    'restaurant_order_cancelled',
    'super_admin_order_cancelled',
    'super_admin_stuck_order',
    'driver_order_request',
    'restaurant_daily_sales',
    'app_store_review',
  ];
  const content_sids: Record<string, { he: string | null; en: string | null }> = {};
  for (const t of types) {
    content_sids[t] = {
      he: resolveContentSid(t, 'he'),
      en: resolveContentSid(t, 'en'),
    };
  }
  const appReview = await loadAppReviewPanelSettings();

  return res.status(200).json({
    status: true,
    data: {
      whatsapp_enabled: isWhatsappMasterEnabled(),
      twilio_credentials_ready: twilioCredentialsReady(),
      marketing_enabled: isWhatsappMarketingEnabled(),
      coupon_enabled: isWhatsappCouponEnabled(),
      restaurant_new_order_enabled: isWhatsappRestaurantNewOrderEnabled(),
      restaurant_new_order_v3_enabled: isWhatsappRestaurantNewOrderV3Enabled(),
      super_admin_new_order_enabled: isWhatsappSuperAdminNewOrderEnabled(),
      restaurant_order_cancelled_enabled: isWhatsappRestaurantOrderCancelledEnabled(),
      super_admin_order_cancelled_enabled: isWhatsappSuperAdminOrderCancelledEnabled(),
      super_admin_stuck_order_enabled: isWhatsappSuperAdminStuckOrderEnabled(),
      driver_new_order_enabled: isWhatsappDriverNewOrderEnabled(),
      restaurant_daily_sales_enabled: isWhatsappRestaurantDailySalesEnabled(),
      app_review_env_enabled: isWhatsappAppReviewEnvFlagOn(),
      app_review: {
        ...appReview,
        content_sid_he: resolveContentSid('app_store_review', 'he'),
        content_sid_en: resolveContentSid('app_store_review', 'en'),
      },
      content_sids,
    },
  });
};

/**
 * @Route GET /api/admin/whatsapp/app-review
 */
export const getWhatsappAppReviewSettings = async (_req: Request, res: Response): Promise<any> => {
  const settings = await loadAppReviewPanelSettings();
  return res.status(200).json({
    status: true,
    data: {
      settings: {
        ...settings,
        content_sid_he: resolveContentSid('app_store_review', 'he'),
        content_sid_en: resolveContentSid('app_store_review', 'en'),
      },
    },
  });
};

/**
 * @Route PUT /api/admin/whatsapp/app-review
 */
export const putWhatsappAppReviewSettings = async (req: Request, res: Response): Promise<any> => {
  const validated = adminWhatsappAppReviewSettingsSchema.validate(req.body, {
    stripUnknown: true,
  });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }
  const v = validated.value;
  const settings = await upsertAppReviewPanelSettings({
    panel_enabled: v.panel_enabled,
    delay_minutes: v.delay_minutes,
    cooldown_days: v.cooldown_days,
  });
  return res.status(200).json({
    status: true,
    msg: 'App review WhatsApp settings saved',
    data: {
      settings: {
        ...settings,
        content_sid_he: resolveContentSid('app_store_review', 'he'),
        content_sid_en: resolveContentSid('app_store_review', 'en'),
      },
    },
  });
};

/**
 * @Route POST /api/admin/whatsapp/broadcasts/preview
 */
export const previewWhatsappBroadcast = async (req: Request, res: Response): Promise<any> => {
  const validated = adminWhatsappBroadcastPreviewSchema.validate(req.body, {
    stripUnknown: true,
  });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }
  const v = validated.value;
  const preview = await previewWhatsappBroadcastAudience({
    audience: v.audience,
    zoneId: v.zone_id ?? null,
    customerIds: v.customer_ids,
  });
  return res.status(200).json({
    status: true,
    data: {
      ...preview,
      locale: v.locale || 'he',
      promotional_text: v.promotional_text || '',
      coupon_code: v.coupon_code || null,
      expiry_date: v.expiry_date || null,
      media_url: v.media_url || null,
    },
  });
};

/**
 * @Route POST /api/admin/whatsapp/broadcasts
 */
export const sendWhatsappBroadcast = async (req: Request, res: Response): Promise<any> => {
  if (!isWhatsappMarketingEnabled()) {
    return res.status(400).json({
      status: false,
      msg: 'WhatsApp marketing is disabled (set WHATSAPP_ENABLED=1 and WHATSAPP_MARKETING_ENABLED=1)',
    });
  }

  const validated = adminWhatsappBroadcastSendSchema.validate(req.body, {
    stripUnknown: true,
  });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }
  const v = validated.value;

  try {
    const created = await createWhatsappBroadcast({
      adminId: adminId(req),
      locale: v.locale,
      promotionalText: v.promotional_text,
      couponCode: v.coupon_code,
      expiryDate: v.expiry_date,
      mediaUrl: v.media_url,
      zoneId: v.zone_id ?? null,
      audience: v.audience,
      customerIds: v.customer_ids,
    });
    return res.status(200).json({
      status: true,
      msg: 'Broadcast queued',
      data: created,
    });
  } catch (e) {
    console.error('[admin/whatsapp/broadcast]', e);
    return res.status(500).json({
      status: false,
      msg: e instanceof Error ? e.message : 'Broadcast failed',
    });
  }
};

/**
 * @Route GET /api/admin/whatsapp/broadcasts
 */
export const listWhatsappBroadcasts = async (req: Request, res: Response): Promise<any> => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;

  const [total, rows] = await Promise.all([
    prisma.whatsapp_broadcasts.count(),
    prisma.whatsapp_broadcasts.findMany({
      orderBy: { id: 'desc' },
      skip,
      take: limit,
    }),
  ]);

  return res.status(200).json({
    status: true,
    data: rows.map((r) => ({
      id: r.id.toString(),
      status: r.status,
      locale: r.locale,
      promotional_text: r.promotional_text,
      coupon_code: r.coupon_code,
      expiry_date: r.expiry_date,
      media_url: r.media_url,
      zone_id: r.zone_id != null ? Number(r.zone_id) : null,
      audience: r.audience,
      recipient_count: r.recipient_count,
      sent_count: r.sent_count,
      failed_count: r.failed_count,
      skipped_count: r.skipped_count,
      created_at: r.created_at,
      completed_at: r.completed_at,
    })),
    meta: { page, limit, total },
  });
};

/**
 * @Route GET /api/admin/whatsapp/broadcasts/:id
 */
export const getWhatsappBroadcast = async (req: Request, res: Response): Promise<any> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ status: false, msg: 'Invalid id' });
  }
  const row = await prisma.whatsapp_broadcasts.findUnique({ where: { id: BigInt(id) } });
  if (!row) return res.status(404).json({ status: false, msg: 'Not found' });

  const messageStats = await prisma.whatsapp_messages.groupBy({
    by: ['status'],
    where: { broadcast_id: id },
    _count: { _all: true },
  });

  return res.status(200).json({
    status: true,
    data: {
      id: row.id.toString(),
      status: row.status,
      locale: row.locale,
      promotional_text: row.promotional_text,
      coupon_code: row.coupon_code,
      expiry_date: row.expiry_date,
      media_url: row.media_url,
      zone_id: row.zone_id != null ? Number(row.zone_id) : null,
      audience: row.audience,
      recipient_count: row.recipient_count,
      sent_count: row.sent_count,
      failed_count: row.failed_count,
      skipped_count: row.skipped_count,
      created_at: row.created_at,
      completed_at: row.completed_at,
      message_stats: messageStats.map((s) => ({
        status: s.status,
        count: s._count._all,
      })),
    },
  });
};

/**
 * @Route POST /api/admin/whatsapp/coupon-winner
 */
export const sendWhatsappCouponWinner = async (req: Request, res: Response): Promise<any> => {
  if (!isWhatsappCouponEnabled()) {
    return res.status(400).json({
      status: false,
      msg: 'WhatsApp coupon notifications disabled (WHATSAPP_COUPON_ENABLED)',
    });
  }

  const validated = adminWhatsappCouponWinnerSchema.validate(req.body, {
    stripUnknown: true,
  });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }

  const result = await sendCouponWinnerWhatsapp({
    userId: validated.value.user_id,
    couponId: validated.value.coupon_id,
    locale: validated.value.locale,
  });

  if (!result.sent) {
    return res.status(400).json({
      status: false,
      msg: result.reason || 'Send failed',
    });
  }

  return res.status(200).json({
    status: true,
    msg: 'Coupon WhatsApp queued/sent',
    data: { message_id: result.messageId },
  });
};

/**
 * @Route GET /api/admin/whatsapp/messages
 */
export const listWhatsappMessages = async (req: Request, res: Response): Promise<any> => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const messageType = typeof req.query.message_type === 'string' ? req.query.message_type : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;

  const where: Record<string, unknown> = {};
  if (messageType) where.message_type = messageType;
  if (status) where.status = status;

  const [total, rows] = await Promise.all([
    prisma.whatsapp_messages.count({ where }),
    prisma.whatsapp_messages.findMany({
      where,
      orderBy: { id: 'desc' },
      skip,
      take: limit,
    }),
  ]);

  return res.status(200).json({
    status: true,
    data: rows.map((r) => ({
      id: r.id.toString(),
      message_type: r.message_type,
      locale: r.locale,
      status: r.status,
      to_phone: r.to_phone,
      user_id: r.user_id != null ? String(r.user_id) : null,
      order_id: r.order_id != null ? String(r.order_id) : null,
      twilio_sid: r.twilio_sid,
      error_message: r.error_message,
      created_at: r.created_at,
      sent_at: r.sent_at,
      delivered_at: r.delivered_at,
    })),
    meta: { page, limit, total },
  });
};
