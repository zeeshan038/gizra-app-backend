export class PromoStudioBannerError extends Error {
  readonly code:
    | 'INVALID_INPUT'
    | 'NOT_FOUND'
    | 'FORBIDDEN'
    | 'INVALID_STATUS'
    | 'RATE_LIMITED'
    | 'TIMEOUT'
    | 'GENERATION_FAILED'
    | 'CONFLICT';

  constructor(code: PromoStudioBannerError['code'], message: string) {
    super(message);
    this.name = 'PromoStudioBannerError';
    this.code = code;
  }
}

export class PromoStudioCampaignError extends Error {
  readonly code:
    | 'INVALID_INPUT'
    | 'NOT_FOUND'
    | 'FORBIDDEN'
    | 'FEATURE_DISABLED'
    | 'INVALID_STATUS'
    | 'MAX_ACTIVE_REACHED'
    | 'CONFLICT';

  constructor(code: PromoStudioCampaignError['code'], message: string) {
    super(message);
    this.name = 'PromoStudioCampaignError';
    this.code = code;
  }
}

export class PromoStudioCreditError extends Error {
  readonly code:
    | 'INVALID_INPUT'
    | 'INSUFFICIENT_CREDITS'
    | 'RESERVATION_NOT_FOUND'
    | 'RESERVATION_CONFLICT'
    | 'IDEMPOTENCY_CONFLICT'
    | 'RESTAURANT_NOT_FOUND';

  constructor(
    code: PromoStudioCreditError['code'],
    message: string
  ) {
    super(message);
    this.name = 'PromoStudioCreditError';
    this.code = code;
  }
}