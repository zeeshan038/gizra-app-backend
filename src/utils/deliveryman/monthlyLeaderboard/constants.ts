export { ISRAEL_TIMEZONE } from '../weeklyTarget/constants';

export const MONTHLY_BONUS_WALLET_TYPE = 'dm_monthly_leaderboard_bonus';

export const BONUS_GRANT_STATUS = {
  tie_pending_review: 'tie_pending_review',
  pending_approval: 'pending_approval',
  approved: 'approved',
  credited: 'credited',
  skipped: 'skipped',
  no_bonus: 'no_bonus',
} as const;

export const PERIOD_WINNER_STATUS = {
  single_winner: 'single_winner',
  tie_pending_review: 'tie_pending_review',
  no_deliveries: 'no_deliveries',
  bonus_disabled: 'bonus_disabled',
} as const;