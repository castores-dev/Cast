import type { Db } from './db/pool.ts';
import { config } from './config.ts';
import { tailscaleAddress } from './remote.ts';

// Push notifications to the CEO's phone. One channel, picked in .env with NOTIFY=…:
//   bark      BARK_URL=https://api.day.app/<your key>        (iPhone app "Bark")
//   ntfy      NTFY_URL=https://ntfy.sh/<a long random topic>  (app "ntfy")
//   telegram  TELEGRAM_BOT_TOKEN=…  TELEGRAM_CHAT_ID=…
// Messages carry titles and counts only; the details stay on the dashboard.
export type Notifier = {
  channel: string;
  send(title: string, body: string, url?: string): Promise<void>;
};

async function post(url: string, body: object): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
}

export function notifierFromEnv(env: NodeJS.ProcessEnv = process.env): Notifier | null {
  switch ((env.NOTIFY ?? '').toLowerCase()) {
    case 'bark': {
      const base = env.BARK_URL?.replace(/\/+$/, '');
      if (!base) return null;
      return {
        channel: 'bark',
        send: (title, body, url) => post(base, { title, body, url, group: 'Castores' }),
      };
    }
    case 'ntfy': {
      const m = env.NTFY_URL?.match(/^(https?:\/\/[^/]+)\/([^/?#]+)$/);
      if (!m) return null;
      return {
        channel: 'ntfy',
        send: (title, body, url) => post(m[1], { topic: m[2], title, message: body, click: url }),
      };
    }
    case 'telegram': {
      const token = env.TELEGRAM_BOT_TOKEN;
      const chat = env.TELEGRAM_CHAT_ID;
      if (!token || !chat) return null;
      return {
        channel: 'telegram',
        send: (title, body, url) =>
          post(`https://api.telegram.org/bot${token}/sendMessage`, {
            chat_id: chat,
            text: `${title}\n${body}${url ? `\n${url}` : ''}`,
            disable_web_page_preview: true,
          }),
      };
    }
    default:
      return null;
  }
}

// Where the phone can open the dashboard: DASHBOARD_URL if set, else the Tailscale address.
export function dashboardUrl(): string | undefined {
  if (process.env.DASHBOARD_URL) return process.env.DASHBOARD_URL;
  const ip = config.remoteAccess === 'tailscale' ? tailscaleAddress() : null;
  return ip ? `http://${ip}:${config.port}` : undefined;
}

// Sends and logs one push. Never throws: a broken channel must not stop the scheduler.
export async function push(
  db: Db,
  notifier: Notifier | null,
  n: { kind: string; key?: string; title: string; body: string },
): Promise<{ ok: boolean; error?: string }> {
  let error: string | undefined;
  if (!notifier) error = '未配置推送（在 .env 里设置 NOTIFY）';
  else {
    try {
      await notifier.send(n.title, n.body, dashboardUrl());
    } catch (e: any) {
      error = String(e?.message ?? e);
    }
  }
  await db.query('INSERT INTO notifications (kind, key, title, body, ok, error) VALUES ($1, $2, $3, $4, $5, $6)', [
    n.kind,
    n.key ?? null,
    n.title,
    n.body,
    !error,
    error ?? null,
  ]);
  return error ? { ok: false, error } : { ok: true };
}

export async function sentRecently(db: Db, key: string, hours: number): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM notifications WHERE key = $1 AND ok AND sent_at > now() - make_interval(hours => $2) LIMIT 1`,
    [key, hours],
  );
  return rows.length > 0;
}

export type ReminderPolicy = {
  remind_after_minutes: number; // first push when a card is still unanswered this long after it arrived
  repeat_every_hours: number;
  max_reminders: number;
  quiet_hours: [number, number]; // local hours [from, to): no pushes, e.g. [23, 8]
};

export function inQuietHours([from, to]: [number, number], now = new Date()): boolean {
  const h = now.getHours();
  return from === to ? false : from < to ? h >= from && h < to : h >= from || h < to;
}

// One push per project listing the CEO cards that have waited too long.
export async function remindOverdueDecisions(
  db: Db,
  notifier: Notifier | null,
  projectId: string,
  policy: ReminderPolicy,
  now = new Date(),
  language = 'zh',
): Promise<number> {
  if (!notifier || inQuietHours(policy.quiet_hours, now)) return 0;
  const { rows } = await db.query(
    `SELECT id, title, extract(epoch FROM now() - created_at) AS waited_s FROM decisions
     WHERE project_id = $1 AND level = 'ceo' AND status = 'open'
       AND created_at < now() - make_interval(mins => $2)
       AND (reminded_at IS NULL OR reminded_at < now() - make_interval(hours => $3))
       AND reminders < $4
     ORDER BY id`,
    [projectId, policy.remind_after_minutes, policy.repeat_every_hours, policy.max_reminders],
  );
  if (!rows.length) return 0;
  const waited = (seconds: number) => {
    const mins = Math.max(1, Math.round(Number(seconds) / 60));
    if (language === 'en') return mins < 60 ? `${mins} min` : `${Math.round(mins / 60)} h`;
    return mins < 60 ? `${mins} 分钟` : `${Math.round(mins / 60)} 小时`;
  };
  const line = (d: any) => (language === 'en' ? `#${d.id} ${d.title} (waiting for ${waited(d.waited_s)})` : `#${d.id} ${d.title}（已等 ${waited(d.waited_s)}）`);
  const body = rows.map(line).join('\n');
  const r = await push(db, notifier, {
    kind: 'reminder',
    key: `reminder:${projectId}`,
    title: language === 'en' ? `${projectId}: ${rows.length} decision card${rows.length > 1 ? 's' : ''} waiting for you` : `${projectId}：${rows.length} 张决策卡等你`,
    body,
  });
  if (r.ok) {
    await db.query(`UPDATE decisions SET reminded_at = now(), reminders = reminders + 1 WHERE id = ANY($1)`, [
      rows.map((d) => d.id),
    ]);
  }
  return r.ok ? rows.length : 0;
}
