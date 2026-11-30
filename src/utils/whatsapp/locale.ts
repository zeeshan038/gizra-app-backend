import type { WhatsappLocale } from './types';

export function resolveWhatsappLocale(
  lang: string | null | undefined
): WhatsappLocale {
  const key = (lang || '').trim().toLowerCase();
  if (key.startsWith('en')) return 'en';
  return 'he';
}
