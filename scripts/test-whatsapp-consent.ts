/** WhatsApp consent + phone rules. No database or network. Usage: npm run test:whatsapp-consent */
import assert from 'assert';
import {
  buildContactPrompts,
  buildWhatsappConsentUpdate as update,
  isPhoneOtpVerified,
  isValidCustomerPhone,
} from '../src/utils/consumer/whatsappConsent';
import { normalizePhoneE164 } from '../src/utils/whatsapp/phone';
import { parseInboundConsentKeyword } from '../src/utils/whatsapp/inboundKeywords';
import { consumerRegisterSchema } from '../src/schemas/consumer/User';
import { updateProfileSchema } from '../src/schemas/consumer/profile';

const state = (optIn: boolean, source: string | null) => ({
  whatsapp_marketing_opt_in: optIn,
  whatsapp_marketing_opt_in_at: source ? new Date(0) : null,
  whatsapp_marketing_opt_in_source: source,
});
const fresh = state(false, null);
const stopped = state(false, 'whatsapp_stop');
const optedIn = state(true, 'app_checkout');
const prompts = (s: ReturnType<typeof state>, phone: string | null = '0541234567') =>
  buildContactPrompts({ ...s, phone, phone_verified_number: null });

// Opt-in
assert.equal(update(fresh, true, 'signup')?.whatsapp_marketing_opt_in_source, 'app_signup');
assert.equal(update(fresh, true)?.whatsapp_marketing_opt_in_source, 'app_profile');
assert.equal(update(optedIn, true, 'profile'), null);
// STOP survives a stale profile save, but not a deliberate choice
assert.equal(update(stopped, true), null);
assert.equal(update(stopped, true, 'profile')?.whatsapp_marketing_opt_in, true);
// Declines
assert.equal(update(fresh, false), null);
assert.equal(update(fresh, false, 'signup'), null);
assert.equal(update(fresh, false, 'checkout'), null);
assert.equal(update(stopped, false, 'checkout'), null);
assert.equal(update(optedIn, false)?.whatsapp_marketing_opt_in, false);
assert.equal(update(optedIn, false, 'profile')?.whatsapp_marketing_opt_in, false);
// Dismissed or unticked: consent is kept and no refusal is recorded
for (const source of ['signup', 'checkout', 'prompt'] as const) {
  assert.equal(update(optedIn, false, source), null, source);
}
assert.equal(update(fresh, false, 'prompt')?.whatsapp_marketing_opt_in_source, 'app_prompt_declined');
// Prompts
assert.equal(prompts(fresh).show_whatsapp_opt_in, true);
assert.equal(prompts(state(false, 'app_profile')).show_whatsapp_opt_in, true);
for (const s of [stopped, optedIn, state(false, 'app_checkout_declined')]) {
  assert.equal(prompts(s).show_whatsapp_opt_in, false);
}
assert.equal(prompts(fresh, null).needs_valid_phone, true);
assert.equal(prompts(fresh).needs_valid_phone, false);
assert.equal(prompts(fresh).needs_phone_verification, true);
assert.equal(isPhoneOtpVerified({ phone: '054-123-4567', phone_verified_number: '+972541234567' }), true);
assert.equal(isPhoneOtpVerified({ phone: '0541234568', phone_verified_number: '+972541234567' }), false);
assert.equal(isPhoneOtpVerified({ phone: null, phone_verified_number: null }), false);
// Inbound keywords
for (const t of ['STOP', ' Stop. ', 'please stop', 'unsubscribe', 'הסרה', '"הסרה"', '\u200Fהסרה', 'הסר', 'תסירו אותי', 'אני רוצה הסרה', 'עצור!']) {
  assert.equal(parseInboundConsentKeyword(t), 'stop', t);
}
for (const t of ['START', 'הצטרף']) assert.equal(parseInboundConsentKeyword(t), 'start', t);
for (const t of ['yes', 'כן', 'תודה', 'אפשר להסיר את הבצל?', 'start my order', '']) {
  assert.equal(parseInboundConsentKeyword(t), null, t);
}
// Phones
for (const p of ['0541234567', '054-123-4567', '541234567', '972541234567', '+9720541234567']) {
  assert.equal(normalizePhoneE164(p), '+972541234567', p);
  assert.equal(isValidCustomerPhone(p), true, p);
}
assert.equal(isValidCustomerPhone('+923001234567'), true);
for (const p of ['', '12345', '054123', '031234567', '05412345678', 'abc']) {
  assert.equal(isValidCustomerPhone(p), false, p);
}
// Schemas
const signup = { f_name: 'A', phone: '0541234567', password: 'password1' };
assert.equal(consumerRegisterSchema.validate(signup).error, undefined);
assert.equal(consumerRegisterSchema.validate({ ...signup, whatsapp_marketing_opt_in: true }).error, undefined);
assert.ok(updateProfileSchema.validate({ whatsapp_opt_in_source: 'other' }).error);

console.log('OK: whatsapp consent rules');
