import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { makeRemote, setupEnv, stopped, waitFor, writeOrg } from './helpers.ts';

// A project that is put away: nobody works on it, nothing asks for the CEO, nothing is lost.
const dir = setupEnv();
const remote = makeRemote(dir);
writeOrg('demo', remote);
writeOrg('other', remote);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const { nameless } = await import('../src/short-names.ts');
const { createWorker, queuedWorkers } = await import('../src/workers.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let base = '';
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;

const get = async (path: string): Promise<any> => (await fetch(`${base}/api${path}`)).json();
const post = async (path: string, body: object = {}): Promise<void> => {
  const r = await fetch(`${base}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(r.status, 200, await r.text());
};
const shown = async () => (await get('/overview')).map((p: any) => [p.id, p.archived, p.paused]);
const events = async (type: string) => (await db.query('SELECT count(*)::int AS n FROM events WHERE type = $1', [type])).rows[0].n;

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
  await initProject(db, loadOrg('other'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake = new FakeRuntime(`${base}/mcp`);
  scheduler = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 50 });
  server.on('request', createApp(db, scheduler));
  scheduler.start();
});
after(async () => {
  await scheduler.stop();
  server.closeAllConnections();
  server.close();
  await db.end();
});

test('whoever is at work stops, and nobody starts until it is restored', async () => {
  let turns = 0;
  fake.handlers.set('director', async (_t, req) => {
    turns++;
    if (turns === 1) await stopped(req.signal);
  });
  const director = await store.getDirector(db, 'demo');
  await store.requestWake(db, director.id, 'x');
  await waitFor(async () => turns === 1, 'the main agent to start');

  await post('/projects/demo/archive');
  assert.notEqual((await store.getDirector(db, 'demo')).status, 'running', 'stopped by the time it answers');
  assert.deepEqual(await shown(), [['demo', true, false], ['other', false, false]]);
  assert.deepEqual((await get('/projects')).map((p: any) => p.id), ['other']);
  assert.equal((await get('/projects/demo/state')).project.archived, true, 'it can still be looked at');

  // whatever is waiting there
  const lead = (await store.getAgentByName(db, 'demo', 'web'))!;
  await store.createTask(db, { projectId: 'demo', ownerAgentId: lead.id, createdBy: director.id, title: 'a task without a phrase', brief: '-', acceptance: '-' });
  await createWorker(db, { projectId: 'demo', leadId: lead.id, purpose: 'task', runtime: 'claude', model: null, effort: null, title: 'x', spec: {} });
  assert.deepEqual([(await store.wokenAgents(db)).length, (await queuedWorkers(db)).length, (await nameless(db)).size], [0, 0, 0]);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(turns, 1);
  await db.query('DELETE FROM workers');

  await post('/projects/demo/restore');
  await waitFor(async () => turns === 2, 'the main agent to go on');
  assert.deepEqual(await shown(), [['demo', false, false], ['other', false, false]]);
  assert.ok(existsSync(paths('demo').worktree('web')));
});

test('one that was paused comes back paused, and doing it twice does nothing', async () => {
  await post('/projects/other/pause');
  await post('/projects/other/archive');
  await post('/projects/other/archive');
  assert.deepEqual((await shown())[1], ['other', true, true]);
  await post('/projects/other/restore');
  await post('/projects/other/restore');
  assert.deepEqual((await shown())[1], ['other', false, true]);
  assert.deepEqual([await events('project.archived'), await events('project.restored')], [2, 2]);
});
