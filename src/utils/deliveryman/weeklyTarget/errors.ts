import { WEEKLY_TARGET_ERROR_CODE } from './constants';

export class WeeklyTargetLockedError extends Error {
  readonly code = WEEKLY_TARGET_ERROR_CODE;

  constructor(message = 'Weekly delivery target not met. New orders are blocked until admin unlock.') {
    super(message);
    this.name = 'WeeklyTargetLockedError';
  }
}

export function weeklyTargetLockedHttpBody(message?: string) {
  return {
    status: false,
    msg: message ?? 'Weekly delivery target not met. New orders are blocked until admin unlock.',
    code: WEEKLY_TARGET_ERROR_CODE,
  };
}