import express from 'express';
import { verifyAdmin } from '../../middlewares/verifyAdmin';
import { verifySuperAdmin } from '../../middlewares/verifySuperAdmin';
import {
  getAdminDmMonthlyLeaderboard,
  getAdminDmMonthlyPendingRewards,
  getAdminDmMonthlyWinners,
  getAdminDmMonthlyZoneRewards,
  patchAdminDmMonthlyZoneReward,
  postAdminDmMonthlyApproveBonus,
  postAdminDmMonthlyCreditBonus,
} from '../../controllers/admin/dmMonthlyLeaderboard';

const router = express.Router();
router.use(verifyAdmin, verifySuperAdmin);

router.get('/zone-rewards', getAdminDmMonthlyZoneRewards);
router.patch('/zone-rewards/:zoneId', patchAdminDmMonthlyZoneReward);
router.get('/leaderboard', getAdminDmMonthlyLeaderboard);
router.get('/winners', getAdminDmMonthlyWinners);
router.get('/rewards/pending', getAdminDmMonthlyPendingRewards);
router.post('/rewards/:grantId/approve', postAdminDmMonthlyApproveBonus);
router.post('/rewards/:grantId/credit', postAdminDmMonthlyCreditBonus);

export default router;