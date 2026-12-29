import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { Ask } from '../src/runtimes/types.ts';
import { makeRemote, setupEnv, sh, waitFor, writeOrg } from './helpers.ts';

const dir = setupEnv();
writeOrg('demo', makeRemote(dir));
const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const { applyCeoAnswer } = await import('../src/actions.ts');
const { answerDecision } = await import('../src/decisions.ts');
const { offerFullCompression, tendFullCompression } = await import('../src/full-compression.ts');
const { checkReview, makeQuiz, takeQuiz } = await import('../src/memory-quiz.ts');
const budget = await import('../src/memory-budget.ts');
const memory = await import('../src/memory.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const org = loadOrg('demo');
const repo = memory.memoryRepo('demo');
const core = join(repo, 'AGENTS.md');
const topic = (name: string) => join(repo, 'topics', `${name}.md`);
const server = createServer();
let fake: InstanceType<typeof FakeRuntime>;
let mcp = '';

// Entries say "K07 的值是 V07"; the stand-in models ask for the value, look it up and compare.
const entry = (n: number, pad = 110) => `- K${n} 的值是 V${n}。${'补'.repeat(pad)}（web #${n}）`;
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);
const coreOf = (ns: number[]) => `# demo\n\n## 项目约定\n\n${ns.map((n) => entry(n)).join('\n')}\n\n## 踩过的坑\n\n## 领域备忘\n\n### web\n`;
const topicOf = (title: string, ns: number[], when = '要查 K 的值时') => `# ${title}\n> 什么时候读：${when}\n\n${ns.map((n) => entry(n, 5)).join('\n')}\n`;

const models: Ask = async ({ system, prompt }) => {
  const reply = (items: object[]) => ({ data: { items }, costUsd: 0.01 });
  if (/出考题/.test(system))
    return reply([...prompt.matchAll(/【(\d+)】（.*?）\n- (K\d+) 的值是 (V\d+)/g)].map((m) => ({ entry: Number(m[1]), question: `${m[2]} 的值是多少？`, answer: m[3] })));
  if (/判断回答/.test(system))
    return reply([...prompt.matchAll(/第 (\d+) 题：.*\n标准答案：(.*)\n考生回答：(.*)/g)].map((m) => ({ id: Number(m[1]), right: m[2] === m[3] })));
  const [text, questions] = prompt.split('\n问题：\n');
  const topics = [...text.matchAll(/^- `([a-z-]+)` .*什么时候读：.*K 的值/gm)].map((m) => m[1]);
  return reply(
    [...questions.matchAll(/^(\d+)\. (K\d+) /gm)].map((m) => {
      const answer = text.match(new RegExp(`${m[2]} 的值是 (V\\d+)`))?.[1] ?? '';
      return { id: Number(m[1]), answer, topics: answer ? [] : topics };
    }),
  );
};

const archivist = async () => (await store.getAgentByName(db, 'demo', 'archivist'))!;
const ran = async (minutesAgo = 0) =>
  db.query(`INSERT INTO runs (agent_id, status, started_at, finished_at) VALUES ($1, 'ok', now() - make_interval(mins => $2), now())`, [(await archivist()).id, minutesAgo]);
const tend = async () => tendFullCompression(db, org, await archivist(), (await budget.occupancy(db, org))!);
const cards = async () => (await store.listDecisions(db, 'demo', { level: 'ceo' })).filter((d) => d.action);
const answer = async (option: 'A' | 'B', other?: string) => {
  const d = (await cards()).find((c) => c.status === 'open')!;
  assert.deepEqual(await applyCeoAnswer(db, d, { answers: { Q1: { option, other } } }), {});
  return d.id;
};
const events = async (type: string) => (await db.query('SELECT payload FROM events WHERE type = $1 ORDER BY id', [type])).rows.map((r) => r.payload);
const later = (days: number) =>
  db.query(`UPDATE decisions SET answered_at = answered_at - make_interval(days => ${days})`).then(() => db.query(`UPDATE events SET ts = ts - make_interval(days => ${days})`));
const setCore = async (text: string) => {
  writeFileSync(core, text, 'utf8');
  sh(repo, '-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qam', 'set up');
};

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  mcp = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});
beforeEach(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  rmSync(repo, { recursive: true, force: true });
  await initProject(db, org);
  fake = new FakeRuntime(mcp);
  fake.ask = models;
});
after(async () => {
  server.close();
  await db.end();
});

test('the quiz notices what is gone, follows the index into topics, and lets a few answers be outdated', async () => {
  await setCore(coreOf(range(0, 40)));
  const m = (await memory.loadMemory('demo'))!;
  const quiz = await makeQuiz(m, models);
  assert.equal(quiz.questions.length, 20);
  assert.equal(quiz.lost.length, 0);
  assert.ok(quiz.questions.every((q) => /项目约定/.test(q.where) && q.source.includes(q.answer)));

  const as = (inCore: number[], inTopic: number[], when?: string) => ({
    ...m,
    core: coreOf(inCore),
    topics: [{ name: 'values', title: '值', when: when ?? '要查 K 的值时', text: topicOf('值', inTopic) }],
  });
  assert.equal((await takeQuiz(as(range(0, 40), []), quiz.questions, models)).missed.length, 0);
  assert.equal((await takeQuiz(as([], range(0, 40)), quiz.questions, models)).missed.length, 0, 'found through the index');
  assert.equal((await takeQuiz(as([], range(0, 40), '不知道'), quiz.questions, models)).missed.length, 20, 'nobody would open this topic');

  // the first try is refused with what to put back; an answer that no longer holds may go, a fifth of them may not
  const numbers = quiz.questions.map((q) => Number(q.answer.slice(1)));
  const without = (n: number) => as(range(0, 40).filter((k) => !numbers.slice(0, n).includes(k)), []);
  const saved = join(paths('demo').base, 'memory-quiz.json');
  writeFileSync(saved, JSON.stringify(quiz));
  const first = await checkReview('demo', m.rev, without(2), [], models);
  assert.ok('refused' in first && first.missed.length === 2, JSON.stringify(first));
  assert.match(first.refused, new RegExp(`第 1 题：K${numbers[0]} 的值[\\s\\S]*标准答案：V${numbers[0]}[\\s\\S]*原来写在「核心记忆 › 项目约定」：- K${numbers[0]} `));
  const why = (ids: number[]) => ids.map((question) => ({ question, reason: '已经改了，旧值不再用' }));
  assert.deepEqual(await checkReview('demo', m.rev, without(2), why([1]), models).then((r) => 'refused' in r && r.missed), [2]);
  const passed = await checkReview('demo', m.rev, without(2), why([1, 2]), models);
  assert.ok('asked' in passed && passed.outdated === 2, JSON.stringify(passed));
  const next = await checkReview('demo', m.rev, without(2), [], models);
  assert.ok('asked' in next && next.asked === 18, 'an outdated question is not asked again in this review');
  assert.match(JSON.stringify(await checkReview('demo', m.rev, without(6), why([3, 4, 5]), models)), /最多只能有 4 道题算过时/);

  // without a model, or when it does not answer, the quiz says so instead of passing
  assert.ok('failed' in (await checkReview('demo', m.rev, m, [], undefined)));
  assert.match(JSON.stringify(await checkReview('demo', m.rev, m, [], async () => ({ data: null, error: 'usage limit', costUsd: 0 }))), /failed.*usage limit/);
});

