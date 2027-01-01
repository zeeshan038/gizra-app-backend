export const GOAL_PERIOD_TYPES = ['weekly', 'monthly', 'quarterly', 'half_yearly'] as const;
export type GoalPeriodType = (typeof GOAL_PERIOD_TYPES)[number];

export const GOAL_REWARD_TYPES = ['cash', 'custom'] as const;

export const GOAL_GRANT_STATUS = {
  pending: 'pending',
  approved: 'approved',
  paid: 'paid',
  fulfilled: 'fulfilled',
  rejected: 'rejected',
  revoked: 'revoked',
} as const;

/** `wallet_transactions.transaction_type` for a paid cash goal reward. */
export const GOAL_REWARD_WALLET_TYPE = 'dm_goal_reward';

/**
 * A delivered order counts while it is in one of these. A refund that is only requested (or was
 * rejected) still counts; canceled, refunded, failed or moved back out of delivery does not.
 */
export const COUNTING_ORDER_STATUSES = [
  'delivered',
  'refund_requested',
  'refund_request_canceled',
];

export const BUSINESS_SETTING_GOALS_ENABLED = 'dm_goals_enabled';
export const BUSINESS_SETTING_GOALS_ACTIVATED_AT = 'dm_goals_activated_at';
