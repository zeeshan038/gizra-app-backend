import Joi from 'joi';

export const consumerPromoStudioCarouselAnalyticsSchema = Joi.object({
  event_type: Joi.string().valid('impression', 'click').required(),
  campaign_id: Joi.number().integer().positive().required(),
  carousel_session_token: Joi.string().min(10).max(4000).required(),
  client_event_id: Joi.string().min(8).max(128).required(),
  client_session: Joi.string().max(128).allow('', null).optional(),
  visible: Joi.boolean().optional(),
  is_guest: Joi.boolean().optional(),
  guest_id: Joi.number().integer().positive().optional(),
  zone_id: Joi.alternatives()
    .try(Joi.number().integer().positive(), Joi.array().items(Joi.number().integer().positive()))
    .optional(),
}).custom((value, helpers) => {
  if (value.event_type === 'impression' && value.visible !== true) {
    return helpers.error('any.custom', {
      message: 'visible must be true for impression events',
    });
  }
  return value;
});

export type ConsumerPromoStudioCarouselAnalyticsBody = {
  event_type: 'impression' | 'click';
  campaign_id: number;
  carousel_session_token: string;
  client_event_id: string;
  client_session?: string | null;
  visible?: boolean;
  is_guest?: boolean;
  guest_id?: number;
  zone_id?: number | number[];
};