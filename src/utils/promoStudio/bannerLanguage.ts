export const PROMO_BANNER_LANGUAGES = ['en', 'he', 'ur'] as const;
export type PromoBannerLanguage = (typeof PROMO_BANNER_LANGUAGES)[number];

export const PROMO_HEADLINE_MAX = 35;
export const PROMO_SUPPORTING_TEXT_MAX = 60;
export const PROMO_FOOTER_TEXT_MAX = 40;

const HEBREW = /[\u0590-\u05FF]/;
const ARABIC = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

const SPONSORED_LABEL: Record<PromoBannerLanguage, string> = {
  en: 'Sponsored',
  he: 'ממומן',
  ur: 'اسپانسرڈ',
};

/** Stored language, or a script-based guess for campaigns saved before the column existed. */
export function resolveBannerLanguage(
  language: string | null | undefined,
  text: string
): PromoBannerLanguage {
  if (PROMO_BANNER_LANGUAGES.includes(language as PromoBannerLanguage)) {
    return language as PromoBannerLanguage;
  }
  if (HEBREW.test(text)) return 'he';
  if (ARABIC.test(text)) return 'ur';
  return 'en';
}

export function sponsoredLabel(language: PromoBannerLanguage): string {
  return SPONSORED_LABEL[language];
}

export function isRtlLanguage(language: PromoBannerLanguage): boolean {
  return language !== 'en';
}

/** Base direction from the first strong character (matches how the text engine resolves it). */
export function isRtlText(text: string): boolean {
  const first = text.match(/[A-Za-z\u00C0-\u024F\u0590-\u06FF\u0750-\u077F\uFB1D-\uFDFF\uFE70-\uFEFF]/);
  return first ? HEBREW.test(first[0]) || ARABIC.test(first[0]) || /[\uFB1D-\uFB4F]/.test(first[0]) : false;
}
