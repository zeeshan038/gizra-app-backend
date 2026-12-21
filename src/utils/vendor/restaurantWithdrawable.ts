import { decimalToNumber, roundMoney } from './walletHelpers';

/** Wallet row fields used for vendor payout eligibility (legacy + Promo Studio ad settlement). */
export type RestaurantWalletWithdrawableInput = {
  total_earning: unknown;
  total_withdrawn: unknown;
  pending_withdraw: unknown;
  collected_cash: unknown;
  total_advertising_settled?: unknown;
};

/**
 * Gross amount eligible for the next restaurant disbursement batch.
 * Cash paid is tracked in total_withdrawn; non-cash ad settlement in total_advertising_settled.
 */
export function restaurantDisbursementAmount(wallet: RestaurantWalletWithdrawableInput): number {
  const totalEarning = decimalToNumber(wallet.total_earning as never);
  const totalWithdrawn = decimalToNumber(wallet.total_withdrawn as never);
  const pendingWithdraw = decimalToNumber(wallet.pending_withdraw as never);
  const cash = decimalToNumber(wallet.collected_cash as never);
  const advertisingSettled = decimalToNumber(wallet.total_advertising_settled as never);

  const committed = roundMoney(totalWithdrawn + pendingWithdraw + cash + advertisingSettled);
  if (totalEarning > committed) {
    return roundMoney(totalEarning - committed);
  }
  return 0;
}

export function restaurantWithdrawableSnapshot(wallet: RestaurantWalletWithdrawableInput) {
  const total_earning = decimalToNumber(wallet.total_earning as never);
  const total_withdrawn = decimalToNumber(wallet.total_withdrawn as never);
  const pending_withdraw = decimalToNumber(wallet.pending_withdraw as never);
  const collected_cash = decimalToNumber(wallet.collected_cash as never);
  const total_advertising_settled = decimalToNumber(wallet.total_advertising_settled as never);
  return {
    total_earning,
    total_withdrawn,
    pending_withdraw,
    collected_cash,
    total_advertising_settled,
    disbursement_amount: restaurantDisbursementAmount(wallet),
  };
}