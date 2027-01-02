import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { gitIdentity, makeRemote, sampleCard, setupEnv, sh, stopped, waitFor, writeOrg } from './helpers.ts';

const dir = setupEnv();
const remote = makeRemote(dir);
writeOrg('demo', remote);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const store = await import('../src/store.ts');
const { config: liveConfig } = await import('../src/config.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let base = '';
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;

async function post(path: string, body: unknown): Promise<any> {
  const res = await fetch(`${base}/api${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(data)}`);
  return data;
}
const get = async (path: string): Promise<any> => (await fetch(`${base}/api${path}`)).json();

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake = new FakeRuntime(`${base}/mcp`);
  scheduler = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  server.on('request', createApp(db, scheduler));
  scheduler.start();
});

after(async () => {
  await scheduler.stop();
  server.close();
  await db.end();
});

test('the MCP endpoint rejects unknown tokens', async () => {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer nope', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(res.status, 401);
});

test('idea → task → lead decision → CEO answer → deploy card → main moves', async () => {
  const p = paths('demo');
  const seen: Record<string, string[]> = { director: [], web: [] };

  // The director reacts to whatever is in front of it, so wake-ups may be coalesced in any order.
  fake.handlers.set('director', async (t) => {
    seen.director.push((await t.call('get_inbox')).text);
    const ideas = JSON.parse((await t.call('list_ideas', { only_new: true })).text);
    for (const idea of ideas) {
      const r = await t.call('create_task', { owner: 'web', title: '导出功能', brief: idea.text, acceptance: '有测试' });
      const taskId = Number(r.text.match(/#(\d+)/)![1]);
      await t.call('triage_idea', { idea_id: idea.id, status: 'planned', note: '已立项', task_id: taskId });
      await t.call('publish_briefing', { progress_md: '| 主任 | 任务 |\n|---|---|\n| web | 导出 |' });
    }
    const open = JSON.parse((await t.call('list_decisions', { level: 'director' })).text);
    for (const d of open) {
      if (d.kind === 'deploy') {
        const r = await t.call('resolve_decision', { decision_id: d.id, answers: { deploy: { option: 'go' } } });
        assert.equal(r.isError, true, 'director must not approve a deploy');
      }
      await t.call('escalate_decision', { decision_id: d.id, note: '同意推荐' });
    }
  });

  fake.handlers.set('web', async (t, req) => {
    const inbox = (await t.call('get_inbox')).text;
    seen.web.push(inbox);
    if (inbox.includes('新任务')) {
      const taskId = Number(inbox.match(/新任务 #(\d+)/)![1]);
      await t.call('update_task', { task_id: taskId, status: 'doing', progress_pct: 10 });
      writeFileSync(join(req.cwd, 'export.py'), 'def export(): ...\n');
      sh(req.cwd, 'add', '.');
      sh(req.cwd, ...gitIdentity, 'commit', '-m', 'web: export stub');
      assert.equal((await t.call('push_branch')).isError, false);
      const bad = await t.call('raise_decision', { ...sampleCard, questions: [{ ...sampleCard.questions[0], recommendation: 'Z' }] });
      assert.equal(bad.isError, true, 'a card without a valid recommendation is rejected');
      assert.equal((await t.call('raise_decision', { ...sampleCard, task_id: taskId })).isError, false);
    } else if (inbox.includes('已由CEO答复') && inbox.includes('导出格式')) {
      writeFileSync(join(req.cwd, 'src', 'risk', 'engine.py'), 'LIMIT = 2\n');
      sh(req.cwd, 'add', '.');
      sh(req.cwd, ...gitIdentity, 'commit', '-m', 'risk: raise limit');
      await t.call('push_branch');
      const r = await t.call('request_deploy', { summary: '导出 + 风控上限', test_result: 'pytest 全过', rollback: 'revert' });
      assert.equal(r.isError, false, r.text);
    }
  });

  await post('/projects/demo/ideas', { text: '加一个导出 CSV 的功能' });

  // 1. the lead's card travels lead → director → CEO
  const choice = await waitFor(async () => (await get('/projects/demo/state')).decisions.find((d: any) => d.kind === 'choice'), 'choice card for CEO');
  assert.match(choice.context, /总监意见/);
  const state = await get('/projects/demo/state');
  assert.match(state.briefing.progress_md, /web/);
  assert.equal(state.ideas[0].status, 'planned');

  await assert.rejects(post(`/decisions/${choice.id}/answer`, { answers: {} }), /missing answer/);
  await post(`/decisions/${choice.id}/answer`, { answers: { Q1: { option: 'A' } } });

  // 2. the lead asks to deploy; the card flags the protected path and reaches the CEO
  const deploy = await waitFor(async () => (await get('/projects/demo/state')).decisions.find((d: any) => d.kind === 'deploy'), 'deploy card for CEO', 20000);
  assert.match(deploy.context, /受保护路径.*src\/risk\/engine\.py/);
  const branchSha = sh(p.worktree('web'), 'rev-parse', 'HEAD');
  assert.equal(deploy.action.sha, branchSha);

  const r = await post(`/decisions/${deploy.id}/answer`, { answers: { deploy: { option: 'go' } }, unreviewed: true });
  assert.equal(r.deployed, branchSha);
  assert.equal(sh(dir, '--git-dir', remote, 'rev-parse', 'main'), branchSha);

  // the lead is woken by the deploy (its next step waits on it); the director only gets a copy that does not wake it
  await waitFor(async () => seen.web.some((m) => m.includes('已执行')), 'deploy notice to the lead');
  const director = await store.getDirector(db, 'demo');
  const { rows: copies } = await db.query(`SELECT priority FROM messages WHERE to_agent = $1 AND body LIKE '%已执行%'`, [director.id]);
  assert.deepEqual(copies.map((c) => c.priority), ['info']);
  assert.ok(seen.web.some((m) => m.includes('选项') || m.includes('A（只做 CSV）')));
});

test('queuing: only the director puts a reviewed task in line to go live; its owner closes it afterwards', async () => {
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const director = await store.getDirector(db, 'demo');
  const task = await store.createTask(db, { projectId: 'demo', ownerAgentId: web.id, createdBy: director.id, title: '排队上线', brief: '', acceptance: '' });
  const status = async () => (await get('/projects/demo/state')).tasks.find((t: any) => t.id === task.id).status;
  // one call by one agent in a run of its own; resolves to what the tool answered
  const update = async (agent: { id: number; name: string }, to: string) => {
    let r: { text: string; isError: boolean } | undefined;
    fake.script(agent.name, async (t) => {
      r = await t.call('update_task', { task_id: task.id, status: to });
    });
    await store.requestWake(db, agent.id, 'test');
    return waitFor(async () => r, `${agent.name} sets ${to}`);
  };

  assert.equal((await update(web, 'review')).isError, false);
  const refused = await update(web, 'queuing');
  assert.equal(refused.isError, true, 'a lead must not pass its own review');
  assert.match(refused.text, /总监/);
  assert.equal(await status(), 'review');

  assert.equal((await update(director, 'queuing')).isError, false);
  assert.equal(await status(), 'queuing');
  assert.ok((await store.openTasksOf(db, web.id)).some((t) => t.includes('queuing')), 'still on the lead\'s list until it is live');

  assert.equal((await update(web, 'done')).isError, false);
  assert.equal(await status(), 'done');
});

test('a timed default answers the card when the CEO does not', async () => {
  const director = await store.getDirector(db, 'demo');
  const { raiseChoice } = await import('../src/decisions.ts');
  const d = await raiseChoice(db, director, { ...sampleCard, default_after_hours: 1 } as any);
  await db.query(`UPDATE decisions SET default_deadline = now() - interval '1 minute' WHERE id = $1`, [d.id]);
  // a tick that is already under way may have looked before the deadline passed: the next one sees it
  const closed = await waitFor(async () => {
    await scheduler.tick();
    const now = await store.getDecision(db, d.id);
    return now!.status !== 'open' && now;
  }, 'the default answer');
  assert.equal(closed!.status, 'defaulted');
  assert.deepEqual(closed!.answer, { answers: { Q1: { option: 'A' } } });
});

test('an idea waits for the CEO only while a card with its question is open, and the CEO can put any idea away', async () => {
  const { raiseChoice } = await import('../src/decisions.ts');
  const director = await store.getDirector(db, 'demo');
  const idea = async (id: number) => (await get('/projects/demo/state')).ideas.find((i: any) => i.id === id);
  const replies: string[] = [];
  let card = 0;
  fake.script('director', async (t) => {
    const [{ id }] = JSON.parse((await t.call('list_ideas')).text);
    const triage = async (args: object) => void replies.push((await t.call('triage_idea', { idea_id: id, note: '见卡', ...args })).text);
    await triage({ status: 'clarify' });
    const old = (await db.query(`SELECT id FROM decisions WHERE status <> 'open' AND level = 'ceo' ORDER BY id LIMIT 1`)).rows[0].id;
    await triage({ status: 'clarify', decision_id: Number(old) });
    card = (await raiseChoice(db, director, sampleCard as any)).id;
    await db.query(`UPDATE decisions SET level = 'ceo' WHERE id = $1`, [card]);
    await triage({ status: 'clarify', decision_id: card });
  });
  const { id } = await post('/projects/demo/ideas', { text: '导出要什么格式？' });
  await waitFor(async () => replies.length === 3, 'the director to triage');
  for (const refused of replies.slice(0, 2)) assert.match(refused, /先提决策卡/, 'no question, no waiting');
  assert.deepEqual([(await idea(id)).status, (await idea(id)).card_status, (await idea(id)).decision_id], ['clarify', 'open', card]);

  let told = '';
  fake.script('director', async (t) => {
    const inbox = (await t.call('get_inbox')).text;
    if (!inbox.includes('在等这张卡')) return; // still a turn about something from before
    told = inbox;
    await t.call('triage_idea', { idea_id: id, status: 'answered', note: '用 CSV' });
  });
  await post(`/decisions/${card}/answer`, { answers: { Q1: { option: 'A' } } });
  assert.equal((await idea(id)).card_status === 'open', false, 'answered: it stops waiting at once');
  await waitFor(async () => (await idea(id)).status === 'answered', 'the director to say what became of it');
  assert.match(told, new RegExp(`想法 #${id} 在等这张卡`));

  await post(`/projects/demo/ideas/${id}/close`, {});
  assert.deepEqual([(await idea(id)).status, (await idea(id)).note], ['closed', '用 CSV']);
  assert.equal(await store.triageIdea(db, 'demo', id, { status: 'planned', note: 'x' }, director.id), false, 'what the CEO put away stays away');
  assert.equal(await store.triageIdea(db, 'other', id, { status: 'planned', note: 'x' }, director.id), false);
  await assert.rejects(post(`/projects/other/ideas/${id}/close`, {}), /404/);
});

test('pausing stops wake-ups until resumed', async () => {
  fake.handlers.delete('director');
  await post('/projects/demo/pause', {});
  const before = fake.runs.length;
  await post('/projects/demo/ideas', { text: '暂停期间的想法' });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(fake.runs.length, before);
  await post('/projects/demo/resume', {});
  await waitFor(async () => fake.runs.length > before, 'run after resume');
});

test('a failed run keeps its wake reasons and is retried later, not in a hot loop', async () => {
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  fake.handlers.set('web', async () => {
    throw new Error('Not logged in');
  });
  const before = fake.runs.length;
  await store.requestWake(db, web.id, '首次接入');
  await waitFor(async () => (await store.recentRuns(db, web.id, 1))[0]?.status === 'error', 'failed run');
  const agent = await waitFor(async () => {
    const a = await store.getAgent(db, web.id);
    return a?.status === 'idle' && a.wake_requested_at ? a : undefined;
  }, 'requeue');
  assert.ok(agent.wake_requested_at!.getTime() > Date.now(), 'retry is scheduled in the future');
  assert.ok(agent.wake_reasons.includes('首次接入'));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(fake.runs.length, before + 1, 'no immediate retry');
  fake.handlers.delete('web');
});

test('a run that hits the turn limit is continued right away', async () => {
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE id = $1`, [web.id]);
  const prompts: string[] = [];
  fake.script('web', async () => ({ hitTurnLimit: true }), async (_t, req) => {
    prompts.push(req.prompt);
  });
  await store.requestWake(db, web.id, '做大任务');
  await waitFor(async () => prompts.length === 1, 'continuation run');
  assert.match(prompts[0], /轮数上限/);
});

test('a run that passes the time limit is queued again and told why', async () => {
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE id = $1`, [web.id]);
  const orgFile = join(process.env.PROJECTS_DIR!, 'demo.yaml');
  const org = readFileSync(orgFile, 'utf8');
  writeFileSync(orgFile, org.replace('run_timeout_minutes: 1', 'run_timeout_minutes: 0.005'));
  try {
    fake.script('web', (_t, req) => stopped(req.signal).then(() => { throw new Error('killed'); }));
    await store.requestWake(db, web.id, '跑全量测试');
    const agent = await waitFor(async () => {
      const a = await store.getAgent(db, web.id);
      return a?.status === 'idle' && a.wake_reasons.some((r) => r.includes('时限')) ? a : undefined;
    }, 'requeue after the time limit');
    assert.ok(agent.wake_requested_at!.getTime() > Date.now(), 'retry is scheduled, not immediate');
    assert.ok(agent.wake_reasons.includes('跑全量测试'), 'the original reason is kept');
    const [run] = await store.recentRuns(db, web.id, 1);
    assert.equal(run.status, 'killed');
    assert.match(run.error!, /timed out/);
  } finally {
    writeFileSync(orgFile, org);
    await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE id = $1`, [web.id]);
  }
});

test('stopping the scheduler queues interrupted agents for the next start', async () => {
  const director = await store.getDirector(db, 'demo');
  let release: (() => void) | undefined;
  fake.script('director', () => new Promise<void>((r) => (release = r)));
  await store.requestWake(db, director.id, '长任务');
  await waitFor(async () => release !== undefined, 'director step started');
  const stopping = scheduler.stop();
  release!();
  await stopping;
  const a = (await store.getAgent(db, director.id))!;
  assert.equal(a.status, 'idle');
  assert.ok(a.wake_reasons.some((r) => r === store.RESTARTED));
});

test('hitting the subscription limit holds every agent that has only this one until a probe finds quota again', async () => {
  const quota = await import('../src/quota.ts');
  const scheduler2 = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  scheduler2.start();
  try {
    const web = (await store.getAgentByName(db, 'demo', 'web'))!;
    const archivist = (await store.getAgentByName(db, 'demo', 'archivist'))!;
    await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
    fake.handlers.delete('web');
    fake.handlers.delete('archivist');
    fake.script('web', async () => ({ isError: true, limited: true, error: "You've hit your limit", quotaResetAt: new Date(Date.now() - 60_000) }));
    fake.probeResults.push({ ok: false, error: 'still limited' });

    await store.requestWake(db, web.id, '任务 A');
    await waitFor(async () => (await quota.getQuota(db, 'claude'))?.last_probe_error === 'still limited', 'failed probe');

    // while limited, nobody else starts either
    const before = fake.runs.length;
    await store.requestWake(db, archivist.id, '任务 B');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(fake.runs.length, before);

    // next probe succeeds → both agents run, the failed one with its original reason
    const prompts: Record<string, string> = {};
    fake.script('web', async (_t, req) => void (prompts.web = req.prompt));
    fake.script('archivist', async (_t, req) => void (prompts.archivist = req.prompt));
    await db.query(`UPDATE runtime_quota SET next_probe_at = now() WHERE runtime = 'claude'`);
    await waitFor(async () => prompts.web && prompts.archivist, 'runs after quota is back');
    assert.match(prompts.web, /任务 A/);
    assert.equal((await quota.getQuota(db, 'claude'))!.limited, false);
  } finally {
    await scheduler2.stop();
    await db.query(`DELETE FROM runtime_quota`);
  }
});

test('from 95% of the weekly quota on, runs wait for the new week', async () => {
  const quota = await import('../src/quota.ts');
  const scheduler4 = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  const day = 86_400_000;
  const report = (utilization: number, resetsAt: Date) =>
    quota.recordRateLimit(db, 'claude', { status: 'allowed_warning', fiveHour: { utilization: 0.1, resetsAt: new Date(Date.now() + 3600_000) }, sevenDay: { utilization, resetsAt } });
  try {
    await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
    await report(0.95, new Date(Date.now() + 2 * day));
    const archivist = (await store.getAgentByName(db, 'demo', 'archivist'))!;
    let ran = false;
    fake.script('archivist', async () => void (ran = true));
    await store.requestWake(db, archivist.id, '本周额度快用完了');
    scheduler4.start();
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(ran, false, 'held');
    assert.ok((await store.getAgent(db, archivist.id))!.wake_requested_at, 'and still queued');
    const { quota: rows, subscriptions } = await get(`/projects/demo/state`);
    assert.equal(rows[0].held, 'seven_day');
    assert.equal(subscriptions.find((x: any) => x.id === 'claude').pauseAt.seven_day, 0.95);

    await db.query(`UPDATE runtime_quota SET seven_day_resets_at = now()`);
    await waitFor(async () => ran, 'the run once the week is over');
  } finally {
    await scheduler4.stop();
    await db.query(`DELETE FROM runtime_quota`);
  }
});

test('quota is tracked per vendor: one being limited does not hold agents on another', async () => {
  const quota = await import('../src/quota.ts');
  const probed: string[] = [];
  const otherVendor = { run: fake.run.bind(fake), probe: async () => (probed.push('codex'), { ok: true }) };
  const scheduler3 = new Scheduler(db, (rt) => (rt === 'codex' ? otherVendor : fake), { mcpUrl: `${base}/mcp`, tickMs: 100 });
  scheduler3.start();
  try {
    await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
    await db.query(`UPDATE agents SET runtime = 'codex' WHERE project_id = 'demo' AND name = 'web'`);
    await quota.markLimited(db, 'claude', new Date(Date.now() + 3600_000));
    const web = (await store.getAgentByName(db, 'demo', 'web'))!;
    const archivist = (await store.getAgentByName(db, 'demo', 'archivist'))!;
    let ran = '';
    fake.script('web', async () => void (ran = 'web'));
    await store.requestWake(db, archivist.id, '在额度受限的厂商上');
    await store.requestWake(db, web.id, '在另一家厂商上');
    await waitFor(async () => ran === 'web', 'agent on the other vendor runs');
    assert.equal((await store.getAgent(db, archivist.id))!.status, 'idle', 'claude agent stays queued');
    assert.ok((await store.getAgent(db, archivist.id))!.wake_requested_at);
    assert.deepEqual(probed, [], 'the healthy vendor is not probed');
  } finally {
    await scheduler3.stop();
    await db.query(`UPDATE agents SET runtime = 'claude' WHERE project_id = 'demo'`);
    await db.query(`DELETE FROM runtime_quota`);
  }
});

test('a task that is changed or stopped reaches whoever works on it at once', async () => {
  const s = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 50 });
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
  await db.query(`UPDATE tasks SET status = 'cancelled' WHERE project_id = 'demo' AND status = 'doing'`);
  // the tools get their hands from the server's own scheduler, so this one stands in for it
  const own = scheduler as any;
  const [end, interrupt] = [own.endWorker, own.interrupt];
  own.endWorker = (id: number) => s.endWorker(id);
  own.interrupt = (id: number) => s.interrupt(id);
  const director = await store.getDirector(db, 'demo');
  const quiet = () => waitFor(async () => (await store.listAgents(db, 'demo')).every((a) => a.status === 'idle' && !a.wake_requested_at), 'everybody to be done');
  let id = 0;
  let mail = '';
  fake.handlers.delete('web');
  fake.handlers.delete('director');
  const busy = async (t: any, req: any) => {
    mail = (await t.call('get_inbox')).text;
    await t.call('update_task', { task_id: id, status: 'doing' });
    await stopped(req.signal);
    return { isError: true, error: 'killed' };
  };
  s.start();
  try {
    fake.script('director', async (t) => void (id = Number((await t.call('create_task', { owner: 'web', title: '导出', brief: '导出 CSV', acceptance: 'a' })).text.match(/#(\d+)/)![1])));
    fake.script('web', busy, busy);
    await store.requestWake(db, director.id, '立项');
    await waitFor(async () => (await store.getTask(db, id))?.status === 'doing', 'web at work');

    fake.script('director', async (t) => {
      assert.equal((await t.call('change_task', { task_id: id, what: '没有内容' })).isError, true);
      await t.call('change_task', { task_id: id, what: '改成 Excel', brief: '导出 xlsx' });
    });
    await store.requestWake(db, director.id, '改');
    await waitFor(async () => /改成 Excel[\s\S]*导出 xlsx/.test(mail), 'web to start again with the change');
    assert.equal((await store.getTask(db, id))!.brief, '导出 xlsx');

    let stopped = '';
    fake.script('web', async (t) => void (stopped = (await t.call('get_inbox')).text));
    fake.script('director', async (t) => void (await t.call('stop_task', { task_id: id, reason: '不需要了' })));
    await store.requestWake(db, director.id, '停');
    await waitFor(async () => /不做了：#\d+「导出」。不需要了/.test(stopped), 'web to hear that it is over');
    assert.equal((await store.getTask(db, id))!.status, 'cancelled');
    await quiet();
  } finally {
    await s.stop();
    Object.assign(own, { endWorker: end, interrupt });
  }
});

test('draining lets running turns finish and starts nothing new', async () => {
  const s = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  s.start();
  const director = await store.getDirector(db, 'demo');
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
  let release: (() => void) | undefined;
  fake.script('director', () => new Promise<void>((r) => (release = r)));
  await store.requestWake(db, director.id, '长任务');
  await waitFor(async () => release !== undefined, 'director turn started');

  const drained = s.drain();
  const before = fake.runs.length;
  await store.requestWake(db, web.id, '排空期间来的活');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(fake.runs.length, before, 'nothing new starts while draining');
  assert.deepEqual(s.status(), { draining: true, running: 1 });

  release!();
  await drained;
  assert.equal(s.status().running, 0);
  await s.stop();
  assert.ok((await store.getAgent(db, web.id))!.wake_requested_at, 'the queued agent waits for the next process');
});

test('notebook submissions reach the archivist; the new memory reaches the lead; a changed role means a new session', async () => {
  const memory = await import('../src/memory.ts');
  const s = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const archivist = (await store.getAgentByName(db, 'demo', 'archivist'))!;
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
  await db.query(`UPDATE projects SET paused = false WHERE id = 'demo'`);
  fake.handlers.delete('web');
  fake.handlers.delete('director');

  // the lead writes five useful notes and submits them
  fake.script('web', async (t) => {
    const ids: number[] = [];
    for (let i = 1; i <= 5; i++) {
      const r = await t.call('note_append', { kind: 'pitfall', text: `坑 ${i}：测试前要先 uv sync`, evidence: 'tests/conftest.py' });
      ids.push(Number(r.text.match(/#(\d+)/)![1]));
    }
    await t.call('note_append', { kind: 'handoff', text: '交接：导出功能做完了，下一步写文档' });
    assert.match((await t.call('note_submit', { entry_ids: ids, reason: '大家都会遇到' })).text, /已提交 5 条/);
  });
  // the archivist merges them into one line and publishes
  let archivistCwd = '';
  fake.script('archivist', async (t, req) => {
    archivistCwd = req.cwd;
    const subs = JSON.parse((await t.call('list_submissions')).text.split('\n\n')[0]); // CEO answers to sort may follow
    const file = join(req.cwd, 'AGENTS.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace('## 踩过的坑\n', '## 踩过的坑\n\n- 跑测试前先 uv sync（web）\n'), 'utf8');
    assert.match((await t.call('publish_memory', { summary: 'uv sync pitfall' })).text, /已发布/);
    for (const sub of subs) await t.call('review_submission', { entry_id: sub.id, decision: 'merged', note: '合成一条' });
  });

  s.start();
  try {
    await store.requestWake(db, web.id, '写笔记');
    await waitFor(async () => (await store.pendingSubmissions(db, 'demo')).length === 5, 'five submissions');
    (s as any).lastReminderCheck = 0; // let the next tick look at submissions right away
    await waitFor(async () => (await store.readNotes(db, web.id, { kind: 'receipt' })).length === 5, 'a receipt for each submission', 20000);
    assert.equal(archivistCwd, memory.memoryRepo('demo'));
    assert.equal((await store.pendingSubmissions(db, 'demo')).length, 0);

    // the lead's next wake carries the new memory version; a changed role starts a new session
    await db.query(`UPDATE agents SET role_hash = 'outdated' WHERE id = $1`, [web.id]);
    let seen: { prompt: string; system: string; sessionId: string | null } | undefined;
    const wake = async (why: string) => {
      seen = undefined;
      await waitFor(async () => (await store.getAgent(db, web.id))!.status === 'idle', 'lead idle');
      fake.script('web', async (_t, req) => void (seen = { prompt: req.prompt, system: readFileSync(req.roleFile, 'utf8'), sessionId: req.sessionId }));
      await store.requestWake(db, web.id, why);
      await waitFor(async () => seen, `lead woken: ${why}`);
      await waitFor(async () => (await store.getAgent(db, web.id))!.status === 'idle', 'lead idle again');
      return seen!;
    };
    const fresh = await wake('继续');
    assert.equal(fresh.sessionId, null);
    assert.match(fresh.prompt, /角色说明更新了/);
    assert.match(fresh.prompt, /交接：导出功能做完了/);
    // a new session gets the memory once, in the system prompt, where the API can cache it
    assert.match(fresh.system, /跑测试前先 uv sync/);
    assert.doesNotMatch(fresh.prompt, /跑测试前先 uv sync/);

    // nothing published since: the system text is byte for byte the same, whatever woke the agent,
    // and an edit the archivist has not published yet does not leak into it
    const file = join(memory.memoryRepo('demo'), 'AGENTS.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace('## 踩过的坑\n', '## 踩过的坑\n\n- 改到一半的条目\n'), 'utf8');
    const same = await wake('换一个原因');
    assert.ok(same.sessionId, 'resumed');
    assert.equal(same.system, fresh.system);
    assert.doesNotMatch(same.prompt, /团队共同记忆/);

    // published: a resumed session gets the new version in its wake prompt
    assert.ok('rev' in (await memory.publishMemory('demo', 'one more pitfall')));
    const updated = await wake('再来');
    assert.ok(updated.sessionId, 'still resumed');
    assert.match(updated.prompt, /共同记忆的更新[\s\S]*改到一半的条目/);
    assert.doesNotMatch((await wake('最后')).prompt, /团队共同记忆/, 'sent once');

    // a CEO answer reaches a resumed session at once and leaves the cached text alone
    await memory.recordCeoDecision('demo', '- 2026-12-24 #77「导出格式」：只要 CSV');
    const told = await wake('有新决定');
    assert.match(told.prompt, /CEO 的新决定[\s\S]*#77「导出格式」：只要 CSV/);
    assert.equal(told.system, updated.system);
    assert.doesNotMatch((await wake('又来')).prompt, /CEO 的新决定/, 'sent once');

    // the archivist turns it into a rule, the director is asked to check it, then everybody reads the rule
    const say = async (name: string, script: (t: any) => Promise<void>) => {
      let done = false;
      fake.script(name, async (t) => {
        await script(t);
        done = true;
      });
      return waitFor(async () => done, `${name} done`);
    };
    const ceo = join(memory.memoryRepo('demo'), 'CEO.md');
    await store.requestWake(db, archivist.id, '整理');
    await say('archivist', async (t) => {
      assert.match((await t.call('list_submissions')).text, /还没整理进 CEO\.md[\s\S]*#77/);
      writeFileSync(ceo, readFileSync(ceo, 'utf8').replace('## 仍然有效\n', '## 仍然有效\n\n- 导出只做 CSV（卡 #77）\n'), 'utf8');
      assert.match((await t.call('publish_memory', { summary: 'rule' })).text, /已交总监核对/);
    });
    const director = await store.getDirector(db, 'demo');
    await store.requestWake(db, director.id, '核对');
    await say('director', async (t) => {
      const draft = (await t.call('read_ceo_rules_draft')).text;
      assert.match(draft, /导出只做 CSV[\s\S]*原文 2026-12-24 #77/);
      const version = draft.match(/整理稿版本 (\w+)/)![1];
      assert.match((await t.call('review_ceo_rules', { draft: version, approve: false })).text, /写清楚哪条错了/);
      assert.match((await t.call('review_ceo_rules', { draft: version, approve: true })).text, /已生效/);
      assert.match((await t.call('search_memory', { query: '#77' })).text, /CEO 的规则[\s\S]*CEO 决定原文/);
      assert.match((await t.call('read_memory_topic', { names: ['nope'] })).text, /没有这些主题/);
    });
    assert.match((await wake('规则生效')).prompt, /团队共同记忆[\s\S]*导出只做 CSV（卡 #77）/);

    // new sessions within the hour keep the memory text they can read from the cache
    const core = join(memory.memoryRepo('demo'), 'AGENTS.md');
    const addPitfalls = async (...lines: string[]) => {
      writeFileSync(core, readFileSync(core, 'utf8').replace('## 踩过的坑\n', `## 踩过的坑\n\n${lines.map((l) => `- ${l}\n`).join('')}`), 'utf8');
      assert.ok('rev' in (await memory.publishMemory('demo', 'more')));
    };
    const newSession = async (why: string) => {
      await db.query('UPDATE agents SET session_id = NULL WHERE id = $1', [web.id]);
      return wake(why);
    };
    await addPitfalls(...Array.from({ length: 40 }, (_, i) => `坑 ${i}：一条普通的坑，用来把核心撑大`));
    const one = await newSession('新会话一');
    assert.match(one.system, /坑 39/);
    await addPitfalls('刚发现的坑');
    const two = await newSession('新会话二');
    assert.equal(two.sessionId, null);
    assert.equal(two.system, one.system);
    assert.match(two.prompt, /共同记忆的更新[\s\S]*刚发现的坑/);
    assert.doesNotMatch((await wake('续接')).prompt, /刚发现的坑/, 'the session has seen it');
    await db.query(`UPDATE runs SET finished_at = finished_at - interval '2 hours' WHERE agent_id = $1`, [web.id]);
    const later = await newSession('缓存过期以后');
    assert.match(later.system, /刚发现的坑/);
    assert.doesNotMatch(later.prompt, /刚发现的坑/);
    const sent = await db.query(`SELECT payload->>'system' AS s FROM events WHERE agent_id = $1 AND type = 'memory.sent' ORDER BY id DESC LIMIT 4`, [web.id]);
    assert.deepEqual(sent.rows.map((r) => r.s), ['new', 'session', 'kept', 'new']);
  } finally {
    await s.stop();
  }
});

test('a lead hands a worker a chosen context, gets back only what it asked for, and merges the branch', async () => {
  const s = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const p = paths('demo');
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
  fake.handlers.delete('web');
  fake.handlers.delete('director');
  writeFileSync(join(p.worktree('web'), 'big.py'), Array.from({ length: 300 }, (_, i) => `x${i} = ${i}`).join('\n'));
  sh(p.worktree('web'), 'add', '.');
  sh(p.worktree('web'), ...gitIdentity, 'commit', '-m', 'web: big file');

  // the scheduler may take a worker the moment its row is there: keep what the row said right then
  await db.query(`CREATE TABLE born (id bigint, branch text);
    CREATE FUNCTION note_born() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN INSERT INTO born VALUES (NEW.id, NEW.branch); RETURN NEW; END';
    CREATE TRIGGER born AFTER INSERT ON workers FOR EACH ROW EXECUTE FUNCTION note_born()`);

  // 1. the lead spawns a writing worker with two exact lines of context and one question
  let spawned = '';
  fake.script('web', async (t) => {
    spawned = (await t.call('spawn_worker', {
      title: '改 x5',
      brief: '把 x5 改成 50',
      acceptance: 'x5 = 50',
      write: true,
      context: { files: [{ path: 'big.py', lines: '6-7' }], snippets: [{ label: '约定', text: '只改这一行' }] },
      return: { questions: ['还有别处用到 x5 吗？'], summary_chars: 120 },
    })).text;
  });
  // 2. the worker sees only that context, commits on its own branch, answers in the agreed format
  let workerPrompt = '';
  let workerCwd = '';
  let scratch = '';
  fake.script('worker', async (_t, req) => {
    workerPrompt = req.prompt;
    workerCwd = req.cwd;
    scratch = req.env!.TMPDIR;
    writeFileSync(join(scratch, 'try.py'), 'print(1)');
    const file = join(req.cwd, 'big.py');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/^x5 = 5$/m, 'x5 = 50'));
    sh(req.cwd, 'add', '.');
    sh(req.cwd, ...gitIdentity, 'commit', '-m', 'web: x5 = 50');
    return {
      resultText:
        '我先看了文件……（很长的过程）\n```json\n' +
        JSON.stringify({ status: 'done', summary: '把 x5 改成了 50。'.repeat(20), answers: [{ question: '还有别处用到 x5 吗？', answer: '没有' }], tests: '无' }) +
        '\n```',
    };
  });
  let inbox = '';
  fake.script('web', async (t) => void (inbox = (await t.call('get_inbox')).text));

  s.start();
  try {
    await store.requestWake(db, web.id, '派活');
    await waitFor(async () => inbox.includes('Worker #'), 'the lead receives the worker result', 20000);
    assert.match(spawned, /已派出 Worker #(\d+)/);
    const id = Number(spawned.match(/#(\d+)/)![1]);

    assert.match(workerPrompt, /x5 = 5\nx6 = 6/, 'the two chosen lines');
    assert.doesNotMatch(workerPrompt, /x100 = 100/, 'nothing else of the file');
    assert.match(workerPrompt, /只改这一行/);
    assert.notEqual(workerCwd, p.worktree('web'), 'writes happen in the worker’s own worktree');
    assert.match(scratch, new RegExp(`/cast-w${id}-\\w+$`));
    // on Windows the folder itself stays for a while, with nothing in it
    assert.deepEqual(process.platform === 'win32' ? readdirSync(scratch) : existsSync(scratch), process.platform === 'win32' ? [] : false, 'what it has thrown away goes with it');
    assert.deepEqual((await db.query('SELECT branch FROM born WHERE id = $1', [id])).rows, [{ branch: `coord/web-w${id}` }], 'it has its branch from the start');

    // the lead's message is compact: clipped summary, the answer, the files, no process
    assert.match(inbox, /答：没有/);
    assert.match(inbox, /big\.py/);
    assert.doesNotMatch(inbox, /很长的过程/);
    const summary = inbox.split('\n')[1] ?? '';
    assert.ok(summary.length < 200, 'summary clipped');

    // 3. more detail only on request, then merge
    let diff = '';
    let merged = '';
    fake.script('web', async (t) => {
      diff = (await t.call('worker_detail', { worker_id: id, part: 'diff', max_chars: 500 })).text;
      merged = (await t.call('merge_worker', { worker_id: id })).text;
    });
    await store.requestWake(db, web.id, '审核合并');
    await waitFor(async () => merged, 'merged');
    assert.match(diff, /\+x5 = 50/);
    assert.match(merged, /已合并 Worker/);
    assert.match(readFileSync(join(p.worktree('web'), 'big.py'), 'utf8'), /x5 = 50/);
    assert.ok(!existsSync(workerCwd), 'the worker’s worktree is gone');
  } finally {
    await s.stop();
    await db.query('DROP TRIGGER born ON workers; DROP FUNCTION note_born; DROP TABLE born');
  }
});

test('a worker can start from a commit that is not on the lead’s branch; only its own commits are taken over, or nothing', async () => {
  const s = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const p = paths('demo');
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
  fake.handlers.delete('web');
  fake.handlers.delete('worker');
  const side = join(p.base, 'side');
  sh(p.repo, 'worktree', 'add', '-b', 'side', side, 'origin/main');
  writeFileSync(join(side, 'side.py'), '\n\ny = 1\n');
  sh(side, 'add', '.');
  sh(side, ...gitIdentity, 'commit', '-m', 'core: side work');
  const from = sh(side, 'rev-parse', 'HEAD');
  assert.ok(!existsSync(join(p.worktree('web'), 'side.py')));

  const order = { title: '改 y', brief: '把 y 改成 2', acceptance: 'y = 2', context: { files: [{ path: 'side.py', lines: '3-3' }] } };
  const said: string[] = [];
  fake.script('web', async (t) => {
    said.push((await t.call('spawn_worker', { ...order, write: true, base: 'no-such-commit' })).text);
    said.push((await t.call('spawn_worker', { ...order, write: false, base: from })).text);
    said.push((await t.call('spawn_worker', { ...order, write: true, base: from.slice(0, 10) })).text);
    said.push((await t.call('spawn_worker', { ...order, title: '加 z', write: true, base: from.slice(0, 10) })).text);
  });
  let prompt = '';
  const change = async (_t: unknown, req: any) => {
    const apart = req.prompt.includes('加 z');
    if (!apart) prompt = req.prompt;
    writeFileSync(join(req.cwd, apart ? 'z.py' : 'side.py'), apart ? 'z = 1\n' : '\n\ny = 2\n');
    sh(req.cwd, 'add', '.');
    sh(req.cwd, ...gitIdentity, 'commit', '-m', apart ? 'web: z' : 'web: y = 2');
    return { resultText: '```json\n' + JSON.stringify({ status: 'done', summary: '改好了' }) + '\n```' };
  };
  fake.script('worker', change, change);
  let inbox = '';
  fake.script('web', async (t) => void (inbox = (await t.call('get_inbox')).text));
  s.start();
  try {
    await store.requestWake(db, web.id, '派活');
    await waitFor(async () => inbox.includes('Worker #'), 'the worker result', 20000);
    await waitFor(async () => !(await db.query(`SELECT 1 FROM workers WHERE status IN ('queued', 'running')`)).rowCount, 'both are done', 20000);
    assert.match(said[0], /找不到提交 no-such-commit/);
    assert.match(said[1], /base 只用于 write: true/);
    assert.match(said[2], new RegExp(`已派出 Worker #\\d+.*从 ${from.slice(0, 8)} 开始`));
    assert.match(prompt, /第 3-3 行[\s\S]*\ny = 1\n/, 'the file as it is in that commit, lines counted from its top');
    const id = Number(said[2].match(/#(\d+)/)![1]);

    let diff = '';
    let early = '';
    let merged = '';
    let alone = '';
    fake.script('web', async (t, req) => {
      alone = (await t.call('merge_worker', { worker_id: Number(said[3].match(/#(\d+)/)![1]) })).text;
      alone += existsSync(join(req.cwd, 'z.py')) && !existsSync(join(req.cwd, 'side.py')) ? ' alone' : ' not alone';
      diff = (await t.call('worker_detail', { worker_id: id, part: 'diff', max_chars: 2000 })).text;
      early = (await t.call('merge_worker', { worker_id: id })).text;
      sh(req.cwd, ...gitIdentity, 'rebase', from);
      merged = (await t.call('merge_worker', { worker_id: id })).text;
    });
    await store.requestWake(db, web.id, '审核合并');
    await waitFor(async () => merged, 'merged');
    assert.match(diff, /-y = 1\n\+y = 2/, 'only the worker’s own change');
    assert.match(early, new RegExp(`你的分支没有动[\\s\\S]*之前的 1 个提交[\\s\\S]*git rebase ${from.slice(0, 8)}`), 'what it changed is not there');
    assert.match(alone, /已合并 Worker[\s\S]* alone$/, 'its own commit, and nothing of what it began from');
    assert.match(merged, /已合并 Worker/);
    assert.match(readFileSync(join(p.worktree('web'), 'side.py'), 'utf8'), /y = 2/);
  } finally {
    await s.stop();
    sh(p.repo, 'worktree', 'remove', '--force', side);
  }
});

test('a deploy request gets a cross-vendor review attached to the card', async () => {
  const s = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const p = paths('demo');
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
  sh(p.worktree('web'), 'fetch', '-q', 'origin');
  sh(p.worktree('web'), ...gitIdentity, 'rebase', '-q', 'origin/main');
  writeFileSync(join(p.worktree('web'), 'review-me.py'), 'print(1)\n');
  sh(p.worktree('web'), 'add', '.');
  sh(p.worktree('web'), ...gitIdentity, 'commit', '-m', 'web: review me');

  let reviewerPrompt = '';
  fake.script('reviewer', async (_t, req) => {
    reviewerPrompt = req.prompt;
    return { resultText: '```json\n{"status":"done","summary":"可以部署，没发现问题","must_fix":[],"later":["review-me.py 没有测试"]}\n```' };
  });
  let card = '';
  const deploy = async (t: any) => {
    await t.call('push_branch');
    card = (await t.call('request_deploy', { summary: '加一个打印', test_result: '无', rollback: 'revert' })).text;
  };
  fake.script('web', deploy);
  s.start();
  try {
    await store.requestWake(db, web.id, '部署');
    await waitFor(async () => card, 'deploy requested');
    const id = Number(card.match(/#(\d+)/)![1]);
    await waitFor(async () => /可以部署，没发现问题/.test((await store.getDecision(db, id))!.context), 'review attached', 20000);
    const ctx = (await store.getDecision(db, id))!.context;
    assert.match(ctx, /交叉审查（Codex CLI）/);
    assert.match(ctx, /review-me\.py 没有测试/);
    assert.doesNotMatch(ctx, /进行中/, 'the result takes the place of "under way"');
    assert.match(reviewerPrompt, /\+print\(1\)/, 'the reviewer sees the diff');

    // out of quota half-way: the card says so at once instead of waiting for the reset
    const again = async (name: string) => {
      writeFileSync(join(p.worktree('web'), name), 'print(2)\n');
      sh(p.worktree('web'), 'add', '.');
      sh(p.worktree('web'), ...gitIdentity, 'commit', '-qm', `web: ${name}`);
      card = '';
      fake.script('web', deploy);
      await store.requestWake(db, web.id, '部署');
      await waitFor(async () => card, 'deploy requested again');
      return Number(card.match(/#(\d+)/)![1]);
    };
    fake.script('reviewer', async () => ({ isError: true, limited: true, error: 'usage limit', quotaResetAt: new Date(Date.now() + 86_400_000) }));
    const second = await again('two.py');
    await waitFor(async () => /交叉审查没有完成.*额度用完/.test((await store.getDecision(db, second))!.context), 'told on the card', 20000);
    // and while it is out, the next card does not promise a review
    const third = await again('three.py');
    assert.match((await store.getDecision(db, third))!.context, /交叉审查\*\*：这次没有做（Codex CLI 的额度不够了）/);
    await db.query(`DELETE FROM runtime_quota WHERE runtime = 'codex'`);

    // in an English project everything that the coordinator puts on the card is in English
    const file = join(process.env.PROJECTS_DIR!, 'demo.yaml');
    const org = readFileSync(file, 'utf8');
    writeFileSync(file, `${org}\nlanguage: en\n`);
    try {
      fake.script('web', async (t: any) => {
        await t.call('push_branch');
        card = (await t.call('request_deploy', { summary: 'One more print', test_result: 'none', rollback: 'revert' })).text;
      });
      fake.script('reviewer', async () => ({ resultText: '```json\n{"status":"done","summary":"Looks good","issues":[]}\n```' }));
      card = '';
      await store.requestWake(db, web.id, 'release');
      await waitFor(async () => card, 'release requested');
      const english = Number(card.match(/#(\d+)/)![1]);
      await waitFor(async () => /Looks good/.test((await store.getDecision(db, english))!.context), 'review attached', 20000);
      const { title, context, card: shown } = (await store.getDecision(db, english))!;
      const own = JSON.stringify([title, context.replace(/^- .*$/gm, ''), shown]); // without the commit titles
      assert.doesNotMatch(own, /[\u4e00-\u9fff，。：（）、]/);
      assert.match(context, /\*\*Tests:\*\* none[\s\S]*\*\*Review by Codex CLI:\*\* Looks good/);
    } finally {
      writeFileSync(file, org);
    }
  } finally {
    await s.stop();
  }
});

test('ideas can carry files: stored before the director wakes, listed with paths it can read', async () => {
  const { safeName, checkUploads } = await import('../src/attachments.ts');
  assert.equal(safeName('../../etc/passwd'), 'passwd');
  assert.equal(safeName('需求 说明.md'), '需求_说明.md');
  assert.match(checkUploads([{ name: 'virus.exe', data: '' }])!, /不支持/);

  await db.query(`UPDATE projects SET paused = true WHERE id = 'demo'`); // keep agents out of the way
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const md = Buffer.from('# 草图说明\n导出按钮放右上角').toString('base64');
  const { id } = await post('/projects/demo/ideas', { text: '', files: [{ name: 'sketch.png', data: png }, { name: '说明.md', data: md }] });
  const state = await get('/projects/demo/state');
  const idea = state.ideas.find((i: any) => i.id === id);
  assert.match(idea.text, /见附件/);
  assert.deepEqual(idea.attachments.map((a: any) => a.filename), ['sketch.png', '说明.md']);
  assert.equal(idea.attachments[0].path, undefined, 'paths stay server-side');

  // files are found by their owner, so records made on another machine keep working
  await db.query(`UPDATE idea_attachments SET path = 'D:\\old\\' || filename WHERE idea_id = $1`, [id]);
  const res = await fetch(`${base}/api/attachments/${idea.attachments[1].id}`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /导出按钮放右上角/);

  // the director's tool hands out readable paths
  const director = await store.getDirector(db, 'demo');
  let listed = '';
  fake.script('director', async (t) => void (listed = (await t.call('list_ideas', { only_new: true })).text));
  await db.query(`UPDATE projects SET paused = false WHERE id = 'demo'`);
  const s = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  s.start();
  try {
    await store.requestWake(db, director.id, '看想法');
    await waitFor(async () => listed, 'director listed ideas');
    const files = JSON.parse(listed).find((i: any) => i.id === id).attachments;
    assert.ok(files.every((f: any) => existsSync(f.path)));
  } finally {
    await s.stop();
  }
});

test('an answer can carry files: the asker gets readable paths, the dashboard gets links', async () => {
  const { escalate, raiseOpen } = await import('../src/decisions.ts');
  await db.query(`UPDATE projects SET paused = true WHERE id = 'demo'`);
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const d = await raiseOpen(db, web, { title: '首页长什么样', context: '要定首页布局', question: '你心目中的首页？', why_no_options: '需要看你的草图' });
  await escalate(db, d, await store.getDirector(db, 'demo'), '', null);

  const sketch = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  await assert.rejects(post(`/decisions/${d.id}/answer`, { text: '', files: [{ name: 'a.exe', data: '' }] }), /不支持/);
  await post(`/decisions/${d.id}/answer`, { text: '', files: [{ name: '首页草图.png', data: sketch }] });

  const { rows } = await db.query(`SELECT body FROM messages WHERE to_agent = $1 AND kind = 'answer' ORDER BY id DESC LIMIT 1`, [web.id]);
  assert.match(rows[0].body, /见附件：首页草图\.png/);
  const path = rows[0].body.match(/^- (.+首页草图\.png)$/m)?.[1];
  assert.ok(path && existsSync(path), 'the asker is told where the file is');

  const state = await get('/projects/demo/state');
  const answered = state.answered.find((x: any) => x.id === d.id);
  await db.query(`UPDATE idea_attachments SET path = 'D:\\old\\' || filename WHERE decision_id = $1`, [d.id]);
  const res = await fetch(`${base}/api/attachments/${answered.answer.files[0].id}`);
  assert.equal(res.status, 200);
  await db.query(`UPDATE projects SET paused = false WHERE id = 'demo'`);
});

test('messages wake their reader according to priority; chatter is refused', async () => {
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const director = await store.getDirector(db, 'demo');
  await db.query(`UPDATE projects SET paused = true WHERE id = 'demo'`); // only look at the queue
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
  const wakeOf = async (id: number) => (await store.getAgent(db, id))!.wake_requested_at;

  await store.sendMessage(db, { projectId: 'demo', from: web.id, to: director.id, kind: 'note', body: '仅供参考' });
  assert.equal(await wakeOf(director.id), null, 'info does not wake');

  liveConfig.normalWakeDelayMinutes = 3;
  await store.sendMessage(db, { projectId: 'demo', from: web.id, to: director.id, kind: 'report', body: '导出做完了' });
  const later = await wakeOf(director.id);
  assert.ok(later && later.getTime() > Date.now() + 2 * 60_000, 'a report waits a few minutes to be batched');
  liveConfig.normalWakeDelayMinutes = 0;

  await store.sendMessage(db, { projectId: 'demo', from: web.id, to: director.id, kind: 'question', body: '要不要加 xlsx？' });
  // the database has a clock of its own, on Windows some milliseconds ahead of this one
  assert.ok((await wakeOf(director.id))!.getTime() <= Date.now() + 1000, 'a question wakes now');

  // the send_message tool refuses acknowledgements, repeats and overlong notes
  await db.query(`UPDATE projects SET paused = false WHERE id = 'demo'`);
  const results: Record<string, string> = {};
  fake.script('web', async (t) => {
    results.ack = (await t.call('send_message', { to: 'director', kind: 'note', body: '收到！' })).text;
    results.first = (await t.call('send_message', { to: 'director', kind: 'report', body: '第 2 步完成' })).text;
    results.repeat = (await t.call('send_message', { to: 'director', kind: 'report', body: '第 2 步完成' })).text;
    results.long = (await t.call('send_message', { to: 'director', kind: 'note', body: '很'.repeat(500) })).text;
  });
  const s = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  s.start();
  try {
    await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
    fake.handlers.delete('director');
    await store.requestWake(db, web.id, '发消息');
    await waitFor(async () => results.long, 'messages tried');
  } finally {
    await s.stop();
  }
  assert.match(results.ack, /不用发纯确认/);
  assert.match(results.first, /已发送/);
  assert.match(results.repeat, /一模一样/);
  assert.match(results.long, /note 最多 400 字/);
});

test('a session that grows too big gets one last turn for its handoff, then starts over with its open tasks', async () => {
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}', rotation = NULL WHERE project_id = 'demo'`);
  await store.createTask(db, { projectId: 'demo', ownerAgentId: web.id, createdBy: null, title: '导出 xlsx', brief: '', acceptance: '' });
  const seen: { prompt: string; sessionId: string | null }[] = [];
  const record = (req: any) => seen.push({ prompt: req.prompt, sessionId: req.sessionId });
  fake.script(
    'web',
    async (_t, req) => void record(req), // settles role and session
    async (_t, req) => (record(req), { contextTokens: 90_000, contextWindow: 1_000_000 }), // room for more
    async (_t, req) => (record(req), { contextTokens: 130_000, contextWindow: 1_000_000 }), // past 75% of 160k
    async (_t, req) => void record(req), // the session's last turn
    async (_t, req) => (record(req), { contextTokens: 90_000, contextWindow: 1_000_000 }), // a new session
    async (t, req) => void (record(req), await t.call('note_append', { kind: 'handoff', text: '导出做到一半' })), // it has rested: a turn for the note
    async (_t, req) => void record(req), // and a new one
  );
  const s = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  s.start();
  try {
    for (let i = 1; i <= 7; i++) {
      if (i === 6) await db.query(`UPDATE runs SET finished_at = finished_at - interval '1 hour' WHERE agent_id = $1`, [web.id]);
      await store.requestWake(db, web.id, `第 ${i} 轮`);
      await waitFor(async () => seen.length === i, `run ${i}`);
      await waitFor(async () => (await store.getAgent(db, web.id))!.status === 'idle', `idle after ${i}`);
    }
  } finally {
    await s.stop();
  }
  assert.ok(seen[1].sessionId, 'second run resumes');
  assert.ok(seen[2].sessionId, 'in use it goes on past the threshold');
  assert.doesNotMatch(seen[2].prompt, /最后一轮/);
  assert.match(seen[3].prompt, /最后一轮/);
  assert.ok(seen[3].sessionId, 'the last turn still resumes');
  assert.equal(seen[4].sessionId, null, 'then a new session');
  assert.match(seen[4].prompt, /上个会话的上下文太大/);
  assert.match(seen[4].prompt, /导出 xlsx/, 'open tasks travel into the new session');
  assert.ok(seen[5].sessionId, 'a rested one that left no note gets a turn for it');
  assert.match(seen[5].prompt, /最后一轮/);
  assert.equal(seen[6].sessionId, null, 'and then starts over');
});

test('a switched-off runtime is not used: no codex workers', async () => {
  const org = join(process.env.PROJECTS_DIR!, 'demo.yaml');
  writeFileSync(org, readFileSync(org, 'utf8') + '\ndisabled_runtimes: [codex]\n');
  let refused = '';
  const tryIt = async (t: any) => void (refused = (await t.call('spawn_worker', { title: 't', brief: 'b', acceptance: 'a', write: false, runtime: 'codex' })).text);
  fake.script('web', tryIt);
  const s = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 100 });
  s.start();
  try {
    const web = (await store.getAgentByName(db, 'demo', 'web'))!;
    await store.requestWake(db, web.id, '派活');
    await waitFor(async () => refused, 'spawn tried');
    assert.match(refused, /codex 目前停用了/);


    // kept for reviews: still no workers, and the leads' role text stays as it is while switched off
    const { renderRole } = await import('../src/prompts.ts');
    const { loadOrg } = await import('../src/project.ts');
    const off = renderRole(web, loadOrg('demo'));
    writeFileSync(org, readFileSync(org, 'utf8').replace('disabled_runtimes: [codex]', 'review_only_runtimes: [codex]'));
    assert.equal(renderRole(web, loadOrg('demo')), off);
    refused = '';
    fake.script('web', tryIt);
    await store.requestWake(db, web.id, '再派');
    await waitFor(async () => refused, 'spawn tried again');
    assert.match(refused, /codex 只留给部署前的交叉审查/);
  } finally {
    await s.stop();
  }
});

test('settings page: a subscription that is switched off starts nothing, not even a queued review', async () => {
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const of = async (id: string) => (await get('/projects/demo/state')).subscriptions.find((x: any) => x.id === id);
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
  await post('/projects/demo/subscriptions/claude', { use: 'off', five_hour: 0.8 });
  assert.deepEqual(await of('claude'), {
    ...{ id: 'claude', vendor: 'claude', name: 'Claude Code', named: false, broken: null, extra: false, login: 'claude auth login', can: { code: true, review: true, research: true }, models: [], leads: true, ready: true },
    ...{ use: 'off', agents: ['看板主任', '档案员'], pauseAt: { five_hour: 0.8, seven_day: 0.95 } },
  });
  await post('/projects/demo/subscriptions/codex', { use: 'off' });
  await assert.rejects(post('/projects/demo/subscriptions/codex', { five_hour: 3 }), /^Error: 400/);

  // a card still waiting for its review, and a runtime whose limit would be probed by now
  const { createWorker } = await import('../src/workers.ts');
  const card = (await db.query(`SELECT max(id) AS id FROM decisions WHERE kind = 'deploy'`)).rows[0].id;
  await createWorker(db, { projectId: 'demo', leadId: null, purpose: 'review', runtime: 'codex', model: null, effort: null, title: '审查', spec: {} as any, decisionId: card });
  await db.query(`INSERT INTO runtime_quota (runtime, limited, next_probe_at) VALUES ('codex', true, now()) ON CONFLICT (runtime) DO UPDATE SET limited = true, next_probe_at = now()`);
  const s = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 50 });
  const [runs, probes] = [fake.runs.length, fake.probes];
  s.start();
  try {
    await store.requestWake(db, web.id, '有活');
    await waitFor(async () => /交叉审查没有完成.*停用了/.test((await store.getDecision(db, card))!.context), 'the card says why there is no review');
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual([fake.runs.length, fake.probes], [runs, probes], 'nothing ran');
    assert.equal((await store.getAgent(db, web.id))!.status, 'idle');

    // back on: the agent that was waiting goes on by itself, and the other one is probed
    await post('/projects/demo/subscriptions/claude', { use: 'full' });
    await waitFor(async () => fake.runs.slice(runs).some((r) => r.agent === 'web'), 'web runs again');
    await post('/projects/demo/subscriptions/codex', { use: 'review' });
    await waitFor(async () => fake.probes > probes, 'probed again');
  } finally {
    await s.stop();
    await db.query(`DELETE FROM runtime_quota WHERE runtime = 'codex'`);
  }
});

test('a second account at a vendor: named, given to an agent, which starts a new session there with its workers', async () => {
  const quota = await import('../src/quota.ts');
  const { id } = await post('/subscriptions', { vendor: 'claude', name: ' 公司的  Claude ' });
  assert.equal(id, 'claude-2');
  await assert.rejects(post('/subscriptions', { vendor: 'claude', name: '公司的 Claude' }), /400/, 'no two of the same name');
  await assert.rejects(post('/subscriptions', { vendor: 'nosuchtool' }), /400/);
  const of = async () => (await get('/projects/demo/state')).subscriptions.find((x: any) => x.id === id);
  assert.deepEqual([(await of()).name, (await of()).agents, (await of()).extra], ['公司的 Claude', [], true]);

  await db.query(`UPDATE agents SET session_id = 'old', role_hash = 'x', wake_requested_at = NULL, wake_reasons = '{}' WHERE project_id = 'demo'`);
  const settings = (name: string, runtime: string) => post(`/projects/demo/agents/${name}/settings`, { runtime });
  await settings('web', id);
  await settings('director', 'claude');
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  assert.deepEqual([web.runtime, web.session_id], [id, null]);
  assert.equal((await store.getAgentByName(db, 'demo', 'director'))!.session_id, 'old', 'the same account keeps the session');
  assert.deepEqual((await of()).agents, ['看板主任']);
  await assert.rejects(post(`/subscriptions/${id}/remove`, {}), /400/, 'someone still runs on it');

  // the first account being full does not hold this one up; a worker goes to the account of its lead
  await quota.markLimited(db, 'claude', new Date(Date.now() + 3600_000));
  const used: string[] = [];
  let spawned = '';
  fake.script('web', async (t) => void (spawned = (await t.call('spawn_worker', { title: 't', brief: 'b', acceptance: 'a', write: false })).text));
  const on = (runtime: string) => Object.assign(Object.create(fake), { run: (req: any) => (used.push(runtime), fake.run(req)) });
  const s = new Scheduler(db, on, { mcpUrl: `${base}/mcp`, tickMs: 50 });
  s.start();
  try {
    await store.requestWake(db, web.id, '有活');
    await waitFor(async () => spawned && used.length >= 2, 'the lead and its worker ran');
    assert.match(spawned, /已派出 Worker #\d+（claude，/, 'agents only see the vendor');
    assert.deepEqual([...new Set(used)], [id]);
  } finally {
    await s.stop();
    await db.query('DELETE FROM runtime_quota');
  }
  await settings('web', 'claude');
  await post(`/subscriptions/${id}/name`, { name: '' });
  assert.equal((await of()).name, 'Claude Code 2');
  await post(`/subscriptions/${id}/remove`, {});
  assert.equal(await of(), undefined);
  assert.equal((await post('/subscriptions', { vendor: 'claude' })).id, 'claude-3', 'its directory still holds a sign-in, so the number is not used again');
  await post('/subscriptions/claude-3/remove', {});
});

test('settings page: how the subscriptions are connected, without saying whose they are', async () => {
  const info = { status: 'allowed', sevenDay: { utilization: 0.03, resetsAt: new Date(Date.now() + 86_400_000) }, raw: { mail: 'x@example.com' } };
  let asked = 0;
  fake.account = async () => (asked++, { installed: true, loggedIn: true, plan: 'max', info });
  const seen = await get('/accounts');
  assert.deepEqual(seen, { claude: { installed: true, loggedIn: true, plan: 'max' }, codex: { installed: true, loggedIn: true, plan: 'max' } });
  assert.equal((await get('/projects/demo/state')).quota.find((q: any) => q.runtime === 'codex').seven_day_util, 0.03, 'the numbers that came along are kept');
  await get('/accounts');
  assert.equal(asked, 2, 'one answer per vendor serves for a while');
  await db.query('DELETE FROM runtime_quota');
});

test('the CEO picks how an agent looks: a figure, a picture, and back to the default', async () => {
  const agent = (await get('/projects/demo/state')).agents.find((a: any) => a.name === 'web');
  const mine = async () => (await get('/projects/demo/state')).avatars[agent.id];
  assert.equal(await mine(), undefined, 'nothing is stored until something is picked');

  await post(`/agents/${agent.id}/avatar`, { spec: { kind: 'cat', coat: 'orange', shirt: '#38a89d' } });
  const cat = await mine();
  assert.deepEqual(cat.spec, { kind: 'cat', coat: 'orange', shirt: '#38a89d' });
  assert.equal((await fetch(`${base}/api/agents/${agent.id}/avatar`)).status, 404, 'a drawn figure has no picture');

  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('picture')]);
  await post(`/agents/${agent.id}/avatar`, { spec: { kind: 'image' }, image: jpeg.toString('base64') });
  const picture = await mine();
  assert.ok(picture.v > cat.v, 'a new version, so that browsers load the new picture');
  const res = await fetch(`${base}/api/agents/${agent.id}/avatar?v=${picture.v}`);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), jpeg);
  // other settings can change without sending the picture again
  await post(`/agents/${agent.id}/avatar`, { spec: { kind: 'image', shirt: '#7d6bd6' } });
  assert.equal((await fetch(`${base}/api/agents/${agent.id}/avatar`)).status, 200);

  for (const [body, why] of [
    [{ spec: { kind: '<svg onload=x>' } }, 'markup'],
    [{ spec: { coat: 'orange' } }, 'no kind'],
    [{ spec: 'cat' }, 'not an object'],
    [{ spec: { kind: 'image' }, image: Buffer.from('<svg/>').toString('base64') }, 'not a JPEG'],
    [{ spec: { kind: 'image' }, image: Buffer.concat([jpeg, Buffer.alloc(500 * 1024)]).toString('base64') }, 'too big'],
  ] as const)
    await assert.rejects(post(`/agents/${agent.id}/avatar`, body), /^Error: 400/, why);

  await post(`/agents/${agent.id}/avatar`, { spec: null });
  assert.equal(await mine(), undefined);
  await assert.rejects(post('/agents/999999/avatar', { spec: null }), /^Error: 404/);
});

test('a model draws the look the CEO describes', async () => {
  const quota = await import('../src/quota.ts');
  const agent = (await get('/projects/demo/state')).agents.find((a: any) => a.name === 'web');
  const draw = (wish: unknown) => post(`/agents/${agent.id}/avatar/draw`, { wish });
  await assert.rejects(draw('an otter'), /^Error: 429/, 'nobody who can draw');

  const asked: any[] = [];
  let answer: any = { data: { svg: '<svg viewBox="0 0 9 9"><circle cx="160" cy="150" r="90" fill="#8a5a3b"/></svg>', shirt: '#4a7fd0', skin: '#8a5a3b', background: '#fde8c8' }, costUsd: 0.02 };
  let hold: Promise<void> | null = null;
  fake.ask = async (q) => {
    asked.push(q);
    await hold;
    return answer;
  };
  try {
    const { svg, spec } = await draw(' an otter with round glasses ');
    assert.match(asked[0].prompt, /an otter with round glasses$/);
    assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 320 420" width="640" height="840"><circle [^>]*><\/svg>$/, 'in our own frame');
    assert.deepEqual(spec, { kind: 'drawn', shirt: '#4a7fd0', skin: '#8a5a3b', bg: '#fde8c8' });
    assert.equal((await get('/projects/demo/state')).avatars[agent.id], undefined, 'nothing is saved until the CEO likes it');
    const { rows } = await db.query(`SELECT payload FROM events WHERE type = 'avatar.drawn' AND agent_id = $1`, [agent.id]);
    assert.equal(rows[0].payload.costUsd, 0.02);

    // the page sends it back as a PNG
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('picture')]);
    await post(`/agents/${agent.id}/avatar`, { spec, image: png.toString('base64') });
    const res = await fetch(`${base}/api/agents/${agent.id}/avatar`);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), png);
    await assert.rejects(post(`/agents/${agent.id}/avatar`, { spec, image: Buffer.from(svg).toString('base64') }), /^Error: 400/, 'never the markup itself');
    await post(`/agents/${agent.id}/avatar`, { spec: null });

    await assert.rejects(draw('  '), /^Error: 400/);
    await assert.rejects(draw('x'.repeat(301)), /^Error: 400/);
    assert.equal(asked.length, 1, 'neither of them reached the model');

    // one at a time
    let release = () => {};
    hold = new Promise((r) => (release = r));
    const first = draw('a cat');
    await waitFor(async () => asked.length === 2, 'the first drawing to start');
    await assert.rejects(draw('a dog'), /^Error: 409/);
    release();
    await first;

    // the share of the subscription kept for the CEO is not spent on pictures
    await quota.recordRateLimit(db, 'claude', { status: 'allowed_warning', sevenDay: { utilization: 0.96, resetsAt: new Date(Date.now() + 3600_000) } });
    await assert.rejects(draw('a cat'), /^Error: 429/);
    await db.query('DELETE FROM runtime_quota');
    assert.equal(asked.length, 2);

    answer = { data: null, error: 'not logged in', costUsd: 0 };
    await assert.rejects(draw('a cat'), /^Error: 502.*not logged in/);
    answer = { data: { svg: '<image href="http://example.com/x.png"/>', shirt: '#000000', skin: '#000000', background: '#000000' }, costUsd: 0 };
    await assert.rejects(draw('a cat'), /^Error: 502/);
  } finally {
    fake.ask = undefined;
  }
});
