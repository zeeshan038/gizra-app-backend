import { Request, Response } from 'express';
import {
  adminApproveMonthlyBonus,
  adminCreditMonthlyBonus,
  listAdminMonthlyLeaderboard,
  listAdminMonthlyWinners,
  listAdminPendingMonthlyRewards,
  listAllZoneMonthlySettings,
  upsertZoneMonthlySettings,
} from '../../utils/admin/deliverymen/monthlyLeaderboardAdmin';

function adminId(req: Request): number {
  return Number((req as any).admin?.id);
}

export const getAdminDmMonthlyZoneRewards = async (req: Request, res: Response): Promise<any> => {
  try {
    const data = await listAllZoneMonthlySettings();
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const patchAdminDmMonthlyZoneReward = async (req: Request, res: Response): Promise<any> => {
  const zoneId = Number(req.params.zoneId);
  if (!zoneId || Number.isNaN(zoneId)) {
    return res.status(400).json({ status: false, msg: 'Invalid zone id' });
  }
  try {
    const data = await upsertZoneMonthlySettings({
      zone_id: zoneId,
      leaderboard_enabled: req.body.leaderboard_enabled,
      bonus_enabled: req.body.bonus_enabled,
      bonus_amount_nis: req.body.bonus_amount_nis,
    });
    return res.status(200).json({ status: true, msg: 'Saved', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Save failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const getAdminDmMonthlyLeaderboard = async (req: Request, res: Response): Promise<any> => {
  const zoneId = Number(req.query.zone_id);
  if (!zoneId || Number.isNaN(zoneId)) {
    return res.status(400).json({ status: false, msg: 'zone_id required' });
  }
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 15));
  const monthKey = typeof req.query.month_key === 'string' ? req.query.month_key : undefined;
  try {
    const data = await listAdminMonthlyLeaderboard({
      zone_id: zoneId,
      month_key: monthKey,
      page,
      limit,
    });
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const getAdminDmMonthlyWinners = async (req: Request, res: Response): Promise<any> => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 15));
  const zoneRaw = req.query.zone_id;
  const zone_id =
    zoneRaw === 'all' || zoneRaw == null ? 'all' : Number(zoneRaw);
  if (zone_id !== 'all' && Number.isNaN(zone_id)) {
    return res.status(400).json({ status: false, msg: 'Invalid zone_id' });
  }
  try {
    const data = await listAdminMonthlyWinners({ zone_id, page, limit });
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const getAdminDmMonthlyPendingRewards = async (req: Request, res: Response): Promise<any> => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 15));
  try {
    const data = await listAdminPendingMonthlyRewards({ page, limit });
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const postAdminDmMonthlyApproveBonus = async (req: Request, res: Response): Promise<any> => {
  const grantId = Number(req.params.grantId);
  if (!grantId || Number.isNaN(grantId)) {
    return res.status(400).json({ status: false, msg: 'Invalid grant id' });
  }
  const result = await adminApproveMonthlyBonus({
    grant_id: grantId,
    admin_id: adminId(req),
    delivery_man_id: req.body.delivery_man_id != null ? Number(req.body.delivery_man_id) : undefined,
    admin_notes: req.body.admin_notes,
    credit_now: req.body.credit_now === true,
  });
  if (!result.ok) {
    return res.status(400).json({ status: false, msg: result.msg ?? 'Approval failed' });
  }
  return res.status(200).json({ status: true, msg: 'Approved', data: result });
};

export const postAdminDmMonthlyCreditBonus = async (req: Request, res: Response): Promise<any> => {
  const grantId = Number(req.params.grantId);
  if (!grantId || Number.isNaN(grantId)) {
    return res.status(400).json({ status: false, msg: 'Invalid grant id' });
  }
  const result = await adminCreditMonthlyBonus(grantId);
  if (!result.ok) {
    return res.status(400).json({ status: false, msg: result.msg ?? 'Credit failed' });
  }
  return res.status(200).json({ status: true, msg: 'Credited', data: result });
};