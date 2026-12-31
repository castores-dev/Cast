import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Ask } from '../src/runtimes/types.ts';
import { makeRemote, setupEnv, writeOrg } from './helpers.ts';

const dir = setupEnv();
writeOrg('demo', makeRemote(dir));
const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg } = await import('../src/project.ts');
const { nameless, nameShortly, SHORT, shortName, widthOf } = await import('../src/short-names.ts');
const { createWorker, listWorkers } = await import('../src/workers.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
});
after(() => db.end());

test('a phrase is kept if it fits the sidebar, whatever the language', () => {
  assert.equal(widthOf('修复 login'), 10);
  assert.equal(shortName(' 修复手机登录。 '), '修复手机登录');
  assert.equal(shortName('Fix phone sign-in'), 'Fix phone sign-in');
  assert.equal(shortName('一二三四五六七八九'), '一二三四五六七八九', `${SHORT} wide`);
  assert.equal(shortName('一二三四五六七八九十'), null);
  assert.equal(shortName('Fix the sign-in on phones'), null);
  assert.equal(shortName(''), null);
  assert.equal(shortName(undefined), null);
});

test('work without a phrase gets one from a small model; one that does not fit is asked for once more, then left', async () => {
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const make = (title: string, short?: string) => store.createTask(db, { projectId: 'demo', ownerAgentId: web.id, createdBy: null, title, short, brief: '说明', acceptance: 'x' });
  const [long, , over, done] = [await make('手机上登录之后偶尔回到首页的问题：查清原因并修复'), await make('有短语的', '写好的'), await make('太长的那个'), await make('做完的')];
  await store.updateTask(db, done.id, { status: 'done' }, null);
  const worker = await createWorker(db, { projectId: 'demo', leadId: web.id, purpose: 'task', runtime: 'codex', model: null, effort: null, title: '在三个浏览器里检查登录', spec: { brief: '看一遍' } });

  const asked: string[] = [];
  const ask: Ask = async (r) => {
    asked.push(r.prompt);
    return { costUsd: 0, data: { items: [{ id: `t${long.id}`, phrase: '修复手机登录' }, { id: `w${worker}`, phrase: '检查三个浏览器' }, { id: `t${over.id}`, phrase: '这一条无论怎么说都写得太长了' }, { id: `t${done.id}`, phrase: '不该有' }] } };
  };
  const waiting = async () => (await nameless(db)).get('demo') ?? [];
  assert.deepEqual((await waiting()).map((x) => x.id).sort(), [`t${long.id}`, `t${over.id}`, `w${worker}`].sort());
  await nameShortly(db, 'demo', await waiting(), ask);
  assert.match(asked[0], /手机上登录之后/);
  const shorts = async () => (await db.query('SELECT short FROM tasks ORDER BY id')).rows.map((r) => r.short);
  assert.deepEqual(await shorts(), ['修复手机登录', '写好的', null, null]);
  assert.equal((await listWorkers(db, 'demo'))[0].short, '检查三个浏览器');

  assert.deepEqual((await waiting()).map((x) => x.id), [`t${over.id}`]);
  await nameShortly(db, 'demo', await waiting(), ask);
  assert.deepEqual(await waiting(), [], 'twice is enough: the page shows the beginning of the title');
});
