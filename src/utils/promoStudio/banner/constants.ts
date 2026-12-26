export const PROMO_BANNER_WIDTH = 1200;
export const PROMO_BANNER_HEIGHT = 600;
export const PROMO_BANNER_ASPECT = '2:1';

export const PROMO_DISH_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const PROMO_BANNER_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
export const PROMO_BANNER_UPLOAD_MIN_WIDTH = 800;
export const PROMO_BANNER_UPLOAD_MIN_HEIGHT = 400;
export const PROMO_FETCH_IMAGE_MAX_BYTES = 12 * 1024 * 1024;
export const PROMO_DISH_ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

export const PROMO_BANNER_GENERATION_TIMEOUT_MS = 90_000;
export const PROMO_BANNER_GEMINI_FETCH_TIMEOUT_MS = 75_000;
export const PROMO_BANNER_RATE_LIMIT_PER_HOUR = 12;

export const PROMO_STUDIO_R2_ROOT = 'promo-studio';

export function promoStudioRestaurantPrefix(restaurantId: number): string {
  return `${PROMO_STUDIO_R2_ROOT}/restaurants/${restaurantId}`;
}

export function promoStudioDishSubfolder(restaurantId: number, campaignId: number): string {
  return `${promoStudioRestaurantPrefix(restaurantId)}/campaigns/${campaignId}/dish`;
}

export function promoStudioBannerSubfolder(restaurantId: number, campaignId: number): string {
  return `${promoStudioRestaurantPrefix(restaurantId)}/campaigns/${campaignId}/banners`;
}