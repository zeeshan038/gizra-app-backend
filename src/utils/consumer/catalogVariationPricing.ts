import { inferListPriceFromRawVariations } from './legacyFoodVariations';
import { readVariationGroupOptionRows } from './variationGroupOptions';

/**
 * Menu and checkout both price a product as `basePrice + Σ(selected optionPrice)`.
 * Some restaurants type the full price of each size instead of the up-charge (base 10,
 * sizes 10 / 20 / 25). Those groups are converted here, in one place, so the amount shown
 * on the menu is always the amount charged. Stored catalog JSON is never modified.
 */

const PRICE_EPS = 0.01;

type Row = Record<string, unknown>;

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function isRow(value: unknown): value is Row {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function optionAmount(opt: Row): number {
  const raw = opt.optionPrice != null && opt.optionPrice !== '' ? opt.optionPrice : opt.price;
  return Number(raw) || 0;
}

function groupAmounts(group: Row): number[] {
  return readVariationGroupOptionRows(group).filter(isRow).map(optionAmount);
}

function isSingleChoice(group: Row): boolean {
  return String(group.type ?? 'single').trim().toLowerCase() !== 'multi';
}

function isRequired(group: Row): boolean {
  return ['on', 'true', '1'].includes(String(group.required).toLowerCase());
}

function isExplicitlyOptional(group: Row): boolean {
  return ['off', 'false', '0'].includes(String(group.required).toLowerCase());
}

/** True when the options are full item prices rather than amounts added to `basePrice`. */
export function isFullPriceGroup(basePrice: number, group: Row): boolean {
  if (!isSingleChoice(group)) return false;
  const amounts = groupAmounts(group);
  if (!amounts.length || basePrice <= 0) return false;

  const min = Math.min(...amounts);
  const max = Math.max(...amounts);
  const pricesDiffer = max - min >= PRICE_EPS;

  if (Math.abs(min - basePrice) < PRICE_EPS) {
    // 10 → [10, 20, 25]: sizes. 10 → [10, 10] on a mandatory choice: a flavour at the item price.
    return pricesDiffer || isRequired(group);
  }
  // 100 → [500, 755.5]: placeholder base. An optional group may be a genuine expensive extra.
  return min > basePrice && pricesDiffer && !isExplicitlyOptional(group);
}

function toUpcharges(group: Row, basePrice: number): Row {
  const values = readVariationGroupOptionRows(group).map((opt) => {
    if (!isRow(opt)) return opt;
    const amount = roundMoney(optionAmount(opt) - basePrice);
    return { ...opt, optionPrice: amount, price: amount };
  });
  const next: Row = { ...group, values };
  delete next.options;
  return next;
}

export type CatalogPricing = { basePrice: number; variations: unknown[] };

/** Effective base price and additive variation groups for one product. */
export function resolveCatalogPricing(
  catalogBasePrice: number,
  rawVariations: unknown[],
  /** Multi-slot combos repeat groups per slot, so their options are always up-charges. */
  isCombo = false
): CatalogPricing {
  let basePrice = Number(catalogBasePrice) || 0;
  let pricedByIndex = -1;

  if (basePrice <= 0 && rawVariations.length) {
    // No item price: a leading single-choice group holds the real prices.
    const first = rawVariations[0];
    const amounts = isRow(first) && isSingleChoice(first) ? groupAmounts(first) : [];
    if (!isCombo && amounts.length && Math.min(...amounts) > 0) {
      basePrice = Math.min(...amounts);
      pricedByIndex = 0;
    } else {
      basePrice = inferListPriceFromRawVariations(0, rawVariations);
    }
  }

  const variations = isCombo
    ? rawVariations
    : rawVariations.map((group, index) =>
        isRow(group) && (index === pricedByIndex || isFullPriceGroup(basePrice, group))
          ? toUpcharges(group, basePrice)
          : group
      );
  return { basePrice, variations };
}
