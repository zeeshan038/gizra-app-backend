import { Request, Response } from 'express';
import {
  adminBroadcastWeeklyHighlights,
  getAdminWeeklyHighlightsPreview,
  listAdminWeeklyHighlightsHistory,
  listClosedWeeklyPeriodKeys,
  listZoneWeeklyHighlightSettings,
  upsertZoneWeeklyHighlightSettings,
} from '../../utils/admin/deliverymen/weeklyHighlightsAdmin';

function adminId(req: Request): number {
  return Number((req as any).admin?.id);
}

export const getAdminDmWeeklyClosedWeeks = async (_req: Request, res: Response): Promise<any> => {
  try {
    const data = await listClosedWeeklyPeriodKeys();
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const getAdminDmWeeklyHighlightSettings = async (req: Request, res: Response): Promise<any> => {
  try {
    const data = await listZoneWeeklyHighlightSettings();
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const patchAdminDmWeeklyHighlightZone = async (req: Request, res: Response): Promise<any> => {
  const zoneId = Number(req.params.zoneId);
  if (!zoneId || Number.isNaN(zoneId)) {
    return res.status(400).json({ status: false, msg: 'Invalid zone id' });
  }
  try {
    const data = await upsertZoneWeeklyHighlightSettings({
      zone_id: zoneId,
      auto_broadcast_enabled: req.body.auto_broadcast_enabled,
      fastest_highlight_enabled: req.body.fastest_highlight_enabled,
    });
    return res.status(200).json({ status: true, msg: 'Saved', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Save failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const getAdminDmWeeklyHighlightsPreview = async (req: Request, res: Response): Promise<any> => {
  const zoneId = Number(req.query.zone_id);
  if (!zoneId || Number.isNaN(zoneId)) {
    return res.status(400).json({ status: false, msg: 'zone_id required' });
  }
  try {
    const data = await getAdminWeeklyHighlightsPreview({
      zone_id: zoneId,
      week_key: typeof req.query.week_key === 'string' ? req.query.week_key : undefined,
      recalculate: req.query.recalculate === '1',
    });
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed';
    return res.status(400).json({ status: false, msg });
  }
};

export const postAdminDmWeeklyHighlightsBroadcast = async (
  req: Request,
  res: Response
): Promise<any> => {
  const highlightId = Number(req.params.highlightId);
  if (!highlightId || Number.isNaN(highlightId)) {
    return res.status(400).json({ status: false, msg: 'Invalid highlight id' });
  }
  const result = await adminBroadcastWeeklyHighlights(
    highlightId,
    adminId(req),
    req.body.confirm === true
  );
  if (!result.ok) return res.status(400).json({ status: false, msg: result.msg });
  return res.status(200).json({ status: true, msg: 'Broadcast queued' });
};

export const getAdminDmWeeklyHighlightsHistory = async (req: Request, res: Response): Promise<any> => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 15));
  const zoneRaw = req.query.zone_id;
  const zone_id =
    zoneRaw === 'all' || zoneRaw == null ? 'all' : Number(zoneRaw);
  try {
    const data = await listAdminWeeklyHighlightsHistory({ zone_id, page, limit });
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed';
    return res.status(500).json({ status: false, msg });
  }
};