import type { Db } from './db/pool.ts';
import { emitChange } from './bus.ts';
import { logEvent } from './store.ts';

// Subscription usage per runtime, vendor-neutral. Each runtime adapter translates its own
// usage reports and limit errors into RateLimitInfo (see src/runtimes/types.ts).

type UsageWindow = { utilization?: number; resetsAt?: Date; minutes?: number };

// What a runtime reports about its subscription limits.
export type RateLimitInfo = {
  status: string; // 'allowed', 'allowed_warning', 'rejected', …
  resetsAt?: Date;
  fiveHour?: UsageWindow; // the short window
  sevenDay?: UsageWindow; // the long one: a week, or whatever the plan has (`minutes`)
  raw?: unknown;
};

export type QuotaRow = {
  runtime: string;
  limited: boolean;
  limited_since: Date | null;
  five_hour_util: number | null;
  five_hour_resets_at: Date | null;
  seven_day_util: number | null;
  seven_day_resets_at: Date | null;
  next_probe_at: Date | null;
  last_probe_at: Date | null;
  last_probe_error: string | null;
  observed_at: Date;
  raw: any; // as the runtime reported it; `longMinutes` when its long window is not a week
};

const PROBE_EVERY_MINUTES = 5;
const PROBE_WITHOUT_RESET_MINUTES = 10;
// The announced reset time is only approximate, so probe at least this often before it, too.
// A refused probe costs nothing.
const PROBE_AT_LEAST_EVERY_MINUTES = 30;

// When to probe next: at the announced reset if known (else after `fallbackMinutes`),
// but no sooner than `minMinutes` from now and no later than the 30-minute cap.
function nextProbe(resetAt: Date | null | undefined, fallbackMinutes: number, minMinutes: number): Date {
  const now = Date.now();
  const wanted = resetAt ? resetAt.getTime() : now + fallbackMinutes * 60_000;
  const at = Math.min(Math.max(wanted, now + minMinutes * 60_000), now + PROBE_AT_LEAST_EVERY_MINUTES * 60_000);
  return new Date(at);
}

export async function getQuota(db: Db, runtime: string): Promise<QuotaRow | undefined> {
  return (await db.query('SELECT * FROM runtime_quota WHERE runtime = $1', [runtime])).rows[0];
}

export async function listQuota(db: Db): Promise<QuotaRow[]> {
  return (await db.query('SELECT * FROM runtime_quota ORDER BY runtime')).rows;
}

// What to show of a subscription's windows. The numbers only move while something runs, so one whose reset has
// passed belongs to a window that is over: the next one starts at nothing. While the vendor still refuses, the
// last number stands.
export function sinceReset<Q extends QuotaRow>(q: Q, now = new Date()): Q {
  const over = (resets: Date | null) => resets !== null && resets <= now;
  const next = { ...q };
  if (over(q.five_hour_resets_at)) Object.assign(next, { five_hour_util: q.limited ? q.five_hour_util : 0, five_hour_resets_at: null });
  if (over(q.seven_day_resets_at)) Object.assign(next, { seven_day_util: q.limited ? q.seven_day_util : 0, seven_day_resets_at: null });
  return next;
}

// Stores the latest usage numbers. A 'rejected' status marks the runtime as limited.
export async function recordRateLimit(db: Db, runtime: string, info: RateLimitInfo): Promise<void> {
  const rejected = info.status === 'rejected';
  await db.query(
    `INSERT INTO runtime_quota (runtime, limited, limited_since, five_hour_util, five_hour_resets_at,
       seven_day_util, seven_day_resets_at, next_probe_at, raw, observed_at)
     VALUES ($1, $2, CASE WHEN $2 THEN now() END, $3, $4, $5, $6, CASE WHEN $2 THEN $7::timestamptz END, $8, now())
     ON CONFLICT (runtime) DO UPDATE SET
       limited = $2 OR (runtime_quota.limited AND NOT $9),
       limited_since = CASE WHEN $2 THEN COALESCE(runtime_quota.limited_since, now())
                            WHEN $9 THEN NULL ELSE runtime_quota.limited_since END,
       five_hour_util = COALESCE($3, runtime_quota.five_hour_util),
       five_hour_resets_at = COALESCE($4, runtime_quota.five_hour_resets_at),
       seven_day_util = COALESCE($5, runtime_quota.seven_day_util),
       seven_day_resets_at = COALESCE($6, runtime_quota.seven_day_resets_at),
       next_probe_at = CASE WHEN $2 THEN COALESCE(runtime_quota.next_probe_at, $7::timestamptz)
                            WHEN $9 THEN NULL ELSE runtime_quota.next_probe_at END,
       raw = $8, observed_at = now()`,
    [
      runtime,
      rejected,
      info.fiveHour?.utilization ?? null,
      info.fiveHour?.resetsAt ?? null,
      info.sevenDay?.utilization ?? null,
      info.sevenDay?.resetsAt ?? null,
      nextProbe(info.resetsAt, PROBE_WITHOUT_RESET_MINUTES, 0),
      info.raw ?? null,
      // an 'allowed' report proves the limit is gone
      info.status.startsWith('allowed'),
    ],
  );
  emitChange({ projectId: '*', type: 'quota' });
}

