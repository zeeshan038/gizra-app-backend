import express from 'express';
import { verifyAdmin } from '../../middlewares/verifyAdmin';
import {
  getWhatsappAppReviewSettings,
  getWhatsappBroadcast,
  getWhatsappStatus,
  listWhatsappBroadcasts,
  putWhatsappAppReviewSettings,
  listWhatsappMessages,
  previewWhatsappBroadcast,
  sendWhatsappBroadcast,
  sendWhatsappCouponWinner,
} from '../../controllers/admin/whatsapp';
import {
  getRestaurantWhatsappOrderNotify,
  getSuperAdminWhatsappOrderNotify,
  putRestaurantWhatsappOrderNotify,
  putSuperAdminWhatsappOrderNotify,
} from '../../controllers/admin/whatsappOrderNotify';

const router = express.Router();
router.use(verifyAdmin);

router.get('/status', getWhatsappStatus);
router.get('/app-review', getWhatsappAppReviewSettings);
router.put('/app-review', putWhatsappAppReviewSettings);
router.get('/messages', listWhatsappMessages);
router.post('/broadcasts/preview', previewWhatsappBroadcast);
router.post('/broadcasts', sendWhatsappBroadcast);
router.get('/broadcasts', listWhatsappBroadcasts);
router.get('/broadcasts/:id', getWhatsappBroadcast);
router.post('/coupon-winner', sendWhatsappCouponWinner);
router.get('/order-notify/restaurants/:restaurant_id', getRestaurantWhatsappOrderNotify);
router.put('/order-notify/restaurants/:restaurant_id', putRestaurantWhatsappOrderNotify);
router.get('/order-notify/super-admin', getSuperAdminWhatsappOrderNotify);
router.put('/order-notify/super-admin', putSuperAdminWhatsappOrderNotify);

export default router;
