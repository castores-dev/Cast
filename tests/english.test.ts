import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { gitIdentity, makeRemote, setupEnv, sh, waitFor } from './helpers.ts';

// In an English project nothing that Cast writes where people can open it is in Chinese.
const dir = setupEnv();
const remote = makeRemote(dir);
writeFileSync(join(process.env.PROJECTS_DIR!, 'shop.yaml'), `id: shop
name: Shop
language: en
repo: ${JSON.stringify(remote)}
limits: { max_concurrent_runs: 3, run_timeout_minutes: 1 }
review: { enabled: false }
director: { title: Director }
archivist: { title: Archivist }
leads:
  - { name: web, title: Web Lead, owns: ["src/web/**"] }
  - { name: pages, title: Pages Lead, reports_to: web, owns: ["src/web/pages/**"] }
`);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { kickoff } = await import('../src/new-project.ts');
const { applyOrg, orgDraft } = await import('../src/org-edit.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let base = '';
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;
const agent = async (name: string) => (await store.getAgentByName(db, 'shop', name))!;
const idle = () => waitFor(async () => (await db.query(`SELECT FROM agents WHERE status = 'running' OR wake_requested_at IS NOT NULL`)).rowCount === 0, 'everybody to be done');
const post = async (path: string, body: object = {}) => {
  const res = await fetch(`${base}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body) });
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
};
// one turn of an agent; what its tools said
async function turn(name: string, calls: [string, object][]): Promise<string[]> {
  const said: { text: string; isError: boolean }[] = [];
  fake.script(name, async (t) => {
    for (const [tool, args] of calls) said.push(await t.call(tool, args as any));
  });
  await store.requestWake(db, (await agent(name)).id, 'go');
  await waitFor(async () => said.length === calls.length, `${name}: ${calls.map(([t]) => t).join(', ')}`);
  for (const [i, x] of said.entries()) assert.ok(!x.isError, `${calls[i][0]}: ${x.text}`);
  await idle();
  return said.map((x) => x.text);
}
const idIn = (text: string) => Number(/#(\d+)/.exec(text)![1]);

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('shop'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake = new FakeRuntime(`${base}/mcp`);
  scheduler = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 50 });
  server.on('request', createApp(db, scheduler));
  scheduler.start();
});
after(async () => {
  await scheduler.stop();
  server.close();
  await db.end();
});

test('messages, notes of tasks, reasons of turns and decisions of an English project are in English', async () => {
  await kickoff(db, 'shop', 'start small');
  await idle();
  const task = { title: 'Page', brief: 'b', acceptance: 'a' };
  const [first, second] = (await turn('director', [
    ['create_task', { ...task, owner: 'web', questions: ['Which colour?'] }],
    ['create_task', { ...task, owner: 'web' }],
  ])).map(idIn);
  const [part] = (await turn('web', [['create_task', { ...task, owner: 'pages', parent_task_id: first }]])).map(idIn);
  await turn('web', [['change_task', { task_id: part, what: 'blue', brief: 'blue', acceptance: 'blue' }]]);
  const option = { cons: ['c'], cost: '1', reversible: true };
  const question = { question: 'Which?', options: [{ id: 'A', label: 'One', pros: ['p'], ...option }, { id: 'B', label: 'Two', pros: ['p'], ...option }], recommendation: 'A', confidence: 'high' };
  const card = idIn((await turn('pages', [['raise_decision', { title: 'Colour', context: 'c', questions: [{ id: 'Q1', ...question }] }]]))[0]);
  await turn('web', [['escalate_decision', { decision_id: card, opinion: 'Yours' }]]);
  await turn('director', [['escalate_decision', { decision_id: card, opinion: 'Yours' }]]);
  await post(`/decisions/${card}/answer`, { answers: { Q1: { option: 'A', other: 'soon' } } });
  await idle();
  await post(`/tasks/${second}/stop`);
  await idle();

  // a release, and back
  const tree = paths('shop').worktree('web');
  writeFileSync(join(tree, 'a.txt'), 'a\n');
  sh(tree, 'add', '-A');
  sh(tree, ...gitIdentity, 'commit', '-qm', 'a');
  const release = idIn((await turn('web', [['push_branch', {}], ['request_deploy', { summary: 'Page', test_result: 'ok', rollback: 'undo' }]]))[1]);
  await post(`/decisions/${release}/answer`, { answers: { deploy: { option: 'go' } } });
  await idle();
  await post(`/projects/shop/changes/d${release}/undo`);
  await idle();

  // somebody gets another superior, and leaves
  const { templates: _, maxLevels: __, ...draft } = orgDraft('shop');
  draft.leads.find((l) => l.name === 'pages')!.reports_to = 'director';
  await applyOrg(db, 'shop', draft);
  await idle();
  const { templates: ___, maxLevels: ____, ...then } = orgDraft('shop');
  then.leads = then.leads.filter((l) => l.name !== 'pages');
  await applyOrg(db, 'shop', { ...then, heirs: { pages: 'web' } } as any);
  await idle();

  const all = async (sql: string) => (await db.query(sql)).rows.map((r) => String(r.text));
  const messages = await all('SELECT body AS text FROM messages');
  assert.ok(messages.length >= 12, `${messages.length}`);
  const texts = [
    ...messages,
    ...(await all('SELECT last_note AS text FROM tasks')),
    ...(await all(`SELECT array_to_string(reasons, ' ') AS text FROM runs`)),
    ...(await all(`SELECT title || context || card::text AS text FROM decisions`)),
    ...sh(paths('shop').repo, 'log', '--format=%B', 'origin/main').split('\n'),
  ];
  assert.deepEqual(texts.filter((t) => /[\u4e00-\u9fff，。：（）、]/.test(t)), []);
});

test('whoever has read a message is not woken for it again', async () => {
  const web = await agent('web');
  await scheduler.stop(); // nobody starts
  const write = (body: string) => store.sendMessage(db, { projectId: 'shop', from: null, to: web.id, kind: 'note', body });
  await write('one');
  await store.takeInbox(db, web.id);
  let now = (await store.getAgent(db, web.id))!;
  assert.deepEqual([now.wake_requested_at, now.wake_reasons], [null, []]);
  await write('two');
  await store.requestWake(db, web.id, 'something else');
  await store.takeInbox(db, web.id);
  now = (await store.getAgent(db, web.id))!;
  assert.deepEqual([now.wake_requested_at === null, now.wake_reasons], [false, ['something else']]);
});
