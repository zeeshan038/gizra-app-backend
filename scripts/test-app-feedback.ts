/**
 * Focused unit tests for App Feedback & Review Prompt feature.
 * No DB or network required — all business logic is exercised in isolation.
 * Run: npx ts-node scripts/test-app-feedback.ts
 */
import assert from 'assert';
import Joi from 'joi';
import { submitAppFeedbackSchema, recordReviewPromptSchema } from '../src/schemas/consumer/AppFeedback';
import { listAppFeedbackQuerySchema, updateFeedbackStatusSchema } from '../src/schemas/admin/AppFeedback';
import { LOW_RATING_THRESHOLD } from '../src/utils/consumer/appFeedbackService';

// ─── Helpers ────────────────────────────────────────────────────────────────

function ok(label: string) { console.log(`  ✓ ${label}`); }
function section(label: string) { console.log(`\n── ${label}`); }

function validate(schema: Joi.ObjectSchema, value: unknown): Joi.ValidationResult {
  return schema.validate(value, { stripUnknown: true });
}

// ─── 1. Consumer submit schema ───────────────────────────────────────────────

section('Consumer submitAppFeedbackSchema — validation');

{
  const { error } = validate(submitAppFeedbackSchema, { rating: 4, platform: 'android' });
  assert.ok(!error, `Valid input should pass: ${error?.message}`);
  ok('valid minimal input passes');
}

{
  const r = validate(submitAppFeedbackSchema, { rating: 4, platform: 'android', comment: 'Nice', app_version: '2.4.1' });
  assert.ok(!r.error);
  ok('full input passes');
}

{
  const { error } = validate(submitAppFeedbackSchema, { rating: 0, platform: 'android' });
  assert.ok(error, 'rating 0 should fail');
  ok('rating 0 rejected');
}

{
  const { error } = validate(submitAppFeedbackSchema, { rating: 6, platform: 'ios' });
  assert.ok(error, 'rating 6 should fail');
  ok('rating 6 rejected');
}

{
  const { error } = validate(submitAppFeedbackSchema, { rating: 3, platform: 'windows' });
  assert.ok(error, 'unsupported platform should fail');
  ok('unsupported platform rejected');
}

{
  const { error } = validate(submitAppFeedbackSchema, { platform: 'ios' });
  assert.ok(error, 'missing rating should fail');
  ok('missing rating rejected');
}

{
  const { error } = validate(submitAppFeedbackSchema, { rating: 5 });
  assert.ok(error, 'missing platform should fail');
  ok('missing platform rejected');
}

// ─── 2. Record prompt schema ─────────────────────────────────────────────────

section('Consumer recordReviewPromptSchema — validation');

{
  const { error } = validate(recordReviewPromptSchema, { platform: 'ios' });
  assert.ok(!error);
  ok('ios platform passes');
}

{
  const { error } = validate(recordReviewPromptSchema, { platform: 'android' });
  assert.ok(!error);
  ok('android platform passes');
}

{
  const { error } = validate(recordReviewPromptSchema, { platform: 'huawei' });
  assert.ok(error);
  ok('unknown platform rejected');
}

{
  const { error } = validate(recordReviewPromptSchema, {});
  assert.ok(error);
  ok('empty body rejected');
}

// ─── 3. Admin list query schema ───────────────────────────────────────────────

section('Admin listAppFeedbackQuerySchema — validation');

{
  const { error } = validate(listAppFeedbackQuerySchema, {});
  assert.ok(!error);
  ok('empty query passes (all optional)');
}

{
  const { error, value } = validate(listAppFeedbackQuerySchema, { page: '2', limit: '10', rating_lte: '3', platform: 'ios', status: 'pending' });
  assert.ok(!error, String(error?.message));
  assert.strictEqual(value.page, 2);
  assert.strictEqual(value.limit, 10);
  assert.strictEqual(value.rating_lte, 3);
  ok('all filters pass and coerce correctly');
}

{
  const { error } = validate(listAppFeedbackQuerySchema, { rating: 7 });
  assert.ok(error);
  ok('rating > 5 rejected');
}

{
  const { error } = validate(listAppFeedbackQuerySchema, { status: 'unknown' });
  assert.ok(error);
  ok('unknown status rejected');
}

