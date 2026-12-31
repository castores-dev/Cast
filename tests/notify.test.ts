import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { setupEnv, waitFor, writeOrg } from './helpers.ts';

setupEnv();
writeOrg('demo', 'unused');
const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const notify = await import('../src/notify.ts');
const store = await import('../src/store.ts');
const { Scheduler } = await import('../src/scheduler.ts');

const db = createPool(config.testDatabaseUrl);
// a stand-in for the Bark server: records what would reach the phone
const received: any[] = [];
const bark = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c)).on('end', () => {
    received.push({ path: req.url, ...JSON.parse(body) });
    res.end('{"code":200}');
  });
});
let notifier: ReturnType<typeof notify.notifierFromEnv>;

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await new Promise<void>((r) => bark.listen(0, '127.0.0.1', r));
  notifier = notify.notifierFromEnv({
    NOTIFY: 'bark',
    BARK_URL: `http://127.0.0.1:${(bark.address() as AddressInfo).port}/devicekey`,
  });
  await store.upsertProject(db, { id: 'demo', name: 'demo', repoUrl: 'unused', goal: '' });
  await store.upsertAgent(db, { projectId: 'demo', role: 'director', name: 'director', title: '总监', runtime: 'claude', model: null });
  await store.upsertAgent(db, { projectId: 'demo', role: 'lead', name: 'web', title: '看板主任', runtime: 'claude', model: null });
});

after(async () => {
  bark.close();
  await db.end();
});

