import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { makeRemote, setupEnv, waitFor, writeOrg } from './helpers.ts';

const dir = setupEnv();
const remote = makeRemote(dir);
writeOrg('demo', remote);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const subs = await import('../src/subscriptions.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let base = '';
let web: { id: number };
let scheduler: InstanceType<typeof Scheduler>;
const vendors: Record<string, InstanceType<typeof FakeRuntime>> = {};

const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.from('a dog on a sofa')]);
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('a portrait')]);
const at = () => `${base}/api/agents/${web.id}/avatar`;
const send = async (path: string, body: object) => {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) };
};
const begin = (photo = JPEG) => send(`${at()}/portrait`, { photo: photo.toString('base64') });
const look = async (query = ''): Promise<any> => (await fetch(`${at()}/portrait${query}`)).json();
const ended = async () => {
  await waitFor(async () => (await look()).state !== 'busy', 'the portrait');
  return look();
};
// what a tool that draws leaves behind
const draws = (picture: Buffer) => async (_: unknown, req: any) => {
  writeFileSync(join(dir, 'made.png'), picture);
  return { pictures: [join(dir, 'made.png')], resultText: `drawn from ${req.images.length} pictures` };
};

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
  web = (await store.getAgentByName(db, 'demo', 'web'))!;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const id of ['claude', 'codex']) vendors[id] = new FakeRuntime(`${base}/mcp`);
  scheduler = new Scheduler(db, (id) => vendors[id], { mcpUrl: `${base}/mcp`, tickMs: 60_000 });
  server.on('request', createApp(db, scheduler));
});
after(async () => {
  await scheduler.stop();
  server.close();
  await db.end();
});
beforeEach(async () => {
  await db.query('DELETE FROM runtime_quota');
  for (const [id, image] of [['claude', false], ['codex', true]] as const) {
    subs.noteAccount(id, { installed: true, loggedIn: true, plan: 'pro', can: { image }, sees: true });
    vendors[id].runs.length = 0;
    vendors[id].scripts.clear();
  }
  await send(`${at()}/portrait`, { drop: true });
});

test('a photo becomes a portrait, which waits until it is taken', async () => {
  assert.deepEqual(await look(), { state: 'none' });
  let seen: any;
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  vendors.codex.script('portrait', async (t, req) => {
    seen = { ...req, photo: readFileSync(req.images![0]), files: req.images!.map((f) => existsSync(f)) };
    await held;
    return draws(PNG)(t, req);
  });
  assert.equal((await begin()).status, 202, 'the page does not wait for it');
  assert.deepEqual(await look('?photo'), { state: 'busy', photo: JPEG.toString('base64') }, 'a page that is opened again finds both');
  assert.equal((await begin()).status, 409, 'one at a time');
  release();

  assert.deepEqual(await ended(), { state: 'done', picture: PNG.toString('base64') });
  assert.deepEqual([vendors.claude.runs.length, vendors.codex.runs.length], [0, 1], 'only a subscription that makes pictures gets the photo');
  assert.deepEqual(seen.photo, JPEG);
  assert.ok(seen.files.length > 3 && seen.files.every(Boolean), 'with some of the series to go by');
  assert.deepEqual([seen.kind, seen.permissionMode, seen.token], ['image', 'dontAsk', undefined]);
  assert.ok(!existsSync(seen.cwd), 'the photo does not stay on the disk');
  assert.equal((await fetch(at())).status, 404, 'nothing is saved yet');

  assert.equal((await send(at(), { spec: { kind: 'image' }, image: JPEG.toString('base64') })).status, 200);
  assert.deepEqual(await look(), { state: 'none' }, 'the choice is made');
  const { rows } = await db.query(`SELECT payload FROM events WHERE type = 'avatar.portrait' ORDER BY id DESC LIMIT 1`);
  assert.deepEqual(rows[0].payload, { by: 'codex' });
});

test('it can be given up while it is made', async () => {
  let stopped = false;
  vendors.codex.script('portrait', (_, req) => new Promise((r) => req.signal.addEventListener('abort', () => r(void (stopped = true)))));
  await begin();
  await waitFor(async () => vendors.codex.runs.length === 1, 'the run');
  await send(`${at()}/portrait`, { drop: true });
  await waitFor(async () => stopped, 'its end');
  assert.deepEqual(await look(), { state: 'none' });
  vendors.codex.script('portrait', draws(PNG));
  assert.equal((await begin()).status, 202, 'and another one begun at once');
  assert.equal((await ended()).state, 'done');
});

test('when it does not work out, the page hears why', async () => {
  vendors.codex.script('portrait', async () => ({ isError: true, error: 'the tool broke' }));
  await begin();
  assert.deepEqual(await ended(), { state: 'failed', error: '生成失败，请重试' });

  vendors.codex.script('portrait', async () => ({ resultText: 'NO_SUCH_TOOL' }));
  await begin();
  assert.deepEqual(await ended(), { state: 'failed', error: '没有可用来生成图片的订阅' });
  assert.equal(subs.canDo('codex', 'image', 'full'), false, 'it is not asked again');
  subs.learn('codex', 'image', true);

  vendors.codex.script('portrait', async () => ({ isError: true, error: 'usage limit', limited: true, quotaResetAt: new Date(Date.now() + 3_600_000) }));
  await begin();
  assert.deepEqual(await ended(), { state: 'failed', error: '能生成图片的订阅已到上限，请稍后再试' });
  await begin();
  assert.deepEqual(await ended(), { state: 'failed', error: '能生成图片的订阅已到上限，请稍后再试' });
  assert.equal(vendors.codex.runs.length, 3, 'nothing is sent while there is no quota');
});

test('a subscription that may be able to is tried after one that is known to', async () => {
  subs.noteAccount('claude', { installed: true, loggedIn: true, plan: 'pro', can: {}, sees: true });
  vendors.codex.script('portrait', async () => ({ isError: true, error: 'usage limit', limited: true }));
  vendors.claude.script('portrait', draws(PNG));
  await begin();
  assert.equal((await ended()).state, 'done');
  assert.equal(subs.canDo('claude', 'image', 'full'), true, 'now it is known');
  subs.learn('claude', 'image', false);
});

test('only a photo is taken', async () => {
  assert.equal((await begin(Buffer.from('<svg/>'))).status, 400);
  assert.equal((await begin(Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024)]))).status, 400);
  assert.equal((await send(`${base}/api/agents/999999/avatar/portrait`, { photo: JPEG.toString('base64') })).status, 404);
  assert.deepEqual(vendors.codex.runs, []);
});
