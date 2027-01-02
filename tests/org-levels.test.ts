import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { gitIdentity, makeRemote, sampleCard, setupEnv, sh, textIn } from './helpers.ts';

// A company of four levels: director → backend → payments → refunds, with web and
// orders beside them. Every agent talks to the real MCP endpoint with its own token.

const dir = setupEnv();
const file = join(process.env.PROJECTS_DIR!, 'shop.yaml');
type Lead = { name: string; title?: string; reports_to?: string; owns?: string[] };
const TEAM: Lead[] = [
  { name: 'backend', title: '后端主任', owns: ['src/server/**', 'db/**'] },
  { name: 'web', title: '前端主任', owns: ['src/web/**'] },
  { name: 'payments', title: '支付组长', reports_to: 'backend', owns: ['src/server/payments/**'] },
  { name: 'orders', title: '订单组长', reports_to: 'backend', owns: ['src/server/orders/**'] },
  { name: 'refunds', title: '退款专员', reports_to: 'payments', owns: ['src/server/payments/refunds/**'] },
];
const write = (leads: Lead[]) =>
  writeFileSync(
    file,
    `id: shop\nname: shop\nrepo: ${JSON.stringify(join(dir, 'origin.git'))}\ndirector: { title: 总监 }\nleads:\n${leads.map((l) => `  - ${JSON.stringify({ title: l.name, ...l })}\n`).join('')}`,
  );
