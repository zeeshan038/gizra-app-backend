import express from 'express';
import {
  getAppFeedbackAlertHandler,
  getAppFeedbackStatsHandler,
  listAppFeedbackHandler,
  updateAppFeedbackStatusHandler,
} from '../../controllers/admin/appFeedback';
import { verifyAdmin } from '../../middlewares/verifyAdmin';
import { verifySuperAdmin } from '../../middlewares/verifySuperAdmin';

const router = express.Router();

router.use(verifyAdmin);
router.use(verifySuperAdmin);

/** GET /api/admin/app-feedback/alert — unseen low-rating count for sidebar badge */
router.get('/alert', getAppFeedbackAlertHandler);

/** GET /api/admin/app-feedback/stats — total, avg, distribution, unresolved negative */
router.get('/stats', getAppFeedbackStatsHandler);

/** PATCH /api/admin/app-feedback/:id/status — resolve or reopen a feedback entry */
router.patch('/:id/status', updateAppFeedbackStatusHandler);

/** GET /api/admin/app-feedback — paginated list with filters */
router.get('/', listAppFeedbackHandler);

export default router;
