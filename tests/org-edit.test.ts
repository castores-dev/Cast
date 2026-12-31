import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { parse, parseDocument } from 'yaml';
import { gitIdentity, makeRemote, sampleCard, setupEnv, sh, stopped, waitFor } from './helpers.ts';

// The organisation page: adding people, giving them another superior or job, letting them go.

const dir = setupEnv();
const file = join(process.env.PROJECTS_DIR!, 'shop.yaml');
makeRemote(dir);
const ORG = `# 我们的团队
id: shop
name: shop
repo: ${JSON.stringify(join(dir, 'origin.git'))}
limits: { max_concurrent_runs: 3, run_timeout_minutes: 1 }
denied_paths: ["**/.env"]
director: { title: 总监 }   # 只管协调
leads:
  # 后端的人
  - name: backend
    title: 后端主任
    intro: 负责服务器。
    duties: [接口, 数据库]
    en: { title: Backend Lead, intro: Looks after the server., duties: [APIs, Database] }
    owns:
      - "src/server/**"   # 整个目录
    notes: "一段很长很长的说明，长到 yaml 库会把它折成好几行：改表之前先写迁移脚本，再在测试库上演练一遍，确认能退回去；做不到就先提决策卡，不要自己动手。"
  - name: payments
    title: 支付组长
    reports_to: backend
    owns: ["src/server/payments/**"]

  - name: web
    title: 前端主任
    owns: ["src/web/**"]
`;
writeFileSync(file, ORG);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { applyOrg, orgDraft, OrgChanged, orgTemplates, planOrg } = await import('../src/org-edit.ts');
const { orgProblems } = await import('../src/org-tree.ts');
const { keepLayout } = await import('../src/yaml-layout.ts');
const { raiseChoice } = await import('../src/decisions.ts');
const { createWorker, getWorker } = await import('../src/workers.ts');
const { createApp } = await import('../src/server.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const store = await import('../src/store.ts');
const { addSubscription } = await import('../src/subscriptions.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let url: string;
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
  await scheduler?.stop();
  // a request of the last test may still be writing: then the two can lock each other out, once
  const empty = () => db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await empty().catch((e) => (e.code === '40P01' ? empty() : Promise.reject(e)));
  await migrate(db);
  execClean();
  writeFileSync(file, ORG);
  await initProject(db, loadOrg('shop'));
  fake = new FakeRuntime(`${url}/mcp`);
  scheduler = new Scheduler(db, () => fake, { mcpUrl: `${url}/mcp`, tickMs: 50 });
  server.removeAllListeners('request');
  server.on('request', createApp(db, scheduler));
});
after(async () => {
  await scheduler?.stop();
  server.close();
  await db.end();
});

let round = 0;
function execClean(): void {
  config.workspacesDir = join(dir, `workspaces-${++round}`); // every test has its own clone
}
const at = (name: string) => paths('shop').worktree(name);
const repo = () => paths('shop').repo;
const save = (name: string, path: string, text: string) => {
  mkdirSync(dirname(join(at(name), path)), { recursive: true });
  writeFileSync(join(at(name), path), text);
};
const commit = (name: string, path: string, text: string, message: string) => {
  save(name, path, text);
  sh(at(name), 'add', '.');
  sh(at(name), ...gitIdentity, 'commit', '-qm', message);
};
const agent = async (name: string) => (await store.getAgentByName(db, 'shop', name))!;
const task = async (owner: string, by: string, title: string, more: { parent?: number; status?: string } = {}) => {
  const { rows } = await db.query(
    `INSERT INTO tasks (project_id, owner_agent_id, created_by, title, parent_task_id, status) VALUES ('shop', $1, $2, $3, $4, $5) RETURNING id`,
    [(await agent(owner)).id, (await agent(by)).id, title, more.parent ?? null, more.status ?? 'doing'],
  );
  return rows[0].id as number;
};
const taskNow = async (id: number) =>
  (await db.query(`SELECT t.status, t.parent_task_id AS parent, o.name AS owner, b.name AS by, t.last_note AS note FROM tasks t JOIN agents o ON o.id = t.owner_agent_id JOIN agents b ON b.id = t.created_by WHERE t.id = $1`, [id])).rows[0];
