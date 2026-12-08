/**
 * DB integration checks for App Feedback (requires DATABASE_URL).
 * Run: npx ts-node scripts/test-app-feedback-integration.ts
 */
import assert from 'assert';
import prisma from '../src/config/database';
import {
  DEFAULT_COOLDOWN_DAYS,
  DEFAULT_MIN_ORDERS,
  LOW_RATING_THRESHOLD,
  getReviewPromptEligibility,
  recordReviewPrompt,
  upsertAppFeedback,
} from '../src/utils/consumer/appFeedbackService';
import { getAppFeedbackStats, listAppFeedback } from '../src/utils/admin/appFeedback/service';

function ok(label: string) {
  console.log(`  ✓ ${label}`);
}

async function main() {
  console.log('\n── App Feedback integration (dev DB)\n');

  await prisma.$queryRaw`SELECT 1`;
  ok('database connection');

  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename IN ('app_feedback', 'app_review_prompts')
    ORDER BY tablename
  `;
  assert.strictEqual(tables.length, 2, 'app_feedback tables must exist — run prisma migrate deploy');
  ok('app_feedback + app_review_prompts tables present');

  const user = await prisma.users.findFirst({
    where: { status: true },
    select: { id: true, order_count: true },
  });
  assert.ok(user, 'need at least one user');
  const userId = Number(user.id);

  const originalOrderCount = Number(user.order_count ?? 0);
  const testCounts = [0, 2, 3] as const;
  try {
    for (const c of testCounts) {
      await prisma.users.update({
        where: { id: user.id },
        data: { order_count: BigInt(c) },
      });
      const elig = await getReviewPromptEligibility(userId);
      if (c < DEFAULT_MIN_ORDERS) {
        assert.ok(!elig.eligible, `order_count ${c} should not be eligible`);
      } else {
        assert.ok(elig.eligible || elig.reason.includes('Cooldown'), `order_count ${c} eligible or cooldown`);
      }
    }
    ok(`eligibility respects min ${DEFAULT_MIN_ORDERS} orders`);

    for (let rating = 1; rating <= 5; rating++) {
      const r = await upsertAppFeedback({
        userId,
        rating,
        platform: 'android',
        comment: `integration-${rating}`,
        app_version: '9.9.9',
      });
      assert.strictEqual(r.row.rating, rating);
      const expectPending = rating <= LOW_RATING_THRESHOLD;
      assert.strictEqual(r.row.status, expectPending ? 'pending' : 'resolved');
    }
    ok('all star ratings 1–5 persist with correct status');

    const dup = await upsertAppFeedback({
      userId,
      rating: 5,
      platform: 'android',
      comment: 'integration-5',
      app_version: '9.9.9',
    });
    assert.ok(dup.unchanged, 'identical resubmit is unchanged');
    ok('duplicate identical submission detected');

    await prisma.app_feedback.deleteMany({ where: { user_id: user.id } });

    const p1 = await recordReviewPrompt({ userId, platform: 'ios' });
    const p2 = await recordReviewPrompt({ userId, platform: 'ios' });
    assert.ok(p2.deduplicated, 'second prompt within dedup window');
    assert.strictEqual(p1.id, p2.id, 'dedup updates same row id');
    ok('prompt deduplication');

    await prisma.app_review_prompts.deleteMany({ where: { user_id: user.id } });
    const old = await prisma.app_review_prompts.create({
      data: {
        user_id: user.id,
        platform: 'android',
        prompted_at: new Date(Date.now() - (DEFAULT_COOLDOWN_DAYS + 1) * 86400000),
      },
    });
    await prisma.users.update({
      where: { id: user.id },
      data: { order_count: BigInt(5) },
    });
    const afterCooldown = await getReviewPromptEligibility(userId);
    assert.ok(afterCooldown.eligible, 'eligible after cooldown');
    await prisma.app_review_prompts.delete({ where: { id: old.id } });
    ok(`${DEFAULT_COOLDOWN_DAYS}-day cooldown logic`);

    for (const rating of [1, 5]) {
      await upsertAppFeedback({
        userId,
        rating,
        platform: rating === 1 ? 'ios' : 'android',
        comment: `stat-${rating}`,
      });
    }
    const stats = await getAppFeedbackStats();
    assert.ok(stats.total >= 1);
    assert.ok(typeof stats.positive_feedback === 'number');
    assert.ok(stats.unresolved_negative >= 1);
    ok('admin stats aggregate');

    const list = await listAppFeedback({ page: 1, limit: 10, search: '' });
    if (list.data.length) {
      assert.ok('customer_name' in list.data[0]);
      assert.ok('customer_phone' in list.data[0]);
    }
    ok('admin list includes customer fields');

    await prisma.app_feedback.deleteMany({ where: { user_id: user.id } });
  } finally {
    await prisma.users.update({
      where: { id: user.id },
      data: { order_count: BigInt(originalOrderCount) },
    });
    await prisma.app_review_prompts.deleteMany({ where: { user_id: user.id } });
  }

  console.log('\n✅ App Feedback integration tests passed\n');
}

main()
  .catch((e) => {
    console.error('\n❌ Integration tests failed:', e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });