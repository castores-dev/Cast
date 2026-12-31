import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FakeStep } from '../src/runtimes/fake.ts';
import { gitIdentity, makeRemote, sampleCard, setupEnv, sh, waitFor } from './helpers.ts';

const dir = setupEnv();
const remote = makeRemote(dir);
const orgFile = join(process.env.PROJECTS_DIR!, 'demo.yaml');
writeFileSync(
  orgFile,
  `id: demo
name: demo
repo: ${JSON.stringify(remote)}
limits: { max_concurrent_runs: 4, run_timeout_minutes: 1, max_turns_per_run: 5 }
denied_paths: ["**/.env", "**/.env.*", "secrets/**"]
director: { title: 总监 }
leads:
  - { name: web, title: 看板主任, owns: ["src/web/**"] }
  - { name: api, title: 接口主任, owns: ["src/api/**"] }
  - { name: pages, title: 页面主任, reports_to: web, owns: ["src/web/pages/**"] }
`,
);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const { renderRole } = await import('../src/prompts.ts');
const { answerDecision, raiseChoice } = await import('../src/decisions.ts');
const { namedTasks, taskFile, renderTaskFile, turnsOf } = await import('../src/task-file.ts');
const { lookIntoLog, shownStep, stepsIn } = await import('../src/task-log.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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

const agentOf = async (name: string) => (await store.getAgentByName(db, 'demo', name))!;
const giveTask = async (owner: string, title: string, brief = '', parent?: number) =>
  store.createTask(db, { projectId: 'demo', ownerAgentId: (await agentOf(owner)).id, createdBy: null, title, brief, acceptance: '有测试', parentTaskId: parent });

// One turn of an agent, from its first step until its row says how it ended.
async function turn(name: string, step: FakeStep): Promise<{ id: number; status: string }> {
  const agent = await agentOf(name);
  const last = (await store.recentRuns(db, agent.id, 1))[0]?.id ?? 0;
  fake.script(name, step);
  await store.requestWake(db, agent.id, 'test');
  const run = await waitFor(async () => {
    const [r] = await store.recentRuns(db, agent.id, 1);
    return r?.id > last && r.status !== 'running' && r;
  }, `a turn of ${name}`);
  await waitFor(async () => (await db.query('SELECT 1 FROM turn_facts WHERE run_id = $1', [run.id])).rowCount, 'what it has done');
  return run;
}
const commit = (cwd: string, file: string, text: string, message: string): string => {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), text);
  sh(cwd, 'add', '-A');
  sh(cwd, ...gitIdentity, 'commit', '-m', message);
  return sh(cwd, 'rev-parse', '--short=8', 'HEAD');
};
// Git counts in whole seconds: what belongs to which of two turns within one cannot be told.
const nextSecond = () => new Promise((r) => setTimeout(r, 1100));
const lines = (...l: object[]) => l.map((x) => JSON.stringify(x)).join('\n') + '\n';
const claudeLog = (command: string, printed: string, failed = false, at = new Date()) =>
  lines(
    { type: 'assistant', message: { content: [{ type: 'text', text: '先跑测试' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command } }] } },
    { type: 'user', timestamp: at.toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: printed, is_error: failed }] } },
  );
const fileOf = async (id: number) => taskFile(db, (await store.getTask(db, id))!);

test('the tasks that a commit message names', () => {
  assert.deepEqual(namedTasks('web: export (task 26)'), [26]);
  assert.deepEqual(namedTasks('Merge lists (tasks 31, 34 and 9)'), [31, 34, 9]);
  assert.deepEqual(namedTasks('导出（任务 12、13）\n\n见 task #14'), [12, 13, 14]);
  assert.deepEqual(namedTasks('fix #77, 3 tasks left, multitask 5'), [], 'a bare number may be anything');
});

test('the file of a task: goal, what has been done, and the judgement of whoever does it', async () => {
  const card = await raiseChoice(db, await store.getDirector(db, 'demo'), sampleCard as any);
  await db.query(`UPDATE decisions SET level = 'ceo', waiting_on = NULL WHERE id = $1`, [card.id]);
  await answerDecision(db, (await store.getDecision(db, card.id))!, { answers: { Q1: { option: 'A' } } }, 'ceo');
  const task = await giveTask('web', '导出功能', `按卡 #${card.id} 定的格式做`);
  const said: string[] = [];
  let sha = '';
  await turn('web', async (t, req) => {
    await t.call('update_task', { task_id: task.id, status: 'doing', progress_pct: 30, note: '骨架好了' });
    writeFileSync(req.logPath, claudeLog('npm test', 'Exit code 1\nℹ pass 3\nℹ fail 1', true, new Date(Date.now() - 60_000)));
    said.push((await t.call('get_inbox')).text);
    sha = commit(req.cwd, 'src/web/export.ts', 'a\nb\n', 'web: export stub');
    said.push((await t.call('read_project_state')).text, (await t.call('read_project_state')).text);
    said.push((await t.call('update_task_file', { task_id: task.id, tried: '流式写会丢最后一行', decided: '先整份拼好再写' })).text);
    said.push((await t.call('update_task_file', { task_id: task.id, tried: '流式写会丢最后一行', decided: '先整份拼好再写', next: '补测试' })).text);
    said.push((await t.call('read_project_state')).text);
    said.push((await t.call('update_task_file', { task_id: task.id, next: '等接口' })).text);
    said.push((await t.call('update_task_file', { task_id: task.id, decided: '长'.repeat(995) })).text);
    writeFileSync(join(req.cwd, 'src', 'web', 'left.ts'), 'x');
  });
  const reminded = said.map((s) => s.includes('update_task_file 更新'));
  assert.deepEqual(reminded, [false, true, false, false, false, false, false, false], 'told once after a commit, and quiet once it is written');
  assert.match(said[3], /下一步：next 要写/);
  assert.match(said[4], /档案已更新/);
  assert.match(said[7], /合计 10\d\d 字，超过 1000 字/);

  const f = await fileOf(task.id);
  assert.deepEqual(f.commits.map((c) => [c.sha, c.subject, c.sure, c.where]), [[sha, 'web: export stub', true, { branch: 'coord/web' }]]);
  assert.deepEqual(f.files.map((x) => [x.path, x.plus, x.minus]), [['src/web/export.ts', 2, 0]]);
  assert.deepEqual(f.tests.map((r) => [r.program, r.ok, r.counts?.failed, r.newer]), [['npm test', false, 1, 1]], 'a commit came after the test');
  assert.deepEqual(f.uncommitted.map((u) => u.path), ['src/web/left.ts']);
  assert.deepEqual([f.judgement!.tried, f.judgement!.decided, f.judgement!.next, f.judgement!.newer], ['流式写会丢最后一行', '先整份拼好再写', '等接口', 0], 'what was not said again stays');
  assert.equal(f.answers[0].id, card.id);
  const text = renderTaskFile(f);
  assert.match(text, /任务 #\d+「导出功能」（web，doing 30%）[\s\S]*## 目标[\s\S]*怎样算做完\*\*：有测试[\s\S]*只做 CSV[\s\S]*## 现状[\s\S]*export stub[\s\S]*没通过\*\*，3 过 1 败[\s\S]*之后又有 1 个提交[\s\S]*## 判断（web 在 Claude/);

  // a commit after the judgement: whoever reads it learns that it may be out of date
  await nextSecond();
  await turn('web', async (t, req) => {
    await t.call('update_task', { task_id: task.id, progress_pct: 50 });
    commit(req.cwd, 'src/web/export.ts', 'a\nb\nc\n', 'web: last line');
  });
  assert.equal((await fileOf(task.id)).judgement!.newer, 1);
  assert.match(renderTaskFile(await fileOf(task.id)), /之后又有 1 个提交，可能已经过时/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM task_judgements')).rows[0].n, 2, 'nothing is written over');
});

test('a turn on several tasks: only what the commits name is said to belong to one', async () => {
  const [a, b] = [await giveTask('api', '任务甲'), await giveTask('api', '任务乙')];
  await turn('api', async (t, req) => {
    for (const x of [a, b]) await t.call('update_task', { task_id: x.id, status: 'doing' });
    commit(req.cwd, 'src/api/a.ts', '1\n', `api: first (task ${a.id})`);
    commit(req.cwd, 'src/api/b.ts', '1\n', `api: second (task ${b.id})`);
    commit(req.cwd, 'src/api/c.ts', '1\n', 'api: tidy');
  });
  const [fa, fb] = [await fileOf(a.id), await fileOf(b.id)];
  assert.deepEqual(fa.commits.map((c) => [c.subject, c.sure]), [[`api: first (task ${a.id})`, true], ['api: tidy', false]]);
  assert.deepEqual(fb.commits.filter((c) => c.sure).map((c) => c.subject), [`api: second (task ${b.id})`]);
  assert.deepEqual(fa.files.map((x) => x.path), ['src/api/a.ts'], 'the files of the unclear one are left out');
  assert.match(renderTaskFile(fa), /另有 1 个提交出自同时做几个任务的一轮/);

  // a later turn that only closes one of them has not worked on it
  await turn('api', async (t, req) => {
    await t.call('update_task', { task_id: a.id, status: 'done' });
    await t.call('update_task', { task_id: b.id, progress_pct: 80 });
    commit(req.cwd, 'src/api/d.ts', '1\n', 'api: more');
  });
  assert.equal((await turnsOf(db, (await store.getTask(db, a.id))!)).length, 1);
  assert.ok((await fileOf(b.id)).commits.some((c) => c.subject === 'api: more' && c.sure));
});

test('a rebase and a release change where commits are, not what belongs to the task', async () => {
  await nextSecond();
  const task = await giveTask('api', '改写过的分支');
  await turn('api', async (t, req) => {
    await t.call('update_task', { task_id: task.id, status: 'doing' });
    commit(req.cwd, 'src/api/r.ts', '1\n', 'api: one');
    commit(req.cwd, 'src/api/r.ts', '1\n2\n', 'api: tow');
    sh(req.cwd, ...gitIdentity, 'commit', '--amend', '-m', 'api: two');
  });
  const was = (await fileOf(task.id)).commits;
  const seed = join(dir, 'seed');
  sh(seed, 'pull', '-q', 'origin', 'main');
  commit(seed, 'NEWS.md', 'x\n', 'somebody else');
  sh(seed, 'push', '-q', 'origin', 'main');
  const { repo, worktree } = paths('demo');
  sh(repo, 'fetch', '-q', 'origin');
  sh(worktree('api'), ...gitIdentity, 'rebase', '-q', 'origin/main');
  const now = (await fileOf(task.id)).commits;
  assert.deepEqual(now.map((c) => c.subject), ['api: one', 'api: two']);
  assert.notEqual(now[0].sha, was[0].sha);
  assert.deepEqual((await fileOf(task.id)).files.map((f) => [f.path, f.plus]), [['src/api/r.ts', 2]]);

  sh(worktree('api'), 'push', '-q', 'origin', 'HEAD:main');
  sh(repo, 'fetch', '-q', 'origin');
  assert.deepEqual((await fileOf(task.id)).commits.map((c) => c.where), ['live', 'live']);
  assert.match(renderTaskFile(await fileOf(task.id)), /提交\*\* 2 个，2 个已上线/);

  // thrown away: it is said, and its files no longer count
  await turn('api', async (t, req) => {
    await t.call('update_task', { task_id: task.id, progress_pct: 60 });
    commit(req.cwd, 'src/api/gone.ts', '1\n', 'api: a mistake');
  });
  sh(repo, 'branch', 'api-aside', 'coord/api');
  sh(worktree('api'), 'reset', '-q', '--hard', 'HEAD~1');
  const aside = (await fileOf(task.id)).commits.find((c) => c.subject === 'api: a mistake')!;
  assert.deepEqual(aside.where, { branch: 'api-aside' }, 'put aside on another branch, it is still there');
  sh(repo, 'branch', '-D', 'api-aside');
  const f = await fileOf(task.id);
  assert.equal(f.commits.find((c) => c.subject === 'api: a mistake')!.where, 'gone');
  assert.ok(!f.files.some((x) => x.path.includes('gone')));
  assert.match(renderTaskFile(f), /1 个在现在的分支里找不到/);
});

test('what sub agents did for the task, also after their branch is gone', async () => {
  const task = await giveTask('web', '交给子 agent');
  fake.script('worker', async (_t, req) => {
    commit(req.cwd, 'src/web/list.ts', '1\n2\n3\n', 'web: list');
    writeFileSync(req.logPath, claudeLog('npx vitest run src/list.test.ts', '      Tests  19 passed (19)'));
    return { resultText: '```json\n' + JSON.stringify({ status: 'done', summary: '列表写好了', answers: [], issues: ['没有分页'] }) + '\n```' };
  });
  let id = 0;
  await turn('web', async (t) => {
    const r = await t.call('spawn_worker', { title: '写列表', brief: '写一个列表', acceptance: '能看', task_id: task.id, kind: 'code', return: { questions: ['好了吗'], summary_chars: 200 } });
    id = Number(/#(\d+)/.exec(r.text)?.[1]);
  });
  await waitFor(async () => (await db.query('SELECT 1 FROM turn_facts WHERE worker_id = $1', [id])).rowCount, 'the sub agent');
  let f = await fileOf(task.id);
  assert.deepEqual(f.subs.map((s) => [s.id, s.status, s.summary, s.merged]), [[id, 'done', '列表写好了', false]]);
  await turn('web', async (t) => void (await t.call('merge_worker', { worker_id: id })));
  f = await fileOf(task.id);
  assert.equal(f.subs[0].merged, true);
  assert.deepEqual(f.commits.map((c) => [c.subject, c.where]), [['web: list', { branch: 'coord/web' }]]);
  assert.deepEqual(f.tests.map((r) => [r.program, r.what[0], r.counts?.passed]), [['vitest', 'list.test.ts', 19]]);
  assert.match(renderTaskFile(f), new RegExp(`#${id} 写列表（.*完成，已合并）：列表写好了 注意：没有分页`));
});

test('a turn that broke off leaves its facts all the same', async () => {
  const task = await giveTask('pages', '做到一半');
  const run = await turn('pages', async (t, req) => {
    await t.call('update_task', { task_id: task.id, status: 'doing' });
    commit(req.cwd, 'src/web/pages/x.ts', '1\n', 'pages: half');
    return { isError: true, error: 'it broke' };
  });
  await db.query(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}' WHERE name = 'pages'`);
  assert.equal(run.status, 'error');
  assert.deepEqual((await fileOf(task.id)).commits.map((c) => c.subject), ['pages: half']);
  assert.equal((await db.query('SELECT runtime FROM runs WHERE id = $1', [run.id])).rows[0].runtime, 'claude');
  // what was never worked out is worked out when somebody asks
  await db.query('DELETE FROM turn_facts WHERE run_id = $1', [run.id]);
  assert.deepEqual((await fileOf(task.id)).commits.map((c) => c.subject), ['pages: half']);
  assert.equal((await db.query('SELECT 1 FROM turn_facts WHERE run_id = $1', [run.id])).rowCount, 1);
});

test('who may read a file and who may write in it', async () => {
  const [web, api, pages] = [await giveTask('web', 'W'), await giveTask('api', 'A'), await giveTask('pages', 'P')];
  const tries = async (name: string, tool: string, id: number, args = {}) => {
    let r: any;
    await turn(name, async (t) => void (r = await t.call(tool, { task_id: id, ...args })));
    return r as { text: string; isError: boolean };
  };
  assert.equal((await tries('api', 'read_task_file', web.id)).isError, false, 'the same superior');
  assert.equal((await tries('web', 'read_task_file', pages.id)).isError, false, 'its own report');
  assert.equal((await tries('director', 'read_task_file', pages.id)).isError, false, 'everything');
  assert.match((await tries('api', 'read_task_file', pages.id)).text, /别的组的任务.*director/);
  assert.match((await tries('api', 'read_task_log', pages.id)).text, /别的组的任务/);
  assert.match((await tries('web', 'update_task_file', api.id, { next: 'x' })).text, /不是你在做的任务/);
  assert.match((await tries('web', 'read_task_file', 99999)).text, /不存在/);
});

test('what was made of a task that is over is found by a search, by those who may read it', async () => {
  const [old, open, theirs] = [await giveTask('web', '旧导出'), await giveTask('web', '新导出'), await giveTask('pages', '页面导出')];
  const write = (id: number, decided: string) => async (t: Parameters<FakeStep>[0]) =>
    void (await t.call('update_task_file', { task_id: id, tried: '流式写会丢最后一行', decided, next: '无' }));
  await turn('web', async (t) => {
    await write(old.id, '早先的想法')(t);
    await write(old.id, '整份拼好再写，因为要算校验和')(t);
    await write(open.id, '还在做的校验和')(t);
    await t.call('update_task', { task_id: old.id, status: 'done' });
  });
  await turn('pages', async (t) => {
    await write(theirs.id, '页面上的校验和')(t);
    await t.call('update_task', { task_id: theirs.id, status: 'done' });
  });
  const search = async (name: string, args: object) => {
    let text = '';
    await turn(name, async (t) => void (text = (await t.call('search_memory', args as Record<string, unknown>)).text));
    return text;
  };
  const web = await search('web', { query: '校验和 流式' });
  assert.match(web, new RegExp(`做完的任务 #${old.id} 的判断（web，写于 \\d{4}-\\d\\d-\\d\\d，代码后来可能变过）】\\n#${old.id}「旧导出」\\n为什么这么定：整份拼好再写`));
  assert.ok(web.includes('页面上的校验和'), 'of its own report, too');
  assert.ok(!web.includes('早先的想法') && !web.includes('还在做的'), 'only the last word, and only of what is over');
  assert.match(await search('web', { query: '校验和', limit: 1 }), /还有 1 条没列出来/);
  const api = await search('api', { query: '校验和' });
  assert.ok(api.includes('整份拼好再写') && !api.includes('页面上的校验和'), 'not of another group');
});

test('the steps in the logs of every kind of command line tool', () => {
  const brief = (log: string) => stepsIn(log).map((s) => [s.name, s.asked, s.got, s.failed]);
  assert.deepEqual(brief(claudeLog('npm test', 'bad', true)), [['', '先跑测试', null, false], ['Bash', 'npm test', 'bad', true]]);
  assert.deepEqual(
    brief(lines(
      { type: 'item.completed', item: { type: 'agent_message', text: 'hi' } },
      { type: 'item.completed', item: { type: 'command_execution', command: 'ls', aggregated_output: 'a.ts', exit_code: 0 } },
      { type: 'item.completed', item: { type: 'mcp_tool_call', server: 'coord', tool: 'get_message', arguments: { id: 7 }, result: { content: [{ type: 'text', text: 'empty' }] } } },
    ) + '{"type":"item.comp'),
    [['', 'hi', null, false], ['shell', 'ls', 'a.ts', false], ['get_message', 'id: 7', 'empty', false]],
  );
  assert.deepEqual(
    brief(lines(
      { type: 'acp', sessionUpdate: 'tool_call', toolCallId: 'x', kind: 'execute', title: 'npm test', status: 'pending', rawInput: { command: 'npm test' } },
      { type: 'acp', sessionUpdate: 'tool_call_update', toolCallId: 'x', kind: 'execute', status: 'completed', output: 'ok', exit: 0 },
      { type: 'acp', sessionUpdate: 'agent_message', text: 'done' },
    )),
    [['execute', 'npm test', 'ok', false], ['', 'done', null, false]],
  );
});

test('what the project keeps from its agents is not shown from a log either', () => {
  const globs = ['**/.env', '**/.env.*', 'secrets/**'];
  const step = (over: object) => shownStep({ name: 'Bash', asked: 'x', touches: [], got: 'KEY=1', failed: false, ...over }, globs);
  for (const t of ['cat .env', '/home/me/work/web/.env.local', 'cat "secrets/key.txt"', 'cat < ./.env', '/home/me/work/web/secrets/deep/key.txt']) {
    const s = step({ asked: t, touches: [t] });
    assert.ok(!/KEY=1/.test(s.got!) && !s.asked.includes(t), t);
  }
  assert.equal(step({ touches: ['cat src/environment.ts'] }).got, 'KEY=1');
  const found = step({ got: 'src/a.ts:3:KEY\nweb/.env:1:KEY=1\nsecrets/key.txt-2-KEY=1' }).got!;
  assert.ok(found.includes('src/a.ts:3:KEY') && !found.includes('KEY=1'));
  const diff = step({ got: 'diff --git a/secrets/k b/secrets/k\n+KEY=1\ndiff --git a/src/a.ts b/src/a.ts\n+fine' }).got!;
  assert.ok(diff.includes('+fine') && !diff.includes('KEY=1'));
});

test('looking into the log of a task: its turns, a word, a step', async () => {
  const task = await giveTask('web', '查日志');
  const { id } = await turn('web', async (t, req) => {
    await t.call('update_task', { task_id: task.id, status: 'doing' });
    writeFileSync(req.logPath, claudeLog('npm run build', `line one\nTypeError: Broken thing\n${'x'.repeat(5000)}`) + claudeLog('cat .env', 'KEY=1'));
  });
  const t = (await store.getTask(db, task.id))!;
  const look = async (q: object) => ((await lookIntoLog(db, t, { maxChars: 3000, ...q })) as { text: string }).text;
  assert.match(await look({}), new RegExp(`run-${id} web`));
  assert.match(await look({ query: 'typeerror' }), new RegExp(`run-${id} 第 2 步（Bash）：.*TypeError: Broken thing`));
  assert.match(await look({ query: 'KEY=1' }), /没有找到/);
  assert.match(await look({ turn: `run-${id}` }), /共 4 步[\s\S]*2\. → Bash npm run build（返回 50\d\d 字）/);
  const full = await look({ turn: `run-${id}`, step: 2 });
  assert.ok(full.includes('npm run build') && full.length < 3100 && /还有 \d+ 字/.test(full));
  assert.match(((await lookIntoLog(db, t, { turn: 'run-0', maxChars: 3000 })) as { error: string }).error, new RegExp(`run-${id}`));
});

test('what Cast fills in stays short, and says what it left out', async () => {
  const task = await giveTask('web', '很大的任务');
  await turn('web', async (t, req) => {
    await t.call('update_task', { task_id: task.id, status: 'doing' });
    for (let i = 0; i < 30; i++) commit(req.cwd, `src/web/a-rather-long-directory-name/part-${i}/index.ts`, `${i}\n`, `web: part ${i} of a change with a long subject line that says much`);
  });
  const text = renderTaskFile(await fileOf(task.id));
  const now = /## 现状.*\n\n([\s\S]*?)\n\n## 判断/.exec(text)![1];
  assert.ok(now.length <= 2000, String(now.length));
  assert.match(now, /\*\*提交\*\* 30 个[\s\S]*还有 \d+ 个没列出来[\s\S]*改动的文件\*\* 30 个[\s\S]*还有 \d+ 个没列出来/);
});

test('tests are told in the order of time, and earlier failures are counted', async () => {
  const task = await giveTask('api', '分组跑测试');
  await turn('api', async (t, req) => {
    await t.call('update_task', { task_id: task.id, status: 'doing' });
    const at = (n: number) => new Date(Date.now() - 60_000 + n * 1000);
    const groups = Array.from({ length: 8 }, (_, i) => claudeLog(`pytest tests/test_${i}.py`, i < 2 ? '3 failed, 1 passed in 1.0s' : '4 passed in 1.0s', i < 2, at(i)).replaceAll('"t1"', `"t${i}"`));
    writeFileSync(req.logPath, groups.join(''));
  });
  const text = renderTaskFile(await fileOf(task.id));
  assert.match(text, /新的在前：\n {2}- pytest test_7\.py：通过[\s\S]*更早的还有 \d 种，其中 2 种当时没通过/);
});

test('switched off, nothing of it is there', async () => {
  const org = readFileSync(orgFile, 'utf8');
  const web = await agentOf('web');
  assert.match(renderRole(web, loadOrg('demo')), /## 任务档案/);
  assert.match(renderRole(await agentOf('director'), loadOrg('demo')), /任务档案/);
  writeFileSync(orgFile, `${org}context: { task_files: false }\n`);
  try {
    assert.doesNotMatch(renderRole(web, loadOrg('demo')), /任务档案|update_task_file|\{\{/);
    assert.doesNotMatch(renderRole(await agentOf('director'), loadOrg('demo')), /任务档案|\{\{/);
    const seen: { text: string; isError: boolean }[] = [];
    fake.script('web', async (t, req) => {
      commit(req.cwd, 'src/web/off.ts', '1\n', 'web: off');
      seen.push(await t.call('read_project_state'), await t.call('read_task_file', { task_id: 1 }).catch((e) => ({ text: String(e), isError: true })), await t.call('search_memory', { query: '校验和' }));
    });
    await store.requestWake(db, web.id, 'test');
    await waitFor(async () => seen.length === 3, 'the turn');
    assert.ok(!seen[0].text.includes('update_task_file') && seen[1].isError);
    assert.match(seen[2].text, /没有找到/);
  } finally {
    writeFileSync(orgFile, org);
  }
});