const mail = async (name: string) =>
  (await db.query(`SELECT m.body FROM messages m JOIN agents a ON a.id = m.to_agent WHERE a.name = $1 AND read_at IS NULL ORDER BY m.id`, [name])).rows.map((r) => r.body).join('\n---\n');
type Draft = Omit<ReturnType<typeof orgDraft>, 'templates' | 'maxLevels'> & { heirs?: Record<string, string | null> };
const draft = (change: (d: Draft) => void = () => {}): Draft => {
  const { templates, maxLevels, ...d } = orgDraft('shop');
  change(d);
  return structuredClone(d);
};
const person = (d: Draft, name: string) => d.leads.find((l) => l.name === name)!;
const without = (d: Draft, name: string) => void (d.leads = d.leads.filter((l) => l.name !== name));
const newcomer = (more: object = {}) => ({
  name: 'qa', title: '测试主任', reports_to: 'director', intro: '', duties: ['自动化测试'], owns: [], notes: '', allow_network: false, max_workers: 2,
  runtime: 'claude', model: null, effort: null, ...more,
});
const kinds = (p: { effects: { kind: string }[] }) => p.effects.map((e) => e.kind);

test('a team that is saved as it is stays as it is, to the last space', async () => {
  const plan = await planOrg(db, 'shop', draft());
  assert.deepEqual(plan, { rev: plan.rev, problems: [], effects: [], leaving: [], ready: true });
  await applyOrg(db, 'shop', draft());
  assert.equal(readFileSync(file, 'utf8'), ORG);
  for (const name of ['director', 'backend', 'payments', 'web']) assert.equal(await mail(name), '', name);
});

test('one change touches one line of the file, and comments stay', async () => {
  await applyOrg(db, 'shop', draft((d) => void (person(d, 'web').title = '页面主任')));
  assert.equal(readFileSync(file, 'utf8'), ORG.replace('前端主任', '页面主任'));
  assert.equal((await agent('web')).title, '页面主任');

  // the real layouts of the library: it would pad the lists and fold the long line
  const doc = parseDocument(ORG);
  doc.setIn(['leads', 0, 'effort'], 'high');
  const text = keepLayout(ORG, doc.toString());
  assert.deepEqual(text.split('\n').filter((l) => !ORG.split('\n').includes(l)), ['    effort: high']);
  assert.equal(parse(text).leads[0].effort, 'high');
});

test('the English of a rewritten text goes, unless it was rewritten too', async () => {
  const plan = await planOrg(db, 'shop', draft((d) => void (person(d, 'backend').title = '服务器主任')));
  assert.deepEqual(kinds(plan), ['renamed']);
  await applyOrg(db, 'shop', draft((d) => void (person(d, 'backend').title = '服务器主任')));
  assert.deepEqual(loadOrg('shop').leads[0].en, { intro: 'Looks after the server.', duties: ['APIs', 'Database'] });
  await applyOrg(db, 'shop', draft((d) => {
    person(d, 'backend').title = '后台主任';
    person(d, 'backend').en = { ...person(d, 'backend').en, title: 'Server Lead' };
  }));
  assert.equal(loadOrg('shop').leads[0].en!.title, 'Server Lead');
});

test('what makes no sense is refused in plain words before anything happens', async () => {
  const bad = async (change: (d: Draft) => void, why: RegExp) => {
    const plan = await planOrg(db, 'shop', draft(change));
    assert.match(plan.problems.join('\n'), why);
    assert.equal(plan.ready, false);
    await assert.rejects(applyOrg(db, 'shop', draft(change)), why);
  };
  const add = (more: object) => (d: Draft) => void d.leads.push(newcomer(more) as any);
  await bad(add({ name: '测试' }), /代号 测试 不能用/);
  await bad(add({ name: '' }), /每个人都要有代号/);
  await bad(add({ name: 'web-w12' }), /不能用/);
  await bad(add({ name: 'web' }), /有两个人都叫 web/);
  await bad(add({ name: 'ceo' }), /系统保留/);
  await bad(add({ title: ' ' }), /每个人都要有职位名称/);
  await bad(add({ runtime: 'claude-nobody' }), /没有这个订阅/);
  await bad(add({ runtime: addSubscription('copilot', '') }), /只能做一次性任务和审查，不能担任 测试主任/);
  await bad((d) => without(d, 'backend'), /payments 的上级 backend 不存在/);
  await bad((d) => void (person(d, 'backend').reports_to = 'payments'), /绕成了一圈/);
  await assert.rejects(planOrg(db, 'shop', draft((d) => void (person(d, 'web').title = '长'.repeat(41)))), /超过了 40 个字/);

  const old = draft();
  await applyOrg(db, 'shop', draft((d) => void (person(d, 'web').title = '页面主任')));
  await assert.rejects(applyOrg(db, 'shop', old), OrgChanged, 'somebody else saved meanwhile');
  assert.ok(!existsSync(at('qa')));
});

