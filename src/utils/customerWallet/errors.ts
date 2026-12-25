export class CustomerWalletError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'insufficient_balance'
      | 'not_found'
      | 'idempotent_replay'
      | 'reconciliation_mismatch'
      | 'invalid_amount'
      | 'disabled'
      | 'insufficient_points'
      | 'idempotency_conflict'
  ) {
    super(message);
    this.name = 'CustomerWalletError';
  }
}