makeRemote(dir);
write(TEAM);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { renderRole, renderWake } = await import('../src/prompts.ts');
const { createApp } = await import('../src/server.ts');
const { applyCeoAnswer } = await import('../src/actions.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
const clients = new Map<string, Client>();

const agent = async (name: string) => (await store.getAgentByName(db, 'shop', name))!;
async function client(name: string): Promise<Client> {
  let c = clients.get(name);
  if (!c) {
    c = new Client({ name, version: '0' });
    const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
    await c.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${(await agent(name)).token}` } } }));
    clients.set(name, c);
  }
  return c;
}
async function call(name: string, tool: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const r: any = await (await client(name)).callTool({ name: tool, arguments: args });
  return { text: r.content[0].text, isError: Boolean(r.isError) };
}
const good = async (name: string, tool: string, args: Record<string, unknown> = {}) => {
  const r = await call(name, tool, args);
  assert.equal(r.isError, false, `${name} ${tool}: ${r.text}`);
  return r.text;
};
const refused = async (name: string, tool: string, args: Record<string, unknown>, why: RegExp) => {
  const r = await call(name, tool, args);
  assert.equal(r.isError, true, `${name} ${tool} should be refused: ${r.text}`);
  assert.match(r.text, why);
};
const idIn = (text: string) => Number(text.match(/#(\d+)/)![1]);
const task = (from: string, owner: string, title: string, parent?: number) =>
  good(from, 'create_task', { owner, title, brief: '背景和边界', acceptance: '有测试', ...(parent && { parent_task_id: parent }) }).then(idIn);
const inboxes = async (...names: string[]) => Object.fromEntries(await Promise.all(names.map(async (n) => [n, await good(n, 'get_inbox')])));

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('shop'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  server.on('request', createApp(db, null));
});
after(async () => {
  await Promise.all([...clients.values()].map((c) => c.close()));
  server.close();
  await db.end();
});

test('an org that makes no sense is refused in plain words', () => {
  const bad = (change: (t: Lead[]) => Lead[], why: RegExp) => {
    write(change(structuredClone(TEAM)));
    assert.throws(() => loadOrg('shop'), why);
  };
  const move = (name: string, to: string) => (t: Lead[]) => t.map((l) => (l.name === name ? { ...l, reports_to: to } : l));
  try {
    bad(move('payments', 'nobody'), /payments 的上级 nobody 不存在/);
    bad(move('web', 'web'), /web 的上级写成了自己/);
    bad(move('backend', 'refunds'), /绕成了一圈/);
    bad((t) => [...t, { name: 'web' }], /有两个人都叫 web/);
    bad((t) => [...t, { name: 'director' }], /director 是系统保留的名字/);
    bad((t) => [...t, { name: 'fifth', reports_to: 'refunds' }], /fifth 在第 5 层：最多 4 层/);
    bad(move('orders', 'web'), /orders 负责的 src\/server\/orders\/\*\* 不在上级 web 的范围里/);
    bad((t) => t.map((l) => (l.name === 'refunds' ? { ...l, owns: ['src/**'] } : l)), /refunds 负责的 src\/\*\* 不在上级 payments/);
  } finally {
    write(TEAM);
  }
  assert.equal(loadOrg('shop').leads.find((l) => l.name === 'backend')!.reports_to, 'director', 'without a superior in the file: the director');
});

test('the place in the org decides on the tools: a team to lead, and who may ask to go live', async () => {
  const tools = async (name: string) => (await (await client(name)).listTools()).tools.map((t) => t.name);
  const manage = ['create_task', 'list_decisions', 'resolve_decision', 'escalate_decision'];
  const merge = ['review_branch', 'merge_branch'];
  for (const [name, leads, deploys] of [['director', true, true], ['backend', true, true], ['web', false, true], ['payments', true, false], ['refunds', false, false]] as const) {
    const has = await tools(name);
    for (const t of manage) assert.equal(has.includes(t), leads, `${name}: ${t}`);
    for (const t of merge) assert.equal(has.includes(t), leads && name !== 'director', `${name}: ${t}`);
    assert.equal(has.includes('request_deploy'), deploys, `${name}: request_deploy`);
    assert.equal(has.includes('sync_branch'), !deploys, `${name}: sync_branch`);
    assert.ok(has.includes('spawn_worker'), `${name}: spawn_worker`);
    for (const t of ['stop_task', 'change_task']) assert.equal(has.includes(t), leads, `${name}: ${t}`);
    for (const t of ['publish_briefing', 'reply', 'keep_for_later']) assert.equal(has.includes(t), name === 'director', `${name}: ${t}`);
  }
});

test('work goes down one level at a time and has to come back the same way', async () => {
  await refused('director', 'create_task', { owner: 'payments', title: 'x', brief: 'x', acceptance: 'x' }, /payments 归 backend 管，不能越级派活。你能派活给：backend、web/);
  const top = await task('director', 'backend', '网店能收款');
  await refused('backend', 'create_task', { owner: 'web', title: 'x', brief: 'x', acceptance: 'x', parent_task_id: top }, /web 归 director 管/);
  await refused('backend', 'create_task', { owner: 'payments', title: 'x', brief: 'x', acceptance: 'x' }, /parent_task_id/);
  const middle = await task('backend', 'payments', '支付接口', top);
  await refused('payments', 'create_task', { owner: 'refunds', title: 'x', brief: 'x', acceptance: 'x', parent_task_id: top }, /parent_task_id/);
  const bottom = await task('payments', 'refunds', '退款接口', middle);
  assert.match((await inboxes('refunds')).refunds, /新任务 #\d+：退款接口[\s\S]*背景和边界/);

  // who sees what: the neighbours, and of everything further down only how much is open
  const seen = async (name: string) => JSON.parse(await good(name, 'read_project_state'));
  const director = await seen('director');
  assert.deepEqual(director.agents.map((a: any) => a.name).sort(), ['archivist', 'backend', 'director', 'web']);
  assert.deepEqual(director.tasks.map((t: any) => [t.id, t.open_subtasks]), [[top, 1]]);
  assert.deepEqual((await seen('refunds')).tasks.map((t: any) => t.id), [middle, bottom]);
  assert.deepEqual((await seen('web')).tasks.map((t: any) => t.id), [top]);

  // only the owner and whoever handed it out may touch a task
  await refused('web', 'update_task', { task_id: middle, status: 'done' }, /不归你负责，由 backend 审阅/);
  await refused('director', 'update_task', { task_id: middle, status: 'done' }, /由 backend 审阅/);
  // nobody reports a task finished while parts of it are still out
  await refused('payments', 'update_task', { task_id: middle, status: 'review' }, new RegExp(`还有没做完的任务：任务 #${bottom}（refunds）`));
  await good('refunds', 'update_task', { task_id: bottom, status: 'review' });
  await refused('refunds', 'update_task', { task_id: bottom, status: 'queuing' }, /由总监审阅通过后设置/);
  await refused('payments', 'update_task', { task_id: bottom, status: 'queuing' }, /收进你的分支后设为 done/);
  assert.match(await good('director', 'update_task', { task_id: top, status: 'cancelled' }), new RegExp(`#${middle}（payments）。请让 backend 一并处理`));
  await good('director', 'update_task', { task_id: top, status: 'doing' });
  await good('payments', 'update_task', { task_id: bottom, status: 'done' });
  await good('payments', 'update_task', { task_id: middle, status: 'review' });
  await good('backend', 'update_task', { task_id: middle, status: 'done' });
  await good('backend', 'update_task', { task_id: top, status: 'review' });
  await good('director', 'update_task', { task_id: top, status: 'queuing' });
});

test('people talk to their neighbours; the rest goes through the superior', async () => {
  const say = { kind: 'note', body: '接口改好了' };
  for (const [from, to] of [['refunds', 'payments'], ['payments', 'refunds'], ['payments', 'orders'], ['payments', 'backend'], ['backend', 'web'], ['backend', 'director'], ['refunds', 'archivist'], ['archivist', 'refunds']])
    await good(from, 'send_message', { to, ...say });
  await refused('refunds', 'send_message', { to: 'director', ...say }, /你可以直接找：payments、archivist。跨组的事交给你的上级 payments/);
  await refused('payments', 'send_message', { to: 'web', ...say }, /不和你同组/);
  await refused('director', 'send_message', { to: 'orders', ...say }, /不和你同组/);
});

test('a card climbs level by level to the CEO; the answer reaches everybody it passed', async () => {
  const everyone = ['refunds', 'payments', 'backend', 'director', 'web', 'orders'];
  await inboxes(...everyone);
  const id = idIn(await good('refunds', 'raise_decision', sampleCard));
  const cards = async (name: string, args = {}) => JSON.parse(await good(name, 'list_decisions', args)).map((d: any) => d.id);

  assert.match((await inboxes('payments')).payments, new RegExp(`refunds 提交了决策卡 #${id}.*上报给你的上级`));
  assert.deepEqual(await cards('payments', { waits_on: 'me' }), [id]);
  assert.deepEqual([await cards('backend'), await cards('director')], [[], []], 'not their business yet');
  await refused('backend', 'resolve_decision', { decision_id: id, answers: { Q1: { option: 'A' } } }, /在等别人回答/);
  await refused('director', 'escalate_decision', { decision_id: id }, /在等别人回答/);

  assert.match(await good('payments', 'escalate_decision', { decision_id: id, note: '影响账目' }), /已上报给 backend/);
  assert.match((await inboxes('backend')).backend, new RegExp(`payments 上报了决策卡 #${id}`));
  await refused('payments', 'resolve_decision', { decision_id: id, answers: { Q1: { option: 'A' } } }, /在等别人回答/);
  assert.match(await good('backend', 'escalate_decision', { decision_id: id }), /已上报给 director/);
  assert.match((await inboxes('director')).director, /上报给 CEO/);
  assert.match(await good('director', 'escalate_decision', { decision_id: id, note: '建议 A', default_after_hours: 5 }), /已上报 CEO/);
  assert.deepEqual([await cards('payments', { waits_on: 'ceo' }), await cards('backend', { waits_on: 'ceo' })], [[id], [id]]);

  const card = (await store.getDecision(db, id))!;
  assert.equal(card.level, 'ceo');
  assert.ok(card.default_deadline);
  assert.match(card.context, /支付组长意见\*\*：影响账目[\s\S]*总监意见\*\*：建议 A/);
  await applyCeoAnswer(db, card, { answers: { Q1: { option: 'A' } } });
  const got = await inboxes(...everyone);
  for (const name of ['refunds', 'payments', 'backend', 'director']) assert.match(got[name], new RegExp(`#${id}.*已由CEO答复`), name);
  for (const name of ['web', 'orders']) assert.match(got[name], /收件箱为空/, name);
});

test('a superior in between can settle a card; nobody above hears of it', async () => {
  const id = idIn(await good('refunds', 'raise_decision', sampleCard));
  await good('payments', 'escalate_decision', { decision_id: id });
  await inboxes('payments', 'backend', 'director', 'refunds');
  await good('backend', 'resolve_decision', { decision_id: id, answers: { Q1: { option: 'B' } } });
  const got = await inboxes('payments', 'director', 'refunds');
  assert.match(got.refunds, /已由后端主任答复/);
  assert.match(got.payments, /已由后端主任答复/, 'it went through their hands');
  assert.match(got.director, /收件箱为空/);
  assert.equal((await store.getDecision(db, id))!.answered_by, 'backend');
});

test('a card from before this version waits on the director', async () => {
  const web = await agent('web');
  const d = await store.insertDecision(db, { projectId: 'shop', raisedBy: web.id, level: 'director', kind: 'choice', title: '旧卡', context: '', card: sampleCard });
  assert.deepEqual(JSON.parse(await good('director', 'list_decisions', { waits_on: 'me' })).map((x: any) => x.id), [d.id]);
  await good('director', 'resolve_decision', { decision_id: d.id, answers: { Q1: { option: 'A' } } });
});

test('everybody is told their own superior, team and way to production', () => {
  const org = loadOrg('shop');
  const role = (name: string) => renderRole({ role: name === 'director' ? 'director' : 'lead', name, title: org.leads.find((l) => l.name === name)?.title ?? '总监' } as any, org);
  assert.match(role('backend'), /向总监（`director`）汇报[\s\S]*request_deploy[\s\S]*## 你的下级\n\n- \*\*payments\*\*（支付组长）.*\n- \*\*orders\*\*（订单组长）/);
  assert.match(role('refunds'), /向支付组长（`payments`）汇报[\s\S]*收进 `payments` 的分支，由 `backend` 一起申请上线/);
  assert.doesNotMatch(role('refunds'), /你的下级|request_deploy|queuing|`director`/);
  assert.match(role('director'), /\*\*backend\*\*[\s\S]*\*\*web\*\*[\s\S]*你不越级/);
  assert.doesNotMatch(role('director'), /payments/);
  assert.match(renderWake({ role: 'lead', name: 'refunds' } as any, ['x'], { freshSession: false, handoff: null }, org), /向 payments 汇报/);
  for (const l of ['director', ...org.leads.map((x) => x.name)]) assert.doesNotMatch(role(l), /\{\{/, `${l}: nothing left unfilled`);

  const flat = { ...org, leads: org.leads.filter((l) => l.reports_to === 'director') };
  const text = renderRole({ role: 'lead', name: 'backend', title: '后端主任' } as any, flat);
  assert.doesNotMatch(text, /你的下级|你可以直接找/, 'a flat team reads nothing about levels');
});

test('while the org file is being edited and does not load, agents at work go on with the last good one', async () => {
  const text = readFileSync(file, 'utf8');
  await good('payments', 'read_project_state');
  writeFileSync(file, `${text}  - { name: broken`);
  try {
    assert.throws(() => loadOrg('shop'));
    await good('payments', 'read_project_state');
    await refused('payments', 'send_message', { to: 'web', kind: 'note', body: '你好呀' }, /不和你同组/);
  } finally {
    writeFileSync(file, text);
  }
});

// ---- code goes up the same way ---------------------------------------------------------

const at = (name: string) => paths('shop').worktree(name);
const commit = (name: string, path: string, text: string, message: string) => {
  mkdirSync(dirname(join(at(name), path)), { recursive: true });
  writeFileSync(join(at(name), path), text);
  sh(at(name), 'add', '.');
  sh(at(name), ...gitIdentity, 'commit', '-qm', message);
  return sh(at(name), 'rev-parse', 'HEAD');
};
const ahead = (name: string) => sh(at(name), 'log', '--reverse', '--format=%s', 'origin/main..HEAD').split('\n').filter(Boolean);
const onMain = (path: string, text: string, message: string) => {
  const seed = join(dir, 'seed');
  writeFileSync(join(seed, path), text);
  sh(seed, 'add', '.');
  sh(seed, ...gitIdentity, 'commit', '-qm', message);
  sh(seed, 'push', '-q', 'origin', 'main');
  sh(paths('shop').repo, 'fetch', '-q', 'origin');
};
const hand = async (from: string, owner: string, sha?: string) =>
  good(from, 'merge_branch', { owner, sha: sha ?? sh(at(owner), 'rev-parse', 'HEAD') });

test('code comes up level by level; everybody’s commits arrive once, also after a superior has rebased', async () => {
  const base = commit('backend', 'src/server/db.ts', 'db = 1\n', 'backend: db');
  await good('payments', 'sync_branch');
  assert.ok(existsSync(join(at('payments'), 'src/server/db.ts')), 'a lead works on top of its superior’s branch');
  // a worker's branch, merged after the lead went on itself: leaves a merge commit
  sh(at('payments'), 'branch', 'coord/payments-w1');
  commit('payments', 'src/server/payments/pay.ts', 'pay = 1\n', 'payments: pay');
  const w1 = join(dir, 'w1');
  sh(paths('shop').repo, 'worktree', 'add', '-q', w1, 'coord/payments-w1');
  writeFileSync(join(w1, 'w1.ts'), 'w1 = 1\n');
  sh(w1, 'add', '.');
  sh(w1, ...gitIdentity, 'commit', '-qm', 'payments: worker');
  sh(at('payments'), ...gitIdentity, 'merge', '-q', '--no-edit', 'coord/payments-w1');
  await good('refunds', 'sync_branch');
  const first = commit('refunds', 'src/server/payments/refunds/refund.ts', 'refund = 1\n', 'refunds: refund');
  commit('refunds', 'src/server/payments/pay.ts', 'pay = 1\nrefundable = 1\n', 'refunds: unfinished');

  // the review shows the lead's own work only, and what lies outside its range
  const seen = await good('payments', 'review_branch', { owner: 'refunds' });
  assert.match(seen, /有 2 个提交还没收进 coord\/payments/);
  assert.match(seen, /refunds: refund[\s\S]*超出对方负责的范围：src\/server\/payments\/pay\.ts[\s\S]*\+refund = 1/);
  assert.doesNotMatch(seen, /payments: pay|backend: db/);
  assert.doesNotMatch(await good('payments', 'review_branch', { owner: 'refunds', files: ['src/server/payments/pay.ts'] }), /refund\.ts b\//);
  await refused('backend', 'review_branch', { owner: 'refunds' }, /refunds|Invalid/i);

  // exactly what was reviewed is taken over
  assert.match(await hand('payments', 'refunds', first), /已收进 coord\/payments（1 个提交）/);
  assert.equal(ahead('payments').at(-1), 'refunds: refund');
  assert.match(await good('payments', 'review_branch', { owner: 'refunds' }), /有 1 个提交还没收进/);
  await refused('payments', 'merge_branch', { owner: 'refunds', sha: first }, /不在 refunds 还没收下的提交里/);
  await refused('payments', 'merge_branch', { owner: 'refunds', sha: base }, /不在 refunds 还没收下的提交里/);

  // main moves on, and backend and payments put their commits on top of it: other commits, same work
  onMain('news.txt', 'news\n', 'main: news');
  sh(at('backend'), ...gitIdentity, 'rebase', '-q', 'origin/main');
  commit('backend', 'src/server/more.ts', 'more = 1\n', 'backend: more');
  assert.match(await hand('backend', 'payments'), /已收进 coord\/backend（3 个提交）/, 'without payments having to sync first');
  assert.deepEqual(ahead('backend').slice(0, 2), ['backend: db', 'backend: more']);
  assert.deepEqual(ahead('backend').slice(2).sort(), ['payments: pay', 'payments: worker', 'refunds: refund']);
  assert.match(await good('payments', 'review_branch', { owner: 'refunds' }), /有 1 个提交还没收进/, 'refunds has not moved');

  assert.match(await good('payments', 'sync_branch'), /你有 0 个还没被收下的提交/);
  assert.equal(sh(at('payments'), 'rev-parse', 'HEAD'), sh(at('backend'), 'rev-parse', 'HEAD'));
  assert.match(await good('refunds', 'sync_branch'), /已接到 payments 的最新位置后面，你有 1 个还没被收下的提交/);
  assert.match(await good('refunds', 'sync_branch'), /已经在 payments 的最新位置上，你有 1 个/);
  assert.deepEqual(ahead('refunds'), [...ahead('backend'), 'refunds: unfinished'], 'nothing twice, nothing lost');

  // the top of the branch goes live for everybody below
  await good('backend', 'push_branch');
  await good('backend', 'request_deploy', { summary: '收款', test_result: '通过', rollback: 'revert' });
  const [card] = await store.listDecisions(db, 'shop', { level: 'ceo', status: 'open' });
  assert.match(card.context, /提交（5）/);
  assert.doesNotMatch(card.context, /unfinished/);
});

test('a conflict stops at whoever can solve it and leaves both branches as they were', async () => {
  await good('orders', 'sync_branch');
  commit('orders', 'src/server/db.ts', 'db = "orders"\n', 'orders: db');
  commit('orders', 'src/server/orders/o.ts', 'o = 1\n', 'orders: o');
  commit('backend', 'src/server/x.ts', 'x = 1\n', 'backend: x');
  commit('backend', 'src/server/db.ts', 'db = "backend"\n', 'backend: db again');
  const before = sh(at('backend'), 'rev-parse', 'HEAD');
  await refused('backend', 'merge_branch', { owner: 'orders', sha: sh(at('orders'), 'rev-parse', 'HEAD') }, /有冲突，没有合并：src\/server\/db\.ts。请 orders 先调用 sync_branch/);
  assert.equal(sh(at('backend'), 'rev-parse', 'HEAD'), before);
  assert.equal(sh(at('backend'), 'status', '--porcelain'), '');
  assert.deepEqual(readdirSync(dirname(at('backend'))).filter((n) => n.startsWith('_')), [], 'the place where it was tried is gone');

  const mine = sh(at('orders'), 'rev-parse', 'HEAD');
  const { text, isError } = await call('orders', 'sync_branch');
  assert.ok(isError);
  assert.equal(sh(at('orders'), 'rev-parse', 'HEAD'), mine, 'the lead’s branch is untouched');
  // the lead follows the instructions; meanwhile the superior moves on once more
  const [, onto, base] = text.match(/git rebase --onto (\w+) (\w+)/)!;
  assert.throws(() => sh(at('orders'), ...gitIdentity, 'rebase', '--onto', onto, base));
  await refused('orders', 'sync_branch', {}, /先提交你的改动|rebase 还没做完/);
  writeFileSync(join(at('orders'), 'src/server/db.ts'), 'db = "both"\n');
  sh(at('orders'), 'add', '.');
  sh(at('orders'), ...gitIdentity, '-c', 'core.editor=true', 'rebase', '--continue');
  commit('backend', 'src/server/x.ts', 'x = 2\n', 'backend: late');
  assert.match(await good('orders', 'sync_branch'), /你有 2 个还没被收下的提交/);
  await hand('backend', 'orders');
  assert.deepEqual(ahead('backend').slice(-4), ['backend: db again', 'backend: late', 'orders: db', 'orders: o']);
  assert.equal(textIn(join(at('backend'), 'src/server/db.ts')), 'db = "both"\n');
});

test('nothing is merged into unfinished work, nor from a branch that was moved by hand', async () => {
  const sha = commit('orders', 'src/server/orders/o.ts', 'o = 2\n', 'orders: o2');
  writeFileSync(join(at('backend'), 'scratch.txt'), 'x');
  await refused('backend', 'merge_branch', { owner: 'orders', sha }, /你的工作区有未提交的改动/);
  sh(at('backend'), 'clean', '-fq');
  writeFileSync(join(at('orders'), 'scratch.txt'), 'x');
  await refused('orders', 'sync_branch', {}, /先提交你的改动[\s\S]*scratch/);
  assert.match(await good('backend', 'review_branch', { owner: 'orders' }), /对方还有没提交的改动，不在下面：scratch\.txt/);
  sh(at('orders'), 'clean', '-fq');

  onMain('news.txt', 'more news\n', 'main: more news');
  sh(at('orders'), ...gitIdentity, 'rebase', '-q', 'origin/main');
  await refused('backend', 'review_branch', { owner: 'orders' }, /被改写过[\s\S]*sync_branch/);
  await refused('backend', 'merge_branch', { owner: 'orders', sha: sh(at('orders'), 'rev-parse', 'HEAD') }, /被改写过/);
  await good('orders', 'sync_branch');
  await hand('backend', 'orders');
  assert.ok(ahead('backend').includes('orders: o2'));
});

test('somebody new under a lead starts from that lead’s branch', async () => {
  write([{ name: 'ledger', title: '账本组长', reports_to: 'refunds2', owns: [] }, ...TEAM, { name: 'refunds2', title: '第二退款组', reports_to: 'backend', owns: [] }]);
  try {
    await initProject(db, loadOrg('shop'));
    for (const name of ['ledger', 'refunds2']) assert.equal(sh(at(name), 'rev-parse', 'HEAD'), sh(at('backend'), 'rev-parse', 'HEAD'), name);
    const sha = commit('ledger', 'ledger.ts', 'l = 1\n', 'ledger: l');
    assert.match(await hand('refunds2', 'ledger', sha), /1 个提交/);
  } finally {
    write(TEAM);
    await initProject(db, loadOrg('shop'));
  }
});

test('a task takes along what to read and what to answer', async () => {
  const top = await task('director', 'backend', '对账');
  const give = (more: object) => ({ owner: 'payments', title: '对账接口', brief: '每天一次', acceptance: '有测试', parent_task_id: top, ...more });
  await refused('backend', 'create_task', give({ context: { files: [{ path: 'src/nothing.ts' }] } }), /找不到 src\/nothing\.ts：coord\/backend、coord\/payments 这几个分支上都没有/);
  await refused('backend', 'create_task', give({ context: { files: [{ path: '../x' }] } }), /不在你的工作目录里/);
  await refused('backend', 'create_task', give({ context: { files: [{ path: 'config/.env' }] } }), /禁止读取/);
  await refused('backend', 'create_task', give({ context: { memory: ['nope'] } }), /没有主题 nope/);
  await refused('backend', 'create_task', give({ context: { snippets: [1, 2, 3].map((n) => ({ label: `s${n}`, text: 'x'.repeat(3500) })) } }), /超过上限 8000/);
  await inboxes('payments', 'backend');
  const id = idIn(
    await good('backend', 'create_task', give({
      context: { files: [{ path: 'src/server/more.ts', lines: '1-1', why: '接口在这里' }, { path: 'src/server' }], snippets: [{ label: '约定', text: '金额用分' }] },
      questions: ['要不要加新表？', '最慢的查询多久？'],
    })),
  );
  const got = (await inboxes('payments')).payments;
  assert.match(got, /每天一次[\s\S]*`src\/server\/more\.ts` 第 1-1 行 — 接口在这里[\s\S]*`src\/server`[\s\S]*约定[\s\S]*金额用分[\s\S]*交回时要回答[\s\S]*1\. 要不要加新表？/);
  assert.doesNotMatch(got, /more = 1/, 'the file itself is not copied in');

  await good('payments', 'update_task', { task_id: id, status: 'doing', progress_pct: 50 });
  await refused('payments', 'update_task', { task_id: id, status: 'review' }, /逐条回答这 2 个问题[\s\S]*2\. 最慢的查询多久？/);
  await refused('payments', 'update_task', { task_id: id, status: 'done', answers: ['不用'] }, /逐条回答/);
  assert.equal((await store.getTask(db, id))!.status, 'doing');
  assert.match(await good('payments', 'update_task', { task_id: id, status: 'review', note: '接口好了', answers: ['不用', '20 毫秒'] }), /已经发给 backend/);
  assert.match((await inboxes('backend')).backend, /做完了，请审阅。\\n接口好了\\n- 问：要不要加新表？\\n  答：不用[\s\S]*答：20 毫秒/);

  // code that is still outside is not forgotten when the task is closed
  await good('payments', 'sync_branch');
  commit('payments', 'src/server/payments/check.ts', 'c = 1\n', 'payments: check');
  assert.match(await good('backend', 'update_task', { task_id: id, status: 'done' }), /payments 的分支上还有 1 个提交没收进你的分支/);

  // a file that only the one who hands out the task has: how to read it goes along
  commit('director', 'docs/rules.md', 'cents\n', 'director: rules');
  await inboxes('web');
  await good('director', 'create_task', { owner: 'web', title: '金额', brief: 'b', acceptance: 'a', context: { files: [{ path: 'docs/rules.md' }] } });
  assert.match((await inboxes('web')).web, /`docs\/rules\.md`.*只在 coord\/director 分支上：用 `git show coord\/director:docs\/rules\.md` 看/);

  // the director can hand things along the same way
  const plain = await good('director', 'create_task', { owner: 'web', title: '页面', brief: 'b', acceptance: 'a', context: { files: [{ path: 'news.txt' }] }, questions: ['好了吗？'] });
  await refused('web', 'update_task', { task_id: idIn(plain), status: 'review' }, /逐条回答这 1 个问题/);
  await refused('web', 'update_task', { task_id: await task('director', 'web', '没有问题的'), status: 'review', answers: ['x'] }, /没有要回答的问题/);
});
