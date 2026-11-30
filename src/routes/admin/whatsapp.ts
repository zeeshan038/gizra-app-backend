import express from 'express';
import { verifyAdmin } from '../../middlewares/verifyAdmin';
import {
  getWhatsappBroadcast,
  getWhatsappStatus,
  listWhatsappBroadcasts,
  listWhatsappMessages,
  previewWhatsappBroadcast,
  sendWhatsappBroadcast,
  sendWhatsappCouponWinner,
} from '../../controllers/admin/whatsapp';

const router = express.Router();
router.use(verifyAdmin);

router.get('/status', getWhatsappStatus);
router.get('/messages', listWhatsappMessages);
router.post('/broadcasts/preview', previewWhatsappBroadcast);
router.post('/broadcasts', sendWhatsappBroadcast);
router.get('/broadcasts', listWhatsappBroadcasts);
router.get('/broadcasts/:id', getWhatsappBroadcast);
router.post('/coupon-winner', sendWhatsappCouponWinner);

export default router;
