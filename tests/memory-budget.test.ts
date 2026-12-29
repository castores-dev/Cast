import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeRemote, setupEnv, writeOrg } from './helpers.ts';

const dir = setupEnv();
writeOrg('demo', makeRemote(dir));
const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg } = await import('../src/project.ts');
const memory = await import('../src/memory.ts');
const budget = await import('../src/memory-budget.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const org = loadOrg('demo');
const file = join(memory.memoryRepo('demo'), 'AGENTS.md');
let empty = '';

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, org);
  empty = readFileSync(file, 'utf8');
});
after(() => db.end());

// AGENTS.md with about this many tokens under 踩过的坑
const fill = (tokens: number) => {
  const line = `- ${'坑'.repeat(97)}\n`;
  writeFileSync(file, empty.replace('## 踩过的坑\n', `## 踩过的坑\n\n${line.repeat(Math.round(tokens / budget.tokens(line)))}`), 'utf8');
};
const publish = async () => memory.publishMemory('demo', 'edit', await budget.publishGate(db, org, await budget.openReview(db, 'demo')));
const size = async () => (await budget.occupancy(db, org))!;
const ok = async () => {
  const r = await publish();
  assert.ok('rev' in r, 'error' in r ? r.error : '');
  const o = await size();
  await store.logEvent(db, 'demo', null, 'memory.published', { share: o.share, whole: (await budget.openReview(db, 'demo')) !== null });
};
const due = async () => budget.wholeReviewDue(db, 'demo', await size());
const archivistRan = async () => {
  const a = (await store.getAgentByName(db, 'demo', 'archivist'))!;
  await db.query(`INSERT INTO runs (agent_id, status, started_at, finished_at) VALUES ($1, 'ok', now(), now())`, [a.id]);
};
const daysLater = (type: string, days: number) => db.query(`UPDATE events SET ts = ts - make_interval(days => $2) WHERE type = $1`, [type, days]);

test('the budget grows with the project, within limits', () => {
  assert.equal(budget.budgetFor(3, 35, 0), 12_500);
  assert.equal(budget.budgetFor(3, 18, 0), 10_800);
  assert.equal(budget.budgetFor(3, 18, 25), 13_500);
  assert.equal(budget.budgetFor(1, 0, -25), 6_000);
  assert.equal(budget.budgetFor(12, 200, 25), 20_000);
});

test('occupancy is measured for the agent who reads the most, and shows where the weight is', async () => {
  fill(3_000);
  await ok();
  const o = await size();
  assert.equal(o.budget, 7_000);
  assert.ok(o.share > 0.42 && o.share < 0.48, String(o.share));
  assert.equal(o.parts[0].name, '踩过的坑');
  assert.match(await budget.sizeReport(db, org), /占用 4\d%[^\n]*$/, 'nothing to do yet, nothing more to say');
  assert.equal(await due(), null, 'a new project: the week starts now');
  assert.ok(await store.lastEvent(db, 'demo', 'project.created'));

  await store.logEvent(db, 'demo', null, 'memory.budget', { adjust: 20, reason: '接口多，规则压不动' });
  const more = await size();
  assert.equal(more.budget, 8_400);
  assert.match(more.adjustReason, /压不动/);
  await store.logEvent(db, 'demo', null, 'memory.budget', { adjust: 0, reason: '恢复' });
  assert.equal((await size()).budget, 7_000);
});

test('T1 comes with every review from 70%, T2 is asked for from 90% and not again before it grew', async () => {
  fill(5_200);
  await ok();
  assert.match(await budget.sizeReport(db, org), /T1[\s\S]*各部分的大小[\s\S]*踩过的坑/);
  assert.equal(await due(), null);

  fill(6_600);
  await ok();
  assert.match((await due())!, /占用到了 9\d%/);
  await store.logEvent(db, 'demo', null, 'memory.consolidation', {});
  assert.equal((await budget.openReview(db, 'demo'))?.level, 'T2');
  assert.match(await budget.sizeReport(db, org), /T2/);
  assert.equal(await due(), null, 'asked already');

  // the archivist does what it can, and it is still above 90%
  fill(6_400);
  await ok();
  await archivistRan();
  assert.equal(await budget.openReview(db, 'demo'), null);
  await daysLater('memory.consolidation', 2);
  assert.equal(await due(), null, 'nothing has changed since');
  fill(6_900);
  await ok();
  assert.match((await due())!, /占用/);

  fill(5_000);
  await ok();
  assert.equal(await due(), null);
  await daysLater('memory.consolidation', 6);
  assert.match((await due())!, /满一周/);
});

test('a publish may not pass 120% of the budget, nor lose a third of the core unasked', async () => {
  fill(9_000);
  const big = await publish();
  assert.ok('error' in big && /超过预算 7000 的 120%/.test(big.error), JSON.stringify(big));

  fill(2_500);
  const small = await publish();
  assert.ok('error' in small && /一次缩小了 \d+%/.test(small.error), JSON.stringify(small));
  await store.logEvent(db, 'demo', null, 'memory.consolidation', {});
  await ok(); // the same edit is fine while the whole memory is being gone through

  // over the limit already (tasks were finished, the budget shrank): smaller is allowed, bigger is not
  fill(9_500);
  assert.ok('rev' in (await memory.publishMemory('demo', 'before there was a budget')));
  fill(9_600);
  assert.ok('error' in (await publish()));
  fill(9_000);
  await ok();
});
