/**
 * One-off live Twilio Voice test — no orders, no WhatsApp, no escalation worker / DB writes.
 *
 * Usage:
 *   npx ts-node scripts/test-twilio-voice-live.ts +972501234567
 *
 * Requires TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_VOICE_FROM in .env.
 * You must confirm interactively before any call is placed.
 */
import dotenv from 'dotenv';
import path from 'path';
import readline from 'readline';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const E164_RE = /^\+[1-9]\d{1,14}$/;

const LIVE_SPOKEN_MESSAGE_EN =
  'Hello, this is Gizra. You have a new incoming order. Please check your POS terminal.';

function usage(): never {
  console.error('Usage: npx ts-node scripts/test-twilio-voice-live.ts <to_e164>');
  console.error('Example: npx ts-node scripts/test-twilio-voice-live.ts +972501234567');
  process.exit(1);
}

function ask(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function main(): Promise<void> {
  const toArg = process.argv[2]?.trim();
  if (!toArg || toArg.startsWith('-')) usage();
  const toE164 = toArg.startsWith('+') ? toArg : `+${toArg}`;
  if (!E164_RE.test(toE164)) {
    console.error(`Invalid E.164 number: ${toE164}`);
    process.exit(1);
  }

  const {
    buildPosEscalationVoiceTwiml,
    placePosEscalationVoiceCall,
  } = await import('../src/utils/twilio/voice');
  const { twilioVoiceFromE164 } = await import('../src/utils/pos/escalation/config');
  const { twilioAccountSid, twilioAuthToken } = await import('../src/utils/whatsapp/config');

  const from = twilioVoiceFromE164();
  const sid = twilioAccountSid();
  const token = twilioAuthToken();

  if (!sid || !token) {
    console.error('Missing TWILIO_ACCOUNT_SID or TWILIO_AUTH_TOKEN in .env');
    process.exit(1);
  }
  if (!from) {
    console.error('Missing TWILIO_VOICE_FROM in .env');
    process.exit(1);
  }

  const twiml = buildPosEscalationVoiceTwiml('en');
  if (!twiml.includes(LIVE_SPOKEN_MESSAGE_EN)) {
    console.warn(
      'Warning: en TwiML text does not match the expected live-test phrase; call will use current escalation copy.'
    );
  }

  console.log('--- Twilio Voice live test (standalone) ---');
  console.log(`From:    ${from}`);
  console.log(`To:      ${toE164}`);
  console.log(`Message: ${LIVE_SPOKEN_MESSAGE_EN}`);
  console.log('No order, WhatsApp, or escalation worker will run.');
  console.log('Status callbacks are omitted for this script (no delivery correlation).');
  console.log('');

  const answer = await ask(`Type "yes" to place exactly ONE call to ${toE164}: `);
  if (answer.trim().toLowerCase() !== 'yes') {
    console.log('Aborted (no call placed).');
    process.exit(0);
  }

  const savedCallback = process.env.TWILIO_VOICE_STATUS_CALLBACK_URL;
  delete process.env.TWILIO_VOICE_STATUS_CALLBACK_URL;

  try {
    const result = await placePosEscalationVoiceCall({
      toE164,
      locale: 'en',
      statusCallbackUrl: '',
    });

    if (result.ok) {
      console.log('Call SID:   ', result.sid);
      console.log('Call status:', result.status);
    } else {
      console.log('Call failed.');
      if (result.errorCode) console.log('Twilio code:   ', result.errorCode);
      console.log('Error message: ', result.errorMessage);
      if (result.status != null) console.log('HTTP status:   ', result.status);
      if (result.ambiguous) console.log('(ambiguous outcome — response may have been lost)');
      if (result.retryable) console.log('(provider indicated retryable client error)');
      process.exit(1);
    }
  } finally {
    if (savedCallback != null) process.env.TWILIO_VOICE_STATUS_CALLBACK_URL = savedCallback;
    else delete process.env.TWILIO_VOICE_STATUS_CALLBACK_URL;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});