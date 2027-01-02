import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { RunRequest } from '../src/runtimes/types.ts';
import { gitIdentity, makeRemote, setupEnv, sh, stopped, waitFor, writeOrg } from './helpers.ts';

// What counts in a review, how often there is one, and what a card says while there is none yet.
const dir = setupEnv();
writeOrg('demo', makeRemote(dir));

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const store = await import('../src/store.ts');
const subs = await import('../src/subscriptions.ts');
const { laterIdeas } = await import('../src/talk.ts');
const { usageReport } = await import('../src/usage.ts');
const { parseWorkerResult } = await import('../src/workers.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let base = '';
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;
let prompts: string[] = [];
const json = (o: object) => '```json\n' + JSON.stringify({ status: 'done', summary: '看完了', ...o }) + '\n```';
const lead = async () => (await store.getAgentByName(db, 'demo', 'web'))!;
const tree = () => paths('demo').worktree('web');
const bug = { problem: 'order.js:12 重复下单', steps: '断网后再点一次提交' };
const cardOf = async (id: number) => (await store.getDecision(db, id))!;

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake = new FakeRuntime(`${base}/mcp`);
  const on = () => ({ run: (req: RunRequest) => (req.token || prompts.push(req.prompt), fake.run(req)), probe: () => fake.probe() });
  scheduler = new Scheduler(db, on, { mcpUrl: `${base}/mcp`, tickMs: 50 });
  server.on('request', createApp(db, scheduler));
  scheduler.start();
});
after(async () => {
  await scheduler.stop();
  server.close();
  await db.end();
});
beforeEach(() => {
  prompts = [];
  fake.scripts.clear();
  for (const id of ['claude', 'codex']) subs.noteAccount(id, { installed: true, loggedIn: true, plan: 'max', can: { search: true, image: false } });
});

