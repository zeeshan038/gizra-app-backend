import Joi from 'joi';

export const updateVendorPosIntegrationSchema = Joi.object({
  enabled: Joi.boolean().optional(),
  provider: Joi.string().trim().max(64).optional(),
  external_merchant_id: Joi.string().trim().max(128).optional().allow('', null),
}).min(1);
