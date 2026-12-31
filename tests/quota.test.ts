import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeLimitResetAt as quotaResetAt, parseClaudeRateLimit } from '../src/runtimes/claude-limits.ts';

const msg = "You've hit your 5-hour limit · resets 12pm (America/Los_Angeles) · out of usage credits";

test('the reset time is read from the limit message', () => {
  // 10:35 in Los Angeles (PST, UTC-8) → 12:00 the same day
  const now = new Date('2026-12-21T18:35:00Z');
  assert.equal(quotaResetAt(msg, now)?.toISOString(), '2026-12-21T20:00:00.000Z');
});

test('a reset time already passed today means tomorrow', () => {
  const now = new Date('2026-12-21T21:00:00Z'); // 13:00 in Los Angeles
  assert.equal(quotaResetAt(msg, now)?.toISOString(), '2026-12-22T20:00:00.000Z');
});

test('minutes and other wordings are understood; unrelated errors are not', () => {
  const now = new Date('2026-12-21T18:35:00Z');
  assert.equal(
    quotaResetAt("You've hit your weekly limit · resets 9:30am (America/Los_Angeles)", now)?.toISOString(),
    '2026-12-22T17:30:00.000Z',
  );
  assert.equal(quotaResetAt('Not logged in', now), null);
});

test('runs stop above the share kept for the CEO and when limited', async () => {
  const { canStart, heldBy } = await import('../src/quota.ts');
  const now = new Date('2026-12-21T18:00:00Z');
  const later = new Date('2026-12-21T20:00:00Z');
  const earlier = new Date('2026-12-21T17:00:00Z');
  const limits = { pause_at_utilization: 0.9, pause_at_weekly_utilization: 0.95 };
  const row = (o: object) =>
    ({ limited: false, five_hour_util: 0.5, five_hour_resets_at: later, seven_day_util: 0.94, seven_day_resets_at: later, ...o }) as any;
  assert.equal(canStart(undefined, limits, now), true);
  assert.equal(canStart(row({}), limits, now), true);
  assert.equal(canStart(row({ five_hour_util: 0.92 }), limits, now), false);
  assert.equal(canStart(row({ five_hour_util: 0.92, five_hour_resets_at: earlier }), limits, now), true, 'window already reset');
  assert.equal(canStart(row({ limited: true }), limits, now), false);

  assert.equal(canStart(row({ seven_day_util: 0.95 }), limits, now), false, 'the week counts too');
  assert.equal(canStart(row({ seven_day_util: 0.95, seven_day_resets_at: earlier }), limits, now), true, 'new week');
  assert.equal(canStart(row({ seven_day_util: null, seven_day_resets_at: null }), limits, now), true, 'not every vendor reports a week');
  assert.equal(canStart(row({ seven_day_util: 0.99 }), { ...limits, pause_at_weekly_utilization: 1 }, now), true, 'turned off');
  assert.equal(heldBy(row({ five_hour_util: 0.92, seven_day_util: 0.96 }), limits, now), 'seven_day', 'the longer wait is the one shown');
  assert.equal(heldBy(row({ five_hour_util: 0.92 }), limits, now), 'five_hour');
});

test('a window that has reset since the last run is shown as empty', async () => {
  const { sinceReset } = await import('../src/quota.ts');
  const now = new Date('2026-12-21T18:00:00Z');
  const later = new Date('2026-12-21T20:00:00Z');
  const earlier = new Date('2026-12-21T17:00:00Z');
  const row = (o: object) =>
    ({ limited: false, five_hour_util: 0.5, five_hour_resets_at: later, seven_day_util: 0.94, seven_day_resets_at: later, ...o }) as any;
  assert.deepEqual(sinceReset(row({}), now), row({}), 'both still run');
  assert.deepEqual(sinceReset(row({ five_hour_resets_at: earlier }), now), row({ five_hour_util: 0, five_hour_resets_at: null }), 'the week goes on');
  assert.deepEqual(sinceReset(row({ seven_day_resets_at: now }), now), row({ seven_day_util: 0, seven_day_resets_at: null }), 'a new week');
  assert.deepEqual(sinceReset(row({ five_hour_resets_at: null }), now), row({ five_hour_resets_at: null }), 'no time given: nothing is known to be over');
  assert.deepEqual(sinceReset(row({ limited: true, five_hour_util: 1, five_hour_resets_at: earlier }), now), row({ limited: true, five_hour_util: 1, five_hour_resets_at: null }), 'still refused');
});

test("Claude's rate_limit_info is parsed", async () => {
  const info = parseClaudeRateLimit({
    status: 'allowed', resetsAt: 1797883200, rateLimitType: 'five_hour',
    unifiedWindows: { five_hour: { utilization: 0.86, resetsAt: 1797883200 }, seven_day: { utilization: 0.49, resetsAt: 1798182000 } },
  })!;
  assert.equal(info.fiveHour?.utilization, 0.86);
  assert.equal(info.fiveHour?.resetsAt?.toISOString(), '2026-12-21T20:00:00.000Z');
  assert.equal(info.sevenDay?.utilization, 0.49);
});
