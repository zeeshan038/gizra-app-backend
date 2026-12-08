import { Request, Response } from 'express';
import {
  adminRestaurantWhatsappOrderNotifySchema,
  adminSuperAdminWhatsappOrderNotifySchema,
} from '../../schemas/admin/Whatsapp';
import {
  isWhatsappRestaurantNewOrderV3Enabled,
  isWhatsappSuperAdminNewOrderEnabled,
  isWhatsappSuperAdminStuckOrderEnabled,
  isWhatsappDriverNewOrderEnabled,
} from '../../utils/whatsapp/config';
import {
  loadRestaurantWhatsappOrderNotifySettings,
  loadSuperAdminWhatsappOrderNotifySettings,
  upsertRestaurantWhatsappOrderNotify,
  upsertSuperAdminWhatsappOrderNotify,
} from '../../utils/whatsapp/incomingOrderWhatsappSettings';

function adminId(req: Request): number | null {
  const id = (req as { admin?: { id?: unknown }; user?: { id?: unknown } }).admin?.id
    ?? (req as { user?: { id?: unknown } }).user?.id;
  const n = Number(id);
  return Number.isFinite(n) ? n : null;
}

/**
 * @Route GET /api/admin/whatsapp/order-notify/restaurants/:restaurant_id
 */
export const getRestaurantWhatsappOrderNotify = async (
  req: Request,
  res: Response
): Promise<any> => {
  const restaurantId = Number(req.params.restaurant_id);
  if (!Number.isFinite(restaurantId) || restaurantId <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid restaurant_id' });
  }
  const row = await loadRestaurantWhatsappOrderNotifySettings(restaurantId);
  return res.status(200).json({
    status: true,
    data: {
      restaurant_id: restaurantId,
      v3_globally_enabled: isWhatsappRestaurantNewOrderV3Enabled(),
      settings: row ?? {
        enabled: true,
        recipients: [],
      },
    },
  });
};

/**
 * @Route PUT /api/admin/whatsapp/order-notify/restaurants/:restaurant_id
 */
export const putRestaurantWhatsappOrderNotify = async (
  req: Request,
  res: Response
): Promise<any> => {
  const restaurantId = Number(req.params.restaurant_id);
  if (!Number.isFinite(restaurantId) || restaurantId <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid restaurant_id' });
  }
  const validated = adminRestaurantWhatsappOrderNotifySchema.validate(req.body, {
    stripUnknown: true,
  });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }
  const v = validated.value;
  const settings = await upsertRestaurantWhatsappOrderNotify({
    restaurantId,
    enabled: v.enabled,
    phone_primary: v.phone_primary ?? null,
    phone_secondary: v.phone_secondary ?? null,
    locale_primary: v.locale_primary,
    locale_secondary: v.locale_secondary,
  });
  return res.status(200).json({
    status: true,
    msg: 'Restaurant WhatsApp order notify settings saved',
    data: { restaurant_id: restaurantId, settings },
  });
};

/**
 * @Route GET /api/admin/whatsapp/order-notify/super-admin
 */
export const getSuperAdminWhatsappOrderNotify = async (
  _req: Request,
  res: Response
): Promise<any> => {
  const settings = await loadSuperAdminWhatsappOrderNotifySettings();
  return res.status(200).json({
    status: true,
    data: {
      env_new_order_enabled: isWhatsappSuperAdminNewOrderEnabled(),
      env_stuck_order_enabled: isWhatsappSuperAdminStuckOrderEnabled(),
      env_driver_whatsapp_enabled: isWhatsappDriverNewOrderEnabled(),
      settings,
    },
  });
};

/**
 * @Route PUT /api/admin/whatsapp/order-notify/super-admin
 */
export const putSuperAdminWhatsappOrderNotify = async (
  req: Request,
  res: Response
): Promise<any> => {
  const validated = adminSuperAdminWhatsappOrderNotifySchema.validate(req.body, {
    stripUnknown: true,
  });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }
  const v = validated.value;
  const settings = await upsertSuperAdminWhatsappOrderNotify({
    enabled: v.enabled,
    recipients: v.recipients,
    updatedByAdmin: adminId(req),
    stuck_order_alerts_enabled: v.stuck_order_alerts_enabled,
    restaurant_confirm_pending_minutes: v.restaurant_confirm_pending_minutes,
    driver_unassigned_minutes: v.driver_unassigned_minutes,
    driver_whatsapp_notifications_enabled: v.driver_whatsapp_notifications_enabled,
    restaurant_whatsapp_notifications_enabled: v.restaurant_whatsapp_notifications_enabled,
  });
  return res.status(200).json({
    status: true,
    msg: 'Super Admin WhatsApp order notify settings saved',
    data: { settings },
  });
};