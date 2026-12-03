import { createHash } from 'crypto';
import prisma from '../../config/database';

/** Audit log — includes source channel. */
export function hypAuditEventFingerprint(
  paymentRequestId: string,
  source: string,
  data: Record<string, unknown>
): string {
  const id = data.Id != null ? String(data.Id) : '';
  const ccode = data.CCode != null ? String(data.CCode) : '';
  const sign = data.Sign != null ? String(data.Sign).slice(0, 32) : '';
  const raw = `${paymentRequestId}|${source}|${id}|${ccode}|${sign}`;
  return createHash('sha256').update(raw).digest('hex');
}

/** Canonical gateway transaction identity (financial dedup aid; correctness is DB state + locks). */
export function hypCanonicalTransactionKey(data: Record<string, unknown>): string | null {
  const order = data.Order ?? data.order;
  const id = data.Id ?? data.id;
  if (order == null || id == null) return null;
  return `${String(order).trim()}|${String(id).trim()}`;
}

/** @deprecated use hypAuditEventFingerprint */
export function hypEventFingerprint(
  paymentRequestId: string,
  source: string,
  data: Record<string, unknown>
): string {
  return hypAuditEventFingerprint(paymentRequestId, source, data);
}

/** Returns false when the audit row already exists (duplicate audit only). */
export async function recordHypPaymentEvent(input: {
  paymentRequestId: string;
  source: string;
  fingerprint: string;
  ccode?: string | null;
  hypTransactionId?: string | null;
  payloadJson?: string;
}): Promise<boolean> {
  const now = new Date();
  try {
    await prisma.$executeRaw`
      INSERT INTO hyp_payment_events (
        event_fingerprint, payment_request_id, source, ccode, hyp_transaction_id, payload_json, created_at
      ) VALUES (
        ${input.fingerprint},
        ${input.paymentRequestId},
        ${input.source},
        ${input.ccode ?? null},
        ${input.hypTransactionId ?? null},
        ${input.payloadJson ?? null},
        ${now}
      )
    `;
    return true;
  } catch {
    return false;
  }
}

export async function markHypPaymentEventProcessed(fingerprint: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE hyp_payment_events SET processed_at = ${new Date()} WHERE event_fingerprint = ${fingerprint}
  `;
}