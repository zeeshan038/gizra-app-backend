/**
 * Live Twilio WhatsApp test for app_store_review HE + EN templates only.
 *
 * - Recipient hard-coded: +923012631172 (no other numbers).
 * - No DB writes, no orders, no automation flags changed.
 *
 * Usage: npm run test:twilio-app-review-live
 */
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const ALLOWED_TO_E164 = '+923012631172';

const TEMPLATE_VARS: Record<string, string> = {
  '1': 'Test Customer',
  '2': 'Pizza House',
  '3': 'https://apps.apple.com/il/app/gizra/id6766029616?action=write-review',
  '4': 'https://play.google.com/store/apps/details?id=com.gizraapp.customer',
};

type ApprovalInfo = {
  content_sid: string;
  friendly_name: string | null;
  whatsapp_status: string | null;
  whatsapp_category: string | null;
  rejection_reason: string | null;
  error: string | null;
};

function basicAuth(): string | null {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  if (!sid || !token) return null;
  return Buffer.from(`${sid}:${token}`).toString('base64');
}

async function twilioGetJson<T>(url: string, auth: string): Promise<{ ok: boolean; status: number; body: T }> {
  const res = await fetch(url, {
    headers: { Authorization: `Basic ${auth}` },
  });
  const body = (await res.json().catch(() => ({}))) as T;
  return { ok: res.ok, status: res.status, body };
}

async function fetchWhatsappApproval(contentSid: string, auth: string): Promise<ApprovalInfo> {
  const base: ApprovalInfo = {
    content_sid: contentSid,
    friendly_name: null,
    whatsapp_status: null,
    whatsapp_category: null,
    rejection_reason: null,
    error: null,
  };

  const contentRes = await twilioGetJson<{ friendly_name?: string; sid?: string; message?: string }>(
    `https://content.twilio.com/v1/Content/${encodeURIComponent(contentSid)}`,
    auth
  );
  if (contentRes.ok) {
    base.friendly_name = contentRes.body.friendly_name ?? null;
  } else {
    base.error = `Content fetch HTTP ${contentRes.status}: ${(contentRes.body as { message?: string }).message ?? 'unknown'}`;
    return base;
  }

  const approvalRes = await twilioGetJson<{
    whatsapp?: {
      status?: string;
      rejection_reason?: string;
      name?: string;
      category?: string;
    };
    approval_requests?: Array<{
      status?: string;
      rejection_reason?: string;
    }>;
    message?: string;
  }>(
    `https://content.twilio.com/v1/Content/${encodeURIComponent(contentSid)}/ApprovalRequests`,
    auth
  );

  if (!approvalRes.ok) {
    base.error = `Approval fetch HTTP ${approvalRes.status}: ${approvalRes.body.message ?? 'unknown'}`;
    return base;
  }

  const wa = approvalRes.body.whatsapp;
  if (wa?.status) {
    base.whatsapp_status = wa.status.toLowerCase();
    base.whatsapp_category = wa.category ?? null;
    base.rejection_reason = wa.rejection_reason?.trim() || null;
    if (wa.name && !base.friendly_name) base.friendly_name = wa.name;
  } else {
    const req = approvalRes.body.approval_requests?.[0];
    base.whatsapp_status = req?.status?.toLowerCase() ?? 'unknown';
    base.rejection_reason = req?.rejection_reason ?? null;
  }
  return base;
}

/** Live test: block only rejected/missing. Pending still attempts send (Twilio often accepts queued). */
function canAttemptLiveSend(status: string | null): boolean {
  if (!status || status === 'unknown') return false;
  if (status === 'rejected') return false;
  return status === 'approved' || status === 'pending';
}