// The lead calls a tool in a turn of its own; what it is told.
// No turn runs or is about to: one that began before a review ended does not know its result yet.
const quiet = () => waitFor(async () => !(await db.query(`SELECT 1 FROM agents WHERE status = 'running' OR wake_requested_at <= now()`)).rowCount, 'nobody at work');
async function tell(name: string, args: Record<string, unknown>): Promise<string> {
  let said: string | undefined;
  await quiet();
  fake.script('web', async (t) => void (said = (await t.call(name, args)).text));
  await store.requestWake(db, (await lead()).id, 'test');
  const got = await waitFor(async () => said, name);
  await quiet();
  return got;
}
async function release(file: string, text: string): Promise<number> {
  writeFileSync(join(tree(), file), text);
  sh(tree(), 'add', '.');
  sh(tree(), ...gitIdentity, 'commit', '-q', '--allow-empty', '-m', `web: ${file}`);
  await tell('push_branch', {});
  return Number((await tell('request_deploy', { summary: '一次上线', test_result: '无', rollback: 'revert' })).match(/#(\d+)/)![1]);
}
const reviewed = (id: number) => waitFor(async () => { const d = await cardOf(id); return !/进行中/.test(d.context) && d; }, `the review of #${id}`);
const inbox = async (name: string) => (await db.query(`SELECT m.body, m.priority FROM messages m JOIN agents a ON a.id = m.to_agent WHERE a.name = $1 AND m.kind = 'system' ORDER BY m.id DESC LIMIT 1`, [name])).rows[0];

test('a finding counts only with the steps that set it off; the rest can wait', () => {
  const spec = { kind: 'review', return: { summary_chars: 100 } } as any;
  const r = parseWorkerResult(json({ must_fix: [bug, { problem: '也许很慢', steps: ' ' }, '没有步骤'], later: ['改个名字', '补注释'], issues: ['旧格式'] }), spec);
  assert.deepEqual([r.must_fix, r.later, r.issues], [[bug], ['也许很慢', '没有步骤', '改个名字'], []]);
  assert.deepEqual(parseWorkerResult(json({}), spec).must_fix, [], 'nothing is an answer too');
  assert.equal(parseWorkerResult('写错了格式', spec).must_fix, undefined);
  assert.equal(parseWorkerResult(json({ issues: ['x'] }), { return: { summary_chars: 100 } } as any).must_fix, undefined, 'other work is as it was');
});

test('a release is reviewed, what was found is looked at once more, and that is all', async () => {
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  fake.script('reviewer', async () => { await held; return { resultText: json({ must_fix: [bug], later: ['变量名不清楚'] }) }; });
  const first = await release('order.js', 'one\n');
  await waitFor(async () => prompts.length === 1, 'the review runs');
  assert.match(prompts[0], /\+one/);
  assert.match(prompts[0], /没有就留空/);

  // nobody approves by accident what is still being looked at
  const answer = (body: object) => fetch(`${base}/api/decisions/${first}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const early = await answer({ answers: { deploy: { option: 'go' } } });
  assert.deepEqual([early.status, ((await early.json()) as any).review], [409, true]);
  assert.equal((await cardOf(first)).status, 'open');
  go();

  const card = await reviewed(first);
  assert.match(card.context, /\*\*上线前必须修（1）\*\*：\n- order\.js:12 重复下单 \*\*触发\*\*：断网后再点一次提交/);
  assert.match(card.context, /\*\*以后再修（1）\*\*，已加入“以后再做”：\n- 变量名不清楚/);
  const [q] = card.card.questions;
  assert.deepEqual([q.recommendation, q.options.find((o: any) => o.id === 'hold').cost], ['hold', '有 1 条上线前必须修的问题']);
  assert.match((await laterIdeas(db, 'demo'))[0].text, new RegExp(`部署卡 #${first} [\\s\\S]*- 变量名不清楚`));
  await waitFor(async () => /只看修过的地方/.test((await inbox('web'))?.body ?? ''), 'the one who asked is told');

  // fixed: only what has changed since, with the points of the first; the card with the bug is off the table
  fake.script('reviewer', async () => ({ resultText: json({ must_fix: [bug] }) }));
  const second = await release('order.js', 'one\ntwo\n');
  await reviewed(second);
  assert.match(prompts[1], /\*\*复查\*\*，只做这一次[\s\S]*1\. order\.js:12 重复下单（触发：断网后再点一次提交）/);
  assert.match(prompts[1], /不用再提：\n- 变量名不清楚/);
  assert.match(prompts[1], /\n one\n\+two/, 'the diff begins where the first review ended');
  assert.equal((await cardOf(first)).status, 'withdrawn');

  // no third one: the card says what nobody has looked at
  const third = await release('order.js', 'one\ntwo\nthree\n');
  const text = (await cardOf(third)).context;
  assert.match(text, new RegExp(`部署卡 #${second} 时已复查过，不再审查。之后又改了 1 个文件，没有审查过。复查时还有的问题：\\n- order\\.js:12`));
  assert.equal(prompts.length, 2);

  const { accuracy } = (await usageReport(db, 'demo')) as any;
  assert.deepEqual([accuracy.reviews_with_issues, accuracy.reviews], [2, 2]);

  // once it is live the next release starts afresh, and one without findings is not counted as one with
  const res = await fetch(`${base}/api/decisions/${third}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers: { deploy: { option: 'go' } } }) });
  assert.ok(((await res.json()) as any).deployed);
  fake.script('reviewer', async () => ({ resultText: json({}) }));
  const fourth = await reviewed(await release('menu.js', 'menu\n'));
  assert.match(fourth.context, /\*\*上线前必须修\*\*：没有/);
  assert.equal(fourth.card.questions[0].recommendation, 'go');
  assert.doesNotMatch(prompts[2], /复查/);
  const after = ((await usageReport(db, 'demo')) as any).accuracy;
  assert.deepEqual([after.reviews_with_issues, after.reviews], [2, 3]);

  // nothing to fix: what comes on top is new work, and only that is looked at
  fake.script('reviewer', async () => ({ resultText: json({}) }));
  await reviewed(await release('more.js', 'more\n'));
  assert.match(prompts[3], /只看下面这些之后的改动/);
  assert.match(prompts[3], /\+more/);
  assert.doesNotMatch(prompts[3], /\+menu/);
  // the same commit again: the review stands
  const same = await tell('request_deploy', { summary: '再交一次', test_result: '无', rollback: 'revert' });
  assert.match((await cardOf(Number(same.match(/#(\d+)/)![1]))).context, /沿用部署卡 #\d+ 的，之后没有改动/);
  assert.equal(prompts.length, 4);
});

test('whoever has raised a card can take it back, and a newer one of the same branch takes its place', async () => {
  fake.script('reviewer', async (_t, req) => stopped(req.signal).then(() => ({ isError: true, error: 'killed' })));
  const first = await release('a.js', 'a\n');
  await waitFor(async () => prompts.length === 1, 'the review runs');
  assert.match((await cardOf(first)).context, /\*\*上线到\*\*：这台电脑上的项目文件夹。不会发布到网上，也不会出现在 GitHub 上。/);
  assert.match((await cardOf(first)).card.questions[0].question, /放进项目文件夹？$/);

  assert.match(await tell('withdraw_card', { decision_id: first, reason: '链接写错了' }), new RegExp(`已撤回决策卡 #${first}`));
  const gone = await cardOf(first);
  assert.deepEqual([gone.status, gone.answer, gone.answered_by], ['withdrawn', { text: '链接写错了' }, 'web']);
  const review = async (id: number) => (await db.query(`SELECT status FROM workers WHERE decision_id = $1`, [id])).rows.map((r) => r.status);
  assert.deepEqual(await review(first), ['killed'], 'nobody goes on reading it');
  const late = await fetch(`${base}/api/decisions/${first}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers: { deploy: { option: 'go' } }, unreviewed: true }) });
  assert.equal(late.status, 404, 'nor can it be approved any more');
  assert.match(await tell('withdraw_card', { decision_id: first, reason: 'x' }), /已经答复过了，撤不回来/);

  // the next one: what came before it is in it, findings or none
  fake.script('reviewer', async () => ({ resultText: json({}) }), async () => ({ resultText: json({}) }));
  const second = await release('a.js', 'b\n');
  await reviewed(second);
  assert.match(prompts[1], /\+b/);
  assert.doesNotMatch(prompts[1], /\*\*复查/, 'a review that was broken off is none');
  const third = await release('b.js', 'b\n');
  await reviewed(third);
  assert.deepEqual([(await cardOf(second)).status, (await cardOf(second)).answer, (await cardOf(third)).status], ['withdrawn', { text: '已有更新的部署卡' }, 'open']);

  // only one's own, and not what Cast itself asks
  const director = (await store.getAgentByName(db, 'demo', 'director'))!;
  const other = await store.insertDecision(db, { projectId: 'demo', raisedBy: director.id, level: 'ceo', kind: 'open', title: '颜色', context: '', card: { question: '颜色？' } } as any);
  assert.match(await tell('withdraw_card', { decision_id: other.id, reason: 'x' }), /不是你提的/);
  const system = await store.insertDecision(db, { projectId: 'demo', raisedBy: (await lead()).id, level: 'ceo', kind: 'choice', title: '压缩', context: '', card: { questions: [] }, action: { type: 'compress' } } as any);
  assert.match(await tell('withdraw_card', { decision_id: system.id, reason: 'x' }), /Cast 自己提的/);
  await tell('withdraw_card', { decision_id: third, reason: '不上了' });
});

test('a card that was approved while the review was still running: whoever asked for it is told to fix it at once', async () => {
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  fake.script('reviewer', async () => { await held; return { resultText: json({ must_fix: [bug] }) }; });
  const id = await release('late.js', 'late\n');
  const res = await fetch(`${base}/api/decisions/${id}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers: { deploy: { option: 'go' } }, unreviewed: true }) });
  assert.ok(((await res.json()) as any).deployed);
  go();
  await waitFor(async () => /审查完成前已经批准[\s\S]*马上修好/.test((await inbox('web'))?.body ?? ''), 'told');
  assert.equal((await inbox('web')).priority, 'urgent');
});

test('a task: one review, one more look at the fixes, and no third', async () => {
  const { id } = await store.createTask(db, { projectId: 'demo', title: '下单', brief: 'b', acceptance: 'a', ownerAgentId: (await lead()).id, createdBy: null });
  const ask = (title: string) => tell('spawn_worker', { kind: 'review', title, brief: '看下单', acceptance: 'a', task_id: id });
  const commit = (name: string, message: string) => (writeFileSync(join(tree(), name), `${message}\n`), sh(tree(), 'add', '.'), sh(tree(), ...gitIdentity, 'commit', '-qm', message));
  const done = (n: number) => waitFor(async () => (await db.query(`SELECT 1 FROM workers WHERE task_id = $1 AND status = 'done'`, [id])).rowCount === n, `${n} done`);
  fake.script('worker', async () => ({ resultText: json({ must_fix: [bug] }) }), async () => ({ resultText: json({ must_fix: [bug] }) }));
  assert.match(await ask('审查'), /已派出 Worker #\d+（codex，审查/);
  await done(1);
  commit('order.js', 'web: no second order');
  commit('refund.js', 'web: refunds');
  assert.match(await ask('再审'), /已派出 Worker #\d+（codex，复查/);
  await done(2);
  assert.match(prompts[1], /\*\*复查\*\*，只做这一次[\s\S]*order\.js:12[\s\S]*还没有人看过（`git diff [0-9a-f]{8} HEAD`）[\s\S]*web: no second order\n- [0-9a-f]+ web: refunds\n[\s\S]*按第一次审查完整地看[\s\S]*看下单/, 'what is new counts, whatever it is for');
  assert.match(await ask('三审'), /已经审查过，也复查过了（Worker #\d+），不再审查/);
  const bodies = (await db.query(`SELECT body FROM messages WHERE kind = 'report' AND task_id = $1 ORDER BY id`, [id])).rows.map((r) => r.body);
  assert.match(bodies[0], /必须修（1）：\n- order\.js:12 重复下单\n  触发：断网后再点一次提交[\s\S]*派一次复查/);
  assert.match(bodies[1], /这已经是复查，不再审查/);
});

test('whoever may run any command can neither push nor approve, and releases go out by themselves if the CEO wants that', async () => {
  const { savePermissions } = await import('../src/project.ts');
  const { noPushTo, pushBranch } = await import('../src/git.ts');
  const post = (path: string, body: object, headers = {}) => fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.deepEqual(loadOrg('demo').permissions, { access: 'listed', release: 'ask' }, 'a project from before stays as it was');
  savePermissions('demo', { access: 'project' });
  let id = 0;
  try {
    fake.script('reviewer', async () => ({ resultText: json({}) }));
    id = await release('free.js', 'free\n');
    await reviewed(id);
    const go = { answers: { deploy: { option: 'go' } } };
    assert.equal((await post(`decisions/${id}/answer`, go)).status, 403, 'a command says not which page it comes from');
    assert.equal((await post('projects/demo/permissions', { release: 'auto' })).status, 400);
    savePermissions('demo', { access: 'full' });
    assert.equal((await post(`decisions/${id}/answer`, go)).status, 403, 'the same without limits');
    assert.equal((await cardOf(id)).status, 'open');

    // what an agent starts cannot push to the repository of the project, and reads why; the coordinator can
    const env = { ...process.env, ...(await noPushTo(paths('demo').repo)) };
    const push = spawnSync('git', ['push', 'origin', 'HEAD:main'], { cwd: tree(), env, encoding: 'utf8' });
    assert.notEqual(push.status, 0);
    assert.match(push.stderr, /needs-the-approval-of-the-user/);
    assert.equal(spawnSync('git', ['fetch', 'origin'], { cwd: tree(), env }).status, 0);
    assert.match(await pushBranch(tree(), 'coord/web'), /up-to-date/);

    const set = await post('projects/demo/permissions', { release: 'auto' }, { Origin: base });
    assert.deepEqual([set.status, loadOrg('demo').permissions], [200, { access: 'full', release: 'auto' }]);
    fake.script('reviewer', async () => ({ resultText: json({ must_fix: [bug] }) }), async () => ({ resultText: json({}) }));
    const bad = await release('auto.js', 'one\n');
    await reviewed(bad);
    assert.equal((await cardOf(bad)).status, 'open', 'with something to fix it waits for the CEO');
    // what it would make public is for the CEO to say
    fake.script('reviewer', async () => ({ resultText: json({}) }));
    const personal = await release('contact.js', "call('139 1357 2468')\n");
    await reviewed(personal);
    const held = await cardOf(personal);
    assert.deepEqual([held.status, held.card.questions[0].recommendation], ['open', 'go']);
    assert.match(held.context, /上线后会公开.*电话号码 139…68（contact\.js:1）/);
    sh(tree(), 'rm', '-q', 'contact.js');
    fake.script('reviewer', async () => ({ resultText: json({}) }));
    const good = await release('auto.js', 'two\n');
    const gone = await waitFor(async () => { const d = await cardOf(good); return d.status === 'answered' && d; }, 'the release');
    assert.equal(gone.answer?.answers?.deploy?.option, 'go');
    await waitFor(async () => sh(paths('demo').repo, 'rev-parse', 'origin/main') === (gone.action as any).sha, 'it is live');
    const said = (await db.query(`SELECT body FROM messages WHERE body ~ $1`, [`#${good}[^0-9]`])).rows.map((r) => r.body).join('\n');
    assert.match(said, /项目设置（自动上线）/, 'nobody is told that the CEO has said so');
  } finally {
    savePermissions('demo', { access: 'listed', release: 'ask' });
  }
});
