import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { gitIdentity, makeRemote, setupEnv, sh, stopped, textIn, waitFor } from './helpers.ts';

// The branch of a project is changed: the whole team goes along, and what is not live waits where it was made.
const dir = setupEnv();
const remote = makeRemote(dir);
const seed = join(dir, 'seed');
const file = join(process.env.PROJECTS_DIR!, 'demo.yaml');
writeFileSync(file, `id: demo # the shop
name: demo
repo: ${JSON.stringify(remote)}
review: { enabled: false }
limits: { max_concurrent_runs: 3, run_timeout_minutes: 1, max_turns_per_run: 5 }
director: { title: 总监 }
leads:
  - { name: web, title: 前端主任 }
  - { name: ui, title: 界面组长, reports_to: web }
`);
sh(seed, 'checkout', '-q', '-b', 'dev');
writeFileSync(join(seed, 'dev.txt'), 'only on dev\n');
sh(seed, 'add', '.');
sh(seed, ...gitIdentity, 'commit', '-qm', 'dev begins');
sh(seed, 'push', '-q', 'origin', 'dev', 'dev:feature/a', 'dev:coord/web-old');

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, parseOrg, paths } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const { applyCeoAnswer } = await import('../src/actions.ts');
const { renderRole } = await import('../src/prompts.ts');
const { addWorkerWorktree, workerBranch, workerDir } = await import('../src/workers.ts');
const { shelveBranch } = await import('../src/org-code.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let base = '';
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;
const clients: Client[] = [];
const at = (who: string) => paths('demo').worktree(who);
const { repo } = paths('demo');
const agent = async (who: string) => (await store.getAgentByName(db, 'demo', who))!;
const call = async (path: string, body?: unknown): Promise<any> => {
  const r = await fetch(`${base}/api${path}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const go = (to: string) => call('/projects/demo/branch', { to });
// and waits for whoever is still at work, as the page does
const change = async (to: string) => {
  const r = await go(to);
  if (r.status === 200) await waitFor(async () => !scheduler.movingTo('demo'), `the change to ${to}`);
  return { status: r.status, current: loadOrg('demo').branch };
};
const commit = (who: string, name: string, text = `${name}\n`) => {
  writeFileSync(join(at(who), name), text);
  sh(at(who), 'add', name);
  sh(at(who), ...gitIdentity, 'commit', '-qm', `${who}: ${name}`);
  return sh(at(who), 'rev-parse', 'HEAD');
};
const has = (who: string, ...names: string[]) => names.map((n) => existsSync(join(at(who), n)));
const tool = async (who: string, name: string, args: object = {}): Promise<{ text: string; isError: boolean }> => {
  const c = new Client({ name: who, version: '0' });
  clients.push(c);
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${(await agent(who)).token}` } } }));
  const r: any = await c.callTool({ name, arguments: args as any });
  return { text: r.content[0].text, isError: Boolean(r.isError) };
};
const told = async (who: string) => (await db.query(`SELECT body FROM messages WHERE to_agent = $1 AND kind = 'system' ORDER BY id DESC LIMIT 1`, [(await agent(who)).id])).rows[0]?.body ?? '';
const lines = async () => (await db.query(`SELECT payload FROM talk WHERE project_id = 'demo' AND payload->>'what' = 'branch' ORDER BY id`)).rows.map((r) => r.payload);

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake = new FakeRuntime(`${base}/mcp`);
  scheduler = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 60 });
  server.on('request', createApp(db, scheduler));
  scheduler.start();
});
after(async () => {
  for (const c of clients) await c.close().catch(() => undefined);
  await scheduler.stop();
  server.close();
  await db.end();
});

test('the branches there are, without those of the agents', async () => {
  const { current, list } = await call('/projects/demo/branches');
  assert.deepEqual([current, list[0], [...list].sort()], ['main', 'main', ['dev', 'feature/a', 'main']]);
  for (const to of ['nowhere', 'coord/web-old', '--force', '../x', '', null]) assert.equal((await go(to as string)).status, 400, String(to));
  assert.equal(loadOrg('demo').branch, 'main');
  for (const bad of ['-x', 'a b', 'a..b', 'x.lock', 'coord/web']) assert.throws(() => parseOrg(`{ id: a, name: a, repo: /a, branch: ${JSON.stringify(bad)}, director: {} }`), bad);
});

