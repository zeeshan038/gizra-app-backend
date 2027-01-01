import express from 'express';
import { verifyAdmin } from '../../middlewares/verifyAdmin';
import { verifySuperAdmin } from '../../middlewares/verifySuperAdmin';
import {
  approveDmGoalGrant,
  createDmGoal,
  deleteDmGoal,
  fulfillDmGoalGrant,
  getDmGoal,
  getDmGoalSettings,
  listDmGoalGrants,
  listDmGoalProgress,
  listDmGoals,
  patchDmGoalSettings,
  payDmGoalGrant,
  rejectDmGoalGrant,
  reviewDmGoalGrant,
  updateDmGoal,
} from '../../controllers/admin/dmGoals';

const router = express.Router();
router.use(verifyAdmin, verifySuperAdmin);

router.get('/settings', getDmGoalSettings);
router.patch('/settings', patchDmGoalSettings);
router.get('/progress', listDmGoalProgress);
router.get('/grants', listDmGoalGrants);
router.post('/grants/:grantId/approve', approveDmGoalGrant);
router.post('/grants/:grantId/pay', payDmGoalGrant);
router.post('/grants/:grantId/fulfill', fulfillDmGoalGrant);
router.post('/grants/:grantId/reject', rejectDmGoalGrant);
router.post('/grants/:grantId/review', reviewDmGoalGrant);
router.get('/', listDmGoals);
router.post('/', createDmGoal);
router.get('/:id', getDmGoal);
router.patch('/:id', updateDmGoal);
router.delete('/:id', deleteDmGoal);

export default router;
