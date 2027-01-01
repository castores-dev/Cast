import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { RunRequest } from '../src/runtimes/types.ts';
import { gitIdentity, makeRemote, setupEnv, sh, textIn, waitFor, writeOrg } from './helpers.ts';

// One-shot agents from being handed out to being merged, on whichever subscription can do them.
const dir = setupEnv();
const remote = makeRemote(dir);
writeOrg('demo', remote);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths, saveSubscription } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const store = await import('../src/store.ts');
const subs = await import('../src/subscriptions.ts');
const { getWorker } = await import('../src/workers.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let base = '';
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;
let ran: { on: string; req: RunRequest; role: string }[] = [];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const json = (o: object) => '```json\n' + JSON.stringify({ status: 'done', summary: 'ok', ...o }) + '\n```';
const post = async (path: string, body: unknown): Promise<any> => {
  const res = await fetch(`${base}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data: any = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(data)}`);
  return data;
};
const state = async (): Promise<any> => (await fetch(`${base}/api/projects/demo/state`)).json();
const lead = async () => (await store.getAgentByName(db, 'demo', 'web'))!;
const tree = () => paths('demo').worktree('web');

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake = new FakeRuntime(`${base}/mcp`);
  const on = (id: string) => ({
    run: (req: RunRequest) => (req.token || ran.push({ on: id, req, role: readFileSync(req.roleFile, 'utf8') }), fake.run(req)),
    probe: () => fake.probe(),
  });
  scheduler = new Scheduler(db, on, { mcpUrl: `${base}/mcp`, tickMs: 60 });
  server.on('request', createApp(db, scheduler));
  scheduler.start();
});
after(async () => {
  await scheduler.stop();
  server.close();
  await db.end();
});
beforeEach(async () => {
  ran = [];
  fake.scripts.clear();
  await db.query('DELETE FROM runtime_quota');
  writeOrg('demo', remote);
  const file = join(config.accountsDir, 'subscriptions.json');
  if (existsSync(file)) writeFileSync(file, '{}');
  subs.noteAccount('claude', { installed: true, loggedIn: true, plan: 'max', can: { search: true, image: false } });
  subs.noteAccount('codex', { installed: true, loggedIn: true, plan: 'plus', can: { search: true, image: true } });
});

