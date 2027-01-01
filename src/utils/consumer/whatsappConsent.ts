import { normalizePhoneE164 } from '../whatsapp/phone';

/** Screen where the customer answered the WhatsApp marketing checkbox. */
export const WHATSAPP_OPT_IN_SOURCES = ['signup', 'checkout', 'profile', 'prompt'] as const;
export type WhatsappOptInSource = (typeof WHATSAPP_OPT_IN_SOURCES)[number];

type ConsentState = {
  whatsapp_marketing_opt_in: boolean;
  whatsapp_marketing_opt_in_at: Date | null;
  whatsapp_marketing_opt_in_source: string | null;
};

/**
 * True once the customer has made a real choice. Older app builds could store
 * `false` + `app_profile` just by saving the profile form, so that is not an answer.
 */
export function hasAnsweredWhatsappOptIn(user: ConsentState): boolean {
  if (user.whatsapp_marketing_opt_in) return true;
  return (
    user.whatsapp_marketing_opt_in_at != null &&
    user.whatsapp_marketing_opt_in_source !== 'app_profile'
  );
}

/**
 * Consent columns to write, or null when nothing should change.
 * The timestamp and source are our proof of consent, so they are only written on a real choice.
 */
export function buildWhatsappConsentUpdate(
  user: ConsentState,
  optIn: boolean,
  source?: WhatsappOptInSource
): ConsentState | null {
  const current = user.whatsapp_marketing_opt_in;

  if (optIn) {
    if (current) return null;
    // Replied STOP: a profile save echoing a stale `true` must not opt them back in.
    if (!source && user.whatsapp_marketing_opt_in_source === 'whatsapp_stop') return null;
  } else {
    // An unticked signup/checkout box is not an answer: never revoke or record a refusal
    if (source === 'signup' || source === 'checkout') return null;
    // "No thanks" on a popup records a refusal, but only the profile toggle can revoke consent
    if (source === 'prompt' && current) return null;
    if (!current && (!source || hasAnsweredWhatsappOptIn(user))) return null;
  }

  return {
    whatsapp_marketing_opt_in: optIn,
    whatsapp_marketing_opt_in_at: new Date(),
    whatsapp_marketing_opt_in_source: source
      ? `app_${source}${optIn ? '' : '_declined'}`
      : optIn
        ? 'app_profile'
        : 'app_profile_off',
  };
}

/** Phone that WhatsApp can plausibly reach (Israel: mobile numbers only). */
export function isValidCustomerPhone(raw: string | null | undefined): boolean {
  const phone = normalizePhoneE164(raw);
  if (!phone) return false;
  if (phone.startsWith('+972')) return /^\+9725\d{8}$/.test(phone);
  return /^\+[1-9]\d{8,14}$/.test(phone);
}

export type WhatsappConsentStatus = 'opted_in' | 'stopped' | 'declined' | 'not_asked';

/** Current consent, for the admin panel. */
export function describeWhatsappConsent(user: ConsentState): WhatsappConsentStatus {
  if (user.whatsapp_marketing_opt_in) return 'opted_in';
  if (user.whatsapp_marketing_opt_in_source === 'whatsapp_stop') return 'stopped';
  return hasAnsweredWhatsappOptIn(user) ? 'declined' : 'not_asked';
}

/** True only while the profile phone is the one the customer proved by OTP. */
export function isPhoneOtpVerified(user: {
  phone: string | null;
  phone_verified_number: string | null;
}): boolean {
  const verified = user.phone_verified_number;
  return Boolean(verified) && normalizePhoneE164(user.phone) === verified;
}

/** Tells the app which prompts to show at login and checkout. */
export function buildContactPrompts(
  user: ConsentState & { phone: string | null; phone_verified_number: string | null }
) {
  return {
    show_whatsapp_opt_in: !hasAnsweredWhatsappOptIn(user),
    needs_valid_phone: !isValidCustomerPhone(user.phone),
    needs_phone_verification: isValidCustomerPhone(user.phone) && !isPhoneOtpVerified(user),
  };
}