// A run failed on the limit. `resetAt` is the best guess for when to start probing.
export async function markLimited(db: Db, runtime: string, resetAt: Date | null): Promise<void> {
  const firstProbe = nextProbe(resetAt, PROBE_WITHOUT_RESET_MINUTES, 0);
  await db.query(
    `INSERT INTO runtime_quota (runtime, limited, limited_since, next_probe_at)
     VALUES ($1, true, now(), $2)
     ON CONFLICT (runtime) DO UPDATE SET
       limited = true,
       limited_since = COALESCE(runtime_quota.limited_since, now()),
       next_probe_at = CASE WHEN runtime_quota.limited THEN runtime_quota.next_probe_at ELSE $2 END`,
    [runtime, firstProbe],
  );
  await logEvent(db, null, null, 'quota.limited', { runtime, resetAt });
  emitChange({ projectId: '*', type: 'quota' });
}

export async function recordProbe(db: Db, runtime: string, ok: boolean, error: string | null, retryAt: Date | null): Promise<void> {
  const next = nextProbe(retryAt, PROBE_EVERY_MINUTES, PROBE_EVERY_MINUTES);
  await db.query(
    `UPDATE runtime_quota SET last_probe_at = now(), last_probe_error = $2,
       limited = CASE WHEN $3 THEN false ELSE limited END,
       limited_since = CASE WHEN $3 THEN NULL ELSE limited_since END,
       next_probe_at = CASE WHEN $3 THEN NULL ELSE $4::timestamptz END
     WHERE runtime = $1`,
    [runtime, error, ok, next],
  );
  await logEvent(db, null, null, ok ? 'quota.restored' : 'quota.probe_failed', { runtime, error });
  emitChange({ projectId: '*', type: 'quota' });
}

// Runtimes whose limit is hit and whose next probe is due.
export async function dueProbes(db: Db): Promise<string[]> {
  return (await db.query(`SELECT runtime FROM runtime_quota WHERE limited AND next_probe_at <= now()`)).rows.map(
    (r) => r.runtime,
  );
}

// From which share of each window on no new run starts (a project's `limits`).
export type PauseLimits = { pause_at_utilization: number; pause_at_weekly_utilization: number };

// The window whose remaining headroom is being kept for the CEO's own use, until it resets.
// The numbers only move while something runs, so during a pause they stay as last reported.
export function heldBy(q: QuotaRow, limits: PauseLimits, now = new Date()): 'five_hour' | 'seven_day' | null {
  const full = (util: number | null, resets: Date | null, pauseAt: number) =>
    util !== null && util >= pauseAt && resets !== null && resets > now;
  // the week first: it is the longer wait
  if (full(q.seven_day_util, q.seven_day_resets_at, limits.pause_at_weekly_utilization)) return 'seven_day';
  if (full(q.five_hour_util, q.five_hour_resets_at, limits.pause_at_utilization)) return 'five_hour';
  return null;
}

// Whether new runs may start on this runtime.
export function canStart(q: QuotaRow | undefined, limits: PauseLimits, now = new Date()): boolean {
  return !q || (!q.limited && heldBy(q, limits, now) === null);
}

// Agents that were put to wait for the limit become due again once it is lifted.
export async function wakeWaitingAgents(db: Db, runtime: string): Promise<number> {
  const { rowCount } = await db.query(
    `UPDATE agents SET wake_requested_at = now()
     WHERE runtime = $1 AND status = 'idle' AND wake_requested_at > now()`,
    [runtime],
  );
  return rowCount ?? 0;
}
