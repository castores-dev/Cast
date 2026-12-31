import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { makeRemote, setupEnv, waitFor } from './helpers.ts';

const dir = setupEnv();
const remote = makeRemote(dir);
writeFileSync(
  join(process.env.PROJECTS_DIR!, 'demo.yaml'),
  `id: demo
name: demo
repo: ${JSON.stringify(remote)}
director: { title: 总监 }
leads:
  - { name: web, title: 看板主任, owns: ["src/web/**"] }
`,
);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const { applyCeoAnswer } = await import('../src/actions.ts');
const { packLog, readLog } = await import('../src/log-store.ts');
const { tidyLogs } = await import('../src/old-logs.ts');
const { lookIntoLog } = await import('../src/task-log.ts');
const { taskFile, renderTaskFile } = await import('../src/task-file.ts');
const { testRun, testRuns } = await import('../src/test-runs.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let base = '';
let web: Awaited<ReturnType<typeof store.getDirector>>;
let runs = '';

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
  web = (await store.getAgentByName(db, 'demo', 'web'))!;
  runs = paths('demo').runs;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const never = new FakeRuntime(`${base}/mcp`);
  server.on('request', createApp(db, new Scheduler(db, () => never, { mcpUrl: `${base}/mcp`, tickMs: 50 })));
});
after(async () => {
  server.close();
  await db.end();
});
beforeEach(() => db.query('TRUNCATE runs, workers, turn_facts, decisions, tasks, events CASCADE'));

