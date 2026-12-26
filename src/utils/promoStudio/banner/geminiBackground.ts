import {
  isGeminiBillingOrQuotaError,
  listGeminiImageModelIds,
} from '../../gemini/geminiModels';
import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { PromoStudioBannerError } from '../errors';
import { PROMO_BANNER_GEMINI_FETCH_TIMEOUT_MS } from './constants';

export type GeminiBannerBackgroundResult = {
  buffer: Buffer;
  mimeType: string;
  model: string;
};

async function geminiGenerateWithParts(
  model: string,
  apiKey: string,
  parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>
): Promise<GeminiBannerBackgroundResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROMO_BANNER_GEMINI_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            responseModalities: ['IMAGE', 'TEXT'],
            imageConfig: { aspectRatio: '16:9' },
          },
        }),
      }
    );
    const data = await response.json();
    if (!response.ok) {
      const msg = data?.error?.message || `Gemini HTTP ${response.status}`;
      if (isGeminiBillingOrQuotaError(msg)) {
        throw new PromoStudioBannerError('GENERATION_FAILED', 'Gemini API quota or billing limit reached');
      }
      return null;
    }
    const responseParts = data.candidates?.[0]?.content?.parts || [];
    for (const part of responseParts) {
      const inline = part.inlineData;
      if (inline?.data) {
        const mimeType = inline.mimeType || 'image/png';
        return {
          buffer: Buffer.from(inline.data, 'base64'),
          mimeType,
          model,
        };
      }
    }
    return null;
  } catch (e) {
    if (e instanceof PromoStudioBannerError) throw e;
    if (e instanceof Error && e.name === 'AbortError') {
      throw new PromoStudioBannerError('TIMEOUT', 'Gemini image generation timed out');
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type InlineImage = { buffer: Buffer; mimeType: string };

const REFERENCE_DIR = path.join(__dirname, '..', '..', '..', '..', 'assets', 'promo-studio');
const REFERENCE_FILES: Array<[string, string]> = [
  ['banner-reference.jpg', 'image/jpeg'],
  ['banner-reference.png', 'image/png'],
  ['banner-reference.webp', 'image/webp'],
];

/** Optional house-style reference; generation works without it. */
export async function loadBannerStyleReference(): Promise<InlineImage | null> {
  for (const [name, mimeType] of REFERENCE_FILES) {
    try {
      return { buffer: await fs.readFile(path.join(REFERENCE_DIR, name)), mimeType };
    } catch {
      /* try the next extension */
    }
  }
  return null;
}

/**
 * The model only paints the backdrop. The real product photo and all text are composited by the
 * server afterwards, so neither can be altered by the model.
 */
export async function generatePromoBannerBackground(params: {
  dishImage: InlineImage;
}): Promise<GeminiBannerBackgroundResult> {
  const apiKey = process.env.GEMINI_API_KEY || '';
  if (!apiKey) {
    throw new PromoStudioBannerError('GENERATION_FAILED', 'Gemini API key is not configured');
  }

  const reference = await loadBannerStyleReference();
  const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];
  const addImage = (label: string, image: InlineImage) => {
    parts.push({ text: label });
    parts.push({
      inlineData: { mimeType: image.mimeType, data: image.buffer.toString('base64') },
    });
  };
  if (reference) {
    addImage(
      'STYLE REFERENCE. Follow its composition, lighting, depth and decorative style only. Do not copy its food, text, logos or people:',
      reference
    );
  }
  // Only colours are sent: given the real photo, the model tends to paint extra food around it.
  const swatch = await sharp(params.dishImage.buffer)
    .rotate()
    .resize(8, 4, { fit: 'fill' })
    .flatten({ background: '#ffffff' })
    .resize(512, 256, { kernel: 'cubic' })
    .jpeg()
    .toBuffer();
  addImage('COLOUR PALETTE. Use only to choose matching colours:', {
    buffer: swatch,
    mimeType: 'image/jpeg',
  });
  parts.push({
    text: `Create the empty BACKDROP for a premium restaurant advertisement, wide 2:1 composition, photorealistic.
- An upscale restaurant interior at golden hour: warm amber lamp light, soft glowing bokeh, deep brown and copper tones, gentle haze and shallow depth of field.
- The lower third is an empty dark rustic wooden table running the full width, softly lit and seen slightly from above.
- Warm, rich and inviting, never grey, cold or flat. Take accent colours from the supplied palette.
- One continuous scene with even, calm lighting across the full width: no panels, split sections, borders or hard edges. A real product photo and text are blended in later.
- Do NOT draw any food, dish, drink, ingredient, herb, plate, cutlery, packaging, person or hand.
- Do NOT draw any text, letters, numbers, price tags, badges, logos, watermarks, frames or placeholders.
Output one image only.`,
  });

  const imageModels = await listGeminiImageModelIds(apiKey);
  let lastError = 'Gemini did not return an image';
  for (const model of imageModels) {
    const result = await geminiGenerateWithParts(model, apiKey, parts);
    if (result) return result;
    lastError = `Model ${model} returned no image`;
  }

  throw new PromoStudioBannerError('GENERATION_FAILED', lastError);
}

export function isPromoBannerMockMode(): boolean {
  return process.env.PROMO_STUDIO_BANNER_MOCK === '1';
}