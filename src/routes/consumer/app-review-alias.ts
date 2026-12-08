import express from 'express';
import { getAppReviewEligibility, recordAppReviewPrompted } from '../../controllers/consumer/AppFeedback';
import { verifyConsumer } from '../../middlewares/verifyConsumer';

/**
 * Legacy path aliases for store-review prompt endpoints.
 * Canonical base: `/api/consumer/app-feedback`.
 */
const router = express.Router();

router.use(verifyConsumer);

router.get('/eligibility', getAppReviewEligibility);
router.post('/prompted', recordAppReviewPrompted);

export default router;