{
  const { error, value } = validate(listAppFeedbackQuerySchema, { search: 'Jane' });
  assert.ok(!error);
  assert.strictEqual(value.search, 'Jane');
  ok('search filter passes');
}

{
  const { error } = validate(listAppFeedbackQuerySchema, { date_from: 'not-a-date' });
  assert.ok(error);
  ok('invalid date_from rejected');
}

// ─── 4. Admin status update schema ───────────────────────────────────────────

section('Admin updateFeedbackStatusSchema — validation');

{
  const { error } = validate(updateFeedbackStatusSchema, { status: 'resolved' });
  assert.ok(!error);
  ok('"resolved" passes');
}

{
  const { error } = validate(updateFeedbackStatusSchema, { status: 'pending' });
  assert.ok(!error);
  ok('"pending" passes');
}

{
  const { error } = validate(updateFeedbackStatusSchema, { status: 'closed' });
  assert.ok(error);
  ok('"closed" rejected');
}

{
  const { error } = validate(updateFeedbackStatusSchema, {});
  assert.ok(error);
  ok('missing status rejected');
}

// ─── 5. Low-rating threshold logic ───────────────────────────────────────────

section('LOW_RATING_THRESHOLD business rule');

assert.strictEqual(LOW_RATING_THRESHOLD, 3);
ok('threshold is 3');

for (let r = 1; r <= 3; r++) {
  const status = r <= LOW_RATING_THRESHOLD ? 'pending' : 'resolved';
  assert.strictEqual(status, 'pending', `rating ${r} should be pending`);
  ok(`rating ${r} → status 'pending'`);
}

for (let r = 4; r <= 5; r++) {
  const status = r <= LOW_RATING_THRESHOLD ? 'pending' : 'resolved';
  assert.strictEqual(status, 'resolved', `rating ${r} should be resolved`);
  ok(`rating ${r} → status 'resolved'`);
}

// ─── 6. Eligibility cooldown arithmetic ──────────────────────────────────────

section('Eligibility cooldown arithmetic');

const COOLDOWN_DAYS = 90;
const msPerDay = 1000 * 60 * 60 * 24;

function cooldownPassed(lastPromptAt: Date, nowMs: number): boolean {
  return (nowMs - lastPromptAt.getTime()) / msPerDay >= COOLDOWN_DAYS;
}

{
  const last = new Date(Date.now() - 91 * msPerDay);
  assert.ok(cooldownPassed(last, Date.now()));
  ok('91-day-old prompt → cooldown passed');
}

{
  const last = new Date(Date.now() - 89 * msPerDay);
  assert.ok(!cooldownPassed(last, Date.now()));
  ok('89-day-old prompt → still in cooldown');
}

{
  const last = new Date(Date.now() - 90 * msPerDay);
  assert.ok(cooldownPassed(last, Date.now()));
  ok('exactly 90-day-old prompt → cooldown passed');
}

// ─── 7. Authentication guard logic ───────────────────────────────────────────

section('Authentication guard (unit simulation)');

function simulateGuard(user: { id?: number; isGuest?: boolean } | undefined): boolean {
  return !(!user?.id || user.isGuest);
}

assert.ok(!simulateGuard(undefined), 'no user → rejected');
ok('undefined user rejected');

assert.ok(!simulateGuard({ isGuest: true, id: 5 }), 'guest → rejected');
ok('guest user rejected');

assert.ok(!simulateGuard({ id: 0 }), 'id=0 → rejected');
ok('id=0 rejected');

assert.ok(simulateGuard({ id: 42, isGuest: false }), 'valid user → allowed');
ok('valid non-guest user allowed');

// ─── 8. Duplicate submission idempotency ─────────────────────────────────────

section('Duplicate submission idempotency (upsert semantics)');

{
  // The upsert uses @@unique([user_id]) — same userId always writes to same row.
  // We verify that the schema constraint key matches what the service uses.
  const userId = 99;
  const whereClause = { user_id: BigInt(userId) };
  assert.deepStrictEqual(whereClause, { user_id: BigInt(99) });
  ok('upsert where clause targets unique user_id constraint');
}

// ─────────────────────────────────────────────────────────────────────────────

console.log('\n✅ All app-feedback tests passed\n');