test('somebody new gets a branch and a place, and the superior hears of it', async () => {
  commit('payments', 'src/server/payments/p.ts', 'p = 1\n', 'payments: p');
  const change = (d: Draft) => void d.leads.push(newcomer({ name: 'refunds', title: '退款专员', reports_to: 'payments', allow_network: true }) as any);
  const plan = await planOrg(db, 'shop', draft(change));
  assert.deepEqual(plan.effects, [
    { kind: 'joins', name: 'refunds', title: '退款专员', boss: '支付组长', back: false },
    { kind: 'network', name: 'refunds', title: '退款专员', on: true },
    { kind: 'deeper', levels: 4 },
    { kind: 'queue', max: 3 },
  ]);
  assert.ok(plan.ready);
  assert.equal(await store.getAgentByName(db, 'shop', 'refunds'), undefined, 'a plan does nothing');
  assert.equal(readFileSync(file, 'utf8'), ORG);

  await applyOrg(db, 'shop', draft(change));
  assert.equal((await agent('refunds')).title, '退款专员');
  assert.equal(sh(at('refunds'), 'rev-parse', 'HEAD'), sh(at('payments'), 'rev-parse', 'HEAD'), 'starts from the superior’s branch');
  assert.match(await mail('payments'), /CEO 刚调整了组织：\n- 退款专员（refunds）加入，归你管。负责：自动化测试。/);
  assert.equal(await mail('director'), '');
  const text = readFileSync(file, 'utf8');
  assert.ok(text.startsWith(ORG.trimEnd()), 'only added at the end');
  assert.match(text, /\n\n  - name: refunds\n    title: 退款专员\n    reports_to: payments\n    duties: \[ 自动化测试 \]\n/);
});

test('with another superior the tasks and cards go along, but not the former superior’s code', async () => {
  commit('backend', 'src/server/b.ts', 'b = 1\n', 'backend: not live yet');
  sh(repo(), 'update-ref', 'refs/coord/base/payments', 'coord/backend');
  sh(at('payments'), 'reset', '-q', '--hard', 'coord/backend');
  commit('payments', 'src/server/payments/p.ts', 'p = 1\n', 'payments: p');
  const top = await task('backend', 'director', '收款');
  const part = await task('payments', 'backend', '支付接口', { parent: top, status: 'review' });
  const card = await raiseChoice(db, await agent('payments'), sampleCard as any);
  assert.equal((await store.getDecision(db, card.id))!.waiting_on, (await agent('backend')).id);
  await db.query('UPDATE messages SET read_at = now()');

  const change = (d: Draft) => void (person(d, 'payments').reports_to = 'director');
  const [move, ...rest] = (await planOrg(db, 'shop', draft(change))).effects;
  assert.deepEqual(move, { kind: 'moves', name: 'payments', title: '支付组长', from: '后端主任', to: '总监', tasks: 1, commits: 1, cards: 1, top: true });
  assert.deepEqual(rest, []);
  await applyOrg(db, 'shop', draft(change));

  assert.ok(!readFileSync(file, 'utf8').includes('reports_to'));
  assert.deepEqual(await taskNow(part), { status: 'review', parent: null, owner: 'payments', by: 'director', note: '' });
  assert.equal((await store.getDecision(db, card.id))!.waiting_on, null, 'the director has to answer it now');
  assert.match(await mail('director'), new RegExp(`改为归你管（原来归后端主任）。手上的任务：#${part}「支付接口」（review），以后由你审阅[\\s\\S]*决策卡 #${card.id}[\\s\\S]*现在等你答复`));
  assert.match(await mail('backend'), /支付组长（payments）改为归总监管，任务跟着他走/);
  assert.match(await mail('payments'), /你改为归总监（director）管/);

  // asked to go live before the branch was moved: refused, for those commits are not theirs
  const seen: string[] = [];
  sh(at('payments'), 'push', '-q', 'origin', 'coord/payments');
  save('payments', 'scratch.txt', 'x');
  fake.script('payments', async (tools, req) => {
    seen.push(req.prompt);
    sh(at('payments'), 'clean', '-fq');
    seen.push((await tools.call('request_deploy', { summary: 's', test_result: 't', rollback: 'r' })).text);
  }, async (_tools, req) => void seen.push(req.prompt));
  scheduler.start();
  await waitFor(async () => seen.length === 2, 'the first turn');
  assert.match(seen[0], /先提交你的改动，然后结束本轮/);
  assert.match(seen[1], /这些提交不是你的，不能跟着上线：\n\w+ backend: not live yet/);
  await waitFor(async () => (await agent('payments')).status === 'idle', 'the end of the first turn');
  await store.requestWake(db, (await agent('payments')).id, 'go on');
  await waitFor(async () => seen.length === 3, 'the second turn');
  assert.match(seen[2], /分支已经接到 main 上，只带着你自己的 1 个提交/);
  assert.equal(sh(at('payments'), 'log', '--format=%s', 'origin/main..HEAD'), 'payments: p');
});

