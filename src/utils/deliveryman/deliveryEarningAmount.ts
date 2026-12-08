/** Pure driver payout from order row (fee + tips). Shared by earnings API and WhatsApp. */

export function roundDeliveryEarningMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

export function deliveryEarningFromOrder(order: {
  original_delivery_charge: unknown;
  delivery_charge: unknown;
  dm_tips: unknown;
}): number {
  const fee =
    Number(order.original_delivery_charge) || Number(order.delivery_charge) || 0;
  const tips = Number(order.dm_tips) || 0;
  return roundDeliveryEarningMoney(fee + tips);
}

export function deliveryEarningFromTxn(row: {
  original_delivery_charge: unknown;
  dm_tips: unknown;
}): number {
  const fee = Number(row.original_delivery_charge) || 0;
  const tips = Number(row.dm_tips) || 0;
  return roundDeliveryEarningMoney(fee + tips);
}