test('still over budget after T2 → one card → the CEO says yes → the core shrinks, nothing is lost', async () => {
  await setCore(coreOf(range(0, 64)));
  const before = (await budget.occupancy(db, org))!;
  assert.ok(before.share > 1 && before.share < 1.2, String(before.share));

  const scheduler = new Scheduler(db, () => fake, { mcpUrl: mcp, tickMs: 50, checkMs: 100 });
  server.on('request', createApp(db, scheduler));
  const replies: string[] = [];
  let prompt = '';
  let size = '';
  fake.script('archivist', async () => {}); // T2: nothing it could do
  scheduler.start();
  try {
    const card = await waitFor(async () => (await cards())[0], 'the card');
    assert.equal((await events('memory.consolidation'))[0].level, 'T2');
    assert.equal(card.kind, 'choice');
    assert.match(card.context, /仍然占预算的 1\d\d%/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await cards()).length, 1, 'asked once');

    fake.script('archivist', async (t, req) => {
      prompt = req.prompt;
      size = (await t.call('list_submissions')).text;
      const publish = async (outdated: object[] = []) => {
        const r = await t.call('publish_memory', { summary: '全局压缩', outdated });
        replies.push(r.text);
        return r;
      };
      // 8 stay, 32 move to a topic, 24 are simply gone
      writeFileSync(core, coreOf(range(0, 8)), 'utf8');
      mkdirSync(join(repo, 'topics'), { recursive: true });
      writeFileSync(topic('values'), topicOf('值', range(8, 40)), 'utf8');
      const refused = await publish();
      assert.ok(refused.isError);
      assert.equal((await memory.loadMemory('demo'))!.topics.length, 0, 'nothing is published');
      // all but one come back; that one is outdated
      const [, id, gone] = refused.text.match(/第 (\d+) 题：K(\d+)/)!;
      writeFileSync(topic('more-values'), topicOf('别的值', range(40, 64).filter((n) => n !== Number(gone))), 'utf8');
      await publish([{ question: Number(id), reason: '这个值已经停用' }]);
    });
    await answer('A', '先别动 web 的备忘');
    await waitFor(async () => replies.length === 2, 'both publishes');
    await waitFor(async () => (await archivist()).status === 'idle', 'the run to end');
  } finally {
    await scheduler.stop();
    server.removeAllListeners('request');
  }

  assert.match(prompt, /全局压缩共同记忆（T4）：CEO 批准了决策卡 #\d+，并补充：先别动 web 的备忘/);
  assert.match(size, /这次要做全局压缩（T4）/);
  assert.match(replies[0], /没有发布，你的改动都还在。20 道考题里有 \d+ 道答不上来了/);
  assert.match(replies[1], /已发布共同记忆[\s\S]*20 道考题都答得上来（另有 1 道你标了过时）/);
  const m = (await memory.loadMemory('demo'))!;
  assert.ok((await budget.occupancy(db, org))!.share < 0.3);
  assert.equal(m.topics.length, 2);
  const archived = memory.memoryEntries('存档', m.archive);
  assert.equal(archived.length, 56, 'every entry that left the core is archived word for word');
  assert.ok(range(8, 64).every((n) => archived.some((e) => e.text === entry(n))));
  assert.match(archived[0].where, /全局压缩（T4）前的原文 › 原在「核心记忆 › 项目约定」/);
  assert.doesNotMatch(m.decisions, /全局压缩/, 'the go-ahead is not a rule for the team');

  const [published] = (await events('memory.published')).filter((e) => e.whole);
  assert.deepEqual([published.level, published.quiz.asked, published.quiz.outdated], ['T4', 20, 1]);
  const director = await store.getDirector(db, 'demo');
  const { rows } = await db.query(`SELECT body FROM messages WHERE to_agent = $1 AND body LIKE '%已生效%'`, [director.id]);
  assert.match(rows[0].body, /占预算的 \d+%，20 道考题都答得上来/);
  assert.equal(await budget.openReview(db, 'demo'), null);
  assert.equal(await tend(), false, 'done: no second try');
  assert.equal((await cards()).length, 1);
});