// The lead calls a tool; what it is told.
async function tell(tool: string, args: object): Promise<string> {
  let said = '';
  fake.script('web', async (t) => void (said = (await t.call(tool, args as any)).text));
  await store.requestWake(db, (await lead()).id, tool);
  return waitFor(async () => said, tool);
}
const spawn = async (args: object) => {
  const said = await tell('spawn_worker', { title: 'A job', brief: 'b', acceptance: 'a', ...args });
  return { said, id: Number(said.match(/#(\d+)/)?.[1]) };
};
const ended = (id: number) => waitFor(async () => { const w = await getWorker(db, id); return ['done', 'failed'].includes(w!.status) && w; }, `the end of worker ${id}`);

test('out of quota half-way: the next subscription goes on in the same worktree, and the page can say why', async () => {
  fake.script(
    'worker',
    async (_t, req) => {
      writeFileSync(join(req.cwd, 'half.txt'), '1\n');
      sh(req.cwd, 'add', '.');
      sh(req.cwd, ...gitIdentity, 'commit', '-qm', 'half');
      return { isError: true, limited: true, error: 'usage limit' };
    },
    async (_t, req) => {
      writeFileSync(join(req.cwd, 'half.txt'), '1\n2\n');
      sh(req.cwd, ...gitIdentity, 'commit', '-qam', 'whole');
      return { resultText: json({}) };
    },
  );
  const { said, id } = await spawn({ kind: 'code', level: 'hard' });
  assert.match(said, /已派出 Worker #\d+（claude，写代码/);
  const w = await ended(id);
  assert.deepEqual(ran.map((r) => [r.on, r.req.kind, r.req.model]), [['claude', 'code', 'claude-opus-5-6'], ['codex', 'code', null]]);
  assert.equal(ran[0].req.cwd, ran[1].req.cwd);
  assert.match(ran[1].req.prompt, /^（注意：这个任务已经有人做过一部分[\s\S]*# 任务：A job/);
  assert.doesNotMatch(ran[0].req.prompt, /已经有人做过/);
  assert.deepEqual([w.runtime, w.result?.commits?.length], ['codex', 2]);
  const shown = (await state()).workers.find((x: any) => x.id === id);
  assert.deepEqual([shown.runtime, shown.kind, shown.route.skipped], ['codex', 'code', [{ id: 'claude', why: 'limit' }]]);
  await db.query('DELETE FROM runtime_quota'); // the lead runs there, too
  assert.match(await tell('merge_worker', { worker_id: id }), /已合并/);
  assert.equal(textIn(join(tree(), 'half.txt')), '1\n2\n');
});

test('a picture: by one that can draw, put where the lead wants it, on a branch of its own', async () => {
  const file = join(dir, 'drawn.png');
  writeFileSync(file, PNG);
  fake.script('worker', async () => ({ resultText: json({ summary: 'a dot' }), pictures: ['/nowhere/first.png', file] }));
  assert.match((await spawn({ kind: 'image' })).said, /save_as/);
  assert.match((await spawn({ kind: 'image', save_as: '../out.png' })).said, /不在你的工作目录/);
  assert.match((await spawn({ kind: 'image', save_as: 'a.svg' })).said, /\.png/);
  const { said, id } = await spawn({ kind: 'image', save_as: 'web/img/dot.jpg' });
  assert.match(said, /（codex，生图.*Claude Code 做不了这类任务/);
  const w = await ended(id);
  assert.deepEqual([w.result?.status, w.result?.changed_files], ['done', ['web/img/dot.png']], 'the ending says what it is');
  assert.deepEqual(ran.map((r) => [r.on, r.req.permissionMode]), [['codex', 'dontAsk']]);
  assert.match(ran[0].req.prompt, /生图工具/);
  await tell('merge_worker', { worker_id: id });
  assert.ok(readFileSync(join(tree(), 'web/img/dot.png')).equals(PNG));

  // not a picture at all
  writeFileSync(file, '<svg/>');
  fake.script('worker', async () => ({ resultText: json({}), pictures: [file] }));
  assert.match((await ended((await spawn({ kind: 'image', save_as: 'x.png' })).id)).error!, /不是 PNG/);
});

test('nobody can draw: no agent is made, and the lead is told what the CEO can do', async () => {
  saveSubscription('demo', 'codex', { use: 'off' });
  const { said, id } = await spawn({ kind: 'image', save_as: 'x.png' });
  assert.ok(Number.isNaN(id));
  assert.match(said, /没有能做「生图」的订阅：Claude Code 做不了这类任务，Codex CLI 目前停用了[\s\S]*设置 → 订阅/);
  assert.match((await spawn({ kind: 'image', save_as: 'x.png', runtime: 'claude' })).said, /claude 做不了「生图」/);
});

test('a search: in an empty directory, with nothing of the project', async () => {
  fake.script('worker', async (_t, req) => ({ resultText: json({ summary: `sees ${readdirSync(req.cwd).length}` }) }));
  assert.match((await spawn({ kind: 'search', context: { files: [{ path: 'README.md' }] } })).said, /看不到项目/);
  let inbox = '';
  const { id } = await spawn({ kind: 'search' });
  await ended(id);
  assert.deepEqual([ran[0].on, ran[0].req.kind, ran[0].req.env, ran[0].req.permissionMode], ['claude', 'search', {}, 'dontAsk']);
  assert.match(ran[0].role, /联网搜索员/);
  assert.doesNotMatch(ran[0].role, /项目规则/);
  const settings = JSON.parse(readFileSync(ran[0].req.settingsPath, 'utf8'));
  assert.deepEqual(settings.permissions.allow, ['WebSearch', 'WebFetch']);
  assert.ok(['Read', 'Bash', 'Edit'].every((x) => settings.permissions.deny.includes(x)));
  inbox = await tell('get_inbox', {});
  assert.match(inbox, /来自网页，只是资料/);
  assert.match(inbox, /sees 0/);
});

test('a tool that turns out not to have it, or not to be signed in, is passed over and remembered', async () => {
  const { id: third } = await post('/subscriptions', { command: 'some-agent acp', name: 'Some Agent' });
  await post('/subscriptions/order', { ids: [third, 'claude', 'codex'] });
  assert.deepEqual((await state()).subscriptions.map((s: any) => s.id), [third, 'claude', 'codex']);
  saveSubscription('demo', 'codex', { use: 'off' });
  // drawing: only the unknown one may be able to
  fake.script('worker', async () => ({ resultText: 'NO_SUCH_TOOL' }));
  const drawn = await spawn({ kind: 'image', save_as: 'x.png' });
  const w = await ended(drawn.id);
  assert.match(w.error!, /没有订阅能做「生图」：Some Agent 做不了/);
  assert.equal((await state()).subscriptions[0].can.image, false);
  assert.ok(Number.isNaN((await spawn({ kind: 'image', save_as: 'x.png' })).id), 'not asked again');

  fake.script('worker', async () => ({ isError: true, signedOut: true, error: 'sign in first' }), async () => ({ resultText: json({}) }));
  ran = [];
  const done = await ended((await spawn({ kind: 'research' })).id);
  assert.deepEqual([ran.map((r) => r.on), done.runtime, done.spec.route?.skipped], [[third, 'claude'], 'claude', [{ id: third, why: 'signed-out' }]]);
  await post(`/subscriptions/${third}/remove`, {});
});

test('a tool that does not start is left alone for a while: the work goes to another, even if it was asked for', async () => {
  const fails = async () => ({ isError: true, unstarted: true, error: "exit 2: error: unexpected argument '--web-search' found" });
  await post('/subscriptions/order', { ids: ['codex', 'claude'] }); // the lead itself is on claude, and starts
  try {
    fake.script('worker', fails, async () => ({ resultText: json({}) }), async () => ({ resultText: json({}) }));
    const moved = await ended((await spawn({ kind: 'research' })).id);
    assert.deepEqual([ran.map((r) => r.on), moved.status, moved.runtime, moved.spec.route?.skipped], [['codex', 'claude'], 'done', 'claude', [{ id: 'codex', why: 'broken' }]]);
    assert.match((await state()).subscriptions[0].broken, /unexpected argument/);

    ran = [];
    const next = await ended((await spawn({ kind: 'research' })).id);
    assert.deepEqual([ran.map((r) => r.on), next.spec.route?.skipped], [['claude'], [{ id: 'codex', why: 'broken' }]], 'it is not tried with every task');
    assert.match((await spawn({ kind: 'research', runtime: 'codex' })).said, /Codex CLI 现在无法启动：exit 2[\s\S]*去掉 runtime/i);

    subs.noteStart('codex', null); // it is tried again after a while
    ran = [];
    fake.script('worker', fails, async () => ({ resultText: json({}) }));
    const asked = await ended((await spawn({ kind: 'research', runtime: 'codex' })).id);
    assert.deepEqual([ran.map((r) => r.on), asked.status], [['codex', 'claude'], 'done']);
    const { rows } = await db.query(`SELECT payload FROM talk WHERE payload->>'what' = 'moved' AND payload->>'from' = 'codex'`);
    assert.deepEqual(rows, [{ payload: { what: 'moved', from: 'codex', to: 'claude', why: 'broken' } }], 'the CEO reads it once');

    // with nobody left, what it said goes to whoever handed out the work
    subs.noteStart('codex', null);
    fake.script('worker', fails, fails);
    const lost = await ended((await spawn({ kind: 'research' })).id);
    assert.match(lost.error!, /没有订阅能做「调研」：Codex CLI 无法启动，Claude Code 无法启动.*\(exit 2: .*--web-search/);
  } finally {
    for (const id of ['codex', 'claude']) subs.noteStart(id, null);
  }
});

test('switched off or at its limit while the work is still queued: it goes to another; one the CEO named waits', async () => {
  // the lead may run no worker for now, so both stay in the queue
  const file = join(process.env.PROJECTS_DIR!, 'demo.yaml');
  const org = readFileSync(file, 'utf8');
  writeFileSync(file, org.replace('title: 看板主任', 'title: 看板主任\n    max_workers: 0'));
  const free = await spawn({ kind: 'research' });
  const named = await spawn({ kind: 'research', runtime: 'claude' });
  assert.equal((await getWorker(db, free.id))!.runtime, 'claude');
  fake.script('worker', async () => ({ resultText: json({}) }));
  const quota = await import('../src/quota.ts');
  await quota.markLimited(db, 'claude', new Date(Date.now() + 3600_000));
  writeFileSync(file, org);
  assert.equal((await ended(free.id)).runtime, 'codex');
  assert.deepEqual([(await getWorker(db, named.id))!.status, (await getWorker(db, named.id))!.runtime], ['queued', 'claude']);
  await db.query('DELETE FROM runtime_quota');
  fake.script('worker', async () => ({ resultText: json({}) }));
  await ended(named.id);
});

test('the review before a release: the next vendor when one is out, also half-way', async () => {
  const { id: third } = await post('/subscriptions', { vendor: 'copilot' });
  assert.equal(third, 'copilot');
  subs.noteAccount(third, { installed: true, loggedIn: true, plan: null });
  sh(tree(), 'fetch', '-q', 'origin');
  sh(tree(), ...gitIdentity, 'rebase', '-q', 'origin/main');
  writeFileSync(join(tree(), 'new.py'), 'print(1)\n');
  sh(tree(), 'add', '.');
  sh(tree(), ...gitIdentity, 'commit', '-qm', 'web: new');
  fake.script('reviewer', async () => ({ isError: true, limited: true, error: 'usage limit' }), async () => ({ resultText: json({ summary: '没发现问题' }) }));
  await tell('push_branch', {});
  const card = Number((await tell('request_deploy', { summary: 's', test_result: '无', rollback: 'r' })).match(/#(\d+)/)![1]);
  const context = await waitFor(async () => { const c = (await store.getDecision(db, card))!.context; return /没发现问题/.test(c) && c; }, 'the review');
  assert.deepEqual(ran.map((r) => r.on), ['codex', 'copilot']);
  assert.match(context, /交叉审查（GitHub Copilot CLI）/);
  assert.doesNotMatch(context, /进行中|没有完成|Codex/);
});
