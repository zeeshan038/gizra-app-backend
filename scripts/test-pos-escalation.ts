/**
 * POS escalation Phase 3 — unit tests (mocked Twilio fetch; no real sends).
 */
import assert from 'assert';
import {
  buildPosEscalationVoiceTwiml,
  placePosEscalationVoiceCall,
  setTwilioVoiceFetchForTests,
} from '../src/utils/twilio/voice';
import { posEscalationIdempotencyKey } from '../src/utils/pos/escalation/eligibility';
import { buildPosEscalationWhatsappVariables, restaurantOrderPanelLink } from '../src/utils/pos/escalation/whatsappEscalation';
import { validateTwilioSignature } from '../src/utils/whatsapp/signature';

function testVoiceTwiml(): void {
  const en = buildPosEscalationVoiceTwiml('en');
  assert.ok(en.includes('Gizra'), en);
  assert.ok(en.includes('Polly.Joanna'), en);
  const he = buildPosEscalationVoiceTwiml('he');
  assert.ok(he.includes('Polly.Hila'), he);
  console.log('OK voice TwiML en/he');
}

function testIdempotencyKeys(): void {
  const a = posEscalationIdempotencyKey('voice', '99', '+972501234567');
  const b = posEscalationIdempotencyKey('whatsapp', '99', '+972501234567');
  assert.notStrictEqual(a, b);
  assert.strictEqual(a, posEscalationIdempotencyKey('voice', '99', '+972501234567'));
  console.log('OK escalation idempotency keys');
}

function testWhatsappVariables(): void {
  const prev = process.env.GIZRA_RESTAURANT_PANEL_URL;
  process.env.GIZRA_RESTAURANT_PANEL_URL = 'https://panel.example';
  assert.ok(restaurantOrderPanelLink('42').includes('/orders/detail/42'));
  const vars = buildPosEscalationWhatsappVariables({ restaurantName: 'Cafe', orderId: '42' });
  assert.strictEqual(vars['1'], 'Cafe');
  assert.strictEqual(vars['2'], '42');
  assert.ok(vars['3'].includes('42'));
  if (prev == null) delete process.env.GIZRA_RESTAURANT_PANEL_URL;
  else process.env.GIZRA_RESTAURANT_PANEL_URL = prev;
  console.log('OK WhatsApp escalation variables');
}

async function testMockedVoiceCall(): Promise<void> {
  process.env.TWILIO_ACCOUNT_SID = 'ACtest_unit';
  process.env.TWILIO_AUTH_TOKEN = 'secret';
  process.env.TWILIO_VOICE_FROM = '+15550001111';

  let callCount = 0;
  setTwilioVoiceFetchForTests(async () => {
    callCount += 1;
    return new Response(JSON.stringify({ sid: 'CA_mock_escalation', status: 'queued' }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  const result = await placePosEscalationVoiceCall({ toE164: '+15552223333', locale: 'en' });
  assert.ok(result.ok);
  if (result.ok) assert.strictEqual(result.sid, 'CA_mock_escalation');
  assert.strictEqual(callCount, 1);

  setTwilioVoiceFetchForTests(async () => {
    return new Response('timeout', { status: 504 });
  });
  const fail = await placePosEscalationVoiceCall({ toE164: '+15552223333', locale: 'en' });
  assert.strictEqual(fail.ok, false);

  setTwilioVoiceFetchForTests(null);
  console.log('OK mocked voice Twilio POST');
}

function testSignatureValidation(): void {
  const token = 'test_auth_token';
  const url = 'https://api.example/api/webhooks/twilio/voice/status';
  const params = { CallSid: 'CA123', CallStatus: 'completed' };
  const crypto = require('crypto') as typeof import('crypto');
  const data = url + Object.keys(params)
    .sort()
    .reduce((acc, k) => acc + k + params[k as keyof typeof params], '');
  const sig = crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf-8')).digest('base64');
  const prev = process.env.TWILIO_AUTH_TOKEN;
  process.env.TWILIO_AUTH_TOKEN = token;
  assert.strictEqual(validateTwilioSignature(sig, url, params), true);
  assert.strictEqual(validateTwilioSignature('bad', url, params), false);
  if (prev == null) delete process.env.TWILIO_AUTH_TOKEN;
  else process.env.TWILIO_AUTH_TOKEN = prev;
  console.log('OK Twilio signature validation (voice callback)');
}

async function main(): Promise<void> {
  testVoiceTwiml();
  testIdempotencyKeys();
  testWhatsappVariables();
  await testMockedVoiceCall();
  testSignatureValidation();
  console.log('All POS escalation unit tests passed.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});