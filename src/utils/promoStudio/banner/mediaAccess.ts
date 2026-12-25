import prisma from '../../../config/database';
import { normalizeStoredMedia, publicFoodMediaUrl, publicMediaUrl } from '../../mediaStorage';
import { resolveBannerLanguage, sponsoredLabel } from '../bannerLanguage';
import { PromoStudioBannerError } from '../errors';
import { PROMO_FETCH_IMAGE_MAX_BYTES, promoStudioRestaurantPrefix } from './constants';

function escapeForRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function containsHebrew(text: string): boolean {
  return /[\u0590-\u05FF]/.test(text);
}

export function normalizePromoMediaRef(incoming: string): string {
  return normalizeStoredMedia(incoming, '', 191);
}

export function rejectExternalImageUrl(value: string): void {
  const v = value.trim();
  if (v.startsWith('http://') || v.startsWith('https://')) {
    throw new PromoStudioBannerError(
      'INVALID_INPUT',
      'External image URLs are not allowed; use menu selection or upload'
    );
  }
}

export async function getVendorCloudflareIdForRestaurant(
  restaurantId: number
): Promise<{ vendorId: number; cloudflareId: string | null }> {
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { vendor_id: true },
  });
  if (!restaurant?.vendor_id) {
    throw new PromoStudioBannerError('NOT_FOUND', 'Restaurant not found');
  }
  const vendorId = Number(restaurant.vendor_id);
  const vendor = await prisma.vendors.findUnique({
    where: { id: BigInt(vendorId) },
    select: { cloudflareId: true },
  });
  return { vendorId, cloudflareId: vendor?.cloudflareId?.toLowerCase() ?? null };
}

export function assertRestaurantOwnsStoredMediaPath(
  restaurantId: number,
  vendorCloudflareId: string | null,
  storedPath: string
): void {
  const path = normalizePromoMediaRef(storedPath);
  if (!path) {
    throw new PromoStudioBannerError('INVALID_INPUT', 'Invalid image path');
  }
  rejectExternalImageUrl(path);

  const promoPrefix = `${promoStudioRestaurantPrefix(restaurantId)}/`;
  if (path.startsWith(promoPrefix)) return;

  if (vendorCloudflareId) {
    const vendorPrefix = `vendors/${vendorCloudflareId}/`;
    if (path.startsWith(vendorPrefix)) return;
  }

  // Menu photos: legacy uploads, and photos made by the menu's own AI image tool.
  if (
    path.startsWith('product/') ||
    path.startsWith('vendor/ai/foods/') ||
    !path.includes('/')
  ) {
    return;
  }

  throw new PromoStudioBannerError('FORBIDDEN', 'Image asset is not owned by this restaurant');
}

export function resolveStoredMediaAbsoluteUrl(storedPath: string): string | null {
  const path = normalizePromoMediaRef(storedPath);
  if (!path) return null;
  if (path.startsWith('product/') || (!path.includes('/') && !path.startsWith('http'))) {
    return publicFoodMediaUrl(path);
  }
  return publicMediaUrl(path);
}

export async function fetchOwnedImageBuffer(
  restaurantId: number,
  vendorCloudflareId: string | null,
  storedPath: string
): Promise<{ buffer: Buffer; mimeType: string }> {
  assertRestaurantOwnsStoredMediaPath(restaurantId, vendorCloudflareId, storedPath);
  const url = resolveStoredMediaAbsoluteUrl(storedPath);
  if (!url) {
    throw new PromoStudioBannerError('NOT_FOUND', 'Could not resolve image URL');
  }
  return fetchImageBufferWithLimits(url);
}

export async function fetchImageBufferWithLimits(
  url: string,
  timeoutMs = 20_000
): Promise<{ buffer: Buffer; mimeType: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new PromoStudioBannerError('GENERATION_FAILED', `Failed to fetch image (${res.status})`);
    }
    const mimeType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'image/jpeg';
    const reader = res.body?.getReader();
    if (!reader) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > PROMO_FETCH_IMAGE_MAX_BYTES) {
        throw new PromoStudioBannerError('INVALID_INPUT', 'Image file is too large');
      }
      return { buffer: buf, mimeType };
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.length;
        if (total > PROMO_FETCH_IMAGE_MAX_BYTES) {
          throw new PromoStudioBannerError('INVALID_INPUT', 'Image file is too large');
        }
        chunks.push(value);
      }
    }
    return { buffer: Buffer.concat(chunks), mimeType };
  } catch (e) {
    if (e instanceof PromoStudioBannerError) throw e;
    if (e instanceof Error && e.name === 'AbortError') {
      throw new PromoStudioBannerError('TIMEOUT', 'Timed out loading image');
    }
    throw new PromoStudioBannerError('GENERATION_FAILED', 'Failed to load image');
  } finally {
    clearTimeout(timer);
  }
}

export function sponsoredLabelForHeadline(headline: string, language?: string | null): string {
  return sponsoredLabel(resolveBannerLanguage(language, headline));
}

export function xmlEscape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Strip chars that break SVG text (control chars). */
export function sanitizeHeadlineForRender(headline: string): string {
  return headline.replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

export function allowedPublicMediaHostPattern(): RegExp | null {
  const base = (process.env.CLOUDFLARE_PUBLIC_URL || '').trim();
  if (!base) return null;
  try {
    const host = new URL(base).host;
    return new RegExp(`^https?://${escapeForRegex(host)}/`, 'i');
  } catch {
    return null;
  }
}