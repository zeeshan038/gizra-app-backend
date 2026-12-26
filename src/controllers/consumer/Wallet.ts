import { Request, Response } from 'express';
import prisma from '../../config/database';
import { sendApiError, joiFirstMessage, errorMessageFromUnknown } from '../../utils/apiErrorResponse';
import {
  walletAddFundSchema,
  walletGiftCodeRedeemSchema,
  walletNativeTopUpSchema,
  walletTransactionsQuerySchema,
} from '../../schemas/consumer/Wallet';
import {
  formatWalletTransaction,
  WALLET_TX_TYPE_FILTERS,
} from '../../utils/consumer/walletTransactions';
import { paginationSkip } from '../../utils/consumer/orderListHelpers';
import { getBusinessSettingFlag } from '../../utils/consumer/businessSettings';
import { generateWalletAddFundLink } from '../../utils/payment/generatePaymentLink';
import { nativeWalletPaymentSchema } from '../../schemas/consumer/NativeWalletPayment';
import {
  buildNativeWalletClientConfig,
  isHypNativeWalletCheckoutEnabled,
} from '../../utils/payment/hypNativeWalletConfig';
import { HYP_CHECKOUT_CURRENCY } from '../../utils/payment/hyperPayConfig';
import {
  processNativeWalletPayment,
  type ProcessNativeWalletResult,
} from '../../utils/payment/processNativeWalletPayment';
import { CustomerWalletError } from '../../utils/customerWallet/errors';
import { GiftCodeError, redeemGiftCode } from '../../utils/customerWallet/giftCodes';

/**
 * @Description Customer wallet transaction history (PHP GET /api/v1/customer/wallet/transactions)
 * @Route GET /api/consumer/wallet/transactions
 * @Access Consumer (registered)
 */
export const listWalletTransactions = async (req: Request, res: Response): Promise<any> => {
  const validated = walletTransactionsQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return sendApiError(res, 403, joiFirstMessage(validated.error));
  }
  const { limit, offset, type } = validated.value as {
    limit: number;
    offset: number;
    type?: string;
  };
  const userId = Number(req.user?.id);

  try {
    const typeFilter = type ? WALLET_TX_TYPE_FILTERS[type] : undefined;
    const where = {
      user_id: userId,
      ...(typeFilter ? { transaction_type: { in: typeFilter } } : {}),
    };

    const [total_size, rows] = await Promise.all([
      prisma.wallet_transactions.count({ where }),
      prisma.wallet_transactions.findMany({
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
      data: rows.map(formatWalletTransaction),
    });
  } catch (e: unknown) {
    return sendApiError(res, 500, errorMessageFromUnknown(e));
  }
};

/**
 * @Description Active wallet add-fund bonuses (PHP GET /api/v1/customer/wallet/bonuses)
 * @Route GET /api/consumer/wallet/bonuses
 * @Access Consumer (registered)
 */
export const listWalletBonuses = async (_req: Request, res: Response): Promise<any> => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const rows = await prisma.wallet_bonuses.findMany({
      where: {
        status: true,
        OR: [{ start_date: null }, { start_date: { lte: today } }],
      },
      orderBy: { id: 'desc' },
    });
    const running = rows.filter((row) => !row.end_date || row.end_date >= today);
    return res.status(200).json({
      status: true,
      data: running.map((row) => ({
        id: row.id.toString(),
        title: row.title,
        description: row.description,
        bonus_type: row.bonus_type,
        bonus_amount: Number(row.bonus_amount),
        minimum_add_amount: Number(row.minimum_add_amount),
        maximum_bonus_amount: Number(row.maximum_bonus_amount),
        start_date: row.start_date,
        end_date: row.end_date,
      })),
    });
  } catch (e: unknown) {
    return sendApiError(res, 500, errorMessageFromUnknown(e));
  }
};

async function topUpBlockReason(): Promise<string | null> {
  if (!(await getBusinessSettingFlag('digital_payment'))) return 'digital_payment_is_disable';
  if (!(await getBusinessSettingFlag('wallet_status'))) return 'Customer wallet is disabled';
  if (!(await getBusinessSettingFlag('add_fund_status'))) return 'Wallet top-up is disabled';
  return null;
}

function payerFromRequest(req: Request) {
  return {
    name: `${req.user?.f_name ?? ''} ${req.user?.l_name ?? ''}`.trim() || 'Customer',
    email: req.user?.email ?? 'noemail@guest.com',
    phone: req.user?.phone ?? '0000000000',
  };
}

/**
 * @Description Start wallet top-up via HyperPay (PHP POST /api/v1/customer/wallet/add-fund)
 * @Route POST /api/consumer/wallet/add-fund
 * @Access Consumer (registered)
 */
