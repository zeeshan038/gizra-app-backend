import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { PROMO_BANNER_HEIGHT as H, PROMO_BANNER_WIDTH as W } from './constants';
import { sanitizeHeadlineForRender, xmlEscape } from './mediaAccess';
import {
  PromoBannerLanguage,
  isRtlLanguage,
  isRtlText,
  sponsoredLabel,
} from '../bannerLanguage';

export type BannerTextInput = {
  language: PromoBannerLanguage;
  headline: string;
  supportingText?: string | null;
  footerText?: string | null;
  restaurantName: string;
};

/** Same depth from src/ and dist/, so it resolves in dev and in the Docker image. */
const FONT_DIR = path.join(__dirname, '..', '..', '..', '..', 'assets', 'fonts');
const FONT_FILES = [
  'NotoSans-Bold.ttf',
  'NotoSans-SemiBold.ttf',
  'NotoSansHebrew-Bold.ttf',
  'NotoSansHebrew-SemiBold.ttf',
  'NotoNastaliqUrdu-Bold.ttf',
].map((f) => path.join(FONT_DIR, f));

const MARGIN = 44;
/** Widest text element, including the headline badge padding. */
const TEXT_WIDTH = 500;
/** Horizontal centre of the food, measured from the text side. */
const PHOTO_CENTER = 860;
const PHOTO_MIN_WIDTH = 520;
/** Widest fade that melts the photo into the background; narrow photos use less to keep food solid. */
const PHOTO_FADE = 230;

let fontsReady: Promise<void> | null = null;

/** Registers every bundled font once: mixed-script lines need all of them, and slim images ship none. */
function ensureFonts(): Promise<void> {
  fontsReady ??= (async () => {
    for (const fontfile of FONT_FILES) {
      if (!fs.existsSync(fontfile)) throw new Error(`Missing banner font: ${fontfile}`);
      await sharp({ text: { text: 'a', font: 'Noto Sans 10', fontfile } }).png().toBuffer();
    }
  })().catch((e) => {
    fontsReady = null;
    throw e;
  });
  return fontsReady;
}

function fontFor(text: string, size: number, weight: 'Bold' | 'SemiBold'): string {
  if (/[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text)) {
    // Nastaliq glyphs are much taller per point than Latin or Hebrew ones.
    return `Noto Nastaliq Urdu, Noto Sans Bold ${Math.round(size * 0.72)}`;
  }
  if (/[\u0590-\u05FF]/.test(text)) return `Noto Sans Hebrew, Noto Sans ${weight} ${size}`;
  return `Noto Sans ${weight} ${size}`;
}

type Block = { input: Buffer; width: number; height: number };

async function textBlock(
  raw: string,
  opts: {
    size: number;
    weight?: 'Bold' | 'SemiBold';
    color?: string;
    width?: number;
    right: boolean;
    wrap?: 'word' | 'word-char';
    lineHeight?: number;
  }
): Promise<Block> {
  await ensureFonts();
  const text = sanitizeHeadlineForRender(raw);
  // The engine flips left/right for RTL paragraphs, so "left" means "line start".
  const align = opts.right === isRtlText(text) ? 'left' : 'right';
  const { data, info } = await sharp({
    text: {
      text: `<span insert_hyphens="no" foreground="${opts.color ?? '#ffffff'}"${
        opts.lineHeight ? ` line_height="${opts.lineHeight}"` : ''
      }>${xmlEscape(text)}</span>`,
      font: fontFor(text, opts.size, opts.weight ?? 'Bold'),
      width: opts.width ?? TEXT_WIDTH,
      align,
      wrap: opts.wrap ?? 'word-char',
      rgba: true,
    },
  })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { input: data, width: info.width, height: info.height };
}

