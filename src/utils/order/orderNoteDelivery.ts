import type { DeliveryAddressParsed } from '../vendor/order/detailMapper';

/** Consumer apps sometimes duplicate the delivery address into `order_note` (legacy / mistaken field). */
const ADDRESS_PIPE_MARKERS = /\|\s*(Street|House|Floor|Phone)\s*:/i;

export function formatPipedAddressNoteFromParsed(parsed: DeliveryAddressParsed): string | null {
  const base = parsed.address?.trim();
  if (!base) return null;
  const tail: string[] = [];
  if (parsed.road?.trim()) tail.push(`Street: ${parsed.road.trim()}`);
  if (parsed.house?.trim()) tail.push(`House: ${parsed.house.trim()}`);
  if (parsed.floor?.trim()) tail.push(`Floor: ${parsed.floor.trim()}`);
  if (parsed.contact_person_number?.trim()) {
    tail.push(`Phone: ${parsed.contact_person_number.trim()}`);
  }
  if (tail.length === 0) return base;
  return `${base} | ${tail.join(' | ')}`;
}

export function orderNoteLooksLikeDeliveryAddress(
  orderNote: string | null | undefined,
  deliveryParsed: DeliveryAddressParsed | null
): boolean {
  const note = orderNote?.trim();
  if (!note) return false;

  if (ADDRESS_PIPE_MARKERS.test(note)) return true;

  if (!deliveryParsed?.address?.trim()) return false;

  const canonical = formatPipedAddressNoteFromParsed(deliveryParsed);
  if (canonical && note === canonical) return true;

  const addr = deliveryParsed.address.trim();
  if (note === addr) return true;

  if (note.startsWith(addr) && ADDRESS_PIPE_MARKERS.test(note.slice(addr.length))) {
    return true;
  }

  return false;
}

export function resolveDriverFacingOrderNotes(order: {
  order_note: string | null;
  delivery_instruction: string | null;
  deliveryParsed: DeliveryAddressParsed | null;
}): { order_note: string | null; delivery_instruction: string | null } {
  const delivery_instruction = order.delivery_instruction?.trim() || null;
  let order_note = order.order_note?.trim() || null;

  if (order_note && orderNoteLooksLikeDeliveryAddress(order_note, order.deliveryParsed)) {
    order_note = null;
  }

  return { order_note, delivery_instruction };
}

/** Strip address copies before persisting at checkout when `delivery_address` JSON is present. */
export function sanitizeOrderNoteForPlacement(
  orderNote: string | null | undefined,
  deliveryAddressJson: string | null,
  deliveryInstruction: string | null | undefined
): { order_note: string | null; delivery_instruction: string | null } {
  const delivery_instruction = deliveryInstruction?.trim() || null;
  let order_note = orderNote?.trim() || null;
  const parsed = deliveryAddressJson ? parseDeliveryAddressInline(deliveryAddressJson) : null;

  if (order_note && orderNoteLooksLikeDeliveryAddress(order_note, parsed)) {
    order_note = null;
  }

  return { order_note, delivery_instruction };
}

function parseDeliveryAddressInline(raw: string): DeliveryAddressParsed | null {
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed ? (parsed as DeliveryAddressParsed) : null;
  } catch {
    return { address: raw };
  }
}