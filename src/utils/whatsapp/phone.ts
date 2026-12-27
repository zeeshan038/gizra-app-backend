/** Normalize to E.164-ish +digits (Israel-friendly). */
export function normalizePhoneE164(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  let p = raw.trim().replace(/[\s\-()]/g, '');
  if (p.startsWith('whatsapp:')) p = p.slice('whatsapp:'.length);
  if (p.startsWith('00')) p = `+${p.slice(2)}`;
  if (p.startsWith('0') && !p.startsWith('+')) {
    // Israel local → +972
    p = `+972${p.slice(1)}`;
  }
  // Israeli mobile saved without its leading 0 (e.g. 541234567)
  if (/^5\d{8}$/.test(p)) p = `+972${p}`;
  if (!p.startsWith('+')) p = `+${p}`;
  // +972 054… → +972 54…
  if (p.startsWith('+9720')) p = `+972${p.slice(5)}`;
  const digits = p.replace(/[^\d+]/g, '');
  if (digits.length < 10) return null;
  return digits;
}

export function toWhatsappAddress(raw: string | null | undefined): string | null {
  const e164 = normalizePhoneE164(raw);
  if (!e164) return null;
  return `whatsapp:${e164}`;
}
