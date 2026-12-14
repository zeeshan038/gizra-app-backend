import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { hypEmbedSessionTtlMs } from './hypEmbedCheckoutConfig';

const SESSION_VERSION = 1;

export type HypEmbedSessionClaims = {
  v: number;
  pr: string;
  uid: number;
  oid?: string;
  exp: number;
  /** Random nonce — same payment re-minted gets new token but same payment_request. */
  n: string;
};

function sessionSecret(): string {
  const secret =
    process.env.HYP_EMBED_SESSION_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim() ||
    '';
  if (!secret) {
    throw new Error('HYP embed session secret not configured (HYP_EMBED_SESSION_SECRET or JWT_SECRET)');
  }
  return secret;
}

function b64urlEncode(buf: Buffer): string {
  return buf.toString('base64url');
}

function b64urlDecode(s: string): Buffer {
  return Buffer.from(s, 'base64url');
}

function signPayload(payloadB64: string): string {
  return createHmac('sha256', sessionSecret()).update(payloadB64).digest('base64url');
}

export function mintHypEmbedCheckoutSession(params: {
  paymentRequestId: string;
  userId: number;
  orderId?: string | null;
  ttlMs?: number;
}): string {
  const ttl = params.ttlMs ?? hypEmbedSessionTtlMs();
  const exp = Math.floor((Date.now() + ttl) / 1000);
  const claims: HypEmbedSessionClaims = {
    v: SESSION_VERSION,
    pr: params.paymentRequestId.trim(),
    uid: params.userId,
    ...(params.orderId ? { oid: params.orderId } : {}),
    exp,
    n: randomBytes(16).toString('hex'),
  };
  const payloadB64 = b64urlEncode(Buffer.from(JSON.stringify(claims), 'utf8'));
  const sig = signPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

export type VerifyHypEmbedSessionResult =
  | { ok: true; claims: HypEmbedSessionClaims }
  | { ok: false; httpStatus: number; message: string };

export function verifyHypEmbedCheckoutSession(token: string): VerifyHypEmbedSessionResult {
  const trimmed = token.trim();
  if (!trimmed) {
    return { ok: false, httpStatus: 400, message: 'Missing checkout session' };
  }
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0) {
    return { ok: false, httpStatus: 400, message: 'Invalid checkout session' };
  }
  const payloadB64 = trimmed.slice(0, dot);
  const sig = trimmed.slice(dot + 1);
  const expected = signPayload(payloadB64);
  try {
    const a = Buffer.from(sig, 'base64url');
    const b = Buffer.from(expected, 'base64url');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { ok: false, httpStatus: 403, message: 'Invalid checkout session' };
    }
  } catch {
    return { ok: false, httpStatus: 403, message: 'Invalid checkout session' };
  }

  let claims: HypEmbedSessionClaims;
  try {
    claims = JSON.parse(b64urlDecode(payloadB64).toString('utf8')) as HypEmbedSessionClaims;
  } catch {
    return { ok: false, httpStatus: 403, message: 'Invalid checkout session' };
  }

  if (claims.v !== SESSION_VERSION || !claims.pr || !Number.isFinite(claims.uid)) {
    return { ok: false, httpStatus: 403, message: 'Invalid checkout session' };
  }
  if (!claims.exp || claims.exp < Math.floor(Date.now() / 1000)) {
    return { ok: false, httpStatus: 410, message: 'Checkout session expired' };
  }

  return { ok: true, claims };
}