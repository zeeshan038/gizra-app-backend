import { Request, Response } from 'express';
import {
  adminDmWeeklyExemptionSchema,
  adminDmWeeklyListQuerySchema,
  adminDmWeeklySettingsSchema,
  adminDmWeeklyUnlockSchema,
} from '../../schemas/admin/DmWeeklyTarget';
import {
  createAdminWeeklyExemption,
  deleteAdminWeeklyExemption,
  getAdminWeeklyOverview,
  getAdminWeeklyTargetSettings,
  listAdminLockedCouriers,
  listAdminWeeklyExemptions,
  listAdminWeeklyPerformance,
  listAdminWeeklyPeriodHistory,
  patchAdminWeeklyTargetSettings,
} from '../../utils/admin/deliverymen/weeklyTargetAdmin';
import { unlockWeeklyTargetRestriction } from '../../utils/deliveryman/weeklyTarget/restrictions';

function adminIdFromReq(req: Request): number | null {
  const raw = req.user?.id;
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export const getAdminDmWeeklySettings = async (_req: Request, res: Response): Promise<any> => {
  try {
    const data = await getAdminWeeklyTargetSettings();
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Request failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const patchAdminDmWeeklySettings = async (req: Request, res: Response): Promise<any> => {
  const validated = adminDmWeeklySettingsSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const data = await patchAdminWeeklyTargetSettings(validated.value);
    return res.status(200).json({ status: true, msg: 'Settings updated', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Update failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const getAdminDmWeeklyOverview = async (_req: Request, res: Response): Promise<any> => {
  try {
    const data = await getAdminWeeklyOverview();
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Request failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const listAdminDmWeeklyPerformance = async (req: Request, res: Response): Promise<any> => {
  const validated = adminDmWeeklyListQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const data = await listAdminWeeklyPerformance(validated.value);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'List failed';
    return res.status(400).json({ status: false, msg });
  }
};

export const listAdminDmWeeklyLocked = async (req: Request, res: Response): Promise<any> => {
  const validated = adminDmWeeklyListQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const data = await listAdminLockedCouriers(validated.value);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'List failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const listAdminDmWeeklyExemptionsHandler = async (
  req: Request,
  res: Response
): Promise<any> => {
  const validated = adminDmWeeklyListQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const data = await listAdminWeeklyExemptions(validated.value);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'List failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const createAdminDmWeeklyExemptionHandler = async (
  req: Request,
  res: Response
): Promise<any> => {
  const adminId = adminIdFromReq(req);
  if (adminId == null) {
    return res.status(401).json({ status: false, msg: 'Unauthorized' });
  }
  const validated = adminDmWeeklyExemptionSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  const v = validated.value;
  try {
    const data = await createAdminWeeklyExemption(adminId, {
      delivery_man_id: v.delivery_man_id,
      reason: v.reason,
      exempt_starts_at: new Date(v.exempt_starts_at),
      exempt_ends_at: new Date(v.exempt_ends_at),
      admin_notes: v.admin_notes ?? null,
    });
    return res.status(201).json({ status: true, msg: 'Exemption created', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Create failed';
    return res.status(400).json({ status: false, msg });
  }
};

export const deleteAdminDmWeeklyExemptionHandler = async (
  req: Request,
  res: Response
): Promise<any> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ status: false, msg: 'Invalid id' });
  }
  try {
    await deleteAdminWeeklyExemption(id);
    return res.status(200).json({ status: true, msg: 'Exemption deleted' });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Delete failed';
    return res.status(400).json({ status: false, msg });
  }
};

export const listAdminDmWeeklyHistory = async (req: Request, res: Response): Promise<any> => {
  const validated = adminDmWeeklyListQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const data = await listAdminWeeklyPeriodHistory(validated.value);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'List failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const unlockAdminDmWeeklyCourier = async (req: Request, res: Response): Promise<any> => {
  const adminId = adminIdFromReq(req);
  if (adminId == null) {
    return res.status(401).json({ status: false, msg: 'Unauthorized' });
  }
  const dmId = Number(req.params.deliveryManId);
  if (!Number.isFinite(dmId)) {
    return res.status(400).json({ status: false, msg: 'Invalid delivery man id' });
  }
  const validated = adminDmWeeklyUnlockSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  const result = await unlockWeeklyTargetRestriction(dmId, adminId, validated.value.reason);
  if (!result.ok) {
    return res.status(400).json({ status: false, msg: result.msg });
  }
  return res.status(200).json({ status: true, msg: 'Weekly restriction removed' });
};