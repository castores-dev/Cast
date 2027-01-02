import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { gitIdentity, setupEnv, sh, waitFor } from './helpers.ts';

// The way of a newcomer, on every system: a project from nothing, a page in it, and a preview that works the first time.
// The CEO is only asked to look at a page that has been opened as it is; and a command that a project does not let its
// agents run is allowed with one press.

const dir = setupEnv();
const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { loadOrg, paths, savePermissions } = await import('../src/project.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { riskOf } = await import('../src/ask-permission.ts');
const { holdOf, isListed } = await import('../src/preview/check.ts');
const { Previews } = await import('../src/preview/index.ts');
const { canShoot } = await import('../src/preview/screenshot.ts');
const { lengthOf } = await import('../src/tools.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const runtime = new FakeRuntime('http://127.0.0.1:1/mcp');
const scheduler = new Scheduler(db, () => runtime, { mcpUrl: 'http://127.0.0.1:1/mcp' }); // not started: the test is the agent
runtime.ask = async () => ({ data: { leads: [{ name: 'web', title: '页面主任', intro: '负责页面', duties: ['页面'], owns: [] }], careful: [], why: '', grow: '' }, costUsd: 0 });
const server = createServer();
const clients: Client[] = [];
let previews: InstanceType<typeof Previews>;
let url = '';
let id = '';
let tree = '';
let agent: InstanceType<typeof Client>;

async function api(path: string, body?: object): Promise<any> {
  const res = await fetch(`${url}/api${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', origin: url }, body: JSON.stringify(body) } : {});
  return res.json();
}
async function connected(): Promise<Client> {
  const { token } = await store.getDirector(db, id);
  const c = new Client({ name: 'director', version: '0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  clients.push(c);
  return c;
}
async function use(tool: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const r: any = await agent.callTool({ name: tool, arguments: args }, undefined, { timeout: 120_000 });
  return { text: r.content[0].text, isError: Boolean(r.isError) };
}
const put = (file: string, text: string) => writeFileSync(join(tree, file), text);
const commit = (message: string) => {
  sh(tree, 'add', '-A');
  sh(tree, ...gitIdentity, 'commit', '-qm', message);
};
const page = (script = '') => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Me</title></head><body><h1>Hello</h1><script>${script}</script></body></html>`;

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  url = `http://127.0.0.1:${port}`;
  previews = new Previews(db, { dashboard: port });
  server.on('request', createApp(db, scheduler, undefined, { previews }));
});
after(async () => {
  await Promise.all([scheduler.stop(), previews.stopAll(), ...clients.map((c) => c.close())]);
  server.closeAllConnections();
  server.close();
  await db.end();
});

test('from nothing to a page that the CEO can look at', async () => {
  mkdirSync(join(dir, 'home'), { recursive: true });
  const draft = await api('/new-project', { kind: 'new', where: 'My Page' });
  await api(`/new-project/${draft.id}`);
  const team = await api(`/new-project/${draft.id}/team`, { goal: '单页个人主页', careful: '', pace: 'fast', language: 'zh' });
  const made = await api(`/new-project/${draft.id}/create`, { name: 'My Page', language: 'zh', goal: '单页个人主页', pace: 'fast', protect: [], kits: [], team: { director: team.director, archivist: team.archivist, leads: team.leads } });
  id = made.id;
  assert.ok(id, JSON.stringify(made));
  assert.equal(loadOrg(id).permissions.access, 'project');
  // where Claude Code has a sandbox of its own on Linux, Cast does not open pages for an agent that is held in it
  if (holdOf(loadOrg(id), 'x', { approved: false }).how === 'never') savePermissions(id, { access: 'full' });
  tree = paths(id).worktree('director');
  agent = await connected();

  // a program as a beginner's project has it: no package.json, and so not a module, wherever Cast itself is
  put('server.js', `const http = require('http'); const fs = require('fs');
http.createServer((q, s) => { if (q.url !== '/') return s.writeHead(404).end(); s.writeHead(200, { 'Content-Type': 'text/html' }); s.end(fs.readFileSync('index.html')); }).listen(process.env.PORT, () => console.log('ready'));`);
  put('index.html', page());
  commit('a page');

  const broken = await use('set_preview', { command: 'node serverr.js' });
  assert.equal(broken.isError, true);
  assert.match(broken.text, /没有登记[\s\S]*退出[\s\S]*Cannot find module/);
  const early = await use('reply', { text: '主页做好了，点「预览」就能看。', answers: [] });
  assert.match(early.text, /没有发出/);
  assert.equal(early.isError, true);

  const told = await use('set_preview', { command: 'node server.js' });
  assert.equal(told.isError, false, told.text);
  const pictures = [...told.text.matchAll(/^- (.+\.png)$/gm)].map((m) => m[1]);
  assert.equal(pictures.length, canShoot() ? 2 : 0, told.text);
  // as wide as a phone, which no window of a browser is on Windows
  const dots = process.platform === 'darwin' ? [1, 2] : [1]; // for each pixel, as the screen has it
  const wide = (f: string) => dots.map((n) => readFileSync(f).readUInt32BE(16) / n).find((w) => w === 1280 || w === 390);
  assert.deepEqual(pictures.map((f) => [basename(f), wide(f)]), canShoot() ? [['computer.png', 1280], ['phone.png', 390]] : []);

  const sent = await use('reply', { text: '主页做好了，点「预览」就能看。', answers: [], ...(pictures.length && { files: ['preview'] }) });
  assert.equal(sent.isError, false, sent.text);
  assert.match((await use('reply', { text: '请看一下预览。', answers: [] })).text, /不要再催/);

  // what the CEO does then
  const { key, way } = await api(`/projects/${id}/preview`);
  assert.equal(way.command, 'node server.js');
  await api(`/projects/${id}/preview`, { key, command: way.command, dir: way.dir });
  const run = await waitFor(async () => {
    const { run } = await api(`/projects/${id}/preview/run`);
    return ['ready', 'failed'].includes(run.status) && run;
  }, 'the preview', 60_000);
  assert.equal(run.status, 'ready', run.lines.join('\n'));
  assert.match(await (await fetch(`http://127.0.0.1:${run.port}/`)).text(), /Hello/);
});

test('a page that has changed is opened again, and one with errors is not shown', { skip: canShoot() ? false : 'no browser here' }, async () => {
  put('index.html', page("document.body.append(Object.assign(new Image(), { src: '/gone.png' })); missing.call();"));
  commit('a mistake');
  assert.match((await use('reply', { text: '改好了，看预览。', answers: [] })).text, /没有打开过[\s\S]*check_preview/);
  const bad = await use('check_preview');
  assert.equal(bad.isError, true);
  assert.match(bad.text, /不能给 CEO 看[\s\S]*missing[\s\S]*404 \/gone\.png/);
  assert.match((await use('reply', { text: '改好了，看预览。', answers: [] })).text, /没有通过/);
  assert.equal((await use('reply', { text: '预览还打不开，正在修。', answers: [], preview: 'not_ready' })).isError, false);

  put('index.html', page().replace('<h1>', '<h1 style="width:600px">'));
  commit('wide');
  const wide = await use('check_preview');
  assert.equal(wide.isError, false, wide.text);
  assert.match(wide.text, /手机宽度下超出 218 像素/); // 8 + 600 in 390
  put('index.html', page().replace('<h1>', '<h1 style="height:2900px">'));
  commit('long');
  const long = await use('check_preview');
  assert.deepEqual([...long.text.matchAll(/^- .*?([\w-]+\.png)$/gm)].map((m) => m[1]), ['computer.png', 'computer-2.png', 'computer-3.png', 'computer-4.png', 'phone.png', 'phone-2.png', 'phone-3.png', 'phone-4.png']);
  put('index.html', page().replace('<h1>', '<h1 style="height:9000px">'));
  commit('longer');
  assert.match((await use('check_preview')).text, /电脑宽度共 12 屏，手机宽度共 11 屏，没有截完/);
  put('index.html', page().replace('<h1>Hello</h1>', ''));
  commit('nothing');
  assert.match((await use('check_preview')).text, /首页是空白的/);
});

test('further pages are opened with the first one, and each says what is wrong with it', { skip: canShoot() ? false : 'no browser here' }, async () => {
  put('index.html', page());
  writeFileSync(join(tree, 'two.html'), page().replace('<h1>Hello</h1>', '<h1 style="height:3000px;width:500px">Two</h1>'));
  put('server.js', readFileSync(join(tree, 'server.js'), 'utf8').replace("if (q.url !== '/')", "if (q.url === '/two') return s.writeHead(200, { 'Content-Type': 'text/html' }).end(fs.readFileSync('two.html')); if (q.url !== '/')"));
  commit('two pages');
  const both = await use('check_preview', { pages: ['/two', '/'] });
  assert.equal(both.isError, false, both.text);
  assert.match(both.text, /2 个页面都没有脚本错误[\s\S]*手机宽度下超出 118 像素（\/two）[\s\S]*电脑宽度共 4 屏（\/two）/);
  assert.deepEqual([...both.text.matchAll(/^- (\S+?)：.*?([\w-]+\.png)$/gm)].map((m) => [m[1], m[2]]), [
    ['/', 'computer.png'], ['/', 'phone.png'], ...['computer', 'computer-2', 'computer-3', 'phone', 'phone-2', 'phone-3'].map((n) => ['/two', `page-2-${n}.png`]),
  ]);
  const gone = await use('check_preview', { pages: ['/nowhere'] });
  assert.equal(gone.isError, true);
  assert.match(gone.text, /404 \/nowhere/);
  assert.match((await use('check_preview', { pages: ['//elsewhere.example'] })).text, /从 \/ 开始/);
});

test('a check runs beside the preview, and leaves nothing behind', async () => {
  const before = (await api(`/projects/${id}/preview/run`)).run;
  put('index.html', page('2'));
  commit('another');
  assert.equal((await use('check_preview')).isError, false);
  const { run } = await api(`/projects/${id}/preview/run`);
  assert.deepEqual([run.status, run.port, run.at], ['ready', before.port, before.at]);
  await api(`/projects/${id}/preview/stop`, {});
});

test('inside the macOS sandbox a page that is checked gets at nothing but the project', { skip: process.platform === 'darwin' ? false : 'macOS only' }, async () => {
  const secret = join(dir, 'home', 'secret.txt');
  writeFileSync(secret, 'SECRET');
  const r = await use('set_preview', { command: `node -e "console.log(require('fs').readFileSync('${secret}', 'utf8'))"` });
  assert.equal(r.isError, true);
  assert.match(r.text, /EPERM|not permitted/);
  assert.doesNotMatch(r.text, /^SECRET/m);
  // one that starts again with every change, as development servers do
  const watching = await use('set_preview', { command: 'node --watch server.js' });
  assert.equal(watching.isError, false, watching.text);
  // what the CEO has had running and only the sandbox keeps from starting is not held against the page
  const command = `cat '${secret}' > /dev/null && node server.js`;
  await api(`/projects/${id}/preview`, { key: `a${(await store.getDirector(db, id)).id}`, command, dir: '' });
  await waitFor(async () => (await api(`/projects/${id}/preview/run`)).run.status === 'ready', 'the preview');
  await api(`/projects/${id}/preview/stop`, {});
  const unsure = await use('check_preview');
  assert.match(unsure.text, /没有检查过/);
  assert.equal((await use('reply', { text: '点「预览」看看，这一版没有检查过。', answers: [] })).isError, false);
  await use('set_preview', { command: 'node server.js' });
});

test('what the CEO is told is short', async () => {
  assert.equal(lengthOf('做好了 **three words here**。\n```js\nconst not = 1;\n```\n| a | b |\n'), 6);
  const long = '这一段话太长了。'.repeat(60);
  assert.match((await use('reply', { text: long, answers: [] })).text, /太长/);
  assert.equal((await use('reply', { text: long, answers: [], detailed: true })).isError, false);
});

test('a command that is not on the list is allowed with one press, and remembered', async () => {
  savePermissions(id, { access: 'listed', commands: ['npm test'] });
  agent = await connected();
  for (const command of ['git push origin main', 'npm test && rm -rf x', 'echo $(id)']) assert.equal((await use('ask_permission', { command, why: '需要它来检查' })).isError, true, command);
  assert.match((await use('ask_permission', { command: 'npm test', why: '跑全部测试' })).text, /已经允许/);

  const why = '启动页面来检查';
  assert.match((await use('ask_permission', { command: 'node server.js', why })).text, /已向 CEO 申请/);
  assert.match((await use('ask_permission', { command: 'node server.js', why })).text, /已经在等/);
  const [card] = await store.listDecisions(db, id, { level: 'ceo', status: 'open' });
  assert.deepEqual([card.context, card.card.questions[0].recommendation], [why, 'A']);
  put('index.html', page('1'));
  commit('once more');
  if (process.platform !== 'darwin') assert.match((await use('check_preview')).text, /不在清单/, 'nor does Cast run it for the agent');
  await api(`/decisions/${card.id}/answer`, { answers: { Q1: { option: 'A' } } });
  assert.deepEqual(loadOrg(id).allowed_bash, ['npm test:*', 'node server.js:*']);
  assert.match((await store.takeInbox(db, (await store.getDirector(db, id)).id)).at(-1)!.body, /允许并记住/);
  assert.equal((await use('check_preview')).isError, false);

  // one that runs anything is not what happens by itself
  await use('ask_permission', { command: 'node', why });
  const [wide] = await store.listDecisions(db, id, { level: 'ceo', status: 'open' });
  assert.equal(wide.card.questions[0].recommendation, 'B');
  await api(`/decisions/${wide.id}/answer`, { answers: { Q1: { option: 'B' } } });
  assert.match((await use('ask_permission', { command: 'node', why })).text, /没有同意/);
  assert.equal(loadOrg(id).allowed_bash.length, 2);
  await use('ask_permission', { command: 'npm run lint', why });
  const [all] = await store.listDecisions(db, id, { level: 'ceo', status: 'open' });
  await api(`/decisions/${all.id}/answer`, { answers: { Q1: { option: 'C' } } });
  assert.equal(loadOrg(id).permissions.access, 'project');
});

test('a command that reaches further than the project is not recommended', () => {
  for (const c of ['node', 'node -e', 'python3 -c', '/usr/bin/python3', 'npm run', 'npx', 'sudo npm test', 'env A=1 npm test', 'bash -c', 'cmd /c', 'rm -rf', 'curl', 'git config', 'C:\\tools\\curl.exe']) assert.ok(riskOf(c), c);
  for (const c of ['npm test', 'npm run lint', 'node server.js', 'uv run pytest', 'npx playwright', './scripts/check.sh', 'make test', 'git lfs', 'cargo build']) assert.equal(riskOf(c), null, c);
});

test('where a command runs that nobody has pressed a button for', () => {
  const rules = ['npm run dev:*', 'uv run pytest:*', 'npm ci'];
  assert.deepEqual(['npm run dev', 'npm run dev -- --port $PORT', 'npm ci && npm run dev', 'npm run develop', 'npm run dev; id', 'npm run dev && curl x', 'npm run dev $(id)'].map((c) => isListed(rules, c)), [true, true, true, false, false, false, false]);
  const org = loadOrg(id);
  const at = (access: 'full' | 'project' | 'listed', approved: boolean, platform: NodeJS.Platform) => holdOf({ ...org, allowed_bash: [], permissions: { ...org.permissions, access } }, 'npm run dev', { approved }, platform).how;
  assert.deepEqual([at('full', false, 'linux'), at('project', false, 'darwin'), at('project', false, 'win32')], ['plain', 'fence', 'plain']);
  assert.deepEqual([at('listed', false, 'darwin'), at('listed', true, 'darwin'), at('listed', true, 'win32')], ['ask', 'fence', 'ask']);
});
