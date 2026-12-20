/** Integer agorot (1 ILS = 100 agorot). */

export function ilsToAgorot(ils: number): number {
  if (!Number.isFinite(ils)) return 0;
  return Math.round(ils * 100);
}

export function agorotToIls(agorot: number): number {
  return Math.round(agorot) / 100;
}

export function formatIlsFromAgorot(agorot: number): string {
  return agorotToIls(agorot).toFixed(2);
}

/** VAT from net in agorot; rate in basis points (1800 = 18%). */
export function vatFromNetAgorot(netAgorot: number, vatRateBps: number): number {
  if (netAgorot <= 0 || vatRateBps <= 0) return 0;
  return Math.round((netAgorot * vatRateBps) / 10_000);
}

export function purchaseTotals(netAgorot: number, vatRateBps: number) {
  const vat_amount_agorot = vatFromNetAgorot(netAgorot, vatRateBps);
  const total_agorot = netAgorot + vat_amount_agorot;
  return { net_price_agorot: netAgorot, vat_rate_bps: vatRateBps, vat_amount_agorot, total_agorot };
}

/** Convert positive wallet payout (ILS float) to agorot without float drift. */
export function payoutIlsToAgorot(payoutIls: number): number {
  return Math.max(0, Math.round(payoutIls * 100));
}