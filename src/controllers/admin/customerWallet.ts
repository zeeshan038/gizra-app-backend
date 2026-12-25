import { Request, Response } from 'express';
import {
  adminWalletBulkCreditSchema,
  adminWalletBulkPreviewSchema,
  adminWalletCreditSchema,
  adminWalletDebitSchema,
} from '../../schemas/admin/Customer';
import { customerWalletOverview } from '../../utils/admin/customers/customerWalletOverview';
import { adjustWalletByAdmin } from '../../utils/customerWallet/adminAdjust';
import {
  bulkCreditWalletsByAdmin,
  previewBulkWalletCredit,
} from '../../utils/customerWallet/adminBulkCredit';
import { CustomerWalletError } from '../../utils/customerWallet/errors';

const ERROR_STATUS: Partial<Record<CustomerWalletError['code'], number>> = {
  not_found: 404,
  idempotency_conflict: 409,
};

function sendError(res: Response, scope: string, e: unknown) {
  if (e instanceof CustomerWalletError) {
    return res
      .status(ERROR_STATUS[e.code] ?? 400)
      .json({ status: false, code: e.code, msg: e.message });
  }
  console.error(`[admin/customers/${scope}]`, e);
  return res.status(500).json({ status: false, msg: 'Wallet request failed' });
}

function customerIdParam(req: Request): number | null {
  const id = Number(req.params.id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * @Route GET /api/admin/customers/:id/wallet
 */
export const getCustomerWallet = async (req: Request, res: Response): Promise<any> => {
  const id = customerIdParam(req);
  if (!id) return res.status(400).json({ status: false, msg: 'Invalid customer id' });
  try {
    const data = await customerWalletOverview(id);
    if (!data) return res.status(404).json({ status: false, msg: 'Customer not found' });
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e) {
    return sendError(res, 'wallet', e);
  }
};

const adjust = (direction: 'credit' | 'debit') =>
  async (req: Request, res: Response): Promise<any> => {
    const customerId = customerIdParam(req);
    if (!customerId) return res.status(400).json({ status: false, msg: 'Invalid customer id' });
    const schema = direction === 'credit' ? adminWalletCreditSchema : adminWalletDebitSchema;
    const { value, error } = schema.validate(req.body, { stripUnknown: true });
    if (error) return res.status(400).json({ status: false, msg: error.details[0]?.message });
    try {
      const base = {
        adminId: Number(req.user!.id),
        customerId,
        amount: value.amount,
        reason: value.reason,
        ip: req.ip,
      };
      const result = await adjustWalletByAdmin(
        direction === 'credit'
          ? { ...base, direction, creditType: value.credit_type, expiresAt: value.expires_at }
          : { ...base, direction },
        value.idempotency_key
      );
      return res.status(200).json({
        status: true,
        data: {
          id: result.id.toString(),
          transaction_id: result.transactionId,
          balance_after: result.balance,
          duplicate: result.duplicate,
        },
      });
    } catch (e) {
      return sendError(res, `wallet/${direction}`, e);
    }
  };

/**
 * @Route POST /api/admin/customers/:id/wallet/credit
 */
export const creditCustomerWallet = adjust('credit');

/**
 * @Route POST /api/admin/customers/:id/wallet/debit
 */
export const debitCustomerWallet = adjust('debit');

/**
 * @Route POST /api/admin/customers/wallet/bulk-credit/preview
 */
export const previewBulkCredit = async (req: Request, res: Response): Promise<any> => {
  const { value, error } = adminWalletBulkPreviewSchema.validate(req.body, { stripUnknown: true });
  if (error) return res.status(400).json({ status: false, msg: error.details[0]?.message });
  try {
    const data = await previewBulkWalletCredit(value, value.amount);
    return res.status(200).json({ status: true, data });
  } catch (e) {
    return sendError(res, 'wallet/bulk-credit/preview', e);
  }
};

/**
 * @Route POST /api/admin/customers/wallet/bulk-credit
 */
export const bulkCreditCustomers = async (req: Request, res: Response): Promise<any> => {
  const { value, error } = adminWalletBulkCreditSchema.validate(req.body, { stripUnknown: true });
  if (error) return res.status(400).json({ status: false, msg: error.details[0]?.message });
  try {
    const data = await bulkCreditWalletsByAdmin({
      customer_ids: value.customer_ids,
      zone_id: value.zone_id,
      adminId: Number(req.user!.id),
      amount: value.amount,
      reason: value.reason,
      creditType: value.credit_type,
      expiresAt: value.expires_at,
      idempotencyKey: value.idempotency_key,
      previewToken: value.preview_token,
      ip: req.ip,
    });
    return res.status(200).json({ status: true, data });
  } catch (e) {
    return sendError(res, 'wallet/bulk-credit', e);
  }
};