test('everybody goes along, and what is not live is there again on the way back', async () => {
  commit('director', 'plan.txt');
  const webs = commit('web', 'menu.txt');
  sh(at('ui'), 'rebase', '-q', '--onto', webs, 'coord/ui');
  sh(repo, 'update-ref', 'refs/coord/base/ui', webs);
  const uis = commit('ui', 'button.txt');
  writeFileSync(join(at('ui'), 'half.txt'), 'not committed\n');
  writeFileSync(join(at('ui'), 'README.md'), 'changed, not committed\n');
  writeFileSync(join(at('ui'), '.env'), 'KEY=secret\n');
  // a sub agent is done, and nobody has merged it
  const web = await agent('web');
  const w = 900;
  const branch = workerBranch('web', w);
  const its = workerDir(paths('demo').base, w);
  await addWorkerWorktree(repo, its, branch, 'coord/web');
  writeFileSync(join(its, 'icon.txt'), 'icon\n');
  sh(its, 'add', '.');
  sh(its, ...gitIdentity, 'commit', '-qm', 'icon');
  await db.query(
    `INSERT INTO workers (id, project_id, lead_id, purpose, runtime, title, spec, branch, worktree, status, finished_at, result) VALUES ($1, 'demo', $2, 'task', 'claude', 'icons', $3, $4, $5, 'done', now(), '{}')`,
    [w, web.id, { base_branch: 'coord/web', write: true }, branch, its],
  );

  assert.deepEqual(await change('dev'), { status: 200, current: 'dev' });
  assert.match(readFileSync(file, 'utf8'), /^id: demo # the shop\n[\s\S]*\nbranch: dev\n$/);
  for (const who of ['director', 'web', 'ui']) {
    assert.deepEqual(has(who, 'dev.txt', 'plan.txt', 'menu.txt', 'button.txt', 'half.txt'), [true, false, false, false, false], who);
    assert.equal(sh(at(who), 'rev-parse', 'HEAD', '--abbrev-ref', 'HEAD').split('\n')[1], `coord/${who}`);
    assert.equal(sh(at(who), 'rev-parse', 'HEAD'), sh(repo, 'rev-parse', 'origin/dev'));
  }
  assert.equal(readFileSync(join(at('ui'), '.env'), 'utf8'), 'KEY=secret\n', 'what is kept from the agents stays where it is, and in no commit');
  assert.equal(sh(repo, 'log', '--all', '--format=%h', '--', '.env'), '');
  assert.match(await told('web'), /从 main 换成了 dev。以后的工作从 origin\/dev 开始，上线也到 dev[\s\S]*（1 个提交）原样存着[\s\S]*#\d+ icons/);
  assert.match(await told('ui'), /（1 个提交，和没提交的改动）原样存着/);
  assert.match(renderRole(web, loadOrg('demo')), /git rebase origin\/dev/);
  assert.doesNotMatch(renderRole(web, loadOrg('demo')), /origin\/main|推送 main/);
  assert.deepEqual(await lines(), [{ what: 'branch', from: 'main', to: 'dev' }]);

  // on the other branch: only what the sub agent has made itself comes over
  const merged = await tool('web', 'merge_worker', { worker_id: w });
  assert.equal(merged.isError, false, merged.text);
  assert.deepEqual(has('web', 'icon.txt', 'menu.txt'), [true, false]);

  assert.equal((await change('main')).current, 'main');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /^branch:/m);
  assert.deepEqual(has('director', 'plan.txt', 'dev.txt'), [true, false]);
  assert.deepEqual([sh(at('web'), 'rev-parse', 'HEAD'), sh(at('ui'), 'rev-parse', 'HEAD'), sh(repo, 'rev-parse', 'refs/coord/base/ui')], [webs, uis, webs]);
  assert.deepEqual([textIn(join(at('ui'), 'half.txt')), textIn(join(at('ui'), 'README.md'))], ['not committed\n', 'changed, not committed\n']);
  assert.equal(sh(at('ui'), 'status', '--porcelain').split('\n').map((l) => l.trim().split(' ').at(-1)).sort().join(), '.env,README.md,half.txt', 'not committed then, not committed now');
  assert.match(await told('ui'), /你上次留在 main 上的工作已经恢复/);
  assert.deepEqual(sh(repo, 'for-each-ref', '--format=%(refname)', 'refs/coord/aside/main'), '');
  assert.match(sh(repo, 'for-each-ref', '--format=%(refname)', 'refs/coord/aside/dev'), /aside\/dev\/web\/head/, 'the icon waits on dev');
});

test('releases go to that branch, and are undone where they went', async () => {
  await change('dev');
  assert.deepEqual(has('web', 'icon.txt'), [true], 'there again');
  const from = sh(remote, 'rev-parse', 'main');
  assert.equal((await tool('web', 'push_branch')).isError, false);
  const asked = await tool('web', 'request_deploy', { summary: '图标', test_result: '通过', rollback: 'revert' });
  assert.equal(asked.isError, false, asked.text);
  const card = (await db.query(`SELECT * FROM decisions WHERE kind = 'deploy' ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.deepEqual([card.title, card.action.into], ['部署 coord/web → dev', 'dev']);

  const no = await go('main');
  assert.deepEqual([no.status, no.error, no.en], [400, `还有上线决策卡没有处理（#${card.id}），请先处理再换分支`, `A release is still waiting for your answer (#${card.id}). Answer it first, then change the branch`]);
  await applyCeoAnswer(db, card, { answers: { deploy: { option: 'go' } } } as never);
  const live = sh(at('web'), 'rev-parse', 'HEAD');
  assert.deepEqual([sh(remote, 'rev-parse', 'dev'), sh(remote, 'rev-parse', 'main')], [live, from], 'main has not moved');

  await change('main');
  assert.equal((await call(`/projects/demo/changes/d${card.id}/undo`, {})).status, 200);
  assert.deepEqual([sh(remote, 'rev-parse', 'main'), sh(remote, 'rev-parse', 'dev^')], [from, live]);
});

test('whoever is at work finishes first, nobody starts meanwhile, and it can be taken back', async () => {
  const [web, ui] = [await agent('web'), await agent('ui')];
  let end = () => {};
  const until = new Promise<void>((r) => (end = r));
  const began: string[] = [];
  await waitFor(async () => !(await db.query('SELECT 1 FROM agents WHERE wake_requested_at <= now()')).rowCount && !scheduler.status().running, 'quiet');
  fake.handlers.set('web', async (_t, req) => {
    began.push('web');
    await Promise.race([until, stopped(req.signal)]);
  });
  fake.handlers.set('ui', async () => void began.push('ui'));
  await store.requestWake(db, web.id, 'x');
  await waitFor(async () => began.includes('web'), 'web is at work');

  assert.deepEqual(await go('dev'), { status: 200, current: 'main', moving: { to: 'dev', waits: 1 } });
  await store.requestWake(db, ui.id, 'x');
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual([began, loadOrg('demo').branch], [['web'], 'main']);
  assert.deepEqual(await go('main'), { status: 200, current: 'main', moving: null }, 'taken back');
  await waitFor(async () => began.includes('ui'), 'the others go on');

  await go('dev');
  end();
  await waitFor(async () => loadOrg('demo').branch === 'dev' && !scheduler.movingTo('demo'), 'the change');
  assert.equal(sh(at('web'), 'rev-parse', 'HEAD'), sh(repo, 'rev-parse', 'coord/web'));
  await change('main');
});

test('where it cannot be done, everybody stays as they were', async () => {
  writeFileSync(join(at('web'), 'mine.txt'), 'not committed\n');
  writeFileSync(join(at('ui'), '.env.local'), 'KEY=secret\n'); // in no commit, and in the way of a file of the other branch
  sh(seed, 'checkout', '-q', '-B', 'bad', 'dev');
  writeFileSync(join(seed, '.env.local'), 'example\n');
  sh(seed, 'add', '-f', '.');
  sh(seed, ...gitIdentity, 'commit', '-qm', 'in the way');
  sh(seed, 'push', '-q', 'origin', 'bad');
  assert.ok((await call('/projects/demo/branches')).list.includes('bad'));
  const before = ['director', 'web', 'ui'].map((who) => sh(at(who), 'rev-parse', 'HEAD'));
  assert.deepEqual(await change('bad'), { status: 200, current: 'main' });
  assert.deepEqual(['director', 'web', 'ui'].map((who) => sh(at(who), 'rev-parse', 'HEAD')), before);
  assert.deepEqual([textIn(join(at('web'), 'mine.txt')), readFileSync(join(at('ui'), '.env.local'), 'utf8')], ['not committed\n', 'KEY=secret\n']);
  assert.match((await lines()).at(-1).error.zh, /\.env\.local/);
  assert.equal(sh(repo, 'for-each-ref', 'refs/coord/aside/main'), '');

  // in the middle of a merge: that has to be finished first
  sh(at('web'), 'checkout', '-q', '--detach');
  await change('dev');
  assert.match((await lines()).at(-1).error.zh, /前端主任正在处理合并/);
  sh(at('web'), 'checkout', '-q', 'coord/web');
});

test('somebody leaves: what they had put aside on another branch is kept, too', async () => {
  await change('dev');
  commit('ui', 'late.txt');
  await change('main');
  const left = (await shelveBranch('demo', loadOrg('demo'), 'ui'))!;
  assert.match(sh(repo, 'show', '--stat', '--format=%s', `${left.branch}-on-dev`), /ui: late\.txt/);
  assert.equal(sh(repo, 'for-each-ref', '--format=%(refname)', 'refs/coord/aside/dev').includes('/ui/'), false);
});
