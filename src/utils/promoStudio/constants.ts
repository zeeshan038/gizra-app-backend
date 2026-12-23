export const PROMO_STUDIO_BUSINESS_SETTING_ENABLED = 'promo_studio_enabled';
export const PROMO_STUDIO_BUSINESS_SETTING_DEFAULT_FREE_CREDITS =
  'promo_studio_default_free_credits';
export const PROMO_STUDIO_BUSINESS_SETTING_DEFAULT_CAMPAIGN_DURATION_DAYS =
  'promo_studio_default_campaign_duration_days';
export const PROMO_STUDIO_BUSINESS_SETTING_MAX_ACTIVE_BANNERS =
  'promo_studio_max_active_banners';
export const PROMO_STUDIO_BUSINESS_SETTING_VAT_RATE_BPS = 'promo_studio_vat_rate_bps';
export const PROMO_STUDIO_BUSINESS_SETTING_PURCHASE_REQUIRES_APPROVAL =
  'promo_studio_purchase_requires_approval';

export const PROMO_STUDIO_CREDIT_RESERVE_AMOUNT = 1;

export const PROMO_STUDIO_TX_OPTIONS = {
  maxWait: 15_000,
  timeout: 30_000,
} as const;

export function freeTrialIdempotencyKey(restaurantId: number): string {
  return `promo_studio:free_trial:restaurant:${restaurantId}`;
}

export function promoStudioCampaignCreditReference(campaignId: number | bigint): string {
  return `promo_studio:campaign:${campaignId}`;
}

/** Fresh reference for a new submit cycle (used after withdraw, whose reservation is already released). */
export function promoStudioCampaignCycleCreditReference(
  campaignId: number | bigint,
  cycleId: string
): string {
  return `${promoStudioCampaignCreditReference(campaignId)}:r:${cycleId}`;
}

/**
 * Suffix that scopes credit idempotency keys to one submit cycle.
 * Empty for the original reference, so keys for existing campaigns are unchanged.
 */
function cycleSuffix(campaignId: number | bigint, creditReference?: string | null): string {
  const base = promoStudioCampaignCreditReference(campaignId);
  if (!creditReference || creditReference === base) return '';
  return creditReference.startsWith(`${base}:`)
    ? creditReference.slice(base.length)
    : `:${creditReference}`;
}

export function promoStudioCampaignSubmitIdempotencyKey(
  campaignId: number | bigint,
  creditReference?: string | null
): string {
  return `promo_studio:submit:${campaignId}${cycleSuffix(campaignId, creditReference)}`;
}

export function promoStudioCampaignApproveIdempotencyKey(
  campaignId: number | bigint,
  creditReference?: string | null
): string {
  return `promo_studio:approve:${campaignId}${cycleSuffix(campaignId, creditReference)}`;
}

export function promoStudioCampaignRejectIdempotencyKey(
  campaignId: number | bigint,
  creditReference?: string | null
): string {
  return `promo_studio:reject:${campaignId}${cycleSuffix(campaignId, creditReference)}`;
}

/** Single release key for any pending un-reserve (withdraw, reject, delete). */
export function promoStudioCampaignPendingReleaseIdempotencyKey(
  campaignId: number | bigint,
  creditReference?: string | null
): string {
  return `promo_studio:pending_release:${campaignId}${cycleSuffix(campaignId, creditReference)}`;
}

export function promoStudioCampaignWithdrawIdempotencyKey(
  campaignId: number | bigint,
  creditReference?: string | null
): string {
  return promoStudioCampaignPendingReleaseIdempotencyKey(campaignId, creditReference);
}

export function promoStudioCampaignVendorDeleteIdempotencyKey(
  campaignId: number | bigint,
  creditReference?: string | null
): string {
  return promoStudioCampaignPendingReleaseIdempotencyKey(campaignId, creditReference);
}

export function promoStudioCampaignAdminDeleteIdempotencyKey(
  campaignId: number | bigint,
  creditReference?: string | null
): string {
  return promoStudioCampaignPendingReleaseIdempotencyKey(campaignId, creditReference);
}

export function promoStudioCampaignEndEarlyIdempotencyKey(
  campaignId: number | bigint,
  actor: 'vendor' | 'admin'
): string {
  return `promo_studio:end_early:${actor}:${campaignId}`;
}

export const PROMO_STUDIO_EXPIRY_WORKER_POLL_MS = 60_000;

export function packagePurchaseGrantIdempotencyKey(purchaseId: number | bigint): string {
  return `promo_studio:package_grant:${purchaseId}`;
}

export function disbursementDeductionFinalizeKey(detailId: number | bigint): string {
  return `promo_studio:finalize_deduction:disbursement_detail:${detailId}`;
}