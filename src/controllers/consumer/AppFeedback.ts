import { Request, Response } from 'express';
import { sendApiError, joiFirstMessage, errorMessageFromUnknown } from '../../utils/apiErrorResponse';
import { submitAppFeedbackSchema, recordReviewPromptSchema } from '../../schemas/consumer/AppFeedback';
import {
  upsertAppFeedback,
  getReviewPromptEligibility,
  recordReviewPrompt,
} from '../../utils/consumer/appFeedbackService';

/**
 * @Description Submit or update an app rating (1–5 stars) for the authenticated customer.
 *   Ratings ≤ 3 are automatically set to status 'pending' for super-admin attention.
 *   One record per customer — repeated calls update in place (idempotent on retry).
 * @Route POST /api/consumer/app-feedback
 * @Access Consumer JWT (non-guest)
 */
export const submitAppFeedback = async (req: Request, res: Response): Promise<any> => {
  if (!req.user?.id || req.user.isGuest) {
    return sendApiError(res, 401, 'Login required to submit app feedback');
  }

  const validated = submitAppFeedbackSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return sendApiError(res, 422, joiFirstMessage(validated.error));
  }

  const { rating, comment, platform, app_version } = validated.value;

  try {
    const result = await upsertAppFeedback({
      userId: Number(req.user.id),
      rating,
      comment,
      platform,
      app_version,
    });
    const msg = result.unchanged
      ? 'Feedback already recorded'
      : result.created
        ? 'Feedback submitted'
        : 'Feedback updated';
    return res.status(200).json({ status: true, msg, data: result.row });
  } catch (e: unknown) {
    return sendApiError(res, 500, errorMessageFromUnknown(e));
  }
};

/**
 * @Description Check whether the customer is eligible to be shown the native store review prompt.
 *   Eligibility is never gated on internal star ratings.
 * @Route GET /api/consumer/app-feedback/eligibility (alias: /api/consumer/app-review/eligibility)
 * @Access Consumer JWT (non-guest)
 */
export const getAppReviewEligibility = async (req: Request, res: Response): Promise<any> => {
  if (!req.user?.id || req.user.isGuest) {
    return sendApiError(res, 401, 'Login required');
  }

  try {
    const result = await getReviewPromptEligibility(Number(req.user.id));
    return res.status(200).json({ status: true, msg: 'Success', data: result });
  } catch (e: unknown) {
    return sendApiError(res, 500, errorMessageFromUnknown(e));
  }
};

/**
 * @Description Record that the native store review prompt was shown.
 *   The Flutter app calls this after InAppReview.requestReview() is triggered.
 * @Route POST /api/consumer/app-feedback/prompted (alias: /api/consumer/app-review/prompted)
 * @Access Consumer JWT (non-guest)
 */
export const recordAppReviewPrompted = async (req: Request, res: Response): Promise<any> => {
  if (!req.user?.id || req.user.isGuest) {
    return sendApiError(res, 401, 'Login required');
  }

  const validated = recordReviewPromptSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return sendApiError(res, 422, joiFirstMessage(validated.error));
  }

  try {
    const { id, deduplicated } = await recordReviewPrompt({
      userId: Number(req.user.id),
      platform: validated.value.platform,
    });
    return res.status(200).json({
      status: true,
      msg: deduplicated ? 'Prompt already recorded recently' : 'Prompt recorded',
      data: { id, deduplicated },
    });
  } catch (e: unknown) {
    return sendApiError(res, 500, errorMessageFromUnknown(e));
  }
};
