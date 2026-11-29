import type { food, order_details } from '@prisma/client';
import { mapOrderLineItem } from '../../vendor/order/mapper';
import {
  mapSelectedVariationsForPos,
  mapStoredAddonsForPos,
} from '../webhook/externalPosIds';
import { normalizeExternalPosId } from '../../vendor/catalog/foodAddonHelpers';

type FoodPosRow = Pick<food, 'id' | 'name' | 'image' | 'variations' | 'external_pos_id'>;

/**
 * POS line item: vendor shape + partner external_pos_id mapping for product,
 * selected variations, and add-ons. Gizra food_id / addon ids stay unchanged.
 */
export function mapPosOrderLineItem(
  row: order_details,
  foodRow: FoodPosRow | null | undefined,
  addonPosById: Map<number, string | null>
) {
  const base = mapOrderLineItem(row, foodRow);
  const variation_lines = mapSelectedVariationsForPos(row.variation, foodRow?.variations);
  const addon_lines = mapStoredAddonsForPos(row.add_ons, addonPosById);

  return {
    ...base,
    external_pos_id: normalizeExternalPosId(foodRow?.external_pos_id),
    variation_lines,
    addon_lines,
  };
}