export const addWalletFund = async (req: Request, res: Response): Promise<any> => {
  const validated = walletAddFundSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return sendApiError(res, 403, joiFirstMessage(validated.error));
  }
  const blocked = await topUpBlockReason();
  if (blocked) return sendApiError(res, 403, blocked);

  const userId = Number(req.user?.id);
  const { amount, payment_method, callback, payment_platform } = validated.value as {
    amount: number;
    payment_method: string;
    callback: string;
    payment_platform: 'app' | 'web';
  };

  try {
    const result = await generateWalletAddFundLink({
      userId,
      amount,
      paymentMethod: payment_method === 'digital_payment' ? 'hyper_pay' : payment_method,
      callback,
      paymentPlatform: payment_platform,
      payer: payerFromRequest(req),
    });
    return res.status(200).json({ status: true, redirect_link: result.redirect_link });
  } catch (e: unknown) {
    return sendApiError(res, 500, errorMessageFromUnknown(e, 'Add fund failed'));
  }
};

async function nativeTopUpBlockReason(): Promise<string | null> {
  if (!isHypNativeWalletCheckoutEnabled()) {
    return 'Apple Pay and Google Pay top-up is not enabled on this server';
  }
  return topUpBlockReason();
}

/**
 * @Description Start an Apple Pay / Google Pay top-up (no charge yet)
 * @Route POST /api/consumer/wallet/native-top-up
 * @Access Consumer (registered)
 */
export const startNativeTopUp = async (req: Request, res: Response): Promise<any> => {
  const validated = walletNativeTopUpSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) return sendApiError(res, 403, joiFirstMessage(validated.error));
  try {
    const blocked = await nativeTopUpBlockReason();
    if (blocked) return sendApiError(res, 403, blocked);
    // First, so a misconfigured terminal does not leave an unusable top-up behind.
    const nativeWalletConfig = buildNativeWalletClientConfig();
    const { payment_id } = await generateWalletAddFundLink({
      userId: Number(req.user?.id),
      amount: validated.value.amount,
      paymentMethod: 'hyper_pay',
      callback: '',
      paymentPlatform: 'app',
      payer: payerFromRequest(req),
    });
    return res.status(200).json({
      status: true,
      payment_request_id: payment_id,
      amount: validated.value.amount,
      currency_code: HYP_CHECKOUT_CURRENCY,
      native_wallet_config: nativeWalletConfig,
    });
  } catch (e: unknown) {
    console.error('[wallet/native-top-up]', e);
    return sendApiError(res, 500, 'Could not start the top-up');
  }
};

/**
 * @Description Charge a started top-up with the Apple Pay / Google Pay token
 * @Route POST /api/consumer/wallet/native-top-up/pay
 * @Access Consumer (registered)
 */
export const payNativeTopUp = async (req: Request, res: Response): Promise<any> => {
  const validated = nativeWalletPaymentSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) return sendApiError(res, 403, joiFirstMessage(validated.error));
  const { payment_request_id, wallet_type, wallet_token } = validated.value;
  const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();
  if (idempotencyKey.length > 128) return sendApiError(res, 403, 'Idempotency-Key is too long');

  let result: ProcessNativeWalletResult;
  try {
    const blocked = await nativeTopUpBlockReason();
    if (blocked) return sendApiError(res, 403, blocked);
    result = await processNativeWalletPayment({
      paymentRequestId: payment_request_id,
      userId: Number(req.user?.id),
      walletType: wallet_type,
      walletToken: wallet_token,
      idempotencyKey,
      purpose: 'wallet_top_up',
    });
  } catch (e: unknown) {
    // The card may have been charged, so the app must poll instead of paying again.
    console.error('[wallet/native-top-up/pay]', e);
    result = {
      ok: false,
      status: 'unresolved',
      message: 'Payment is being verified. Do not pay again.',
      payment_request_id,
    };
  }

  if (!result.ok && result.status === 'error') {
    return sendApiError(res, result.httpStatus, result.message);
  }
  if (!result.ok) {
    const failed = result.status === 'failed';
    return res.status(failed ? 402 : 202).json({
      status: false,
      msg: result.message,
      payment_request_id,
      payment_status: failed ? 'failed' : 'unresolved',
    });
  }
  return res.status(200).json({
    status: true,
    msg: 'Wallet topped up',
    payment_request_id,
    payment_status: 'confirmed',
  });
};

/**
 * @Description Redeem a gift code into the wallet
 * @Route POST /api/consumer/wallet/gift-codes/redeem
 * @Access Consumer (registered)
 */
export const redeemWalletGiftCode = async (req: Request, res: Response): Promise<any> => {
  const validated = walletGiftCodeRedeemSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) return sendApiError(res, 403, joiFirstMessage(validated.error));
  try {
    if (!(await getBusinessSettingFlag('wallet_status'))) {
      return res
        .status(403)
        .json({ status: false, code: 'wallet_disabled', msg: 'Customer wallet is disabled' });
    }
    const data = await redeemGiftCode(Number(req.user?.id), validated.value.code);
    return res.status(200).json({ status: true, msg: 'Gift code redeemed', data });
  } catch (e: unknown) {
    if (e instanceof GiftCodeError) {
      return res.status(e.httpStatus).json({ status: false, code: e.code, msg: e.message });
    }
    if (e instanceof CustomerWalletError) return sendApiError(res, 400, e.message);
    console.error('[wallet/gift-codes/redeem]', e);
    return sendApiError(res, 500, 'Could not redeem the gift code');
  }
};
