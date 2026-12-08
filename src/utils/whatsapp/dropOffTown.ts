import prisma from '../../config/database';
import { parseDeliveryAddress, type DeliveryAddressParsed } from '../vendor/order/detailMapper';

const MAX_TOWN_LEN = 120;

const COUNTRY_NAMES = new Set([
  'israel',
  'ישראל',
  'state of israel',
  'palestine',
  'palestinian territories',
  'west bank',
  'gaza strip',
]);

const LOCALITY_FIELD_KEYS = [
  'locality',
  'city',
  'town',
  'administrative_area_level_2',
  'sublocality',
  'sublocality_level_1',
] as const;

function trimTown(value: string): string {
  return value.trim().slice(0, MAX_TOWN_LEN);
}

function looksLikeCoordinate(value: string): boolean {
  const t = value.trim();
  if (!t) return true;
  if (/^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(t)) return true;
  if (/^-?\d+\.\d{4,}$/.test(t)) return true;
  return false;
}

function looksLikeJsonBlob(value: string): boolean {
  const t = value.trim();
  if (t.startsWith('{') || t.startsWith('[')) return true;
  if (t.includes('":"') || t.includes('"address"')) return true;
  if (/contact_person_/i.test(t)) return true;
  return false;
}

function isNumericOnlyPart(part: string): boolean {
  return /^\d{4,}$/.test(part.trim());
}

function isCountryPart(part: string): boolean {
  const normalized = part
    .trim()
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ');
  if (!normalized || normalized === 'il') return true;
  return COUNTRY_NAMES.has(normalized);
}

function stripPostalPrefix(part: string): string {
  return part.replace(/^\d{5,7}\s+/, '').trim();
}

function pickExplicitLocality(parsed: DeliveryAddressParsed): string | null {
  const record = parsed as DeliveryAddressParsed & Record<string, unknown>;
  for (const key of LOCALITY_FIELD_KEYS) {
    const raw = record[key];
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || looksLikeCoordinate(trimmed) || looksLikeJsonBlob(trimmed)) continue;
    return trimmed;
  }
  return null;
}

/** Infer city/town from a comma-separated formatted address (Google-style). */
export function localityFromFormattedAddressLine(formatted: string): string | null {
  const parts = formatted
    .split(/[,;\n]/)
    .map((segment) => stripPostalPrefix(segment.trim()))
    .filter(
      (part) =>
        part &&
        !looksLikeCoordinate(part) &&
        !looksLikeJsonBlob(part) &&
        !isNumericOnlyPart(part)
    );

  if (!parts.length) return null;
  if (parts.length === 1) return parts[0]!;

  let trimmed = [...parts];
  while (trimmed.length > 1 && isCountryPart(trimmed[trimmed.length - 1]!)) {
    trimmed = trimmed.slice(0, -1);
  }
  if (!trimmed.length) return null;
  if (trimmed.length === 1) return trimmed[0]!;

  const last = trimmed[trimmed.length - 1]!;
  if (/^\d/.test(last) && trimmed.length >= 2) {
    return trimmed[trimmed.length - 2]!;
  }
  return last;
}

/**
 * Parses stored `orders.delivery_address` (JSON snapshot or legacy plain text)
 * and returns a human town/locality for WhatsApp template variable 2.
 */
export function extractDropOffTownFromDeliveryAddressRaw(
  raw: string | null | undefined
): string | null {
  if (!raw?.trim()) return null;

  const parsed = parseDeliveryAddress(raw);
  if (!parsed) return null;

  const explicit = pickExplicitLocality(parsed);
  if (explicit) return trimTown(explicit);

  const addressLine = parsed.address?.trim();
  if (addressLine && !looksLikeJsonBlob(addressLine) && !looksLikeCoordinate(addressLine)) {
    const fromLine = localityFromFormattedAddressLine(addressLine);
    if (fromLine) return trimTown(fromLine);
  }

  return null;
}

export async function resolveDropOffTown(order: {
  order_type: string;
  delivery_address: string | null;
  delivery_address_id?: unknown;
  zone_id: unknown;
}): Promise<string> {
  if (order.order_type !== 'delivery') {
    return order.order_type === 'take_away' || order.order_type === 'takeaway'
      ? 'Takeaway'
      : '—';
  }

  let raw = order.delivery_address?.trim() || null;
  if (!raw && order.delivery_address_id != null) {
    const addressId = Number(order.delivery_address_id);
    if (Number.isFinite(addressId) && addressId > 0) {
      const row = await prisma.customer_addresses.findFirst({
        where: { id: BigInt(addressId) },
      });
      if (row) {
        raw = JSON.stringify({
          contact_person_name: row.contact_person_name,
          contact_person_number: row.contact_person_number,
          address: row.address,
          latitude: row.latitude,
          longitude: row.longitude,
          road: row.road,
          house: row.house,
          floor: row.floor,
          address_type: row.address_type,
        });
      }
    }
  }

  const town = extractDropOffTownFromDeliveryAddressRaw(raw);
  if (town) return town;

  if (order.zone_id != null) {
    const zone = await prisma.zones.findUnique({
      where: { id: BigInt(Number(order.zone_id)) },
      select: { name: true },
    });
    if (zone?.name?.trim()) return trimTown(zone.name);
  }

  return '—';
}