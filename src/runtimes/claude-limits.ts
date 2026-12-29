import type { RateLimitInfo } from '../quota.ts';

// How Claude Code reports subscription limits. Other runtimes get a file like this of their own.

// Error text of a refused run, e.g. "You've hit your 5-hour limit · resets 12pm (America/Los_Angeles)".
export const CLAUDE_LIMIT_TEXT = /hit your [w -]*limit|usage limit|rate limit/i;
const LIMIT = /hit your [\w -]*limit.*?resets\s+(\d{1,2})(?::(\d{2}))?\s*([ap]m)\s*\(([^)]+)\)/i;

// The reset time named in that text, as the next such wall-clock time in the named zone.
export function claudeLimitResetAt(text: string, now = new Date()): Date | null {
  const m = text.match(LIMIT);
  if (!m) return null;
  let hour = Number(m[1]) % 12;
  if (m[3].toLowerCase() === 'pm') hour += 12;
  const target = hour * 60 + Number(m[2] ?? 0);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: m[4], hour12: false, hour: '2-digit', minute: '2-digit' }).formatToParts(now);
  } catch {
    return null; // unknown time zone
  }
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const current = (get('hour') % 24) * 60 + get('minute');
  const minutes = (target - current + 1440) % 1440 || 1440;
  return new Date(now.getTime() + minutes * 60_000);
}

const sec = (v: unknown): Date | undefined => (typeof v === 'number' ? new Date(v * 1000) : undefined);

// The `rate_limit_info` of a stream-json `rate_limit_event`.
export function parseClaudeRateLimit(info: any): RateLimitInfo | null {
  if (!info || typeof info.status !== 'string') return null;
  const w = info.unifiedWindows ?? {};
  return {
    status: info.status,
    resetsAt: sec(info.resetsAt),
    fiveHour: w.five_hour ? { utilization: w.five_hour.utilization, resetsAt: sec(w.five_hour.resetsAt) } : undefined,
    sevenDay: w.seven_day ? { utilization: w.seven_day.utilization, resetsAt: sec(w.seven_day.resetsAt) } : undefined,
    raw: info,
  };
}
