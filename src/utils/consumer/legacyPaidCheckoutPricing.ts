import {
  clampResolvedUnitToClientLine,
  coerceCartLinePriceToUnit,
  resolveLegacyServerUnitBase,
} from './checkoutFoodUnitPrice';
import { applyBundledAddonLinePriceRule, resolveCartLineUnitFoodPrice } from './orderLinePricing';

/**
 * Reproduces the pre-snapshot unit price, which could follow the app's price.
 *
 * ONLY for completing a card payment that was started before pricing snapshots were released:
 * its amount was fixed with these rules, and pricing it any other way would reject an order the
 * customer already paid for. New payments always carry a snapshot, so this can be deleted once
 * no unlinked `order_checkout` payments without `pricing_snapshot` remain.
 */
export function legacyPaidCheckoutUnitPrice(params: {
  catalogBasePrice: number;
  productVariationsJson: string | null | undefined;
  selectedVariations: unknown[];
  comboSelections?: unknown;
  linePrice: number | undefined;
  quantity: number;
  addonPerUnit: number;
  hasAddonIds: boolean;
}): number {
  const { addonPerUnit, catalogBasePrice } = params;
  const serverUnitBase = resolveLegacyServerUnitBase(params);
  const clientUnit =
    coerceCartLinePriceToUnit({
      linePrice: params.linePrice,
      quantity: params.quantity,
      serverUnitBase,
    }) ?? params.linePrice;
  let unit = resolveCartLineUnitFoodPrice({
    linePrice: clientUnit,
    serverUnitBase,
    addonPerUnit,
    catalogFoodPrice: catalogBasePrice,
  });
  unit = applyBundledAddonLinePriceRule({
    unitFood: unit,
    linePrice: clientUnit,
    addonPerUnit,
    hasAddonIds: params.hasAddonIds,
    catalogFoodPrice: catalogBasePrice,
  });
  return clampResolvedUnitToClientLine({
    unitFood: unit,
    clientLineUnit: clientUnit,
    addonPerUnit,
  });
}
