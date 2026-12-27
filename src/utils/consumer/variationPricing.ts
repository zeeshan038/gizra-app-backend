
type VariationOption = {
  label?: string;
  name?: string;
  optionPrice?: number;
  price?: number;
};

import { readVariationGroupOptionRows } from './variationGroupOptions';

function parseProductVariations(json: string | null | undefined): Array<{
  name?: string;
  type?: string;
  values: VariationOption[];
}> {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((group: any) => {
      const rawList = readVariationGroupOptionRows(group as Record<string, unknown>);
      const values: VariationOption[] = rawList.map((opt: any) => ({
        label: opt.label ?? opt.name,
        name: opt.name ?? opt.label,
        optionPrice: opt.optionPrice ?? opt.price,
        price: opt.price ?? opt.optionPrice,
      }));
      return {
        name: typeof group.name === 'string' ? group.name.trim() : group.name,
        type: typeof group.type === 'string' ? group.type.trim() : group.type,
        values,
      };
    });
  } catch {
    return [];
  }
}

function optionPrice(option: { optionPrice?: number; price?: number } | undefined): number {
  if (!option) return 0;
  if (option.optionPrice != null) return Number(option.optionPrice) || 0;
  if (option.price != null) return Number(option.price) || 0;
  return 0;
}

/** Variation group key of a cart / place-order line (name or type); '' for an unnamed group. */
function variationGroupKey(selected: Record<string, unknown>): string {
  return String(selected.name ?? selected.type ?? '').trim();
}

/** Collect chosen option labels for one variation group. */
export function selectedVariationLabels(selected: unknown): string[] {
  if (!selected || typeof selected !== 'object') return [];
  const s = selected as Record<string, unknown>;
  const labels: string[] = [];

  const pushLabel = (raw: unknown) => {
    if (raw == null) return;
    const text = String(raw).trim();
    if (text) labels.push(text);
  };

  const values = s.values;
  if (values && typeof values === 'object' && !Array.isArray(values)) {
    const nested = values as Record<string, unknown>;
    if (Array.isArray(nested.label)) {
      for (const item of nested.label) pushLabel(item);
    } else {
      pushLabel(nested.label);
    }
  }

  if (Array.isArray(s.values)) {
    for (const val of s.values) {
      if (typeof val === 'string') pushLabel(val);
      else if (val && typeof val === 'object') {
        const v = val as Record<string, unknown>;
        pushLabel(v.label ?? v.name);
      }
    }
  }

  if (Array.isArray(s.options)) {
    for (const val of s.options) {
      if (typeof val === 'string') pushLabel(val);
      else if (val && typeof val === 'object') {
        const v = val as Record<string, unknown>;
        pushLabel(v.label ?? v.name);
      }
    }
  }

  if (s.value != null && labels.length === 0) {
    pushLabel(s.value);
  }

  if (s.label != null && labels.length === 0) {
    pushLabel(s.label);
  }

  return labels;
}

function findVariationDef(
  defs: ReturnType<typeof parseProductVariations>,
  groupKey: string
) {
  const cleanKey = groupKey.trim().toLowerCase();
  const genericType = cleanKey === 'single' || cleanKey === 'multi';
  const found = defs.find((d) => {
    const name = d.name ? String(d.name).trim().toLowerCase() : '';
    if (name === cleanKey) return true;
    if (genericType) return false;
    const type = d.type ? String(d.type).trim().toLowerCase() : '';
    return type === cleanKey && type !== 'single' && type !== 'multi';
  });
  // An unnamed catalog group arrives without a name, so only its type identifies it.
  return found ?? (genericType ? defs.find((d) => !d.name && d.type === cleanKey) : undefined);
}

/** Sum optionPrice for all selected variations on a food item. */
export function computeVariationExtra(
  productVariationsJson: string | null | undefined,
  selectedVariations: unknown[] | null | undefined
): number {
  const defs = parseProductVariations(productVariationsJson ?? null);
  if (!defs.length || !selectedVariations?.length) return 0;

  let extra = 0;
  const chargedGroups = new Set<string>();

  for (const selected of selectedVariations) {
    if (!selected || typeof selected !== 'object') continue;
    const s = selected as Record<string, unknown>;
    const groupKey = variationGroupKey(s);

    const groupId = groupKey.trim().toLowerCase();
    if (chargedGroups.has(groupId)) continue;

    const def = findVariationDef(defs, groupKey);
    if (!def?.values?.length) continue;

    let groupExtra = 0;
    for (const label of selectedVariationLabels(selected)) {
      const cleanLabel = label.trim().toLowerCase();
      const match = def.values.find((v) => {
        const optLabel = v.label ? String(v.label).trim().toLowerCase() : '';
        const optName = v.name ? String(v.name).trim().toLowerCase() : '';
        return optLabel === cleanLabel || optName === cleanLabel;
      });
      groupExtra += optionPrice(match);
    }

    chargedGroups.add(groupId);
    extra += groupExtra;
  }

  return extra;
}

/** Selected labels that do not exist in the catalog and therefore add nothing to the price. */
export function unmatchedVariationLabels(
  productVariationsJson: string | null | undefined,
  selectedVariations: unknown[] | null | undefined
): string[] {
  const defs = parseProductVariations(productVariationsJson);
  const unmatched: string[] = [];
  for (const selected of selectedVariations ?? []) {
    if (!selected || typeof selected !== 'object') continue;
    const key = variationGroupKey(selected as Record<string, unknown>);
    const known = new Set(
      (findVariationDef(defs, key)?.values ?? []).flatMap((v) =>
        [v.label, v.name].map((text) => String(text ?? '').trim().toLowerCase())
      )
    );
    for (const label of selectedVariationLabels(selected)) {
      if (!known.has(label.toLowerCase())) unmatched.push(`${key || '(unnamed)'}: ${label}`);
    }
  }
  return unmatched;
}
