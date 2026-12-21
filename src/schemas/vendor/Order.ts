import Joi from 'joi';
import { ORDER_LIST_STATUSES } from '../../utils/vendor/order/query';
import { VENDOR_ORDER_QUEUE_TYPES } from '../../utils/vendor/order/orderQueue';

export const orderListQuerySchema = Joi.object({
  status: Joi.string()
    .valid(...ORDER_LIST_STATUSES)
    .default('all'),
  /** Queue bucket: `scheduled` = future pre-orders; `active` = operational (excludes scheduled bucket). */
  type: Joi.string()
    .valid(...VENDOR_ORDER_QUEUE_TYPES)
    .optional(),
  limit: Joi.number().integer().min(1).max(100).default(20),
  offset: Joi.number().integer().min(0).default(0),
  search: Joi.string().optional().allow(''),
  manual_only: Joi.string().valid('true', 'false').optional(),
});

export const updateOrderStatusSchema = Joi.object({
  status: Joi.string()
    .valid('confirmed', 'accepted', 'processing', 'handover', 'picked_up', 'delivered', 'canceled')
    .required(),
  /** Minutes until food is ready — sent when status is `processing` (Proceed for cooking). */
  processing_time: Joi.alternatives()
    .try(Joi.string().trim().max(10), Joi.number().integer().min(1).max(999))
    .optional(),
  cancellation_reason: Joi.string().optional().allow(''),
});

/** POS kitchen note — chips joined client-side as `note`, or send `notes[]` to join with " • ". */
export const kitchenNoteSchema = Joi.object({
  note: Joi.string().trim().max(500).optional().allow(''),
  notes: Joi.array().items(Joi.string().trim().max(200)).max(10).optional(),
})
  .or('note', 'notes')
  .messages({
    'object.missing': 'note or notes is required',
  });

const boolish = Joi.string().valid('true', 'false', '1', '0');

export const pollOrdersQuerySchema = Joi.object({
  after_id: Joi.number().integer().min(0).default(0),
  limit: Joi.number().integer().min(1).max(50).default(20),
  /** Opt-in: merge unacknowledged POS-recovery orders (ignores after_id for that stream). */
  include_unacked: boolish.default('false'),
  /** Keyset cursor for unacked recovery (order id). Prefer over legacy unacked_offset. */
  unacked_after_id: Joi.number().integer().min(0).default(0),
  /** @deprecated Use unacked_after_id — OFFSET skips rows incorrectly when orders ack between pages. */
  unacked_offset: Joi.number().integer().min(0).optional(),
  /** POS tablet identity for presence heartbeat (optional; backward compatible). */
  terminal_id: Joi.string().trim().min(1).max(64).optional(),
  app_version: Joi.string().trim().max(64).optional().allow(''),
});

export const posTerminalHeartbeatSchema = Joi.object({
  terminal_id: Joi.string().trim().min(1).max(64).required(),
  app_version: Joi.string().trim().max(64).optional().allow(''),
});

export const posOrderAckSchema = Joi.object({
  event_id: Joi.string().trim().min(1).max(191).required(),
  source: Joi.string().valid('fcm', 'socket', 'poll').required(),
  terminal_id: Joi.string().trim().min(1).max(64).required(),
});

export const posOrderHistoryQuerySchema = Joi.object({
  source: Joi.string().valid('online', 'manual').default('online'),
  status: Joi.string()
    .valid('all', 'delivered', 'refunded', 'canceled', 'failed', 'pending', 'handover')
    .default('all'),
  limit: Joi.number().integer().min(1).max(100).default(20),
  offset: Joi.number().integer().min(0).default(0),
  search: Joi.string().optional().allow(''),
  include_summary: Joi.alternatives()
    .try(Joi.boolean(), Joi.string().valid('true', 'false', '1', '0'))
    .default(true),
});