test('who leaves hands over: tasks, code, what was not committed, open questions', async () => {
  const heads = await task('backend', 'director', '收款');
  const mine = await task('payments', 'backend', '支付接口', { parent: heads, status: 'review' });
  const card = await raiseChoice(db, await agent('payments'), sampleCard as any);
  commit('payments', 'src/server/payments/p.ts', 'p = 1\n', 'payments: p');
  save('payments', 'src/server/payments/half.ts', 'half\n');
  save('payments', 'config/.env', 'SECRET=1\n');
  await store.sendMessage(db, { projectId: 'shop', from: null, to: (await agent('payments')).id, kind: 'note', priority: 'info', body: '还没看的话' });
  const queued = await createWorker(db, { projectId: 'shop', leadId: (await agent('payments')).id, purpose: 'task', runtime: 'claude', model: null, effort: null, title: 'w', spec: {} });
  await db.query('UPDATE projects SET paused = true'); // the worker stays queued

  const change = (d: Draft) => without(d, 'payments');
  const plan = await planOrg(db, 'shop', draft(change));
  assert.equal(plan.ready, false, 'somebody has to say who takes over');
  assert.deepEqual(plan.leaving, [{
    name: 'payments', title: '支付组长', tasks: [{ id: mine, title: '支付接口', status: 'review' }], commits: 1, dirty: true, running: false, workers: 1,
    cards: [{ id: card.id, title: sampleCard.title, kind: 'choice' }], asks: true,
    heirs: [{ name: 'backend', title: '后端主任' }, { name: 'web', title: '前端主任' }],
  }]);
  await assert.rejects(applyOrg(db, 'shop', draft(change)), /先选好离开的人没做完的事交给谁/);
  assert.equal((await planOrg(db, 'shop', { ...draft(change), heirs: { payments: 'nobody' } })).ready, false);

  const { token } = await agent('payments');
  await applyOrg(db, 'shop', { ...draft(change), heirs: { payments: 'backend' } });
  assert.equal(await store.getAgentByName(db, 'shop', 'payments'), undefined);
  assert.equal(await store.getAgentByToken(db, token), undefined);
  assert.deepEqual(loadOrg('shop').leads.map((l) => l.name), ['backend', 'web']);
  assert.deepEqual(await taskNow(mine), { status: 'doing', parent: heads, owner: 'backend', by: 'director', note: '从支付组长接手。' });
  assert.equal((await store.getDecision(db, card.id))!.status, 'withdrawn');
  assert.equal((await getWorker(db, queued))!.status, 'killed');

  const letter = await mail('backend');
  const branch = letter.match(/`(left\/payments-[\d-]+)`/)![1];
  assert.match(letter, /有 2 个提交还没合并[\s\S]*wip: left unfinished by payments[\s\S]*payments: p[\s\S]*半成品[\s\S]*决策卡已撤回[\s\S]*还没看的话/);
  assert.match(letter, /离开了团队。没做完的任务交给后端主任/);
  const kept = sh(repo(), 'ls-tree', '-r', '--name-only', branch);
  assert.match(kept, /payments\/half\.ts/);
  assert.doesNotMatch(kept, /\.env/, 'what nobody may read is not committed');
  assert.equal(sh(repo(), 'branch', '--list', 'coord/payments'), '');

  // the same name again: a fresh start, and nothing of the old one is in the way
  await db.query(`UPDATE agents SET session_id = 'old', wake_requested_at = now(), wake_reasons = '{x}' WHERE name = 'payments'`);
  const back = (d: Draft) => void d.leads.push(newcomer({ name: 'payments', title: '支付组长', reports_to: 'backend' }) as any);
  assert.deepEqual((await planOrg(db, 'shop', draft(back))).effects, [{ kind: 'joins', name: 'payments', title: '支付组长', boss: '后端主任', back: true }, { kind: 'deeper', levels: 3 }]);
  await applyOrg(db, 'shop', draft(back));
  const again = await agent('payments');
  assert.deepEqual([again.status, again.session_id, again.wake_requested_at, again.wake_reasons], ['idle', null, null, []]);
  assert.equal(sh(at('payments'), 'rev-parse', 'HEAD'), sh(at('backend'), 'rev-parse', 'HEAD'));
  assert.equal(await mail('payments'), '');
  assert.match(sh(repo(), 'branch', '--list', branch), /left\/payments/);
});

