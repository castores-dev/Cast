import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { RunRequest } from '../src/runtimes/types.ts';
import { gitIdentity, makeRemote, setupEnv, sh, stopped, waitFor } from './helpers.ts';

// The main agent: the conversation with the CEO, its own sub agents from the task to the release, stopping and
// changing work, and going on with another subscription. The project has nobody else in it.
const dir = setupEnv();
const remote = makeRemote(dir);
const file = join(process.env.PROJECTS_DIR!, 'solo.yaml');
const write = (director = '{ title: 总监 }') =>
  writeFileSync(file, `id: solo\nname: solo\nrepo: ${JSON.stringify(remote)}\ngoal: demo\nlimits: { max_concurrent_runs: 1, run_timeout_minutes: 1, max_turns_per_run: 5 }\ndirector: ${director}\nleads: []\n`);
write();

const { config, systemName, VERSION } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths, saveSubscription } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp, createToolsDoor } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const store = await import('../src/store.ts');
const quota = await import('../src/quota.ts');
const subs = await import('../src/subscriptions.ts');
const { getWorker } = await import('../src/workers.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let base = '';
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;
let ran: { on: string; req: RunRequest }[] = [];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const report = (o: object = {}) => '```json\n' + JSON.stringify({ status: 'done', summary: 'ok', ...o }) + '\n```';

const api = async (path: string, body?: unknown): Promise<any> => {
  const res = await fetch(`${base}/api${path}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data: any = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(data)}`);
  return data;
};
const tell = (text: string, more: object = {}) => api('/projects/solo/talk', { text, ...more });
// Says something to all that the main agent has read and not answered.
const answer = async (t: any, text: string, more: object = {}) =>
  t.call('reply', { text, answers: (await db.query(`SELECT id FROM talk WHERE who = 'ceo' AND seen_at IS NOT NULL AND answered_at IS NULL`)).rows.map((r) => Number(r.id)), ...more });
const talk = async () => (await db.query(`SELECT who, text, payload, seen_at IS NOT NULL AS seen, run_id FROM talk ORDER BY id`)).rows;
const spoken = async () => (await talk()).filter((s) => s.who !== 'system').map((s) => `${s.who}: ${s.text}`);
const told = async () => (await talk()).filter((s) => s.who === 'system').map((s) => s.payload);
const main = () => store.getDirector(db, 'solo');
const turns = () => ran.filter((r) => r.req.name === 'director');
const idle = () => waitFor(async () => { const a = await main(); return a.status === 'idle' && !a.wake_requested_at; }, 'the main agent to be done');
const forever = (_t: unknown, req: RunRequest) => stopped(req.signal).then(() => ({ isError: true, error: 'killed' }));
const idIn = (text: string) => Number(text.match(/#(\d+)/)?.[1]);

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('solo'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake = new FakeRuntime(`${base}/mcp`);
  const on = (id: string) => ({ run: (req: RunRequest) => (ran.push({ on: id, req }), fake.run(req)), probe: () => fake.probe() });
  scheduler = new Scheduler(db, on, { mcpUrl: `${base}/mcp`, tickMs: 40 });
  server.on('request', createApp(db, scheduler));
  scheduler.start();
});
after(async () => {
  await scheduler.stop();
  server.close();
  await db.end();
});
beforeEach(async () => {
  fake.scripts.clear();
  fake.handlers.clear();
  await idle();
  write();
  await db.query('UPDATE messages SET read_at = now() WHERE read_at IS NULL'); // what nobody has read holds a reply back
  await db.query('DELETE FROM runtime_quota; DELETE FROM idea_attachments; DELETE FROM talk; DELETE FROM ideas');
  await store.setAgentRuntime(db, 'solo', 'director', 'claude', null);
  const list = join(config.accountsDir, 'subscriptions.json');
  if (existsSync(list)) writeFileSync(list, '{}');
  for (const id of ['claude', 'codex']) subs.noteAccount(id, { installed: true, loggedIn: true, plan: 'max', can: { search: true, image: false }, standing: true, sees: true });
  ran = [];
});

test('what the CEO says arrives word for word, and only what the main agent answers with reply is shown', async () => {
  fake.script('director', async (t) => {
    await answer(t, '首页会改成两栏，今天完成。');
    return { resultText: 'internal notes' };
  });
  await tell('首页改成两栏，按钮不要动');
  await idle();
  assert.deepEqual(await spoken(), ['ceo: 首页改成两栏，按钮不要动', 'agent: 首页会改成两栏，今天完成。']);
  const [{ req }] = turns();
  assert.match(req.prompt, /CEO 刚对你说[\s\S]*首页改成两栏，按钮不要动/);
  assert.doesNotMatch(req.prompt, /唤醒原因|talk/, 'the message itself is the reason');
  assert.equal(req.cwd, paths('solo').worktree('director'), 'it has a branch of its own');
  assert.equal(req.permissionMode, 'dontAsk');

  // the page: who said what, and how long the answer took
  const { items } = await api('/projects/solo/feed');
  const said = items.filter((x: any) => x.kind === 'talk');
  assert.deepEqual(said.map((x: any) => [x.who, x.waits]).sort(), [['agent', false], ['ceo', false]]);

  // in the same session nothing is told twice
  fake.script('director', async (t) => void (await answer(t, '好')));
  await tell('标题也大一点');
  await idle();
  assert.doesNotMatch(turns()[1].req.prompt, /按钮不要动/);
  await assert.rejects(tell('  '), /还没有写内容/);
});

test('what there is to see goes into the conversation itself: pictures and files, and a page only as a stranger', async () => {
  const at = paths('solo').worktree('director');
  writeFileSync(join(at, 'chart.png'), PNG);
  writeFileSync(join(at, '价格.csv'), 'name,price\n"a, b",1\n');
  writeFileSync(join(at, 'mock.html'), '<script>fetch("/api/projects")</script>');
  writeFileSync(join(at, '.env'), 'SECRET=1');
  writeFileSync(join(at, 'run.exe'), 'x');
  const no: string[] = [];
  fake.script('director', async (t) => {
    for (const path of ['.env', 'run.exe', 'none.png', '../../../etc/passwd.txt', '#99']) no.push((await answer(t, '不该出现', { files: [path] })).text);
    await answer(t, '三份都在这里。', { files: ['chart.png', '价格.csv', 'mock.html'] });
  });
  await tell('给我看看结果');
  await idle();
  for (const f of ['chart.png', '价格.csv', 'mock.html', '.env', 'run.exe']) rmSync(join(at, f));
  assert.equal(no.length, 5);
  assert.ok(no.every((s) => !s.includes('CEO 看到了')), no.join('\n'));
  const feed = await api('/projects/solo/feed');
  const said = feed.items.filter((x: any) => x.who === 'agent').at(-1);
  assert.equal(said.text, '三份都在这里。');
  assert.deepEqual(said.files.map((f: any) => f.name), ['chart.png', '价格.csv', 'mock.html']);
  assert.ok(!feed.items.some((x: any) => x.text === '不该出现'), 'nothing is said without its files');

  const open = (i: number, more = '') => fetch(`${base}/api/attachments/${said.files[i].id}${more}`);
  const [picture, table, page, saved] = await Promise.all([open(0), open(1), open(2), open(1, '?download')]);
  assert.deepEqual(Buffer.from(await picture.arrayBuffer()), PNG);
  assert.match(table.headers.get('content-type')!, /^text\/csv; charset=utf-8/i);
  assert.match(table.headers.get('content-disposition')!, /^inline/);
  assert.match(saved.headers.get('content-disposition')!, /^attachment; .*%E4%BB%B7%E6%A0%BC\.csv$/);
  assert.doesNotMatch(table.headers.get('content-security-policy') ?? '', /sandbox/);
  assert.match(page.headers.get('content-security-policy')!, /^sandbox allow-scripts allow-popups;/, 'it has no part in the dashboard');
  assert.doesNotMatch(page.headers.get('content-security-policy')!, /allow-same-origin/);
});

test('without reply its last words are the answer; a run that fails leaves the message for the next one', async () => {
  fake.script('director', async () => ({ resultText: '还没有开始。' }));
  await tell('做到哪了');
  await idle();
  assert.deepEqual(await spoken(), ['ceo: 做到哪了', 'agent: 还没有开始。']);

  await db.query('DELETE FROM talk');
  const retry = scheduler as unknown as { retryLater: (a: unknown, reasons: string[]) => Promise<void> };
  const later = retry.retryLater;
  retry.retryLater = async (a: any, reasons) => store.requestWake(db, a.id, reasons[0]); // at once
  try {
    fake.script('director', async () => ({ isError: true, error: 'the network went away' }), async (t) => void (await answer(t, '在做。')));
    await tell('现在呢');
    await waitFor(async () => (await spoken()).length === 2, 'the answer');
  } finally {
    retry.retryLater = later;
  }
  assert.deepEqual(await spoken(), ['ceo: 现在呢', 'agent: 在做。']);
  assert.match(turns()[2].req.prompt, /现在呢/);
});

test('what is said during a run reaches it with the next result, and wakes nobody a second time', async () => {
  let heard = '';
  fake.script('director', async (t) => {
    await tell('等一下，用蓝色');
    heard = (await t.call('get_inbox')).text;
    await answer(t, '改用蓝色。');
  });
  await tell('画一个按钮');
  await idle();
  assert.match(heard, /CEO 刚对你说的[\s\S]*等一下，用蓝色/);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(turns().length, 1);
});

test('what it reads during a run and passes over goes to it once more, and only once', async () => {
  let after = '';
  fake.script(
    'director',
    async (t) => {
      await answer(t, '在画。');
      await tell('另外加一个返回按钮');
      await t.call('get_inbox');
      after = (await t.call('reply', { text: '按钮画好了。', answers: [] })).text;
    },
    async (t) => void (await t.call('reply', { text: '还在看。', answers: [] })),
  );
  await tell('画一个按钮');
  await waitFor(async () => turns().length === 2, 'the second turn');
  await idle();
  assert.match(after, /你没有回应[\s\S]*另外加一个返回按钮/);
  assert.match(turns()[1].req.prompt, /CEO 第 \d+ 句.*上一轮送到过，你没有回应.*：另外加一个返回按钮/);
  assert.doesNotMatch(turns()[1].req.prompt.split('CEO 刚对你说')[1], /画一个按钮/);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(turns().length, 2);

  // a coordinator that goes down in the middle loses nothing either
  const { id } = await tell('颜色深一点');
  await idle();
  const run = (await db.query(`INSERT INTO runs (agent_id, reasons, status) VALUES ($1, '{}', 'running') RETURNING id`, [(await main()).id])).rows[0].id;
  await db.query('UPDATE talk SET run_id = $2, answered_at = NULL, seen_at = now() WHERE id = $1', [id, run]);
  await store.recoverStaleRuns(db);
  assert.equal((await db.query('SELECT seen_at FROM talk WHERE id = $1', [id])).rows[0].seen_at, null);
});

test('what others have sent in the meantime holds a reply back, once', async () => {
  const said: string[] = [];
  fake.script('director', async (t) => {
    const me = await main();
    const send = (body: string, more: object = {}) => store.sendMessage(db, { projectId: 'solo', from: null, to: me.id, kind: 'report', body, priority: 'normal', ...more });
    await send('just so you know', { priority: 'info' });
    await send('my own', { from: me.id });
    said.push((await answer(t, '还在测试。')).text);
    await send('Worker #9 finished: 3 tests fail');
    const report = { progress_md: '测试都通过了' };
    const [first, held] = await Promise.all([t.call('reply', { text: '测试都通过了。', answers: [] }), t.call('publish_briefing', report)]);
    said.push(first.text);
    assert.match(held.text, /还没有发出：有 1 条你没读过的消息：\n- coordinator：Worker #9 finished: 3 tests fail\n和这份汇报有关/);
    assert.equal((await store.latestBriefing(db, 'solo'))?.progress_md, undefined);
    assert.match((await t.call('publish_briefing', report)).text, /汇报已更新/, 'once');
    said.push((await t.call('reply', { text: '有 3 个测试没过，在修。', answers: [] })).text);
    await send('Worker #10 finished');
    await t.call('get_inbox');
    said.push((await t.call('reply', { text: '修好了。', answers: [] })).text);
  });
  await tell('测试怎么样');
  await idle();
  assert.match(said[1], /还没有发出：有 1 条你没读过的消息：\n- coordinator：Worker #9 finished: 3 tests fail\n/);
  assert.deepEqual(await spoken(), ['ceo: 测试怎么样', 'agent: 还在测试。', 'agent: 有 3 个测试没过，在修。', 'agent: 修好了。']);
});

test('what the CEO says at work arrives once, whatever is called at the same time', async () => {
  const long = `把首页改成两栏，${'左边放导航，右边放内容，'.repeat(30)}最后加页脚。`;
  const got: string[] = [];
  fake.script('director', async (t) => {
    const { id } = await tell(long);
    // each of the two takes its turn to be first
    const state = await t.call('read_project_state');
    const reply = await t.call('reply', { text: '好，马上做。', answers: [] });
    got.push(state.text + reply.text, String(id));
    assert.deepEqual(JSON.parse(state.text.split('\n---\n')[0]).cast, { version: VERSION, system: systemName() });
    await answer(t, '两栏做好了。');
  });
  await tell('开始吧');
  await idle();
  assert.equal(got[0].split(long).length - 1, 1, 'in full once');
  assert.match(got[0], new RegExp(`他还有话你没有回应，处理完再结束这一轮（全文已经给过你）：\\n[\\s\\S]*- 第 ${got[1]} 句：把首页改成两栏.*…$`));
});

test('pictures and files go with the message, and on with the work', async () => {
  let spawned = '';
  fake.script('director', async (t, req) => {
    spawned = (await t.call('spawn_worker', { kind: 'research', title: 'Look', brief: 'b', acceptance: 'a', pictures: req.images })).text;
    assert.equal((await t.call('spawn_worker', { kind: 'research', title: 'Look', brief: 'b', acceptance: 'a', pictures: ['/etc/hosts'] })).isError, true);
  });
  fake.script('worker', async () => ({ resultText: report() }));
  subs.noteAccount('claude', { installed: true, loggedIn: true, plan: 'max', standing: true, sees: false });
  await tell('照这个做', { files: [{ name: 'draft.png', data: PNG.toString('base64') }] });
  const w = await waitFor(async () => { const x = spawned ? await getWorker(db, idIn(spawned)) : undefined; return x?.status === 'done' && x; }, 'the sub agent');
  const [picture] = turns()[0].req.images!;
  assert.match(picture, /draft\.png$/);
  assert.ok(turns()[0].req.prompt.includes(picture));
  assert.equal(w.runtime, 'codex', 'the first one does not see');
  assert.deepEqual(ran.find((r) => r.req.name === 'worker')!.req.images, [picture]);
});

test('a task of its own, from a sub agent to the release card and to main', async () => {
  const p = paths('solo');
  let id = 0;
  let worker = 0;
  fake.script('director', async (t) => {
    id = idIn((await t.call('create_task', { title: '两栏首页', brief: 'b', acceptance: 'a' })).text);
    worker = idIn((await t.call('spawn_worker', { kind: 'code', title: 'Two columns', brief: 'b', acceptance: 'a', task_id: id })).text);
    await answer(t, '开始做了。', { task_id: id });
  });
  fake.script('worker', async (_t, req) => {
    writeFileSync(join(req.cwd, 'home.html'), '<main></main>\n');
    sh(req.cwd, 'add', '.');
    sh(req.cwd, ...gitIdentity, 'commit', '-m', 'Two columns');
    return { resultText: report({ summary: 'two columns' }) };
  });
  const said: string[] = [];
  fake.handlers.set('director', async (t) => {
    if (said.length) return;
    said.push((await t.call('get_inbox')).text);
    for (const [tool, args] of [['merge_worker', { worker_id: worker }], ['push_branch', {}], ['request_deploy', { summary: '首页两栏', test_result: 'ok', rollback: 'revert', task_id: id }]] as const) said.push((await t.call(tool, args)).text);
  });
  await tell('首页做成两栏');
  const card = await waitFor(async () => (await api('/projects/solo/state')).decisions[0], 'the card');
  assert.equal(card.kind, 'deploy');
  assert.match(said[0], /two columns/);
  assert.equal((await store.getTask(db, id))!.status, 'doing');
  assert.equal(sh(remote, 'ls-tree', '--name-only', 'main').includes('home.html'), false, 'nothing is live without a yes');

  let own = false;
  fake.script('director', async (t) => void (own = (await t.call('resolve_decision', { decision_id: card.id, answers: { deploy: { option: 'go' } }, reason: 'x' })).isError));
  await tell('等我看一下');
  await idle();
  assert.equal(own, true, 'nor can it say yes itself');
  await api(`/decisions/${card.id}/answer`, { answers: { deploy: { option: 'go' } }, unreviewed: true });
  await waitFor(async () => sh(remote, 'ls-tree', '--name-only', 'main').includes('home.html'), 'main to move');
  await idle();
  assert.equal(sh(p.worktree('director'), 'status', '--porcelain'), '');
});

test('what it has not released yet stays on top of main when main moves', async () => {
  const p = paths('solo');
  const tree = p.worktree('director');
  writeFileSync(join(tree, 'mine.txt'), 'mine\n');
  sh(tree, 'add', '.');
  sh(tree, ...gitIdentity, 'commit', '-m', 'mine');
  const other = join(dir, 'other');
  sh(dir, 'clone', '-q', remote, other);
  writeFileSync(join(other, 'theirs.txt'), 'theirs\n');
  sh(other, 'add', '.');
  sh(other, ...gitIdentity, 'commit', '-m', 'theirs');
  sh(other, 'push', '-q', 'origin', 'HEAD:main');
  await tell('有新的吗');
  await idle();
  assert.ok(existsSync(join(tree, 'theirs.txt')) && existsSync(join(tree, 'mine.txt')));
  assert.match(turns()[0].req.prompt, /分支已经接到它后面，带着你还没上线的 1 个提交/);
  sh(tree, 'reset', '--hard', '-q', 'origin/main');
});

test('the CEO stops its turn: nothing is retried, and the next message starts from there', async () => {
  fake.script('director', forever, async (t) => void (await answer(t, '好，不做了。')));
  await tell('重写整个网站');
  await waitFor(async () => turns().length === 1, 'the turn');
  assert.deepEqual(await api('/projects/solo/talk/stop', {}), { stopped: true });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(turns().length, 1, 'it stays stopped');
  assert.deepEqual(await told(), [{ what: 'stopped' }]);
  assert.deepEqual(await api('/projects/solo/talk/stop', {}), { stopped: false });
  await tell('只改首页');
  await idle();
  assert.match(turns()[1].req.prompt, /CEO 停下了你的上一轮/);
  assert.match(turns()[1].req.prompt, /只改首页/);
  assert.doesNotMatch(turns()[1].req.prompt.split('CEO 刚对你说')[1], /重写整个网站/);
});

test('stopping a task ends its sub agents at once, by the main agent or by the CEO', async () => {
  fake.handlers.set('worker', forever);
  const start = async () => {
    let ids = [0, 0];
    fake.script('director', async (t) => {
      const task = idIn((await t.call('create_task', { title: 'Long', brief: 'b', acceptance: 'a' })).text);
      ids = [task, idIn((await t.call('spawn_worker', { kind: 'code', title: 'Long work', brief: 'b', acceptance: 'a', task_id: task })).text)];
    });
    await tell('做一件很久的事');
    await waitFor(async () => ids[1] && (await getWorker(db, ids[1]))!.status === 'running', 'the sub agent to run');
    await idle();
    return ids;
  };
  let [task, worker] = await start();
  let said = '';
  fake.script('director', async (t) => void (said = (await t.call('stop_task', { task_id: task, reason: '方向变了' })).text));
  await tell('这件事不做了');
  await idle();
  assert.match(said, new RegExp(`已停止：任务 #${task}；子 agent #${worker} 已结束`));
  assert.deepEqual([(await store.getTask(db, task))!.status, (await getWorker(db, worker))!.status], ['cancelled', 'killed']);

  [task, worker] = await start();
  const before = turns().length;
  assert.deepEqual(await api(`/tasks/${task}/stop`, {}), { tasks: [task], workers: [worker] });
  assert.equal((await getWorker(db, worker))!.status, 'killed');
  await waitFor(async () => turns().length > before, 'the main agent to hear of it');
  await idle();
  await assert.rejects(api(`/tasks/${task}/stop`, {}), /已经结束了/);

  [, worker] = await start();
  await api(`/workers/${worker}/stop`, {});
  assert.equal((await getWorker(db, worker))!.status, 'killed');
  await assert.rejects(api(`/workers/${worker}/stop`, {}), /已经结束了/);
  await idle();

  // a changed task: a sub agent is mentioned only if one is at work on it
  const change = async (id: number) => {
    let text = '';
    fake.script('director', async (t) => void (text = (await t.call('change_task', { task_id: id, what: '改成蓝色', brief: 'blue' })).text));
    await tell('改成蓝色');
    await idle();
    return text;
  };
  [task, worker] = await start();
  assert.match(await change(task), new RegExp(`子 agent #${worker} 还在按原来的要求做`));
  await api(`/workers/${worker}/stop`, {});
  await idle();
  assert.equal(await change(task), `任务 #${task} 已经改了。`);
});

test('ideas for another time start when the CEO says so', async () => {
  fake.script('director', async (t) => void (await t.call('keep_for_later', { text: '深色模式' })));
  await tell('以后做深色模式');
  await idle();
  await api('/projects/solo/later', { text: '导出 PDF', files: [{ name: 'a.png', data: PNG.toString('base64') }] });
  await api('/projects/solo/later', { text: '不要的' });
  let { later, ideas } = await api('/projects/solo/state');
  assert.deepEqual([later.map((i: any) => i.text), ideas], [['不要的', '导出 PDF', '深色模式'], []]);
  assert.equal(turns().length, 1, 'nothing starts by itself');

  await api(`/projects/solo/later/${later[0].id}/drop`, {});
  await api(`/projects/solo/later/${later[1].id}/start`, {});
  await assert.rejects(api(`/projects/solo/later/${later[1].id}/start`, {}), /已经没有这一条/);
  await idle();
  assert.match(turns()[1].req.prompt, /导出 PDF/);
  assert.equal(turns()[1].req.images!.length, 1, 'with its picture');
  ({ later } = await api('/projects/solo/state'));
  assert.deepEqual(later.map((i: any) => i.text), ['深色模式']);
});

test('work that no subscription can do: the conversation says so once', async () => {
  const draw = async (t: any) => void assert.match((await t.call('spawn_worker', { kind: 'image', title: 'Logo', brief: 'b', acceptance: 'a', save_as: 'logo.png' })).text, /现在没有能做「生图」的订阅/);
  fake.script('director', draw, draw);
  await tell('画一个 logo');
  await idle();
  await tell('再试一次');
  await idle();
  assert.deepEqual(await told(), [{ what: 'nobody', kind: 'image' }]);
});

test('at the limit the next subscription goes on with the conversation and the work, and hands back later', async () => {
  let task = 0;
  fake.script('director', async (t) => {
    task = idIn((await t.call('create_task', { title: '登录页', brief: 'b', acceptance: 'a' })).text);
    await t.call('note_append', { kind: 'handoff', text: '登录页用邮箱验证码。' });
    await answer(t, '登录页在做。');
  });
  await tell('做登录页');
  await idle();
  assert.equal(turns()[0].on, 'claude');

  // a sub agent that is under way does not notice
  await quota.markLimited(db, 'claude', new Date(Date.now() + 3600_000));
  fake.script('director', async (t) => void (await answer(t, '明白。')));
  await tell('按钮用黑色');
  await idle();
  const [, second] = turns();
  assert.equal(second.on, 'codex');
  assert.equal(second.req.sessionId, null);
  for (const what of [/登录页用邮箱验证码/, /做登录页/, /登录页在做/, new RegExp(`#${task} 登录页（你自己`), /按钮用黑色/]) assert.match(second.req.prompt, what);
  assert.deepEqual(await told(), [{ what: 'handover', from: 'claude', to: 'codex', why: 'limit' }]);
  const { main: now } = await api('/projects/solo/state');
  assert.deepEqual(now, { chosen: null, first: 'claude', now: 'codex' });

  // the first one is back: whoever still can writes down where things stand before it goes
  await db.query('DELETE FROM runtime_quota');
  fake.script('director', async (t) => void (await answer(t, '好的。')), async (t) => void (await answer(t, '继续。')));
  await tell('标题居中');
  await idle();
  const third = turns()[2];
  assert.equal(third.on, 'codex');
  assert.match(third.req.prompt, /最后一轮，之后由 Claude Code 接着做/);
  await tell('继续');
  await idle();
  assert.equal(turns()[3].on, 'claude');
  assert.deepEqual((await told()).at(-1), { what: 'handover', from: 'codex', to: 'claude', why: 'choice' });
});

test('when its tool does not start, the next subscription answers at once', async () => {
  try {
    fake.script('director', async () => ({ isError: true, unstarted: true, error: 'exit 2: unexpected argument' }), async (t) => void (await answer(t, '在。')));
    await tell('在吗');
    await waitFor(async () => (await spoken()).length === 2, 'the answer');
    assert.deepEqual(turns().map((r) => r.on), ['claude', 'codex']);
    assert.deepEqual(await told(), [{ what: 'handover', from: 'claude', to: 'codex', why: 'broken' }]);
  } finally {
    subs.noteStart('claude', null);
  }
});

test('the one the CEO has chosen comes first; without one that can, it waits', async () => {
  await api('/projects/solo/agents/director/settings', { runtime: 'codex' });
  assert.match(readFileSync(file, 'utf8'), /runtime: codex/);
  await db.query(`UPDATE agents SET session_id = NULL WHERE name = 'director'`);
  await tell('你好');
  await idle();
  assert.equal(turns()[0].on, 'codex');

  await api('/projects/solo/agents/director/settings', { runtime: null });
  assert.doesNotMatch(readFileSync(file, 'utf8'), /runtime: codex/);
  for (const id of ['claude', 'codex']) saveSubscription('solo', id, { use: 'off' });
  await tell('在吗');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(turns().length, 1);
  saveSubscription('solo', 'codex', { use: 'full' });
  await idle();
  assert.equal(turns()[1].on, 'codex');
});

test('the agents’ own port has their tools and nothing of the dashboard', async () => {
  const door = createToolsDoor(db, scheduler).listen(0, '127.0.0.1');
  await new Promise((r) => door.once('listening', r));
  const at = `http://127.0.0.1:${(door.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${at}/api/projects`)).status, 404);
    assert.equal((await fetch(`${at}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
    assert.equal((await fetch(`${at}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' }, body: '{}' })).status, 403);
  } finally {
    door.close();
  }
});
