import express from 'express';
import {
  getConsumerPromoStudioCarousel,
  postConsumerPromoStudioCarouselAnalytics,
} from '../../controllers/consumer/promoStudioCarousel';
import { verifyConsumer } from '../../middlewares/verifyConsumer';

const router = express.Router();

router.get('/carousel', getConsumerPromoStudioCarousel);
router.post('/carousel/analytics', verifyConsumer, postConsumerPromoStudioCarouselAnalytics);

export default router;