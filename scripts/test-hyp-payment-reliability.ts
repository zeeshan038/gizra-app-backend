/**
 * Lightweight checks for HYP payment reliability helpers (no DB / HYP network required).
 */
import assert from 'assert';
import { hypAuditEventFingerprint } from '../src/utils/payment/hypWebhookEventStore';
import { createHash } from 'crypto';

function hashPayload(payload: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function testIdempotencyHashStable() {
  const a = hashPayload({ restaurant_id: 1, total: 10 });
  const b = hashPayload({ restaurant_id: 1, total: 10 });
  const c = hashPayload({ restaurant_id: 1, total: 11 });
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, c);
  console.log('OK idempotency payload hash');
}

function testHypEventFingerprintDedup() {
  const fp1 = hypAuditEventFingerprint('uuid-1', 'notify', { Id: '99', CCode: '0', Sign: 'abc' });
  const fp2 = hypAuditEventFingerprint('uuid-1', 'notify', { Id: '99', CCode: '0', Sign: 'abc' });
  const fp3 = hypAuditEventFingerprint('uuid-1', 'success', { Id: '99', CCode: '0', Sign: 'abc' });
  assert.strictEqual(fp1, fp2);
  assert.notStrictEqual(fp1, fp3);
  console.log('OK hyp event fingerprint');
}

testIdempotencyHashStable();
testHypEventFingerprintDedup();
console.log('All HYP payment reliability unit checks passed.');