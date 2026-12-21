import {
  isGeminiBillingOrQuotaError,
  listGeminiImageModelIds,
} from '../../gemini/geminiModels';
import { PromoStudioBannerError } from '../errors';
import { PROMO_BANNER_GEMINI_FETCH_TIMEOUT_MS, PROMO_BANNER_HEIGHT, PROMO_BANNER_WIDTH } from './constants';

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
          generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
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

export async function generatePromoBannerBackground(params: {
  dishImage: { buffer: Buffer; mimeType: string };
  restaurantName: string;
  logo?: { buffer: Buffer; mimeType: string } | null;
}): Promise<GeminiBannerBackgroundResult> {
  const apiKey = process.env.GEMINI_API_KEY || '';
  if (!apiKey) {
    throw new PromoStudioBannerError('GENERATION_FAILED', 'Gemini API key is not configured');
  }

  const prompt = `You are designing a professional food-delivery promotional banner background (${PROMO_BANNER_WIDTH}x${PROMO_BANNER_HEIGHT}, aspect ${PROMO_BANNER_WIDTH / PROMO_BANNER_HEIGHT}:1).
Use the provided dish photo as the hero subject for "${params.restaurantName}".
Create a polished, appetizing composition with subtle brand-friendly accents.
CRITICAL: Do NOT render any text, letters, numbers, logos with readable text, watermarks, or UI labels — typography will be added separately.
Output only the visual background suitable for a sponsored restaurant promo.`;

  const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [
    {
      inlineData: {
        mimeType: params.dishImage.mimeType,
        data: params.dishImage.buffer.toString('base64'),
      },
    },
  ];
  if (params.logo?.buffer?.length) {
    parts.push({
      inlineData: {
        mimeType: params.logo.mimeType,
        data: params.logo.buffer.toString('base64'),
      },
    });
  }
  parts.push({ text: prompt });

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