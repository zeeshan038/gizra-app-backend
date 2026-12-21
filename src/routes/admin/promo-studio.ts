import express from 'express';
import { verifyAdmin } from '../../middlewares/verifyAdmin';
import { verifySuperAdmin } from '../../middlewares/verifySuperAdmin';
import {
  approveAdminPromoStudioCampaign,
  getAdminRestaurantPromoCredits,
  getAdminPromoStudioSettings,
  listAdminPromoStudioCampaigns,
  patchAdminPromoStudioSettings,
  pinAdminPromoStudioCampaign,
  endAdminPromoStudioCampaign,
  deleteAdminPromoStudioCampaign,
  postAdminPromoStudioBonusCredits,
  rejectAdminPromoStudioCampaign,
  listAdminPromoStudioPackages,
  patchAdminPromoStudioPackage,
  listAdminPromoStudioPurchases,
  approveAdminPromoStudioPurchase,
  rejectAdminPromoStudioPurchase,
  getAdminRestaurantSettlementDeductions,
  postAdminPromoStudioManualPackageGrant,
} from '../../controllers/admin/promoStudio';

const router = express.Router();

router.use(verifyAdmin, verifySuperAdmin);

router.get('/settings', getAdminPromoStudioSettings);
router.patch('/settings', patchAdminPromoStudioSettings);
router.get('/campaigns', listAdminPromoStudioCampaigns);
router.post('/campaigns/:campaignId/approve', approveAdminPromoStudioCampaign);
router.post('/campaigns/:campaignId/reject', rejectAdminPromoStudioCampaign);
router.patch('/campaigns/:campaignId/pin', pinAdminPromoStudioCampaign);
router.post('/campaigns/:campaignId/end', endAdminPromoStudioCampaign);
router.delete('/campaigns/:campaignId', deleteAdminPromoStudioCampaign);
router.get('/restaurants/:restaurantId/credits', getAdminRestaurantPromoCredits);
router.post('/credits/bonus', postAdminPromoStudioBonusCredits);
router.get('/packages', listAdminPromoStudioPackages);
router.patch('/packages/:packageId', patchAdminPromoStudioPackage);
router.get('/purchases', listAdminPromoStudioPurchases);
router.post('/purchases/:purchaseId/approve', approveAdminPromoStudioPurchase);
router.post('/purchases/:purchaseId/reject', rejectAdminPromoStudioPurchase);
router.post('/packages/grant', postAdminPromoStudioManualPackageGrant);
router.get('/restaurants/:restaurantId/settlement-deductions', getAdminRestaurantSettlementDeductions);

export default router;