async function pollMessageStatus(
  accountSid: string,
  messageSid: string,
  auth: string,
  attempts = 4,
  delayMs = 2000
): Promise<{ status: string; error_code: string | null; error_message: string | null }> {
  let last = { status: 'unknown', error_code: null as string | null, error_message: null as string | null };
  for (let i = 0; i < attempts; i += 1) {
    if (i > 0) await new Promise((r) => setTimeout(r, delayMs));
    const res = await twilioGetJson<{
      status?: string;
      error_code?: string | number | null;
      error_message?: string | null;
    }>(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages/${messageSid}.json`,
      auth
    );
    if (res.ok && res.body.status) {
      last = {
        status: res.body.status,
        error_code: res.body.error_code != null ? String(res.body.error_code) : null,
        error_message: res.body.error_message ?? null,
      };
      if (['delivered', 'failed', 'undelivered'].includes(last.status)) break;
    }
  }
  return last;
}

async function main(): Promise<void> {
  const auth = basicAuth();
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  if (!auth || !accountSid) {
    console.error('Missing TWILIO_ACCOUNT_SID or TWILIO_AUTH_TOKEN in .env');
    process.exit(1);
  }

  const { resolveContentSid, twilioWhatsappFrom, twilioCredentialsReady } = await import(
    '../src/utils/whatsapp/config'
  );
  const { sendTwilioContentTemplate } = await import('../src/utils/whatsapp/client');
  const { toWhatsappAddress } = await import('../src/utils/whatsapp/phone');

  if (!twilioCredentialsReady()) {
    console.error('Twilio WhatsApp credentials incomplete (SID, token, TWILIO_WHATSAPP_FROM).');
    process.exit(1);
  }

  const toWa = toWhatsappAddress(ALLOWED_TO_E164);
  if (!toWa) {
    console.error('Invalid hard-coded test recipient.');
    process.exit(1);
  }

  const runs: Array<{ label: string; locale: 'he' | 'en'; contentSid: string | null }> = [
    { label: 'app_store_review_he', locale: 'he', contentSid: resolveContentSid('app_store_review', 'he') },
    { label: 'app_store_review_en', locale: 'en', contentSid: resolveContentSid('app_store_review', 'en') },
  ];

  console.log('--- Twilio app_store_review live test ---');
  console.log(`To: ${ALLOWED_TO_E164} (fixed)`);
  console.log(`From: ${twilioWhatsappFrom()}`);
  console.log('No database access; review automation remains unchanged.');
  console.log('');

  let exitCode = 0;

  for (const run of runs) {
    console.log(`=== ${run.label} ===`);
    if (!run.contentSid) {
      console.error('SKIP: Content SID not configured in .env');
      exitCode = 1;
      console.log('');
      continue;
    }
    console.log(`ContentSid: ${run.contentSid}`);

    const approval = await fetchWhatsappApproval(run.contentSid, auth);
    console.log(`Template name: ${approval.friendly_name ?? '—'}`);
    if (approval.whatsapp_category) {
      console.log(`WhatsApp category: ${approval.whatsapp_category}`);
    }
    console.log(
      `WhatsApp approval (API): ${approval.whatsapp_status ?? approval.error ?? 'unknown'}`
    );
    if (approval.whatsapp_status === 'pending') {
      console.log(
        'Note: Twilio UI green checks often mean channel/content is valid; API "pending" = business-initiated (MARKETING) Meta approval may still be in progress. This script will still attempt send and report Twilio result.'
      );
    }
    if (approval.rejection_reason) {
      console.log(`Rejection reason: ${approval.rejection_reason}`);
    }

    if (approval.error) {
      console.error(`SKIP send: ${approval.error}`);
      exitCode = 1;
      console.log('');
      continue;
    }

    if (!canAttemptLiveSend(approval.whatsapp_status)) {
      console.error(
        `SKIP send: unacceptable approval status (${approval.whatsapp_status ?? 'unknown'}).`
      );
      exitCode = 1;
      console.log('');
      continue;
    }

    const send = await sendTwilioContentTemplate({
      toWhatsapp: toWa,
      contentSid: run.contentSid,
      variables: TEMPLATE_VARS,
    });

    if (!send.ok) {
      console.error(`Send failed: [${send.errorCode ?? '—'}] ${send.errorMessage}`);
      exitCode = 1;
      console.log('');
      continue;
    }

    console.log(`Message SID: ${send.sid}`);
    console.log(`Initial API status: ${send.status}`);

    const polled = await pollMessageStatus(accountSid, send.sid, auth);
    console.log(`Polled delivery status: ${polled.status}`);
    if (polled.error_code || polled.error_message) {
      console.log(`Error: [${polled.error_code ?? '—'}] ${polled.error_message ?? ''}`);
      if (polled.status === 'failed' || polled.status === 'undelivered') exitCode = 1;
    }
    console.log('');
  }

  console.log(exitCode === 0 ? 'Done (2/2 attempted as configured).' : 'Done with errors — see above.');
  process.exit(exitCode);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});