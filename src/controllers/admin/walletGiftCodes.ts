import { Request, Response } from 'express';
import Joi from 'joi';
import {
  adminGiftCodeCreateSchema,
  adminGiftCodeListQuerySchema,
} from '../../schemas/admin/WalletGiftCode';
import {
  createGiftCode,
  getGiftCode,
  GiftCodeError,
  listGiftCodeRedemptions,
  listGiftCodes,
  setGiftCodeStatus,
} from '../../utils/customerWallet/giftCodes';

function sendError(res: Response, scope: string, e: unknown) {
  if (e instanceof GiftCodeError) {
    return res.status(e.httpStatus).json({ status: false, code: e.code, msg: e.message });
  }
  console.error(`[admin/customers/wallet/gift-codes ${scope}]`, e);
  return res.status(500).json({ status: false, msg: 'Gift code request failed' });
}

const badRequest = (res: Response, msg?: string) => res.status(400).json({ status: false, msg });
const notFound = (res: Response) =>
  res.status(404).json({ status: false, msg: 'Gift code not found' });
const idParam = (req: Request) => {
  const id = String(req.params.id);
  return /^\d{1,18}$/.test(id) ? BigInt(id) : null;
};
const adminOf = (req: Request) => ({ id: Number(req.user!.id), ip: req.ip });

/** @Route GET /api/admin/customers/wallet/gift-codes */
export const listWalletGiftCodes = async (req: Request, res: Response): Promise<any> => {
  const { value, error } = adminGiftCodeListQuerySchema.validate(req.query, { stripUnknown: true });
  if (error) return badRequest(res, error.details[0]?.message);
  try {
    return res.status(200).json({ status: true, data: await listGiftCodes(value) });
  } catch (e) {
    return sendError(res, 'list', e);
  }
};

/** @Route POST /api/admin/customers/wallet/gift-codes */
export const createWalletGiftCode = async (req: Request, res: Response): Promise<any> => {
  const { value, error } = adminGiftCodeCreateSchema.validate(req.body, { stripUnknown: true });
  if (error) return badRequest(res, error.details[0]?.message);
  try {
    return res.status(201).json({ status: true, data: await createGiftCode(adminOf(req), value) });
  } catch (e) {
    return sendError(res, 'create', e);
  }
};

/** @Route GET /api/admin/customers/wallet/gift-codes/:id */
export const getWalletGiftCode = async (req: Request, res: Response): Promise<any> => {
  const id = idParam(req);
  if (!id) return badRequest(res, 'Invalid gift code id');
  try {
    const data = await getGiftCode(id);
    return data ? res.status(200).json({ status: true, data }) : notFound(res);
  } catch (e) {
    return sendError(res, 'get', e);
  }
};

/** @Route GET /api/admin/customers/wallet/gift-codes/:id/redemptions */
export const listWalletGiftCodeRedemptions = async (req: Request, res: Response): Promise<any> => {
  const id = idParam(req);
  const { value, error } = adminGiftCodeListQuerySchema.validate(req.query, { stripUnknown: true });
  if (!id || error) return badRequest(res, error?.details[0]?.message ?? 'Invalid gift code id');
  try {
    const data = await listGiftCodeRedemptions(id, value.page, value.limit);
    return res.status(200).json({ status: true, data });
  } catch (e) {
    return sendError(res, 'redemptions', e);
  }
};

/** @Route PATCH /api/admin/customers/wallet/gift-codes/:id/status */
export const updateWalletGiftCodeStatus = async (req: Request, res: Response): Promise<any> => {
  const id = idParam(req);
  const { value, error } = Joi.object({ status: Joi.boolean().required() }).validate(req.body);
  if (!id || error) return badRequest(res, error?.details[0]?.message ?? 'Invalid gift code id');
  try {
    if (!(await setGiftCodeStatus(adminOf(req), id, value.status))) return notFound(res);
    return res.status(200).json({ status: true, data: { id: id.toString(), status: value.status } });
  } catch (e) {
    return sendError(res, 'status', e);
  }
};
