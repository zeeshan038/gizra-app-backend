import express from 'express';
import { verifyAdmin } from '../../middlewares/verifyAdmin';
import { verifySuperAdmin } from '../../middlewares/verifySuperAdmin';
import {
  getAdminDmWeeklyClosedWeeks,
  getAdminDmWeeklyHighlightSettings,
  getAdminDmWeeklyHighlightsHistory,
  getAdminDmWeeklyHighlightsPreview,
  patchAdminDmWeeklyHighlightZone,
  postAdminDmWeeklyHighlightsBroadcast,
} from '../../controllers/admin/dmWeeklyHighlights';

const router = express.Router();
router.use(verifyAdmin, verifySuperAdmin);

router.get('/weeks', getAdminDmWeeklyClosedWeeks);
router.get('/settings', getAdminDmWeeklyHighlightSettings);
router.patch('/settings/:zoneId', patchAdminDmWeeklyHighlightZone);
router.get('/preview', getAdminDmWeeklyHighlightsPreview);
router.post('/broadcast/:highlightId', postAdminDmWeeklyHighlightsBroadcast);
router.get('/history', getAdminDmWeeklyHighlightsHistory);

export default router;