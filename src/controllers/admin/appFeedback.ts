import { Request, Response } from 'express';
import { listAppFeedbackQuerySchema, updateFeedbackStatusSchema } from '../../schemas/admin/AppFeedback';
import {
  listAppFeedback,
  getAppFeedbackStats,
  updateFeedbackStatus,
  getAppFeedbackAlert,
} from '../../utils/admin/appFeedback/service';

/**
 * @Route GET /api/admin/app-feedback/alert
 */
export const getAppFeedbackAlertHandler = async (_req: Request, res: Response): Promise<any> => {
  try {
    const data = await getAppFeedbackAlert();
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Alert failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route GET /api/admin/app-feedback/stats
 */
export const getAppFeedbackStatsHandler = async (_req: Request, res: Response): Promise<any> => {
  try {
    const data = await getAppFeedbackStats();
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Stats failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route GET /api/admin/app-feedback
 */
export const listAppFeedbackHandler = async (req: Request, res: Response): Promise<any> => {
  const validated = listAppFeedbackQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }

  try {
    const data = await listAppFeedback(validated.value);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'List failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route PATCH /api/admin/app-feedback/:id/status
 */
export const updateAppFeedbackStatusHandler = async (req: Request, res: Response): Promise<any> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid id' });
  }

  const validated = updateFeedbackStatusSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }

  const adminId = Number(req.user?.id ?? 0);

  try {
    const row = await updateFeedbackStatus(id, validated.value.status, adminId);
    if (!row) {
      return res.status(404).json({ status: false, msg: 'Feedback entry not found' });
    }
    return res.status(200).json({ status: true, msg: 'Status updated', data: row });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Update failed';
    return res.status(500).json({ status: false, msg });
  }
};