function svgLayer(body: string, width = W, height = H): Buffer {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`
  );
}

async function sponsoredChip(
  language: PromoBannerLanguage,
  compact = false
): Promise<{ layers: sharp.OverlayOptions[]; width: number }> {
  const right = isRtlLanguage(language);
  const label = await textBlock(sponsoredLabel(language), {
    size: compact ? 15 : 20,
    color: '#1a1a1a',
    right,
  });
  const width = label.width + (compact ? 20 : 28);
  const height = compact ? 28 : 40;
  const left = right ? W - MARGIN - width : MARGIN;
  return {
    width,
    layers: [
      {
        input: svgLayer(
          `<rect width="${width}" height="${height}" rx="9" fill="#ffffff" fill-opacity="${compact ? 0.82 : 0.93}"/>`,
          width,
          height
        ),
        left,
        top: 28,
      },
      { input: label.input, left: left + (compact ? 10 : 14), top: 28 + Math.round((height - label.height) / 2) },
    ],
  };
}

/**
 * Isolates a product shot on a plain white studio backdrop. Only white connected to the photo's
 * border is made transparent. Returns null when the backdrop is not white, or when the edge is
 * ambiguous (e.g. a white plate merging into it), so part of the product is never removed.
 */
async function removeWhiteBackdrop(image: Buffer): Promise<Buffer | null> {
  const { data, info } = await sharp(image)
    .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const total = w * h;
  const level = (i: number) => Math.min(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);

  const border: number[] = [];
  for (let x = 0; x < w; x += 1) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y += 1) border.push(y * w, y * w + w - 1);
  if (border.filter((i) => level(i) >= 244).length < border.length * 0.97) return null;

  const flood = (threshold: number) => {
    const removed = new Uint8Array(total);
    const queue: number[] = [];
    const visit = (i: number) => {
      if (!removed[i] && level(i) >= threshold) {
        removed[i] = 1;
        queue.push(i);
      }
    };
    border.forEach(visit);
    while (queue.length) {
      const i = queue.pop()!;
      const x = i % w;
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i < total - w) visit(i + w);
    }
    return removed;
  };
  const count = (m: Uint8Array) => m.reduce((sum, v) => sum + v, 0);
  const removed = flood(244);
  const share = count(removed) / total;
  // A clean edge gives nearly the same area at a looser threshold; a leak into the food does not.
  if (share < 0.1 || share > 0.9 || count(flood(228)) / total - share > 0.03) return null;

  const mask = await sharp(Buffer.from(removed.map((v) => (v ? 0 : 255))), {
    raw: { width: w, height: h, channels: 1 },
  })
    .blur(1.2)
    .linear(2, -255) // pull the soft edge inwards to avoid a white halo
    .toColourspace('b-w')
    .raw()
    .toBuffer();
  for (let i = 0; i < total; i += 1) data[i * 4 + 3] = mask[i];
  return sharp(data, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
}

/**
 * The real photo, full height and bleeding off the outer edge, melted into the background on the
 * text side. Only its transparency changes: food colours and shape are never altered.
 */
async function productPhotoLayers(photo: Buffer, right: boolean): Promise<sharp.OverlayOptions[]> {
  let upright = await sharp(photo).rotate().ensureAlpha().png().toBuffer();
  let cutout = !(await sharp(upright).stats()).isOpaque;
  if (!cutout) {
    const isolated = await removeWhiteBackdrop(upright);
    if (isolated) {
      upright = isolated;
      cutout = true;
    }
  }
  /** Converts a left edge measured from the text side to canvas coordinates. */
  const toLeft = (inset: number, width: number) => Math.round(right ? W - inset - width : inset);

  if (cutout) {
    const { data, info } = await sharp(upright)
      .trim()
      .resize(620, 520, { fit: 'inside' })
      .png()
      .toBuffer({ resolveWithObject: true });
    const left = toLeft(Math.min(PHOTO_CENTER - info.width / 2, W - 30 - info.width), info.width);
    const top = Math.round((H - info.height) / 2);
    const shadow = svgLayer(
      `<defs><filter id="s" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="18"/></filter></defs>
       <ellipse cx="${left + info.width / 2}" cy="${top + info.height - 14}" rx="${info.width * 0.42}" ry="24" fill="#000" fill-opacity="0.6" filter="url(#s)"/>`
    );
    return [
      { input: shadow, left: 0, top: 0 },
      { input: data, left, top },
    ];
  }

  const meta = await sharp(upright).metadata();
  const scaled = Math.round(((meta.width ?? 1) * H) / (meta.height ?? 1));
  const width = Math.max(scaled, PHOTO_MIN_WIDTH);
  // Narrow photos sit against the outer edge; wide ones are centred on the food and run past it.
  const inset = Math.max(PHOTO_CENTER - width / 2, W - width);
  const start = Math.max(0, Math.round(inset));
  const visible = Math.min(W - start, width);
  const offset = Math.max(0, start - Math.round(inset));
  const full = await sharp(upright).resize(width, H, { fit: 'cover' }).png().toBuffer();
  const crop = await sharp(full)
    .extract({ left: right ? width - offset - visible : offset, top: 0, width: visible, height: H })
    .png()
    .toBuffer();

  // Very wide photos start the fade later so the text always has a calm area behind it.
  const fadeFrom = Math.max(0, 330 - start);
  const fadeTo = fadeFrom + Math.min(PHOTO_FADE, Math.max(80, (visible - 400) * 0.6));
  const at = (x: number) => (x / visible).toFixed(4);
  const [x1, x2] = right ? [1, 0] : [0, 1];
  const mask = svgLayer(
    `<defs><linearGradient id="m" x1="${x1}" y1="0" x2="${x2}" y2="0">
      <stop offset="${at(fadeFrom)}" stop-color="#fff" stop-opacity="0"/>
      <stop offset="${at(fadeFrom + (fadeTo - fadeFrom) * 0.25)}" stop-color="#fff" stop-opacity="0.12"/>
      <stop offset="${at((fadeFrom + fadeTo) / 2)}" stop-color="#fff" stop-opacity="0.5"/>
      <stop offset="${at(fadeFrom + (fadeTo - fadeFrom) * 0.75)}" stop-color="#fff" stop-opacity="0.88"/>
      <stop offset="${at(fadeTo)}" stop-color="#fff" stop-opacity="1"/>
    </linearGradient></defs><rect width="${visible}" height="${H}" fill="url(#m)"/>`,
    visible,
    H
  );
  const input = await sharp(crop)
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer();
  return [{ input, left: toLeft(start, visible), top: 0 }];
}

/** Logo on a small white tile so dark and transparent logos stay visible. */
async function logoTile(logo: Buffer | null | undefined, size: number): Promise<Block | null> {
  if (!logo?.length) return null;
  try {
    const inner = size - 8;
    const art = await sharp(logo).resize(inner, inner, { fit: 'inside' }).png().toBuffer();
    const input = await sharp(
      svgLayer(`<rect width="${size}" height="${size}" rx="11" fill="#fff"/>`, size, size)
    )
      .composite([{ input: art, gravity: 'centre' }])
      .png()
      .toBuffer();
    return { input, width: size, height: size };
  } catch {
    return null; // an unreadable logo must not block the banner
  }
}

/** Puts one block on a filled rounded shape. */
async function onPill(
  label: Block,
  padX: number,
  padY: number,
  radius: number,
  fill: string,
  defs = ''
): Promise<Block> {
  const width = label.width + padX * 2;
  const height = label.height + padY * 2;
  const shape = svgLayer(
    `${defs}<rect width="${width}" height="${height}" rx="${Math.min(radius, height / 2)}" fill="${fill}"/>`,
    width,
    height
  );
  const input = await sharp(shape)
    .composite([{ input: label.input, left: padX, top: padY }])
    .png()
    .toBuffer();
  return { input, width, height };
}

/** Compact logo and restaurant name on one line. */
async function brandRow(
  name: string,
  logo: Buffer | null | undefined,
  right: boolean
): Promise<Block> {
  const tile = await logoTile(logo, 46);
  const gap = tile ? 12 : 0;
  const nameWidth = TEXT_WIDTH - (tile ? tile.width + gap : 0);
  let label!: Block;
  for (const size of [25, 21, 17]) {
    label = await textBlock(name.slice(0, 80), { size, color: '#ffe2b8', width: nameWidth, right });
    if (label.height <= 40) break;
  }
  if (!tile) return label;
  const width = tile.width + gap + label.width;
  const height = Math.max(tile.height, label.height);
  const input = await sharp({
    create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([
      {
        input: tile.input,
        left: right ? width - tile.width : 0,
        top: Math.round((height - tile.height) / 2),
      },
      {
        input: label.input,
        left: right ? 0 : tile.width + gap,
        top: Math.round((height - label.height) / 2),
      },
    ])
    .png()
    .toBuffer();
  return { input, width, height };
}

const HEADLINE_FILL =
  '<defs><linearGradient id="o" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f4731c"/><stop offset="1" stop-color="#d9480f"/></linearGradient></defs>';

/** Final AI banner: warm model background + real product photo + exact server-rendered text. */
export async function composePromoBanner(params: {
  background: Buffer;
  productPhoto: Buffer;
  text: BannerTextInput;
  logo?: Buffer | null;
}): Promise<Buffer> {
  const { text } = params;
  const right = isRtlLanguage(text.language);

  const base = await sharp(params.background)
    .resize(W, H, { fit: 'cover', position: 'centre' })
    .removeAlpha()
    .png()
    .toBuffer();

  const [x1, x2] = right ? [1, 0] : [0, 1];
  // Warm shade behind the text; it ends before the food so the product keeps its real colours.
  const shade = svgLayer(
    `<defs><linearGradient id="g" x1="${x1}" y1="0" x2="${x2}" y2="0">
      <stop offset="0" stop-color="#1c0d05" stop-opacity="0.86"/>
      <stop offset="0.3" stop-color="#1c0d05" stop-opacity="0.72"/>
      <stop offset="0.46" stop-color="#1c0d05" stop-opacity="0.3"/>
      <stop offset="0.58" stop-color="#1c0d05" stop-opacity="0"/>
    </linearGradient></defs><rect width="${W}" height="${H}" fill="url(#g)"/>`
  );

  const chip = await sponsoredChip(text.language, true);
  const layers: sharp.OverlayOptions[] = [
    ...(await productPhotoLayers(params.productPhoto, right)),
    { input: shade, left: 0, top: 0 },
    ...chip.layers,
  ];

  const supporting = text.supportingText?.trim();
  const footer = text.footerText?.trim();
  const urdu = text.language === 'ur';
  const brand = await brandRow(text.restaurantName, params.logo, right);
  const areaTop = 72;
  const areaBottom = H - 36;

  // One stack, drawn at the largest scale that fits: fewer or shorter texts give a bigger headline.
  const buildStack = async (scale: number, last: boolean) => {
    const size = (n: number) => Math.round(n * scale);
    const padX = size(30);
    const raw = await textBlock(text.headline, {
      size: size(74),
      width: TEXT_WIDTH - padX * 2,
      wrap: last ? 'word-char' : 'word',
      lineHeight: urdu ? undefined : 0.9,
      right,
    });
    // Trim font line spacing so the badge padding is optically even in every script.
    const ink = await sharp(raw.input).trim().png().toBuffer({ resolveWithObject: true });
    const headline = { input: ink.data, width: ink.info.width, height: ink.info.height };
    const stack: Array<{ block: Block; gap: number }> = [
      { block: brand, gap: 0 },
      { block: await onPill(headline, padX, size(26), 26, 'url(#o)', HEADLINE_FILL), gap: 18 },
    ];
    if (supporting) {
      stack.push({
        block: await textBlock(supporting, {
          size: Math.max(22, Math.min(38, size(34))),
          weight: 'SemiBold',
          right,
        }),
        gap: 20,
      });
    }
    if (footer) {
      const label = await textBlock(footer, {
        size: Math.max(18, Math.min(24, size(22))),
        color: '#4a2411',
        width: TEXT_WIDTH - 40,
        right,
      });
      stack.push({ block: await onPill(label, 20, 10, 24, '#fff1d6'), gap: 20 });
    }
    const height = stack.reduce((sum, { block, gap }) => sum + gap + block.height, 0);
    return {
      stack,
      height,
      fits:
        stack.every(({ block }) => block.width <= TEXT_WIDTH) &&
        headline.height <= 290 &&
        (last || headline.height <= size(74) * 3.4) &&
        height <= areaBottom - areaTop,
      // One line of tall Nastaliq, or at most two lines of Latin/Hebrew.
      compact: headline.height <= size(74) * (urdu ? 1.9 : 2.3),
    };
  };

  const scales = [1.3, 1.18, 1.06, 0.96, 0.86, 0.77, 0.69, 0.61, 0.54];
  let chosen: Awaited<ReturnType<typeof buildStack>> | null = null;
  for (const scale of scales) {
    const option = await buildStack(scale, scale === scales[scales.length - 1]);
    if (option.fits && option.compact && scale >= 0.77) {
      chosen = option;
      break;
    }
    // Otherwise keep the largest version that fits, whatever its line count.
    if (!chosen && option.fits) chosen = option;
    if (scale < 0.77 && chosen) break;
    if (scale === scales[scales.length - 1]) chosen ??= option;
  }
  const { stack, height } = chosen!;

  let y = areaTop + Math.max(0, (areaBottom - areaTop - height) / 2);
  for (const { block, gap } of stack) {
    y += gap;
    layers.push({
      input: block.input,
      top: Math.round(y),
      left: right ? W - MARGIN - block.width : MARGIN,
    });
    y += block.height;
  }

  return sharp(base).composite(layers).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}

/**
 * Uploaded final banner: normalised to 2:1 without cropping. Artwork with another shape is
 * centred over a blurred copy. The ad disclosure is stamped because the app does not draw it.
 */
export async function composeUploadedBanner(
  file: Buffer,
  language: PromoBannerLanguage
): Promise<Buffer> {
  const upright = await sharp(file).rotate().toBuffer({ resolveWithObject: true });
  const ratio = upright.info.width / upright.info.height;
  const closeToTarget = Math.abs(ratio - W / H) / (W / H) <= 0.02;
  let base: Buffer;
  if (closeToTarget) {
    base = await sharp(upright.data)
      .resize(W, H, { fit: 'fill' })
      .flatten({ background: '#ffffff' })
      .png()
      .toBuffer();
  } else {
    const art = await sharp(upright.data).resize(W, H, { fit: 'inside' }).png().toBuffer();
    base = await sharp(upright.data)
      .resize(W, H, { fit: 'cover' })
      .flatten({ background: '#ffffff' })
      .blur(30)
      .modulate({ brightness: 0.8 })
      .composite([{ input: art, gravity: 'centre' }])
      .png()
      .toBuffer();
  }
  const chip = await sponsoredChip(language);
  return sharp(base).composite(chip.layers).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}

export async function composeMockBannerBackground(dishBuffer: Buffer): Promise<Buffer> {
  return sharp(dishBuffer)
    .resize(W, H, { fit: 'cover' })
    .flatten({ background: '#444444' })
    .blur(24)
    .modulate({ brightness: 0.85 })
    .jpeg({ quality: 88 })
    .toBuffer();
}
