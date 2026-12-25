import { getJwtSecret } from '../../config/jwtSecret';
import crypto from 'crypto';

export type SignedCarouselSessionPayload = {
  sid: string;
  zone_ids: number[];
  campaign_ids: number[];
  exp: number;
};

const SESSION_TTL_SEC = 2 * 60 * 60;

function sessionSecret(): string {
  return getJwtSecret();
}

function base64urlEncode(buf: Buffer): string {
  return buf.toString('base64url');
}

function base64urlDecode(str: string): Buffer {
  return Buffer.from(str, 'base64url');
}

export function createCarouselSessionToken(params: {
  zoneIds: number[];
  campaignIds: number[];
}): { carousel_session_id: string; carousel_session_token: string } {
  const sid = crypto.randomUUID();
  const payload: SignedCarouselSessionPayload = {
    sid,
    zone_ids: params.zoneIds,
    campaign_ids: params.campaignIds,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
  };
  const body = base64urlEncode(Buffer.from(JSON.stringify(payload), 'utf8'));
  const sig = crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  return {
    carousel_session_id: sid,
    carousel_session_token: `${body}.${sig}`,
  };
}

export function verifyCarouselSessionToken(
  token: string,
  expectedZoneIds: number[]
): SignedCarouselSessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  let payload: SignedCarouselSessionPayload;
  try {
    payload = JSON.parse(base64urlDecode(body).toString('utf8')) as SignedCarouselSessionPayload;
  } catch {
    return null;
  }
  if (!payload?.sid || !Array.isArray(payload.campaign_ids) || !Array.isArray(payload.zone_ids)) {
    return null;
  }
  if (payload.exp < Math.floor(Date.now() / 1000)) return null;

  const expected = [...new Set(expectedZoneIds.filter((z) => Number.isFinite(z)))].sort((a, b) => a - b);
  const actual = [...new Set(payload.zone_ids.filter((z) => Number.isFinite(z)))].sort((a, b) => a - b);
  if (expected.length !== actual.length || expected.some((z, i) => z !== actual[i])) {
    return null;
  }
  return payload;
}

/** Fisher–Yates shuffle (mutates copy). */
export function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}