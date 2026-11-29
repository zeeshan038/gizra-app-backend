import { Request, Response } from 'express';
import { vendorRequestDriverSchema } from '../../schemas/vendor/dispatch';
import { dispatchDeliveryFeeQuerySchema } from '../../schemas/dispatch/deliveryFee';
import {
  requestManualDispatchDriver,
  ManualDispatchRequestBody,
} from '../../utils/order/requestManualDispatchDriver';
import { quoteDeliveryFeeForDestination } from '../../utils/delivery/quoteDeliveryFee';
import { keyHasScope } from '../../utils/pos/auth/token';
import { errorMessageFromUnknown, joiFirstMessage, sendApiError } from '../../utils/apiErrorResponse';

function requirePartner(req: Request, res: Response) {
  if (!req.posPartner) {
    res.status(401).json({ status: false, msg: 'Unauthorized' });
    return null;
  }
  return req.posPartner;
}

/**
 * @Description Quote delivery fee for Request Gizra driver (third-party POS)
 * @Route GET /api/v1/pos/dispatch/delivery-fee
 * @Access POS partner token
 */
export const posGetDispatchDeliveryFee = async (req: Request, res: Response): Promise<any> => {
  const partner = requirePartner(req, res);
  if (!partner) return;

  const validated = dispatchDeliveryFeeQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return sendApiError(res, 400, joiFirstMessage(validated.error));
  }

  const v = validated.value as {
    destination_lat: string | number;
    destination_lng: string | number;
  };

  try {
    const result = await quoteDeliveryFeeForDestination({
      restaurantId: partner.restaurantId,
      destinationLat: Number(v.destination_lat),
      destinationLng: Number(v.destination_lng),
      applyFreeDelivery: false,
      enforceRestrictions: false,
    });

    if (!result.ok) {
      return res.status(result.status).json({
        status: false,
        msg: result.msg,
        code: result.code,
        retryable: result.retryable,
      });
    }

    const { ok: _ok, ...data } = result;
    return res.status(200).json({
      status: true,
      msg: 'Delivery fee quoted',
      data,
    });
  } catch (e: unknown) {
    return sendApiError(res, 500, errorMessageFromUnknown(e));
  }
};

/**
 * @Description Request Gizra driver (manual dispatch) from third-party POS
 * @Route POST /api/v1/pos/dispatch/request-driver
 * @Access POS partner token
 */
export const posRequestDriver = async (req: Request, res: Response): Promise<any> => {
  const partner = requirePartner(req, res);
  if (!partner) return;

  if (!keyHasScope(partner.key, 'orders:write') && !keyHasScope(partner.key, '*')) {
    return res.status(403).json({ status: false, msg: 'POS token lacks orders:write scope' });
  }

  const validated = vendorRequestDriverSchema.validate(req.body || {}, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }

  const body = validated.value as ManualDispatchRequestBody;
  const result = await requestManualDispatchDriver(partner.restaurantId, body, {
    requireManualDispatchEnabled: true,
  });

  if (!result.ok) {
    return res.status(result.status).json({ status: false, msg: result.msg });
  }

  return res.status(result.status).json({
    status: true,
    msg: result.msg,
    data: result.data,
  });
};
