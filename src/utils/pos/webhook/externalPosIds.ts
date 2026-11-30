import { readVariationGroupOptionRows } from '../../consumer/variationGroupOptions';
import { normalizeExternalPosId } from '../../vendor/catalog/foodAddonHelpers';

type PosLookup = Map<string, string>;

function normalizeLabelKey(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\s*\((?:שלם|חצי א'|חצי ב'|חצי א|חצי ב|whole|half_a|half_b|half a|half b)\)\s*$/i, '')
    .trim();
}

/** Build label → external_pos_id map from catalog food.variations JSON. */
export function buildVariationExternalPosLookup(variationsRaw: unknown): PosLookup {
  const lookup: PosLookup = new Map();
  let groups: unknown[] = [];
  if (typeof variationsRaw === 'string') {
    try {
      const parsed = JSON.parse(variationsRaw);
      groups = Array.isArray(parsed) ? parsed : [];
    } catch {
      groups = [];
    }
  } else if (Array.isArray(variationsRaw)) {
    groups = variationsRaw;
  }

  for (const group of groups) {
    if (!group || typeof group !== 'object') continue;
    const rows = readVariationGroupOptionRows(group as Record<string, unknown>);
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const o = row as Record<string, unknown>;
      const posId = normalizeExternalPosId(o.external_pos_id ?? o.externalPosId);
      if (!posId) continue;
      const labels = [o.label, o.name, o.level, o.value]
        .map((v) => normalizeLabelKey(v))
        .filter(Boolean);
      for (const key of labels) {
        if (!lookup.has(key)) lookup.set(key, posId);
      }
    }
  }
  return lookup;
}

function parseJsonArray(raw: unknown): unknown[] {
  if (raw == null || raw === '') return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function optionLabelFromValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  const v = value as Record<string, unknown>;
  const raw = v.kitchen_label ?? v.label ?? v.name ?? v.level ?? v.value;
  return raw != null ? String(raw).trim() : '';
}

function optionPosFromValue(value: unknown, lookup: PosLookup): string | null {
  if (value && typeof value === 'object') {
    const direct = normalizeExternalPosId(
      (value as Record<string, unknown>).external_pos_id ??
        (value as Record<string, unknown>).externalPosId
    );
    if (direct) return direct;
  }
  const label = optionLabelFromValue(value);
  if (!label) return null;
  return lookup.get(normalizeLabelKey(label)) ?? null;
}

export type PosVariationLine = {
  group: string | null;
  name: string;
  external_pos_id: string | null;
  pizza_placement?: string | null;
  price?: number | null;
};

export function mapSelectedVariationsForPos(
  variationRaw: unknown,
  catalogVariations: unknown
): PosVariationLine[] {
  const lookup = buildVariationExternalPosLookup(catalogVariations);
  const groups = parseJsonArray(variationRaw);
  const out: PosVariationLine[] = [];

  for (const group of groups) {
    if (!group || typeof group !== 'object') continue;
    const g = group as Record<string, unknown>;
    const groupName =
      g.name != null && String(g.name).trim() ? String(g.name).trim() : null;

    const values = Array.isArray(g.values)
      ? g.values
      : g.value != null
        ? [g.value]
        : [];

    for (const value of values) {
      const name = optionLabelFromValue(value);
      if (!name) continue;
      const placement =
        value && typeof value === 'object'
          ? ((value as Record<string, unknown>).pizza_placement ??
              (value as Record<string, unknown>).pizzaPlacement ??
              null)
          : null;
      const price =
        value && typeof value === 'object'
          ? Number(
              (value as Record<string, unknown>).optionPrice ??
                (value as Record<string, unknown>).price ??
                NaN
            )
          : NaN;
      out.push({
        group: groupName,
        name,
        external_pos_id: optionPosFromValue(value, lookup),
        pizza_placement: placement != null ? String(placement) : null,
        price: Number.isFinite(price) ? price : null,
      });
    }
  }

  return out;
}

export type PosAddonLine = {
  id: string | null;
  name: string;
  price: number;
  quantity: number;
  external_pos_id: string | null;
  pizza_placement?: string | null;
};

export function mapStoredAddonsForPos(
  addOnsRaw: unknown,
  addonPosById: Map<number, string | null>
): PosAddonLine[] {
  const rows = parseJsonArray(addOnsRaw);
  const out: PosAddonLine[] = [];

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const o = row as Record<string, unknown>;
    const idNum = o.id != null ? Number(o.id) : NaN;
    const id = Number.isFinite(idNum) ? String(idNum) : null;
    const fromRow = normalizeExternalPosId(o.external_pos_id ?? o.externalPosId);
    const fromLookup =
      Number.isFinite(idNum) ? normalizeExternalPosId(addonPosById.get(idNum) ?? null) : null;
    out.push({
      id,
      name: String(o.name ?? '').trim() || 'Add-on',
      price: Number(o.price ?? 0) || 0,
      quantity: Number(o.quantity ?? 1) || 1,
      external_pos_id: fromRow ?? fromLookup,
      pizza_placement:
        o.pizza_placement != null
          ? String(o.pizza_placement)
          : o.pizzaPlacement != null
            ? String(o.pizzaPlacement)
            : null,
    });
  }

  return out;
}
