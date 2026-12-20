import sharp from 'sharp';
import {
  PROMO_BANNER_HEIGHT,
  PROMO_BANNER_WIDTH,
} from './constants';
import {
  containsHebrew,
  sanitizeHeadlineForRender,
  sponsoredLabelForHeadline,
  xmlEscape,
} from './mediaAccess';

export type BannerTextOverlayInput = {
  headline: string;
  restaurantName: string;
  sponsoredLabel?: string;
};

function buildHeadlineSvg(params: BannerTextOverlayInput): string {
  const headline = sanitizeHeadlineForRender(params.headline);
  const restaurantName = sanitizeHeadlineForRender(params.restaurantName).slice(0, 80);
  const sponsored = params.sponsoredLabel ?? sponsoredLabelForHeadline(headline);
  const rtl = containsHebrew(headline) || containsHebrew(restaurantName);

  const headlineSize = headline.length > 28 ? 46 : 54;
  const headlineY = 380;
  const headlineX = rtl ? PROMO_BANNER_WIDTH - 48 : 48;
  const anchor = rtl ? 'end' : 'start';
  const direction = rtl ? 'rtl' : 'ltr';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${PROMO_BANNER_WIDTH}" height="${PROMO_BANNER_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="rgba(0,0,0,0)" />
      <stop offset="55%" stop-color="rgba(0,0,0,0.15)" />
      <stop offset="100%" stop-color="rgba(0,0,0,0.72)" />
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="${PROMO_BANNER_WIDTH}" height="${PROMO_BANNER_HEIGHT}" fill="url(#shade)" />
  <rect x="32" y="32" rx="8" ry="8" width="${sponsored.length > 8 ? 130 : 118}" height="34" fill="rgba(255,255,255,0.92)" />
  <text x="44" y="56" font-family="Arial, Helvetica, sans-serif" font-size="18" font-weight="700" fill="#1a1a1a">${xmlEscape(sponsored)}</text>
  <text x="${headlineX}" y="${headlineY}" direction="${direction}" unicode-bidi="plaintext" text-anchor="${anchor}"
    font-family="Arial, Helvetica, 'Segoe UI', sans-serif" font-size="${headlineSize}" font-weight="800" fill="#ffffff">${xmlEscape(headline)}</text>
  <text x="${headlineX}" y="${headlineY + 48}" direction="${direction}" unicode-bidi="plaintext" text-anchor="${anchor}"
    font-family="Arial, Helvetica, sans-serif" font-size="26" font-weight="600" fill="rgba(255,255,255,0.92)">${xmlEscape(restaurantName)}</text>
</svg>`;
}

export async function compositePromoBannerWithText(
  background: Buffer,
  overlay: BannerTextOverlayInput,
  logo?: Buffer | null
): Promise<Buffer> {
  const base = await sharp(background)
    .resize(PROMO_BANNER_WIDTH, PROMO_BANNER_HEIGHT, { fit: 'cover', position: 'centre' })
    .png()
    .toBuffer();

  const svg = Buffer.from(buildHeadlineSvg(overlay), 'utf-8');
  const layers: sharp.OverlayOptions[] = [{ input: svg, top: 0, left: 0 }];

  if (logo && logo.length > 0) {
    const logoBuf = await sharp(logo)
      .resize(88, 88, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
    layers.push({ input: logoBuf, top: 28, left: PROMO_BANNER_WIDTH - 28 - 88 });
  }

  return sharp(base).composite(layers).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}

export async function composeMockBannerBackground(dishBuffer: Buffer): Promise<Buffer> {
  const blurred = await sharp(dishBuffer)
    .resize(PROMO_BANNER_WIDTH, PROMO_BANNER_HEIGHT, { fit: 'cover' })
    .blur(8)
    .modulate({ brightness: 0.85 })
    .toBuffer();
  const dish = await sharp(dishBuffer)
    .resize(Math.floor(PROMO_BANNER_WIDTH * 0.45), PROMO_BANNER_HEIGHT, { fit: 'inside' })
    .png()
    .toBuffer();
  return sharp(blurred)
    .composite([{ input: dish, left: 48, top: 0 }])
    .jpeg({ quality: 88 })
    .toBuffer();
}