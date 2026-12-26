import express from 'express';
import multer from 'multer';
import { verifyVendor } from '../../middlewares/verifyVendor';
import { requirePromoStudioEnabled } from '../../utils/promoStudio/requirePromoStudioEnabled';
import {
  PROMO_BANNER_UPLOAD_MAX_BYTES,
  PROMO_DISH_UPLOAD_MAX_BYTES,
} from '../../utils/promoStudio/banner/constants';
import {
  getVendorPromoStudioBannerPreview,
  getVendorPromoStudioCampaign,
  getVendorPromoStudioConfig,
  getVendorPromoStudioCredits,
  listVendorPromoStudioCampaigns,
  listVendorPromoStudioDishPhotos,
  patchVendorPromoStudioCampaign,
  patchVendorPromoStudioHeadline,
  postVendorPromoStudioBannerGenerate,
  postVendorPromoStudioBannerRegenerate,
  postVendorPromoStudioBannerUpload,
  postVendorPromoStudioCampaign,
  postVendorPromoStudioDishPhoto,
  submitVendorPromoStudioCampaign,
  withdrawVendorPromoStudioCampaign,
  endVendorPromoStudioCampaign,
  deleteVendorPromoStudioCampaign,
  listVendorPromoStudioPackages,
  postVendorPromoStudioPackagePurchase,
  listVendorPromoStudioPurchases,
  getVendorPromoStudioSettlementDeductions,
} from '../../controllers/vendor/promoStudio';

const router = express.Router();
const dishUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: PROMO_DISH_UPLOAD_MAX_BYTES, files: 1 },
});
const bannerUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: PROMO_BANNER_UPLOAD_MAX_BYTES, files: 1 },
});

router.use(verifyVendor, requirePromoStudioEnabled);

router.get('/config', getVendorPromoStudioConfig);
router.get('/credits', getVendorPromoStudioCredits);
router.get('/dish-photos', listVendorPromoStudioDishPhotos);
router.get('/campaigns', listVendorPromoStudioCampaigns);
router.post('/campaigns', postVendorPromoStudioCampaign);
router.get('/campaigns/:campaignId', getVendorPromoStudioCampaign);
router.patch('/campaigns/:campaignId', patchVendorPromoStudioCampaign);
router.patch('/campaigns/:campaignId/headline', patchVendorPromoStudioHeadline);
router.post(
  '/campaigns/:campaignId/dish-photo',
  dishUpload.single('dish_image'),
  postVendorPromoStudioDishPhoto
);
router.get('/campaigns/:campaignId/banner/preview', getVendorPromoStudioBannerPreview);
router.post('/campaigns/:campaignId/banner/generate', postVendorPromoStudioBannerGenerate);
router.post('/campaigns/:campaignId/banner/regenerate', postVendorPromoStudioBannerRegenerate);
router.post(
  '/campaigns/:campaignId/banner/upload',
  bannerUpload.single('banner_image'),
  postVendorPromoStudioBannerUpload
);
router.post('/campaigns/:campaignId/submit', submitVendorPromoStudioCampaign);
router.post('/campaigns/:campaignId/withdraw', withdrawVendorPromoStudioCampaign);
router.post('/campaigns/:campaignId/end', endVendorPromoStudioCampaign);
router.delete('/campaigns/:campaignId', deleteVendorPromoStudioCampaign);
router.get('/packages', listVendorPromoStudioPackages);
router.post('/packages/purchase', postVendorPromoStudioPackagePurchase);
router.get('/purchases', listVendorPromoStudioPurchases);
router.get('/settlement-deductions', getVendorPromoStudioSettlementDeductions);

export default router;