test('a turn that is running stops, stays stopped, and unfinished tasks can be dropped', async () => {
  const id = await task('web', 'director', '页面');
  const part = await task('web', 'director', '排队中', { status: 'queuing' });
  let aborted = false;
  fake.script('web', async (_tools, req) => {
    save('web', 'src/web/a.ts', 'a = 1\n');
    await stopped(req.signal);
    aborted = true;
    throw new Error('killed');
  });
  await store.requestWake(db, (await agent('web')).id, 'go');
  scheduler.start();
  await waitFor(async () => existsSync(join(at('web'), 'src/web/a.ts')), 'the turn');
  const web = await agent('web');
  const change = (d: Draft) => without(d, 'web');
  const [leaving] = (await planOrg(db, 'shop', draft(change))).leaving;
  assert.deepEqual([leaving.running, leaving.dirty, leaving.tasks.length], [true, true, 2]);

  // the way the page does it
  const post = async (path: string, body: object) => {
    const r = await fetch(`${url}/api/projects/shop/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: url }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const stale = { ...draft(change), rev: 'older', heirs: { web: null } };
  assert.deepEqual(await post('org', stale), { status: 409, body: { error: '组织刚刚在别处改过，请重新打开再改' } });
  assert.equal((await post('org', draft(change))).status, 400);
  assert.equal((await post('org/plan', { ...draft(change), heirs: { web: null } })).body.ready, true);
  assert.equal((await post('org', { ...draft(change), heirs: { web: null } })).status, 200);

  assert.ok(aborted);
  assert.equal((await store.getAgent(db, web.id))!.status, 'disabled');
  for (const t of [id, part]) assert.equal((await taskNow(t)).status, 'cancelled');
  assert.match(await mail('director'), /前端主任（web）离开了团队。没做完的任务已作罢：.*。代码留在本地分支 left\/web-/);
  await store.requestWake(db, web.id, 'nobody');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(fake.runs.filter((r) => r.agent === 'web').length, 1, 'nobody wakes them again');
});

test('the templates are good teams', () => {
  const templates = orgTemplates();
  assert.deepEqual(templates.map((t) => [t.id, t.leads.length]), [['solo', 1], ['standard', 3], ['layered', 6]]);
  for (const t of templates) {
    assert.deepEqual(orgProblems({ ...loadOrg('shop'), leads: t.leads as any }), [], t.id);
    for (const l of t.leads) assert.ok(l.en?.title && l.en.intro && l.en.duties?.length === l.duties.length, `${t.id}/${l.name} in English`);
  }
});
