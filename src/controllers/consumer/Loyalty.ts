import { Request, Response } from 'express';
import prisma from '../../config/database';
import { sendApiError, joiFirstMessage, errorMessageFromUnknown } from '../../utils/apiErrorResponse';
import {
  loyaltyTransferSchema,
  loyaltyTransactionsQuerySchema,
} from '../../schemas/consumer/Wallet';
import { formatLoyaltyTransaction } from '../../utils/consumer/walletTransactions';
import { CustomerWalletError } from '../../utils/customerWallet/errors';
import { transferLoyaltyPointsToWallet } from '../../utils/customerWallet/loyaltyTransfer';
import { paginationSkip } from '../../utils/consumer/orderListHelpers';
import {
  getBusinessSettingFlag,
  getBusinessSettingNumber,
} from '../../utils/consumer/businessSettings';

/**
 * @Description Convert loyalty points to wallet balance (PHP POST /api/v1/customer/loyalty-point/point-transfer)
 * @Route POST /api/consumer/loyalty-point/transfer
 * @Access Consumer (registered)
 */
export const transferLoyaltyPoints = async (req: Request, res: Response): Promise<any> => {
  const validated = loyaltyTransferSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return sendApiError(res, 403, joiFirstMessage(validated.error));
  }
  if (!(await getBusinessSettingFlag('loyalty_point_status'))) {
    return sendApiError(res, 203, 'Loyalty points are disabled');
  }

  const userId = Number(req.user?.id);
  const { point, reference, idempotency_key } = validated.value as {
    point: number;
    reference?: string;
    idempotency_key?: string;
  };
  if (!(await getBusinessSettingFlag('wallet_status'))) {
    return sendApiError(res, 403, 'Customer wallet is disabled');
  }

  try {
    await transferLoyaltyPointsToWallet({
      userId,
      point,
      minimumPoints: await getBusinessSettingNumber('loyalty_point_minimum_point', 0),
      reference,
      idempotencyKey: idempotency_key,
    });

    return res.status(200).json({
      status: true,
      msg: 'Point to wallet transfer successfully',
      message: 'Point to wallet transfer successfully',
    });
  } catch (e: unknown) {
    if (e instanceof CustomerWalletError) {
      if (e.code === 'disabled') return sendApiError(res, 403, e.message);
      if (e.code === 'idempotency_conflict') return sendApiError(res, 409, e.message);
      if (e.code === 'insufficient_points') {
        return res.status(203).json({
          status: false,
          msg: e.message,
          errors: [{ code: 'point', message: e.message }],
        });
      }
    }
    return res.status(203).json({
      status: false,
      msg: errorMessageFromUnknown(e, 'Failed to transfer'),
      errors: [{ code: 'customer_wallet', message: 'Failed to transfer' }],
    });
  }
};

/**
 * @Description Loyalty point transaction history (PHP GET /api/v1/customer/loyalty-point/transactions)
 * @Route GET /api/consumer/loyalty-point/transactions
 * @Access Consumer (registered)
 */
export const listLoyaltyTransactions = async (req: Request, res: Response): Promise<any> => {
  const validated = loyaltyTransactionsQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return sendApiError(res, 403, joiFirstMessage(validated.error));
  }
  const { limit, offset } = validated.value as { limit: number; offset: number };
  const userId = Number(req.user?.id);

  try {
    const where = { user_id: userId };
    const [total_size, rows] = await Promise.all([
      prisma.loyalty_point_transactions.count({ where }),
      prisma.loyalty_point_transactions.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: paginationSkip(limit, offset),
        take: limit,
      }),
    ]);
    return res.status(200).json({
      status: true,
      total_size,
      limit,
      offset,
      data: rows.map(formatLoyaltyTransaction),
    });
  } catch (e: unknown) {
    return sendApiError(res, 500, errorMessageFromUnknown(e));
  }
};