const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
const LOG = [
  { type: 'assistant', message: { content: [{ type: 'text', text: '先跑测试，暗号是木星' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npx vitest run' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: ' Tests  7 passed (7)\n' }] } },
].map((l) => JSON.stringify(l)).join('\n') + '\n';

async function task(title: string, status: string, days: number): Promise<number> {
  const t = await store.createTask(db, { projectId: 'demo', ownerAgentId: web.id, createdBy: null, title, brief: '', acceptance: '' });
  await db.query('UPDATE tasks SET status = $2, updated_at = $3 WHERE id = $1', [t.id, status, ago(days)]);
  return t.id;
}
// A turn of the lead that ended so many days ago and worked on these tasks.
async function turn(days: number, tasks: number[] = [], log = LOG): Promise<{ id: number; file: string }> {
  const { rows: [r] } = await db.query(
    `INSERT INTO runs (agent_id, status, started_at, finished_at) VALUES ($1, 'ok', $2, $3) RETURNING id`,
    [web.id, new Date(ago(days).getTime() - 600_000), ago(days)],
  );
  for (const id of tasks) await db.query(`INSERT INTO events (project_id, agent_id, type, payload, ts) VALUES ('demo', $1, 'task.updated', $2, $3)`, [web.id, { id, status: 'doing' }, new Date(ago(days).getTime() - 60_000)]);
  const file = join(runs, `${r.id}-web.jsonl`);
  writeFileSync(file, log);
  await db.query('UPDATE runs SET log_path = $2 WHERE id = $1', [r.id, file]);
  return { id: Number(r.id), file };
}
const state = (file: string) => (existsSync(file) ? 'plain' : existsSync(`${file}.gz`) ? 'packed' : 'gone');
const tidy = () => tidyLogs(db, loadOrg('demo'));
const cards = () => store.listDecisions(db, 'demo');

test('a log is compressed a month after its work was finished, and everybody can still read it', async () => {
  const [done, fresh, open] = [await task('旧导出', 'done', 40), await task('刚做完', 'done', 5), await task('还在做', 'doing', 100)];
  const [old, late, busy, mixed, none, recent] = [await turn(45, [done]), await turn(46, [fresh]), await turn(300, [open]), await turn(301, [done, open]), await turn(31), await turn(29)];
  const did = await tidy();
  assert.deepEqual([old, late, busy, mixed, none, recent].map((t) => state(t.file)), ['packed', 'plain', 'plain', 'plain', 'packed', 'plain']);
  assert.deepEqual([did.packed, did.dropped, (await cards()).length], [2, 0, 0]);
  assert.equal(gunzipSync(readFileSync(`${old.file}.gz`)).toString(), LOG, 'every byte');
  assert.equal(await readLog(old.file), LOG);
  assert.equal(readdirSync(runs).some((f) => f.endsWith('.part')), false);

  const t = (await store.getTask(db, done))!;
  const found = await lookIntoLog(db, t, { query: '木星', maxChars: 4000 });
  assert.match('text' in found ? found.text : '', /暗号是木星/);
  assert.match((await (await fetch(`${base}/api/runs/${old.id}/log`)).json()).lines.join('\n'), /暗号是木星/);
  const { list } = await testRuns(db, 'demo');
  assert.equal(list.length, 6);
  assert.match((await testRun(db, 'demo', `run-${old.id}-0`))!.output, /7 passed/);
  assert.equal((await tidy()).packed, 0, 'once is enough');
});

test('nothing is deleted before the CEO has said yes; what came of the work stays', async () => {
  const [done, open] = [await task('旧导出', 'done', 200), await task('还在做', 'doing', 200)];
  const [old, busy, later] = [await turn(210, [done]), await turn(400, [open]), await turn(100)];
  await turn(211);
  const did = await tidy();
  assert.deepEqual([old, busy, later].map((t) => state(t.file)), ['packed', 'plain', 'packed']);
  const [card] = await cards();
  assert.equal(card.id, did.card);
  assert.deepEqual([card.level, card.status, card.waiting_on, card.default_deadline], ['ceo', 'open', null, null]);
  assert.match(card.context, new RegExp(`2 份日志[\\s\\S]*找不回来[\\s\\S]*- 看板主任，没有对应的任务：1 份[\\s\\S]*- #${done} 旧导出：1 份`));
  assert.ok(!card.context.includes('还在做'));

  await tidy();
  assert.deepEqual([(await cards()).length, state(old.file)], [1, 'packed'], 'it asks once and waits');

  await applyCeoAnswer(db, card, { answers: { Q1: { option: 'A' } } });
  const { rows: told } = await db.query(`SELECT priority FROM messages WHERE kind = 'answer' ORDER BY id DESC LIMIT 1`);
  assert.equal(told[0].priority, 'info', 'nobody has to do anything about it');
  const { rows: events } = await db.query(`SELECT count(*)::int AS n FROM events WHERE type = 'logs.tidied'`);
  const { dropped } = await tidy();
  assert.deepEqual([dropped - 1, state(old.file), state(busy.file), state(later.file)], [1, 'gone', 'plain', 'packed']);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM events WHERE type = 'logs.tidied'`)).rows[0].n, events[0].n + 1);

  const t = (await store.getTask(db, done))!;
  assert.match(renderTaskFile(await taskFile(db, t)), /vitest[^\n]*通过[^\n]*7/, 'the test result is still in the file of the task');
  const e = (await testRuns(db, 'demo')).list.find((x) => x.key === `run-${old.id}-0`)!;
  assert.deepEqual([e.program, e.runs[0].ok, e.runs[0].counts?.passed], ['vitest', true, 7]);
  assert.match((await testRun(db, 'demo', e.key))!.output, /已经不在了/);
  assert.match((await (await fetch(`${base}/api/runs/${old.id}/log`)).json()).lines[0], /已经不在了/);
  const one = await lookIntoLog(db, t, { turn: `run-${old.id}`, maxChars: 4000 });
  assert.match('error' in one ? one.error : '', /已经不在了/);
  const all = await lookIntoLog(db, t, { query: '木星', maxChars: 4000 });
  assert.match('text' in all ? all.text : '', /有 1 轮的日志已经不在了/);

  const next = await turn(181);
  await tidy();
  assert.deepEqual([state(next.file), (await cards()).length], ['gone', 1], 'the yes holds from then on');
});

test('after a "not now", or when the card was sent back, it waits three months before it asks again', async () => {
  const old = await turn(200);
  await tidy();
  await applyCeoAnswer(db, (await cards())[0], { answers: { Q1: { option: 'B' } } });
  await tidy();
  assert.deepEqual([state(old.file), (await cards()).length], ['packed', 1]);
  await db.query(`UPDATE decisions SET answered_at = now() - interval '91 days'`);
  await tidy();
  assert.deepEqual([state(old.file), (await cards()).length], ['packed', 2]);
  await applyCeoAnswer(db, (await cards())[0], { rework: '说清楚一点' });
  await tidy();
  assert.deepEqual([state(old.file), (await cards()).length], ['packed', 2]);
  await db.query(`UPDATE decisions SET status = 'answered', answered_by = 'director', answer = '{"answers":{"Q1":{"option":"A"}}}'`);
  await tidy();
  assert.equal(state(old.file), 'packed', 'an agent cannot say yes to it');
});

test('a log is left alone when what the turn has done could not be kept, or when it belongs to nobody', async () => {
  const old = await turn(200);
  await tidy();
  await applyCeoAnswer(db, (await cards())[0], { answers: { Q1: { option: 'A' } } });
  await db.query('TRUNCATE turn_facts');
  await db.query(`ALTER TABLE turn_facts ADD CONSTRAINT refuse CHECK (facts IS NULL) NOT VALID`);
  const strange = join(runs, '999999-web.jsonl');
  writeFileSync(strange, LOG);
  const said = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await tidy(), { packed: 0, saved: 0, dropped: 0, freed: 0 });
  } finally {
    console.error = said;
    await db.query('ALTER TABLE turn_facts DROP CONSTRAINT refuse');
  }
  assert.deepEqual([state(old.file), state(strange)], ['packed', 'plain']);
  assert.deepEqual([(await tidy()).dropped, state(old.file), state(strange)], [1, 'gone', 'plain']);
});

test('one that cannot be compressed stays as it is, and one stopped half-way is done again', async () => {
  const a = await turn(40);
  mkdirSync(`${a.file}.gz.part`); // cannot be written to
  await assert.rejects(packLog(a.file));
  assert.equal(readFileSync(a.file, 'utf8'), LOG);

  const b = await turn(40, [], LOG.repeat(3));
  writeFileSync(`${b.file}.gz`, 'half a file'); // the computer went off
  assert.equal(await readLog(b.file), LOG.repeat(3), 'the original counts as long as it is there');
  const at = statSync(b.file).mtimeMs;
  const { before, after } = await packLog(b.file);
  assert.ok(after < before);
  assert.equal(await readLog(b.file), LOG.repeat(3));
  assert.ok(Math.abs(statSync(`${b.file}.gz`).mtimeMs - at) < 1000, 'as old as it was');
});

test('the scheduler does it by itself, unless the project has it switched off', async () => {
  const file = join(process.env.PROJECTS_DIR!, 'demo.yaml');
  const was = readFileSync(file, 'utf8');
  const old = await turn(40);
  const run = async () => {
    const s = new Scheduler(db, () => new FakeRuntime(`${base}/mcp`), { mcpUrl: `${base}/mcp`, tickMs: 20, checkMs: 1 });
    s.start();
    return s;
  };
  writeFileSync(file, `${was}context: { tidy_logs: false }\n`);
  let s = await run();
  await new Promise((r) => setTimeout(r, 300));
  await s.stop();
  assert.equal(state(old.file), 'plain');
  writeFileSync(file, was);
  s = await run();
  await waitFor(async () => state(old.file) === 'packed', 'the log to be compressed');
  await s.stop();
});
