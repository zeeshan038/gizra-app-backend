/** Words that opt a customer out of marketing when they are the whole message. */
const STOP_EXACT = new Set([
  'stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit',
  'הסר', 'הסרה', 'הסירו', 'הסירי', 'תסירו', 'תסיר', 'להסיר', 'להסרה',
  'עצור', 'עצרו', 'הפסק', 'הפסיקו', 'ביטול',
]);
/** Unambiguous enough to count anywhere in a sentence. */
const STOP_ANYWHERE = [/\bstop\b/, /\bunsubscribe\b/, /הסרה/, /הסירו אותי/, /תסירו אותי/, /להסיר אותי/];
/** Explicit opt-in words only. A bare "yes" may answer anything, so it is not consent. */
const START_EXACT = new Set(['start', 'unstop', 'subscribe', 'הצטרף', 'הצטרפות']);

export function parseInboundConsentKeyword(body: string | null | undefined): 'stop' | 'start' | null {
  const text = (body ?? '')
    // Hebrew vowel points and the invisible direction marks phones add to RTL text
    .replace(/[\u0591-\u05C7\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (STOP_EXACT.has(text) || STOP_ANYWHERE.some((re) => re.test(text))) return 'stop';
  return START_EXACT.has(text) ? 'start' : null;
}
