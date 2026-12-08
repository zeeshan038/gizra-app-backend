import type { WhatsappLocale } from './types';

const LABELS: Record<string, Record<WhatsappLocale, string>> = {
  delivery: { he: 'משלוח', en: 'Delivery' },
  take_away: { he: 'איסוף עצמי', en: 'Takeaway' },
  takeaway: { he: 'איסוף עצמי', en: 'Takeaway' },
  dine_in: { he: 'אוכל במקום', en: 'Dine in' },
  pos: { he: 'קופה', en: 'POS' },
};

export function localizedOrderTypeLabel(
  orderType: string | null | undefined,
  locale: WhatsappLocale
): string {
  const key = String(orderType ?? 'delivery')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_');
  return LABELS[key]?.[locale] ?? (locale === 'he' ? 'הזמנה' : 'Order');
}