/**
 * Pure rules for restaurant / super-admin cancellation WhatsApp (Phase 2).
 */

export function isUnconfirmedDigitalMarketplaceOrder(input: {
  payment_method: string | null;
  payment_status: string | null;
}): boolean {
  const pm = (input.payment_method ?? '').trim().toLowerCase();
  if (pm !== 'digital_payment') return false;
  return (input.payment_status ?? '').trim().toLowerCase() !== 'paid';
}

/**
 * Restaurants must not get cancel alerts for abandoned / unpaid HYP checkouts.
 */
export function shouldSendRestaurantOrderCancelledWhatsapp(order: {
  order_status: string;
  payment_method: string | null;
  payment_status: string | null;
}): boolean {
  if (order.order_status !== 'canceled') return false;
  return !isUnconfirmedDigitalMarketplaceOrder(order);
}

export function isOrderOpenForIncomingOrderWhatsapp(orderStatus: string): boolean {
  const s = orderStatus.trim().toLowerCase();
  return s !== 'canceled' && s !== 'failed' && s !== 'pending_payment';
}

export function resolveCancellationReasonForTemplate(
  input: {
    cancellation_reason: string | null;
    cancellation_note?: string | null;
    canceled_by: string | null;
  },
  locale: 'he' | 'en'
): string {
  const note = input.cancellation_reason?.trim() || input.cancellation_note?.trim();
  if (note) return note.slice(0, 500);
  const by = input.canceled_by?.trim();
  if (by === 'restaurant') {
    return locale === 'he' ? 'בוטל על ידי המסעדה' : 'Canceled by the restaurant';
  }
  if (by === 'admin') {
    return locale === 'he' ? 'בוטל על ידי התמיכה' : 'Canceled by support';
  }
  if (by === 'customer') {
    return locale === 'he' ? 'בוטל על ידי הלקוח' : 'Canceled by the customer';
  }
  if (by === 'deliveryman') {
    return locale === 'he' ? 'בוטל על ידי השליח' : 'Canceled by the driver';
  }
  return locale === 'he' ? 'ההזמנה בוטלה' : 'Order canceled';
}

export function validateWhatsappTemplateVariables(
  variables: Record<string, string>,
  requiredKeys: readonly string[]
): boolean {
  for (const key of requiredKeys) {
    const v = variables[key];
    if (v == null || String(v).trim() === '') return false;
  }
  return true;
}