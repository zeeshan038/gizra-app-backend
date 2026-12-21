import express from 'express';
import { verifyAdmin } from '../../middlewares/verifyAdmin';
import { verifySuperAdmin } from '../../middlewares/verifySuperAdmin';
import {
  createAdminDmWeeklyExemptionHandler,
  deleteAdminDmWeeklyExemptionHandler,
  getAdminDmWeeklyOverview,
  getAdminDmWeeklySettings,
  listAdminDmWeeklyExemptionsHandler,
  listAdminDmWeeklyHistory,
  listAdminDmWeeklyLocked,
  listAdminDmWeeklyPerformance,
  patchAdminDmWeeklySettings,
  unlockAdminDmWeeklyCourier,
} from '../../controllers/admin/dmWeeklyTarget';

const router = express.Router();
router.use(verifyAdmin, verifySuperAdmin);

router.get('/overview', getAdminDmWeeklyOverview);
router.get('/settings', getAdminDmWeeklySettings);
router.patch('/settings', patchAdminDmWeeklySettings);
router.get('/performance', listAdminDmWeeklyPerformance);
router.get('/locked', listAdminDmWeeklyLocked);
router.get('/exemptions', listAdminDmWeeklyExemptionsHandler);
router.post('/exemptions', createAdminDmWeeklyExemptionHandler);
router.delete('/exemptions/:id', deleteAdminDmWeeklyExemptionHandler);
router.get('/history/periods', listAdminDmWeeklyHistory);
router.post('/unlock/:deliveryManId', unlockAdminDmWeeklyCourier);

export default router;