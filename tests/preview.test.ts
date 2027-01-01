import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { gitIdentity, makeRemote, setupEnv, sh, waitFor, writeOrg } from './helpers.ts';

// The pages of a project beside the conversation: how they are started, who may ask for them, and that they stop.
const dir = setupEnv();
const remote = makeRemote(dir);
writeOrg('demo', remote);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const { addressesIn, Previews } = await import('../src/preview/index.ts');
const { findHow, folderTree } = await import('../src/preview/how.ts');
const { Proxy } = await import('../src/preview/proxy.ts');
const { withBrowser } = await import('../src/preview/screenshot.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
const p = paths('demo');
const tree = p.worktree('web');
const windows = process.platform === 'win32';
let base = '';
let web: { id: number };
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;
let previews: InstanceType<typeof Previews>;
let shots: { url: string; width: number; height: number; page: string; script: string; cookie: string }[] = [];

const put = (root: string, file: string, data: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), data);
};
const commit = (message: string) => {
  sh(tree, 'add', '-A');
  sh(tree, ...gitIdentity, 'commit', '-qm', message);
};
const get = async (path = ''): Promise<any> => (await fetch(`${base}/api/projects/demo/preview${path}`)).json();
const post = async (path: string, body: object, headers: object = {}): Promise<any> =>
  (await fetch(`${base}/api/projects/demo/preview${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })).json();
const running = async (...status: string[]) => waitFor(async () => {
  const { run } = await get('/run');
  return status.includes(run?.status) && run;
}, status.join(' or '));
// a request as a browser sends it; fetch() would not let its headers through
const ask = (port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: any; text: string }> =>
  new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { accept: 'text/html', ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (d) => (text += d)).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text }));
    });
    req.on('error', reject).end();
  });
const open = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = connect(port, '127.0.0.1').on('connect', () => (s.destroy(), resolve(true))).on('error', () => resolve(false));
  });

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
  web = (await store.getAgentByName(db, 'demo', 'web'))!;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  previews = new Previews(db, {
    dashboard: port,
    picture: async (url, width, height) => {
      const at = new URL(url);
      const first = await ask(Number(at.port), at.pathname + at.search);
      const cookie = String(first.headers['set-cookie']).split(';')[0];
      const [page, script] = await Promise.all([first.headers.location, '/__cast/page.js'].map((path) => ask(Number(at.port), path, { cookie })));
      shots.push({ url, width, height, page: page.text, script: script.text, cookie });
      return { pictures: [Buffer.from('a picture')], all: 1 };
    },
  });
  fake = new FakeRuntime(`${base}/mcp`);
  scheduler = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 50 });
  server.on('request', createApp(db, scheduler, undefined, { previews }));
  scheduler.start();
});
after(async () => {
  await Promise.all([scheduler.stop(), previews.stopAll()]);
  server.closeAllConnections();
  server.close();
  await db.end();
});

test('how a page is started is read from the files', async () => {
  const how = async (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), 'how-'));
    for (const [f, text] of Object.entries(files)) put(root, f, text);
    return findHow(folderTree(root));
  };
  const pack = (scripts: object, more: object = {}) => JSON.stringify({ scripts, ...more });
  assert.equal(await how({ 'README.md': '' }), null);
  assert.deepEqual(await how({ 'index.html': '' }), { command: null, dir: '' });
  assert.deepEqual(await how({ 'package.json': pack({ start: 'node .', dev: 'vite' }), 'index.html': '' }), { command: 'npm run dev', dir: '' }, 'a page that is built is not shown as it lies there');
  assert.deepEqual(await how({ 'package.json': pack({ dev: 'vite' }, { devDependencies: { vite: '1' } }), 'package-lock.json': '' }), { command: 'npm run dev', install: 'npm ci', dir: '' });
  assert.deepEqual(await how({ 'package.json': pack({ dev: 'vite' }, { devDependencies: { vite: '1' } }), 'node_modules/x': '' }), { command: 'npm run dev', dir: '' });
  assert.deepEqual(await how({ 'package.json': pack({ test: 'x' }), 'pnpm-lock.yaml': '', 'web/package.json': pack({ dev: 'vite' }, { dependencies: { a: '1' } }) }), { command: 'pnpm run dev', install: 'pnpm install', dir: 'web' });
  assert.deepEqual(await how({ 'package.json': pack({ test: 'x' }), 'package-lock.json': '', 'web/package.json': pack({ dev: 'vite' }, { dependencies: { a: '1' } }) }), { command: 'npm run dev', install: 'npm install', dir: 'web' });
  assert.deepEqual(await how({ 'uv.lock': '', 'preview/__main__.py': '' }), { command: 'uv run python -m preview', dir: '' });
  assert.match((await how({ 'manage.py': '' }))!.command!, /manage\.py runserver/);
  assert.equal(await how({ 'package.json': '{"scripts": {' }), null, 'half written');
});

test('where a program answers is read from what it prints', () => {
  const at = (line: string) => addressesIn(line).map((a) => `${a.secure ? 'https' : 'http'} ${a.host} ${a.connect} ${a.port} ${a.path}`);
  assert.deepEqual(at('  ➜  Local:   http://localhost:5173/'), ['http localhost localhost 5173 /']);
  assert.deepEqual(at('地址：http://127.0.0.1:4567，按 Ctrl+C 停止'), ['http 127.0.0.1 127.0.0.1 4567 /']);
  assert.deepEqual(at('Listening on http://0.0.0.0:3000/app/?a=1.'), ['http localhost localhost 3000 /app/?a=1']);
  assert.deepEqual(at('https://shop.localhost:8443 and http://[::1]:80/'), ['https shop.localhost localhost 8443 /', 'http [::1] localhost 80 /']);
  assert.deepEqual(at('see http://example.com:5173/ or http://192.168.1.5:3000/ or http://localhost.example.com:1/'), []);
});

test('a page that needs no program is shown at once, and nothing else of the computer with it', async () => {
  put(tree, 'index.html', '<!doctype html><html><head><title>One</title></head><body>hello</body></html>');
  put(tree, 'style.css', 'body{}');
  put(tree, '.env', 'SECRET=1');
  put(dir, 'outside.txt', 'private');
  symlinkSync(join(dir, 'outside.txt'), join(tree, 'link.txt'));
  commit('a page');
  const found = await get();
  assert.equal(found.key, `a${web.id}`);
  assert.deepEqual(found.versions.map((v: any) => v.key), [`a${web.id}`, 'main']);
  assert.deepEqual(found.way, { command: null, dir: '', approved: true });
  assert.equal(found.run, null);

  const run = await post('', { key: found.key, command: null, dir: '' });
  assert.equal(run.status, 'ready');
  const page = await ask(run.port, '/');
  assert.match(page.text, /<head><script src="\/__cast\/page\.js"><\/script><title>One/);
  assert.match(page.headers['content-security-policy'], new RegExp(`^frame-ancestors 'self' http://127\\.0\\.0\\.1:${new URL(base).port} https://127\\.0\\.0\\.1:\\*$`));
  assert.equal((await ask(run.port, '/style.css')).text, 'body{}');
  for (const path of ['/.env', '/.git', '/link.txt', '/../outside.txt', '/%2e%2e/outside.txt']) assert.equal((await ask(run.port, path)).status, 404, path);
  // the same rules as for the dashboard
  assert.equal((await ask(run.port, '/', { host: 'evil.example' })).status, 403);
  assert.equal((await ask(run.port, '/', { origin: 'http://evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/api/projects/demo/preview/stop`, { method: 'POST', headers: { origin: `http://127.0.0.1:${run.port}` } })).status, 403, 'the page itself has no way into the dashboard');

  await post('/stop', {});
  assert.equal((await get('/run')).run.status, 'stopped');
  assert.equal(await open(run.port), false);
});

// a program that finds itself a port, says where, and has a child that would outlive it
const PROGRAM = `
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
writeFileSync('kid.pid', String(kid.pid));
const s = createServer((req, res) => {
  if (req.url === '/old') return res.writeHead(302, { Location: 'http://localhost:' + s.address().port + '/new?a=1' }).end();
  if (req.url === '/data') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(req.headers));
  if (req.url === '/events') return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).flushHeaders();
  if (req.url === '/bare') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>bare');
  res.writeHead(200, { 'Content-Type': 'text/html', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "script-src 'self'; frame-ancestors 'none'", 'Set-Cookie': ['a=1; Path=/; Secure; SameSite=None', 'b=2; HttpOnly; Domain=localhost'] });
  res.end('<html><head lang="x"><title>Two</title></head>' + req.headers.host + ' ' + (req.headers.cookie ?? ''));
});
s.on('upgrade', (req, socket) => {
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: echo\\r\\nConnection: Upgrade\\r\\n\\r\\n');
  socket.pipe(socket);
});
s.listen(0, '127.0.0.1', () => console.log('see also ' + process.env.OTHER + '\\n\\x1b[32mready\\x1b[0m on http://localhost:\\x1b[1m' + s.address().port + '\\x1b[22m/'));
`;

test('a program runs once its command has been seen, and stops with everything it has started', async () => {
  put(tree, 'serve.mjs', PROGRAM);
  put(tree, 'package.json', JSON.stringify({ scripts: { dev: 'node serve.mjs' } }));
  commit('a program');
  const first = await get();
  assert.deepEqual(first.way, { command: 'npm run dev', dir: '', approved: false });

  // it names the dashboard as well: nothing leads there
  const command = windows ? `set OTHER=${base}/&& npm run dev` : `OTHER=${base}/ npm run dev`;
  assert.equal((await post('', { key: first.key, command, dir: '' })).status, 'starting');
  const run = await running('ready', 'failed');
  assert.equal(run.status, 'ready', run.lines.join('\n'));
  assert.ok(run.lines.some((l: string) => /^ready on http:\/\/localhost:\d+\/$/.test(l)), run.lines.join('\n'));

  const page = await ask(run.port, '/', { cookie: 'c=3', referer: `http://127.0.0.1:${run.port}/x`, origin: `http://127.0.0.1:${run.port}` });
  assert.match(page.text, /<head lang="x"><script src="\/__cast\/page\.js"><\/script><title>Two/);
  assert.match(page.text, /localhost:\d+ c=3$/, 'the program sees its own name');
  assert.equal(page.headers['x-frame-options'], undefined);
  assert.match(page.headers['content-security-policy'], /^script-src 'self', frame-ancestors 'self' http/);
  assert.deepEqual(page.headers['set-cookie'], ['a=1; Path=/', 'b=2; HttpOnly']);
  assert.equal((await ask(run.port, '/old')).headers.location, '/new?a=1');
  assert.equal((await ask(run.port, '/bare')).text, '<script src="/__cast/page.js"></script><p>bare');
  const seen = JSON.parse((await ask(run.port, '/data', { origin: `http://127.0.0.1:${run.port}`, referer: `http://127.0.0.1:${run.port}/x?y=1`, accept: '*/*', 'accept-encoding': 'gzip' })).text);
  assert.equal(seen.origin, `http://${seen.host}`);
  assert.equal(seen.referer, `http://${seen.host}/x?y=1`);
  assert.equal(seen['accept-encoding'], 'gzip');

  const quiet = new AbortController();
  const events = await fetch(`http://127.0.0.1:${run.port}/events`, { signal: AbortSignal.any([quiet.signal, AbortSignal.timeout(3000)]) });
  assert.equal(events.headers.get('content-type'), 'text/event-stream', 'a stream is open before anything is said in it');
  quiet.abort();

  const shake = (headers: Record<string, string>) => new Promise<string>((resolve) => {
    const req = request({ host: '127.0.0.1', port: run.port, path: '/', headers: { connection: 'Upgrade', upgrade: 'echo', ...headers } });
    req.on('upgrade', (_res, socket) => {
      socket.once('data', (d) => (socket.destroy(), resolve(String(d))));
      socket.write('back and forth');
    });
    req.on('response', (res) => (res.resume(), resolve(String(res.statusCode)))).on('error', () => resolve('error')).end();
  });
  assert.equal(await shake({}), 'back and forth');
  assert.equal(await shake({ origin: 'http://evil.example' }), '403');

  const kid = Number((await import('node:fs')).readFileSync(join(tree, 'kid.pid'), 'utf8'));
  assert.ok(process.kill(kid, 0));
  await post('/stop', {});
  assert.throws(() => process.kill(kid, 0), 'its child is gone, too');
  // typed by the CEO: from now on that is how it starts, without being asked for again
  assert.deepEqual((await get()).way, { command, dir: '', approved: true });
});

test('what an agent registers is a proposal: it has to be seen first, like any other command', async () => {
  const tell = async (args: object) => {
    let said: { text: string; isError: boolean } | undefined;
    fake.script('web', async (t) => void (said = await t.call('set_preview', args as any)));
    await store.requestWake(db, web.id, 'set_preview');
    return waitFor(async () => said, 'set_preview');
  };
  assert.equal((await tell({ command: 'node serve.mjs', dir: '../..' })).isError, true);
  assert.equal((await tell({ command: 'node serve.mjs', dir: 'nowhere' })).isError, true);
  assert.equal((await tell({ command: 'one\ntwo' })).isError, true);
  assert.equal((await tell({ command: 'node serve.mjs' })).isError, false);
  assert.deepEqual((await get()).way, { command: 'node serve.mjs', dir: '', approved: false });
  assert.equal((await get('/run')).run.status, 'stopped', 'nothing has started');
  await post('', { key: `a${web.id}`, command: 'node serve.mjs', dir: '' });
  await running('ready');
  assert.equal((await get()).way.approved, true);
});

test('a picture shows the page as the user has it', async () => {
  const { run } = await get('/run');
  shots = [];
  const moment = { path: '/list?x=1#end', x: 0, y: 420.4, local: { draft: '</script>"1"' }, session: { tab: '2' }, width: 390, height: 9999 };
  const { png } = await post('/picture', moment, { cookie: 'login=yes' });
  assert.equal(Buffer.from(png, 'base64').toString(), 'a picture');
  const [shot] = shots;
  assert.deepEqual([shot.width, shot.height], [390, 3000]);
  assert.match(shot.page, /localhost:\d+ login=yes$/, 'signed in like the user, and the mark is not passed on');
  assert.match(shot.script, /"draft":"<\/script>\\"1\\""/);
  assert.match(shot.script, /top: 420/);
  assert.match((await ask(run.port, '/__cast/page.js', { cookie: shot.cookie })).text, /cast: 'at'/, 'lent for the time of the picture only');
  assert.equal((await ask(run.port, new URL(shot.url).pathname + new URL(shot.url).search)).status, 404);
  await post('/picture', { ...moment, path: '//evil.example/' });
  assert.match(shots[1].page, /^<html>/, 'only pages of the preview');
  await post('/stop', {});
  assert.match((await post('/picture', moment)).error, /没有在运行/);
});

test('it is reached wherever the dashboard is, at the same port', async () => {
  const app = createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>app'));
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  const proxy = new Proxy({ connect: '127.0.0.1', host: '127.0.0.1', port: (app.address() as AddressInfo).port, secure: false }, Number(new URL(base).port));
  await proxy.listen(['127.0.0.1']);
  // an address that comes up later, one that is not this computer's, and one that goes again
  await proxy.listen(['127.0.0.1', '::1', '192.0.2.1']);
  assert.match(await (await fetch(`http://[::1]:${proxy.port}/`)).text(), /<p>app/);
  assert.match((await ask(proxy.port, '/')).text, /<p>app/);
  await proxy.listen(['127.0.0.1']);
  await assert.rejects(fetch(`http://[::1]:${proxy.port}/`, { headers: { connection: 'close' } }));
  proxy.close();
  assert.equal(await open(proxy.port), false);
  app.close();
});

test('it ends a while after it has been closed, and runs again when it is opened', async () => {
  const own = new Previews(db, { dashboard: Number(new URL(base).port), idleMs: 1000 });
  const key = `a${web.id}`;
  const command = 'node serve.mjs';
  const begin = async () => {
    await own.start('demo', key, { command, dir: '' });
    return waitFor(async () => own.run('demo')!.status === 'ready' && own.run('demo')!, 'the page');
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    const { port } = await begin();
    const kid = Number(readFileSync(join(tree, 'kid.pid'), 'utf8'));
    // open beside the conversation, then in a tab of its own
    for (let i = 0; i < 5; i++) await wait(300).then(() => own.run('demo', true));
    for (let i = 0; i < 5; i++) await wait(300).then(async () => assert.equal((await ask(port!, '/__cast/open')).status, 204));
    assert.equal(own.run('demo')!.status, 'ready');
    // closed: that somebody asks how it is does not keep it
    const ended = await waitFor(async () => own.run('demo')!.status === 'stopped' && own.run('demo')!, 'its end');
    assert.deepEqual([ended.why, ended.port], ['idle', null]);
    assert.equal(await open(port!), false);
    await waitFor(async () => {
      try {
        return !process.kill(kid, 0);
      } catch {
        return true;
      }
    }, 'the end of what it had started');
    assert.equal((await own.look('demo', key)).way!.approved, true, 'nothing to confirm again');
    assert.equal((await begin()).status, 'ready');
  } finally {
    await own.stopAll();
  }
});

test('it does not outlive a coordinator that was killed', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-killed-'));
  writeFileSync(join(dir, 'app.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);");
  writeFileSync(join(dir, 'coordinator.mjs'), `import { runCommand } from ${JSON.stringify(new URL('../src/preview/run.ts', import.meta.url).href)};
runCommand('node app.mjs one & node app.mjs two; echo over', { cwd: ${JSON.stringify(dir)}, env: process.env });`);
  const coordinator = spawn(process.execPath, [join(dir, 'coordinator.mjs')], { stdio: 'ignore' });
  const pids = () => ['one', 'two'].map((f) => join(dir, f)).filter((f) => existsSync(f) && readFileSync(f, 'utf8')).map((f) => Number(readFileSync(f, 'utf8')));
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  await waitFor(async () => pids().length === 2, 'both programs');
  assert.ok(pids().every(alive));
  coordinator.kill('SIGKILL');
  await waitFor(async () => !pids().some(alive), 'their end');
});

test('one that does not start says why', async () => {
  const fail = windows ? 'echo no such table 1>&2 && exit /b 3' : 'echo "no such table" >&2; exit 3';
  await post('', { key: `a${web.id}`, command: fail, dir: '' });
  const run = await running('failed');
  assert.deepEqual([run.why, run.code, run.lines.map((l: string) => l.trim()), run.port], ['ended', 3, ['no such table'], null]);
  assert.equal((await get()).way.command, 'node serve.mjs', 'what has never worked is not kept');
  assert.match((await post('', { key: `a${web.id}`, command: 'a\nb', dir: '' })).error, /一行/);
  assert.match((await post('', { key: `a${web.id}`, command: 'x', dir: '../director' })).error, /文件夹/);
  assert.match((await post('', { key: 'a999', command: 'x', dir: '' })).error, /不在了/);
});

test('what is live is shown from a folder of its own', async () => {
  sh(tree, 'push', '-q', 'origin', 'HEAD:main');
  sh(p.repo, 'fetch', '-q', 'origin');
  put(tree, 'serve.mjs', PROGRAM.replace('Two', 'Three'));
  const found = await get('?key=main');
  assert.equal(found.key, 'main');
  await post('', { key: 'main', command: 'node serve.mjs', dir: '' });
  const run = await running('ready');
  assert.match((await ask(run.port, '/')).text, /Two/, 'what an agent has in hand is not in it');
  const other = await post('', { key: `a${web.id}`, command: 'node serve.mjs', dir: '' });
  assert.equal(other.status, 'starting');
  assert.equal(await open(run.port), false, 'one at a time');
  const now = await running('ready');
  assert.equal(now.port, run.port, 'at the same address as before');
  assert.match((await ask(now.port, '/')).text, /Three/);
});

test('elsewhere than on a Mac a browser that is there takes the picture', { skip: windows }, async () => {
  // it answers as a browser does, over the pipe, and writes down what it was asked
  const at = mkdtempSync(join(tmpdir(), 'shot-'));
  const bin = join(at, 'browser');
  writeFileSync(bin, `#!${process.execPath}
const fs = require('fs');
const from = fs.createReadStream(null, { fd: 3 }), to = fs.createWriteStream(null, { fd: 4 });
const say = (x) => to.write(JSON.stringify(x) + '\\0');
let rest = '';
from.on('data', (c) => {
  const parts = (rest + c).split('\\0'); rest = parts.pop();
  for (const { id, method, params, sessionId } of parts.map((x) => JSON.parse(x))) {
    fs.appendFileSync('${join(at, 'asked')}', JSON.stringify([method, params]) + '\\n');
    if (method === 'Browser.close') process.exit(0);
    if (method === 'Page.navigate') say({ method: 'Page.loadEventFired', params: {}, sessionId });
    const result = { 'Target.createTarget': { targetId: 't' }, 'Target.attachToTarget': { sessionId: 's' }, 'Page.captureScreenshot': { data: Buffer.from('shot').toString('base64') }, 'Runtime.evaluate': { result: { value: 2000 } } }[method] ?? {};
    say({ id, result, sessionId });
  }
});
`, { mode: 0o755 });
  const got = await withBrowser(bin, 'http://127.0.0.1:1/x', 390, 844, 2, at);
  assert.deepEqual([got.all, got.pictures.map(String)], [3, ['shot', 'shot']]);
  const asked = readFileSync(join(at, 'asked'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(asked.find(([m]) => m === 'Emulation.setDeviceMetricsOverride')[1], { width: 390, height: 844, deviceScaleFactor: 1, mobile: false }, 'no window is as narrow as a phone');
  assert.equal(asked.find(([m]) => m === 'Page.navigate')[1].url, 'http://127.0.0.1:1/x');
  await assert.rejects(withBrowser(join(at, 'none'), 'http://127.0.0.1:1/x', 390, 844, 1, at), /cannot start/);
});
