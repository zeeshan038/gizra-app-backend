import express from 'express';
import {
  submitAppFeedback,
  getAppReviewEligibility,
  recordAppReviewPrompted,
} from '../../controllers/consumer/AppFeedback';
import { verifyConsumer } from '../../middlewares/verifyConsumer';

const router = express.Router();

router.use(verifyConsumer);

/**
 * POST /api/consumer/app-feedback
 * Submit or update app rating (1–5 stars). Idempotent: repeated calls update in place.
 */
router.post('/', submitAppFeedback);

/**
 * GET /api/consumer/app-feedback/eligibility
 * Check whether the customer should be shown the native store review prompt.
 */
router.get('/eligibility', getAppReviewEligibility);

/**
 * POST /api/consumer/app-feedback/prompted
 * Record that the native store review prompt was shown. Resets cooldown clock.
 */
router.post('/prompted', recordAppReviewPrompted);

export default router;
