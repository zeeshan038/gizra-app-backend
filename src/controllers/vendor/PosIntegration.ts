import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { getVendorContext } from '../../utils/vendor/context';
import { updateVendorPosIntegrationSchema } from '../../schemas/vendor/PosIntegration';

function parseEvents(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {
    // CSV fallback
  }
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function mapConnection(row: {
  id: bigint;
  restaurant_id: Prisma.Decimal;
  url: string;
  provider: string;
  external_merchant_id: string | null;
  events: string;
  active: boolean;
  consecutive_failures: bigint;
  disabled_at: Date | null;
  created_at: Date | null;
  updated_at: Date | null;
}) {
  const active = Boolean(row.active) && row.disabled_at == null;
  return {
    id: row.id.toString(),
    restaurant_id: Number(row.restaurant_id),
    provider: row.provider,
    external_merchant_id: row.external_merchant_id,
    events: parseEvents(row.events),
    enabled: active,
    active,
    webhook_configured: Boolean(row.url),
    consecutive_failures: Number(row.consecutive_failures),
    disabled_at: row.disabled_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    connection_status: active
      ? Number(row.consecutive_failures) >= 5
        ? 'degraded'
        : 'connected'
      : 'disabled',
  };
}

/**
 * @Description View third-party POS connection for this restaurant
 * @Route GET /api/vendor/restaurant/pos-integration
 * @Access Vendor
 */
export const getVendorPosIntegration = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  try {
    const connection = await prisma.partner_webhooks.findFirst({
      where: { restaurant_id: new Prisma.Decimal(ctx.restaurantId) },
      orderBy: { id: 'desc' },
    });

    const credential = await prisma.partner_api_keys.findFirst({
      where: {
        restaurant_id: new Prisma.Decimal(ctx.restaurantId),
        revoked_at: null,
      },
      orderBy: { id: 'desc' },
      select: {
        id: true,
        name: true,
        provider: true,
        sandbox_key_prefix: true,
        live_key_prefix: true,
        revoked_at: true,
      },
    });

    if (!connection) {
      return res.status(200).json({
        status: true,
        data: {
          configured: false,
          connection: null,
          api_key: credential
            ? {
                id: credential.id.toString(),
                name: credential.name,
                provider: credential.provider,
                has_sandbox: Boolean(credential.sandbox_key_prefix),
                has_live: Boolean(credential.live_key_prefix),
              }
            : null,
          message:
            'No POS connection yet. Ask Gizra Super Admin to create a webhook connection for this restaurant.',
        },
      });
    }

    return res.status(200).json({
      status: true,
      data: {
        configured: true,
        connection: mapConnection(connection),
        api_key: credential
          ? {
              id: credential.id.toString(),
              name: credential.name,
              provider: credential.provider,
              has_sandbox: Boolean(credential.sandbox_key_prefix),
              has_live: Boolean(credential.live_key_prefix),
            }
          : null,
        // Restaurant never sees webhook URL / signing secret / partner token.
        notes: {
          can_enable: true,
          can_edit_merchant_id: true,
          can_edit_provider: true,
          cannot_create_api_keys: true,
          cannot_edit_webhook_url: true,
        },
      },
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message || 'Failed to load POS integration' });
  }
};

/**
 * @Description Enable/disable POS and update merchant mapping (not API keys / webhook URL)
 * @Route PATCH /api/vendor/restaurant/pos-integration
 * @Access Vendor
 */
export const updateVendorPosIntegration = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const validated = updateVendorPosIntegrationSchema.validate(req.body || {}, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }

  try {
    const connection = await prisma.partner_webhooks.findFirst({
      where: { restaurant_id: new Prisma.Decimal(ctx.restaurantId) },
      orderBy: { id: 'desc' },
    });

    if (!connection) {
      return res.status(404).json({
        status: false,
        msg: 'No POS connection configured. Contact Gizra Super Admin to set up the webhook first.',
      });
    }

    const body = validated.value;
    const data: Record<string, unknown> = { updated_at: new Date() };

    if (body.enabled != null) {
      data.active = body.enabled;
      data.disabled_at = body.enabled ? null : new Date();
      if (body.enabled) {
        data.consecutive_failures = BigInt(0);
      }
    }
    if (body.provider != null) data.provider = body.provider;
    if (body.external_merchant_id !== undefined) {
      data.external_merchant_id = body.external_merchant_id || null;
    }

    const row = await prisma.partner_webhooks.update({
      where: { id: connection.id },
      data,
    });

    return res.status(200).json({
      status: true,
      msg: 'POS integration updated',
      data: {
        configured: true,
        connection: mapConnection(row),
      },
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message || 'Failed to update POS integration' });
  }
};