test('channels are configured from the environment', () => {
  assert.equal(notify.notifierFromEnv({})?.channel, undefined);
  assert.equal(notify.notifierFromEnv({ NOTIFY: 'bark' }), null, 'bark without a URL');
  assert.equal(notify.notifierFromEnv({ NOTIFY: 'ntfy', NTFY_URL: 'https://ntfy.sh/topic' })?.channel, 'ntfy');
  assert.equal(notify.notifierFromEnv({ NOTIFY: 'telegram', TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' })?.channel, 'telegram');
});

test('quiet hours wrap around midnight', () => {
  const at = (h: number) => new Date(2026, 11, 21, h, 30);
  assert.equal(notify.inQuietHours([23, 8], at(23)), true);
  assert.equal(notify.inQuietHours([23, 8], at(3)), true);
  assert.equal(notify.inQuietHours([23, 8], at(8)), false);
  assert.equal(notify.inQuietHours([23, 8], at(14)), false);
  assert.equal(notify.inQuietHours([12, 14], at(13)), true);
});

test('a project in English reminds in English', async () => {
  const director = await store.getDirector(db, 'demo');
  const d = await store.insertDecision(db, { projectId: 'demo', raisedBy: director.id, level: 'ceo', kind: 'open', title: 'Which server', context: 'x', card: { question: 'q', why_no_options: 'y' } });
  await db.query(`UPDATE decisions SET created_at = now() - interval '10 minutes' WHERE id = $1`, [d.id]);
  const policy = { remind_after_minutes: 3, repeat_every_hours: 2, max_reminders: 2, quiet_hours: [0, 0] as [number, number] };
  assert.equal(await notify.remindOverdueDecisions(db, notifier, 'demo', policy, new Date(), 'en'), 1);
  const { title, body } = received.pop();
  assert.deepEqual([title, body], ['demo: 1 decision card waiting for you', `#${d.id} Which server (waiting for 10 min)`]);
  await db.query('DELETE FROM decisions');
});

test('cards waiting too long are pushed once per repeat window, up to the limit', async () => {
  const director = await store.getDirector(db, 'demo');
  const d = await store.insertDecision(db, {
    projectId: 'demo', raisedBy: director.id, level: 'ceo', kind: 'open', title: '服务器迁移去哪台', context: 'x',
    card: { question: 'q', why_no_options: 'y' },
  });
  const policy = { remind_after_minutes: 3, repeat_every_hours: 2, max_reminders: 2, quiet_hours: [0, 0] as [number, number] };
  const noon = new Date(2026, 11, 21, 12);

  assert.equal(await notify.remindOverdueDecisions(db, notifier, 'demo', policy, noon), 0, 'too fresh');
  await db.query(`UPDATE decisions SET created_at = now() - interval '4 minutes' WHERE id = $1`, [d.id]);
  assert.equal(await notify.remindOverdueDecisions(db, notifier, 'demo', policy, noon), 1, 'unanswered after 3 minutes');
  assert.equal(received.at(-1).path, '/devicekey');
  assert.match(received.at(-1).title, /demo：1 张决策卡等你/);
  assert.match(received.at(-1).body, /服务器迁移去哪台（已等 4 分钟）/);
  assert.equal(await notify.remindOverdueDecisions(db, notifier, 'demo', policy, noon), 0, 'within the repeat window');

  await db.query(`UPDATE decisions SET reminded_at = now() - interval '121 minutes' WHERE id = $1`, [d.id]);
  assert.equal(await notify.remindOverdueDecisions(db, notifier, 'demo', policy, noon), 1, 'second reminder 2 hours later');
  await db.query(`UPDATE decisions SET reminded_at = now() - interval '121 minutes' WHERE id = $1`, [d.id]);
  assert.equal(await notify.remindOverdueDecisions(db, notifier, 'demo', policy, noon), 0, 'max reminders reached');

  const quiet = { ...policy, max_reminders: 9, quiet_hours: [23, 8] as [number, number] };
  assert.equal(await notify.remindOverdueDecisions(db, notifier, 'demo', quiet, new Date(2026, 11, 21, 2)), 0, 'quiet hours');
  await db.query('DELETE FROM decisions'); // else the scheduler of the next test may remind of it, too
});

test('an agent that keeps failing raises one alert', async () => {
  const failing = {
    run: async () => ({ sessionId: null, resultText: null, isError: true, error: 'Not logged in · Please run /login' }),
    probe: async () => ({ ok: true }),
  };
  const s = new Scheduler(db, () => failing, { mcpUrl: 'http://127.0.0.1:1/mcp', tickMs: 50, notifier });
  s.start();
  try {
    const web = (await store.getAgentByName(db, 'demo', 'web'))!;
    const before = received.length;
    for (let i = 0; i < 4; i++) {
      await store.requestWake(db, web.id, `try ${i}`);
      await db.query(`UPDATE agents SET wake_requested_at = now() WHERE id = $1`, [web.id]); // skip the backoff
      // a run is over once this is logged: after its backoff is set and its alert is sent
      const ended = async () => (await db.query(`SELECT 1 FROM events WHERE agent_id = $1 AND type = 'run.end'`, [web.id])).rows.length;
      await waitFor(async () => (await ended()) > i, `failed run ${i}`);
    }
    await waitFor(async () => received.length > before, 'alert pushed');
    const alerts = received.slice(before);
    assert.equal(alerts.length, 1, 'one alert, not one per failure');
    assert.match(alerts[0].title, /看板主任 连续 3 次运行失败/);
    assert.match(alerts[0].body, /Not logged in/);
  } finally {
    await s.stop();
  }
});

test('nobody is started any more once the coordinator stops, not even by the look round under way', async () => {
  let runs = 0;
  const counting = { run: async () => (runs++, { sessionId: null, resultText: 'ok', isError: false }), probe: async () => ({ ok: true }) };
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  for (let i = 0; i < 5; i++) {
    await store.requestWake(db, web.id, 'just before the stop');
    await db.query(`UPDATE agents SET wake_requested_at = now() WHERE id = $1`, [web.id]);
    const s = new Scheduler(db, () => counting as any, { mcpUrl: 'http://127.0.0.1:1/mcp', tickMs: 1e9 });
    const looking = s.tick();
    await s.stop();
    await looking;
  }
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(runs, 0);
  const now = (await store.getAgent(db, web.id))!;
  assert.equal(now.status, 'idle');
  assert.ok(now.wake_requested_at, 'it is still queued for the next start');
});
