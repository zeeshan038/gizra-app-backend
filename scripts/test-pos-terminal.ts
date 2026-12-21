/**
 * POS terminal presence — unit tests (no DB).
 */
import assert from 'assert';
import { pollOrdersQuerySchema, posTerminalHeartbeatSchema } from '../src/schemas/vendor/Order';
import {
  computePosPresenceStatus,
  isTerminalOnline,
} from '../src/utils/pos/terminal/presence';
import { normalizePosTerminalId } from '../src/utils/pos/terminal/heartbeat';

function testPresenceStatuses(): void {
  const now = Date.now();
  assert.strictEqual(computePosPresenceStatus(false, undefined, now), 'not_applicable');
  assert.strictEqual(computePosPresenceStatus(true, undefined, now), 'not_registered');
  assert.strictEqual(
    computePosPresenceStatus(true, { terminal_count: 0, online_terminal_count: 0, last_seen_at: null, last_ack_at: null }, now),
    'not_registered'
  );
  assert.strictEqual(
    computePosPresenceStatus(
      true,
      { terminal_count: 2, online_terminal_count: 1, last_seen_at: new Date(now), last_ack_at: null },
      now,
      30_000
    ),
    'online'
  );
  assert.strictEqual(
    computePosPresenceStatus(
      true,
      { terminal_count: 1, online_terminal_count: 0, last_seen_at: new Date(now - 60_000), last_ack_at: null },
      now,
      30_000
    ),
    'offline'
  );
  assert.strictEqual(isTerminalOnline(new Date(now - 10_000), now, 30_000), true);
  assert.strictEqual(isTerminalOnline(new Date(now - 40_000), now, 30_000), false);
  console.log('OK presence status calculation');
}

function testSchemas(): void {
  const poll = pollOrdersQuerySchema.validate(
    { after_id: '0', terminal_id: 'tab-1', app_version: '2.0.1' },
    { stripUnknown: true }
  );
  assert.ok(!poll.error);
  const hb = posTerminalHeartbeatSchema.validate({ terminal_id: 'tab-1' });
  assert.ok(!hb.error);
  assert.strictEqual(normalizePosTerminalId('  x  '), 'x');
  assert.strictEqual(normalizePosTerminalId(''), null);
  console.log('OK poll + heartbeat schemas');
}

function main(): void {
  testPresenceStatuses();
  testSchemas();
  console.log('All POS terminal unit tests passed.');
}

main();