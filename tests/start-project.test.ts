import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { gitIdentity, makeRemote, setupEnv, sh, textIn, waitFor, writeOrg } from './helpers.ts';

// A new project from the dashboard, step by step, over the same requests the page sends.

const dir = setupEnv();
const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { clearDrafts } = await import('../src/new-project.ts');
const { deployCommit, git } = await import('../src/git.ts');
const { recordRateLimit } = await import('../src/quota.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { listAgents, listProjects } = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const runtime = new FakeRuntime('http://127.0.0.1:1/mcp');
const scheduler = new Scheduler(db, () => runtime, { mcpUrl: 'http://127.0.0.1:1/mcp' }); // not started: it only looks round when asked to
const told: string[] = [];
runtime.run = async (req) => {
  told.push(req.prompt);
  return { sessionId: 'x', resultText: '', isError: false };
};
const server = createServer(createApp(db, scheduler));
let url = '';

const lead = (name: string, owns: string[]) => ({ name, title: 'Shop Lead', intro: 'Looks after the shop.', duties: ['Shop'], owns });
const asked: any[] = [];
runtime.ask = async (req) => {
  asked.push(req);
  const { project } = JSON.parse(req.prompt);
  const parts = project.parts?.map((p: any) => p.id) ?? [];
  return { data: { leads: [lead('shop', parts)], careful: parts.filter((p: string) => p.startsWith('pay')), why: 'One is enough.', grow: 'Add one when it grows.' }, costUsd: 0.02 };
};

async function call(path: string, body?: object): Promise<any> {
  const res = await fetch(`${url}/api${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  return { status: res.status, ...((await res.json()) as object) };
}
// first step and the look at it
async function look(kind: string, where: string): Promise<any> {
  const d = await call('/new-project', { kind, where });
  return d.status === 200 ? call(`/new-project/${d.id}`) : d;
}
const folder = (name: string) => {
  const at = join(dir, 'home', name);
  execFileSync('git', ['init', '-q', '-b', 'main', at]);
  for (const f of ['README.md', 'pay/card.ts', 'web/page.ts', 'package.json']) {
    mkdirSync(join(at, f, '..'), { recursive: true });
    writeFileSync(join(at, f), 'one\n');
  }
  sh(at, 'add', '-A');
  sh(at, ...gitIdentity, 'commit', '-qm', 'first');
  return at;
};
const agreed = (team: any, more: object = {}) => ({
  name: 'My Shop', language: 'en', goal: 'Sell things.\nQuickly.', careful: 'payments', pace: 'fast', protect: team.protect, kits: ['node'],
  team: { director: team.director, archivist: team.archivist, leads: team.leads }, ...more,
});
const nothingLeft = () => !existsSync(join(config.workspacesDir, '.new')) || readdirSync(join(config.workspacesDir, '.new')).length === 0;

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await scheduler.stop();
  server.close();
  await db.end();
});

test('a folder on this computer: look, team, off, and a release arrives in the folder', async () => {
  const at = folder('shop');
  const d = await look('folder', at);
  assert.equal(d.done, true);
  assert.deepEqual([d.name, d.folder, d.seen.files, d.kits], ['shop', true, 4, ['node']]);

  const team = await call(`/new-project/${d.id}/team`, { goal: 'Sell things', careful: 'payments', pace: 'fast', language: 'en' });
  assert.equal(team.by, 'model');
  assert.deepEqual([team.director.title, team.leads.length, team.protect], ['Director', 1, ['pay/**']]);
  assert.doesNotMatch(asked[0].prompt, /one\\n|card\.ts/, 'no file names and nothing out of the files');

  const wrong = await call(`/new-project/${d.id}/create`, agreed({ ...team, leads: [{ ...team.leads[0], name: 'director' }] }));
  assert.equal(wrong.status, 400);
  assert.equal((await listProjects(db)).length, 0, 'what is wrong with the team shows before anything is made');

  const made = await call(`/new-project/${d.id}/create`, agreed(team));
  assert.deepEqual([made.status, made.id, made.name], [200, 'My-Shop', 'My Shop']);
  const org = loadOrg('My-Shop');
  assert.deepEqual([org.language, org.goal, org.limits.max_concurrent_runs, org.limits.pause_at_weekly_utilization], ['en', 'Sell things.\nQuickly.', 3, 1]);
  assert.deepEqual(org.permissions, { access: 'project', release: 'ask' }, 'this project only, unless the CEO says otherwise');
  assert.deepEqual(org.protected_paths, ['.github/**', 'pay/**']);
  assert.deepEqual(org.allowed_bash, ['npm install:*', 'npm test:*', 'npm run:*']);
  assert.match(org.rules, /must never go wrong[\s\S]+payments/);
  assert.equal(org.leads[0].reports_to, 'director');
  assert.deepEqual((await listAgents(db, 'My-Shop')).map((a) => a.name).sort(), ['archivist', 'director', 'shop']);
  await waitFor(async () => told.find((p) => /First look at this project[\s\S]+Sell things[\s\S]+payments/.test(p)), 'the director to start on the first report');
  assert.ok(nothingLeft());
  assert.equal((await call(`/new-project/${d.id}/create`, agreed(team))).status, 400, 'once only');
  assert.match((await look('folder', at)).error, /My Shop/, 'and one team per project');

  // a release: the approved commit goes to main, and with it into the folder
  const tree = paths('My-Shop').worktree('shop');
  const change = async (text: string) => {
    writeFileSync(join(tree, 'web', 'page.ts'), text);
    await git(tree, ...gitIdentity, 'commit', '-qam', text.trim());
    return git(tree, 'rev-parse', 'HEAD');
  };
  await deployCommit(paths('My-Shop').repo, await change('two\n'), 'main');
  assert.equal(textIn(join(at, 'web', 'page.ts')), 'two\n');
  assert.equal(sh(at, 'status', '--porcelain'), '');
  assert.equal(execFileSync('git', ['config', '--local', '--list'], { cwd: at, encoding: 'utf8' }).includes('denycurrentbranch'), false, 'the settings of the folder stay as they are');

  // somebody is working in it: nothing of theirs is written over
  const next = await change('three\n');
  writeFileSync(join(at, 'README.md'), 'mine, not committed\n');
  await assert.rejects(deployCommit(paths('My-Shop').repo, next, 'main'), /没提交的改动/);
  assert.equal(readFileSync(join(at, 'README.md'), 'utf8'), 'mine, not committed\n');
  assert.equal(textIn(join(at, 'web', 'page.ts')), 'two\n');
  sh(at, 'checkout', '--', 'README.md');
  await deployCommit(paths('My-Shop').repo, next, 'main');
  assert.equal(textIn(join(at, 'web', 'page.ts')), 'three\n');
});

test('from scratch: an ordinary folder with a first commit, and the rules of the project the CEO comes from', async () => {
  makeRemote(join(dir, 'old'));
  writeOrg('old', join(dir, 'old', 'origin.git'));
  writeFileSync(join(config.projectsDir, 'old.yaml'), `${readFileSync(join(config.projectsDir, 'old.yaml'), 'utf8')}disabled_runtimes: [codex]\n`.replace('limits: {', 'limits: { pause_at_weekly_utilization: 0.95, by_runtime: { claude: { pause_at_utilization: 0.5 } },'));
  const d = await look('new', '我的网店');
  assert.deepEqual([d.done, d.isNew, d.seen, d.kits], [true, true, null, ['node', 'python']]);
  assert.ok(!existsSync(join(config.newProjectsDir, '我的网店')), 'nothing is made before the CEO agrees');
  const team = await call(`/new-project/${d.id}/team`, { goal: '卖东西', careful: '', pace: 'save', language: 'zh', like: 'old' });
  assert.deepEqual([team.director.title, team.leads[0].model], ['总监', 'sonnet']);
  const made = await call(`/new-project/${d.id}/create`, { ...agreed(team), name: '我的网店', language: 'zh', goal: '卖东西', careful: '', pace: 'save', like: 'old', access: 'listed' });
  assert.deepEqual([made.id, made.name], ['project-1', '我的网店']);
  const org = loadOrg('project-1');
  assert.deepEqual(org.permissions, { access: 'listed', release: 'ask' });
  assert.deepEqual([org.limits.max_concurrent_runs, org.limits.pause_at_weekly_utilization, org.limits.by_runtime.claude?.pause_at_utilization, org.disabled_runtimes], [1, 0.95, 0.5, ['codex']]);
  const at = join(config.newProjectsDir, '我的网店');
  assert.match(readFileSync(join(at, 'README.md'), 'utf8'), /# 我的网店\n\n卖东西/);
  assert.equal(sh(at, 'log', '--format=%s', 'main'), '项目开始');
  assert.match((await look('new', '我的网店')).error, /已经有东西/);
  // what has no package.json of its own does not go by that of Cast, above it
  const theirs = paths('project-1').worktree(org.leads[0].name);
  writeFileSync(join(config.workspacesDir, 'package.json'), '{ "type": "module" }');
  writeFileSync(join(theirs, 'old.js'), 'console.log(typeof require("node:fs").readFileSync)');
  assert.equal(execFileSync(process.execPath, ['old.js'], { cwd: theirs, encoding: 'utf8' }).trim(), 'function');
  rmSync(join(theirs, 'old.js'));

  // the same in a folder that was made while choosing where
  mkdirSync(join(dir, 'home'), { recursive: true });
  const { path } = await call('/folders', { at: join(dir, 'home'), name: 'blog' });
  const b = await look('folder', path);
  assert.deepEqual([b.isNew, b.name], [true, 'blog']);
  writeFileSync(join(path, 'mine.txt'), 'x');
  assert.match((await call(`/new-project/${b.id}/create`, { ...agreed(team), name: 'blog' })).error, /已经有东西/);
  assert.deepEqual(readdirSync(path), ['mine.txt']);
  rmSync(join(path, 'mine.txt'));
  const again = await look('folder', path);
  assert.equal((await call(`/new-project/${again.id}/create`, { ...agreed(team), name: 'blog' })).id, 'blog');
  assert.equal(sh(path, 'log', '--format=%an', '--name-only', 'main').includes('README.md'), true);
  assert.deepEqual(Object.values<any>(await call('/overview')).find((p) => p?.id === 'blog').place.name, 'blog');
});

test('without quota the smallest ready-made team comes at once', async () => {
  const full = { status: 'rejected', sevenDay: { utilization: 1, resetsAt: new Date(Date.now() + 86400e3) } } as any;
  await recordRateLimit(db, 'claude', full);
  const d = await look('folder', folder('later'));
  assert.equal((await call(`/new-project/${d.id}/team`, { language: 'en' })).by, 'model', 'the next subscription answers instead');
  await recordRateLimit(db, 'codex', full);
  const before = asked.length;
  const team = await call(`/new-project/${d.id}/team`, { language: 'en' });
  assert.deepEqual([team.by, team.because, team.leads.length, asked.length], ['template', 'quota', 1, before]);
  // the ready-made team goes through as well, its names in both languages
  assert.equal((await call(`/new-project/${d.id}/create`, agreed(team, { name: 'Later' }))).id, 'Later');
});

test('with one tool only, whichever it is, a project comes about as with any other', async () => {
  const { noteAccount } = await import('../src/subscriptions.ts');
  const { parse } = await import('yaml');
  await db.query('DELETE FROM runtime_quota');
  const account = (loggedIn: boolean) => ({ installed: loggedIn, loggedIn, plan: null });
  const here = (id: string | null) => ['claude', 'codex'].forEach((x) => noteAccount(x, account(x === id)));
  try {
    here('codex');
    const d = await look('folder', folder('only-codex'));
    const team = await call(`/new-project/${d.id}/team`, { language: 'en' });
    assert.deepEqual([team.by, team.archivist.runtime, team.archivist.model, team.leads[0].runtime], ['model', 'codex', null, 'codex']);
    assert.deepEqual(team.subscriptions.map((s: any) => [s.id, s.ready]), [['claude', false], ['codex', true]]);
    const made = await call(`/new-project/${d.id}/create`, agreed(team, { name: 'only-codex' }));
    const { director, archivist, leads } = parse(readFileSync(join(config.projectsDir, `${made.id}.yaml`), 'utf8'));
    assert.deepEqual([director.runtime, archivist.runtime, leads[0].runtime, leads[0].worker], [undefined, 'codex', 'codex', { runtime: 'codex' }]);

    here(null);
    const none = await look('folder', folder('nobody-yet'));
    const ready = await call(`/new-project/${none.id}/team`, { language: 'en' });
    assert.deepEqual([ready.by, ready.because], ['template', 'nobody'], 'it says what is missing, and the project can be made all the same');
  } finally {
    here('claude');
  }
});

test('what cannot work is said in the first step, in both languages', async () => {
  const at = join(dir, 'home', 'old-name');
  execFileSync('git', ['init', '-q', '-b', 'master', at]);
  const empty = await look('folder', at);
  assert.match(`${empty.error} ${empty.en}`, /空的[\s\S]+nothing in this project/);
  sh(at, ...gitIdentity, 'commit', '-qm', 'x', '--allow-empty');
  const master = await look('folder', at);
  assert.match(master.error, /git branch -m master main/);
  const gone = await look('repo', 'https://127.0.0.1:1/you/shop');
  assert.match(gone.error, /连不上/);
  assert.match((await look('repo', 'ext::sh -c id')).en, /not the address/);
  assert.equal((await call('/new-project/not-there')).status, 400);
  await new Promise((r) => setTimeout(r, 50));
  clearDrafts();
  assert.ok(nothingLeft());
});

test('when setting up fails half way, nothing of it stays', async () => {
  const at = folder('half');
  const d = await look('folder', at);
  const { leads, director, archivist } = await call(`/new-project/${d.id}/team`, { language: 'en' });
  // a branch in the way of the lead's own
  sh(join(config.workspacesDir, '.new', d.id, 'repo'), 'branch', 'coord');
  const made = await call(`/new-project/${d.id}/create`, agreed({ leads, director, archivist, protect: [] }, { name: 'Half' }));
  assert.equal(made.status, 400);
  assert.ok(!existsSync(join(config.projectsDir, 'Half.yaml')) && !existsSync(paths('Half').base) && nothingLeft());
  assert.ok(!(await listProjects(db)).some((p) => p.id === 'Half'));
  assert.equal(textIn(join(at, 'README.md')), 'one\n');
});
