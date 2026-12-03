/**
 * Lightweight checks for HYP payment reliability helpers (no DB / HYP network required).
 */
import assert from 'assert';
import { hypAuditEventFingerprint } from '../src/utils/payment/hypWebhookEventStore';
import { createHash } from 'crypto';
import { hyperPayVerifyCallback } from '../src/utils/payment/hyperPayService';
import { validateHyperPayCallbackBinding } from '../src/utils/payment/hypPaymentValidation';
import type { PaymentRequestRow } from '../src/utils/payment/paymentRequestRepository';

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

async function testDocumentedGatewayCallback() {
  Object.assign(process.env, {
    HYP_MASOF: '0012345678', HYP_API_KEY: 'test-key', HYP_PASSP: 'test-pass',
    HYP_BASE_URL: 'https://hyp.example/', HYP_FINANCIAL_SUCCESS_CCODES: '0',
  });
  const payment = { id: 'test-payment', payment_amount: 42.5, currency_code: 'ILS' } as PaymentRequestRow;
  const callback = {
    Id: '524505890', CCode: '0', Amount: '42.50', ACode: 'test-approval',
    Order: payment.id, Fild1: '', Fild2: '', Fild3: '', Sign: 'test-signature',
  };
  assert.deepStrictEqual(validateHyperPayCallbackBinding(payment, callback), { ok: true });
  const fullCallback = { ...callback, Masof: process.env.HYP_MASOF, Coin: '1' };
  assert.deepStrictEqual(validateHyperPayCallbackBinding(payment, fullCallback), { ok: true });
  for (const fields of [
    { Masof: 'wrong-terminal' }, { Coin: '2' }, { Amount: '43' },
    { Order: 'wrong-payment' }, { Id: '' }, { CCode: '700' },
  ]) {
    assert.equal(validateHyperPayCallbackBinding(payment, { ...callback, ...fields }).ok, false);
  }

  const originalFetch = global.fetch;
  let verifyResponse = 'CCode=0';
  let requests = 0;
  global.fetch = async (input) => {
    requests++;
    const query = new URL(String(input)).searchParams;
    assert.equal(query.get('Masof'), '0012345678');
    assert.equal(query.get('KEY'), 'test-key');
    assert.equal(query.get('PassP'), 'test-pass');
    assert.equal(query.get('action'), 'APISign');
    assert.equal(query.get('What'), 'VERIFY');
    assert.deepStrictEqual([...query.entries()].slice(5), Object.entries(callback));
    return new Response(verifyResponse);
  };
  try {
    assert.equal(await hyperPayVerifyCallback({ ...callback, Masof: 'wrong-terminal', KEY: 'wrong-key', What: 'SIGN' }), true);
    verifyResponse = 'CCode=200';
    assert.equal(await hyperPayVerifyCallback(callback), false);
    verifyResponse = 'CCode=700';
    assert.equal(await hyperPayVerifyCallback(callback), false);
    assert.equal(await hyperPayVerifyCallback({ ...callback, Sign: '' }), false);
    assert.equal(requests, 3);
  } finally {
    global.fetch = originalFetch;
  }
  console.log('OK HYP callback binding and terminal-scoped VERIFY');
}

async function main() {
  testIdempotencyHashStable();
  testHypEventFingerprintDedup();
  await testDocumentedGatewayCallback();
  console.log('All HYP payment reliability unit checks passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
