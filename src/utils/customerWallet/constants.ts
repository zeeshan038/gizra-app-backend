export const CUSTOMER_WALLET_EXPIRY_POLL_MS = 60_000;

/** Non-expiring personal / restored funds — expiration worker must never touch these sources. */
export const NON_EXPIRING_CREDIT_SOURCES = new Set([
  'legacy_backfill',
  'personal_deposit',
  'add_fund',
  'add_fund_by_admin',
  'top_up_bonus',
  'loyalty_point',
  'referrer',
  'order_refund',
  'CashBack',
]);

export const WALLET_TX_CREDIT_EXPIRED = 'credit_expired';
export const WALLET_TX_ADMIN_CREDIT = 'add_fund_by_admin';
export const WALLET_TX_PROMO_CREDIT = 'promotional_credit';
export const WALLET_TX_ADMIN_DEBIT = 'debit_by_admin';

export function legacyBackfillIdempotencyKey(userId: number): string {
  return `legacy_balance:user:${userId}`;
}

export function ledgerIdempotencyKey(
  kind: 'credit' | 'debit' | 'expire',
  transactionType: string,
  reference: string
): string {
  return `${kind}:${transactionType}:${reference}`;
}

export function addFundIdempotencyKey(walletPaymentId: number | string): string {
  return `credit:add_fund:wallet_payment:${walletPaymentId}`;
}

export function addFundBonusIdempotencyKey(walletPaymentId: number | string): string {
  return `credit:top_up_bonus:wallet_payment:${walletPaymentId}`;
}

/** Map legacy transaction_type → default bucket credit_source */
export function creditSourceForTransactionType(transactionType: string): string {
  switch (transactionType) {
    case 'add_fund':
      return 'personal_deposit';
    case 'add_fund_by_admin':
      return 'add_fund_by_admin';
    case 'loyalty_point':
      return 'loyalty_point';
    case 'referrer':
      return 'referrer';
    case 'order_refund':
      return 'order_refund';
    case 'CashBack':
      return 'CashBack';
    default:
      return transactionType;
  }
}