test('when the quiz cannot be held, T2 keeps to the limits of an ordinary publish and T4 waits', async () => {
  fake.ask = async () => ({ data: null, error: 'usage limit', costUsd: 0 });
  const scheduler = new Scheduler(db, () => fake, { mcpUrl: mcp, tickMs: 50, checkMs: 1e9 });
  server.on('request', createApp(db, scheduler));
  scheduler.start();
  const run = async (level: 'T2' | 'T4', keep: number) => {
    const { rev } = (await memory.loadMemory('demo'))!;
    await store.logEvent(db, 'demo', null, 'memory.consolidation', { level, rev, decision: level === 'T4' ? 1 : undefined });
    let reply = '';
    fake.script('archivist', async (t) => {
      writeFileSync(core, coreOf(range(0, keep)), 'utf8');
      reply = (await t.call('publish_memory', { summary: level })).text;
    });
    await store.requestWake(db, (await archivist()).id, level);
    await waitFor(async () => reply, `${level} published`);
    await waitFor(async () => (await archivist()).status === 'idle', 'the run to end');
    return reply;
  };
  try {
    await setCore(coreOf(range(0, 40)));
    assert.match(await run('T2', 20), /一次缩小了 \d+%/);
    assert.match(await run('T2', 34), /已发布共同记忆/);
    assert.equal(memory.memoryEntries('存档', (await memory.loadMemory('demo'))!.archive).length, 6, 'the originals are kept all the same');
    assert.match(await run('T4', 30), /没有发布：考题这次没跑成（usage limit）/);
    assert.deepEqual((await events('memory.published')).map((e) => e.quiz), [{ failed: 'usage limit' }]);
  } finally {
    await scheduler.stop();
    server.removeAllListeners('request');
  }
});

test('an approved compression that never gets published is tried three times, then put away', async () => {
  await setCore(coreOf(range(0, 40)));
  const director = await store.getDirector(db, 'demo');
  assert.ok('id' in (await offerFullCompression(db, org, director, '路线图第一阶段做完了，细节以后很少用到')));
  assert.match(JSON.stringify(await offerFullCompression(db, org, director, '再提一次')), /已经有一张/);

  // the answer comes while the archivist is busy with something else: that run is not the T4
  const { id: busy } = (await db.query(`INSERT INTO runs (agent_id, status) VALUES ($1, 'running') RETURNING id`, [(await archivist()).id])).rows[0];
  const card = await answer('A');
  assert.equal(await budget.openReview(db, 'demo'), null);
  await db.query(`UPDATE runs SET status = 'ok', finished_at = now() WHERE id = $1`, [busy]);
  assert.deepEqual(await budget.openReview(db, 'demo'), { level: 'T4', rev: (await memory.loadMemory('demo'))!.rev, decision: card });

  writeFileSync(core, coreOf([1]), 'utf8');
  await ran();
  assert.equal(await tend(), false, 'not at once');
  for (const attempt of [2, 3]) {
    await later(1);
    await ran(24 * 60 - 5);
    assert.equal(await tend(), true);
    assert.equal((await events('memory.consolidation')).at(-1).attempt, attempt);
    await ran();
  }
  await later(1);
  assert.equal(await tend(), false);
  assert.equal(readFileSync(core, 'utf8'), coreOf(range(0, 40)), 'the unpublished edit is gone from the folder');
  assert.match(sh(repo, 'stash', 'list'), /unpublished T4/);
  assert.equal((await events('memory.compression.failed')).length, 1);
  assert.equal(await tend(), false);
  assert.equal((await events('memory.compression.failed')).length, 1, 'said once');
  const { rows } = await db.query(`SELECT body FROM messages WHERE to_agent = $1 AND body LIKE '%已经放弃%'`, [director.id]);
  assert.equal(rows.length, 1);
});

test('"not now" holds for two weeks; other cards still become part of the memory', async () => {
  await setCore(coreOf(range(0, 64)));
  await store.logEvent(db, 'demo', null, 'memory.consolidation', { level: 'T2' });
  await ran();
  await tend();
  await answer('B');
  assert.equal((await events('memory.consolidation')).length, 1, 'nothing starts');
  assert.equal((await archivist()).wake_requested_at, null);
  await tend();
  assert.match(JSON.stringify(await offerFullCompression(db, org, await store.getDirector(db, 'demo'), '阶段结束')), /14 天内不要再提/);
  assert.equal((await cards()).length, 1);
  await later(15);
  await tend();
  assert.equal((await cards()).length, 2);

  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const { raiseChoice } = await import('../src/decisions.ts');
  const { sampleCard } = await import('./helpers.ts');
  const d = await raiseChoice(db, web, sampleCard as any);
  await answerDecision(db, d, { answers: { Q1: { option: 'A' } } }, 'ceo');
  assert.match((await memory.loadMemory('demo'))!.decisions, new RegExp(`#${d.id}「导出格式」`));
  assert.ok(existsSync(core));
});
