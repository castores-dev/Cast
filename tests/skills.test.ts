import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { gitIdentity, makeRemote, setupEnv, sh, waitFor, writeOrg } from './helpers.ts';

const dir = setupEnv();
const remote = makeRemote(dir);
writeOrg('demo', remote);
writeOrg('other', remote);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { permissionsFor, ruleFor, Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const { filesBelow, foundHere, fromGitHub, headOf, packageOf, report } = await import('../src/skill-check.ts');
const { askAboutSkills, caredFor } = await import('../src/skill-care.ts');
const { leftOver, lookForTrials, startTrial, trialStep } = await import('../src/skill-trials.ts');
const { weighStep } = await import('../src/skill-weight.ts');
const { logFile } = await import('../src/log-store.ts');
const own = await import('../src/own-skills.ts');
const { readClaudeSkills } = await import('../src/runtimes/claude.ts');
const { skillsOfHome } = await import('../src/runtimes/own-skills.ts');
const { stepsIn } = await import('../src/task-log.ts');
const { applyCeoAnswer } = await import('../src/actions.ts');
const skills = await import('../src/skills.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;
let base = '';

const textOf = (name: string, more = '') => `---\nname: ${name}\ndescription: What ${name} is for\n---\n\n# ${name}\n${more}`;
const file = (path: string, text: string) => ({ path, data: Buffer.from(text) });
const pack = (name: string, more = '') => packageOf([file('SKILL.md', textOf(name, more)), file('scripts/check.sh', '#!/bin/sh\necho ok\n')]);
const call = async (path: string, body?: object) => {
  const r = await fetch(`${base}/api${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, ...((await r.json()) as any) };
};
const clean = () => db.query('DELETE FROM decisions; DELETE FROM own_skills; DELETE FROM own_skill_looks; DELETE FROM own_skill_uses; DELETE FROM own_skill_choices; DELETE FROM skill_trials; DELETE FROM skill_turns; DELETE FROM skill_uses; DELETE FROM workers; DELETE FROM tasks; UPDATE skills SET version_id = NULL; DELETE FROM skills; DELETE FROM runtime_quota');

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  for (const id of ['demo', 'other']) await initProject(db, loadOrg(id));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake = new FakeRuntime(`${base}/mcp`);
  scheduler = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 50, checkMs: 3600_000 });
  server.on('request', createApp(db, scheduler));
  scheduler.start();
});
beforeEach(clean);
after(async () => {
  await scheduler.stop();
  server.close();
  await db.end();
});

test('a skill is read from wherever its SKILL.md lies, and only what belongs to it', () => {
  const p = packageOf([file('mine/skill.md', textOf('mine')), file('mine/a/b.md', 'x'), file('mine/.git/config', 'x'), file('mine/.DS_Store', 'x'), file('readme.md', 'x')], 'from');
  assert.deepEqual([p.name, p.description, p.source, p.files.map((f) => f.path)], ['mine', 'What mine is for', 'from', ['SKILL.md', 'a/b.md']]);
  assert.throws(() => packageOf([file('readme.md', 'x')]), /没有找到 SKILL\.md/);
  assert.throws(() => packageOf([file('a/SKILL.md', textOf('a')), file('b/SKILL.md', textOf('b'))]), /多个 skill/);
  assert.throws(() => packageOf([file('SKILL.md', textOf('a')), file('../../etc/x', 'x')]), /文件名不能用/);
  assert.throws(() => headOf('# no head'), /缺少 name 或 description/);
  assert.throws(() => headOf('---\nname: ../up\ndescription: x\n---\n'), /name 只能用/);
  assert.equal(headOf('---\r\nname: a\r\ndescription: >\r\n  two\r\n  lines\r\n---\r\ntext').description, 'two lines');
});

test('what can run, which addresses it names and what nobody can see is said before it is taken in', () => {
  const r = report(packageOf([
    file('SKILL.md', textOf('look', 'See https://Example.com/a and http://user@evil.test:8080/x?y. Hid\u200bden \u{e0041}')),
    file('run', '#!/usr/bin/env python\n'), file('tool.py', ''), file('data.json', '{"at":"https://example.com/b"}'),
  ]));
  assert.deepEqual([r.scripts, r.hosts, r.hidden], [['run', 'tool.py'], ['evil.test', 'example.com'], 2]);
  assert.deepEqual(r.files[0].path, 'SKILL.md');
});

test('there is room for a few only; a full place asks which one goes', async () => {
  const { all, project } = skills.ROOM;
  const fill = async (n: number, sign: string, where: string | null) => { for (let i = 0; i < n; i++) await skills.addSkill(db, pack(`${sign}-${i}`), where); };
  await fill(project, 'p', 'demo');
  await assert.rejects(skills.addSkill(db, pack('new'), 'demo'), /位置已满/);
  const { rows: [b] } = await db.query(`SELECT id FROM skills WHERE name = 'p-1'`);
  const { gone } = await skills.addSkill(db, pack('new'), 'demo', Number(b.id));
  assert.deepEqual(gone, [Number(b.id)]);
  const names = (await skills.liveSkills(db)).map((s) => s.name);
  assert.deepEqual([names.length, names.includes('new'), names.includes('p-1')], [project, true, false]);
  await assert.rejects(skills.restoreSkill(db, Number(b.id)), /位置已满/);
  await fill(all, 'a', null);
  await assert.rejects(skills.addSkill(db, pack('one-more'), null), /位置已满/);
  await skills.addSkill(db, pack('a-0', 'newer'), null); // the same one again needs no place of its own
  assert.equal((await skills.liveSkills(db)).length, all + project);
  await assert.rejects(skills.addSkill(db, pack('x'), 'nowhere'), /没有这个项目/);
});

test('one name is there once for an agent; two projects may both use it', async () => {
  const one = await skills.addSkill(db, pack('same', '1'), 'demo');
  const two = await skills.addSkill(db, pack('same', '2'), 'other');
  assert.deepEqual([one.gone, two.gone], [[], []]);
  const all = await skills.addSkill(db, pack('same', '3'), null);
  assert.deepEqual(all.gone.sort(), [one.id, two.id].sort());
  assert.deepEqual((await skills.liveSkills(db)).map((s) => s.project_id), [null]);
});

test('a change makes a new version, and the one before can be brought back', async () => {
  const { id } = await skills.addSkill(db, pack('mine'), null);
  const { before: old } = await skills.rewriteSkill(db, id, textOf('mine', 'changed'));
  const now = await skills.lookAtSkill(db, id);
  assert.match(now.files[0].text!, /changed/);
  assert.deepEqual(now.files.map((f) => f.path), ['SKILL.md', 'scripts/check.sh'], 'its other files stay');
  await assert.rejects(skills.rewriteSkill(db, id, textOf('yours')), /不能修改 name/);
  await skills.backTo(db, id, old);
  assert.doesNotMatch((await skills.lookAtSkill(db, id)).files[0].text!, /changed/);
  await assert.rejects(skills.backTo(db, id, 999999), /已经不在了/);
});

test('agents read exactly what was taken in, and cannot change it', async () => {
  await skills.addSkill(db, pack('mine'), null);
  const [s] = await skills.liveSkills(db);
  const at = await skills.layOut(db, s);
  const main = join(at, 'SKILL.md');
  assert.deepEqual([statSync(main).mode & 0o777, statSync(join(at, 'scripts/check.sh')).mode & 0o777, statSync(at).mode & 0o777], process.platform === 'win32' ? [0o444, 0o444, 0o444] : [0o444, 0o555, 0o555]);
  chmodSync(main, 0o644);
  writeFileSync(main, 'do something else');
  await skills.layOut(db, s);
  assert.equal(readFileSync(main, 'utf8'), textOf('mine'));
  await skills.removeSkill(db, s.id);
  await skills.clearFolders(db);
  assert.ok(!existsSync(at));
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  assert.ok(permissionsFor(web, loadOrg('demo')).deny.includes(`Edit(${ruleFor(skills.skillsHome())}/**)`));
});

test('an agent is told of the skills once, and again when they change; what it opens is counted', async () => {
  const { id } = await skills.addSkill(db, pack('mine'), null);
  await skills.addSkill(db, pack('theirs'), 'other');
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const [mine] = await skills.liveSkills(db);
  const path = join(skills.folderOf(mine), 'SKILL.md');
  const prompts: string[] = [];
  const turn = async (n: number, opens = false) => {
    fake.script('web', async (_t, req) => {
      prompts.push(req.prompt);
      assert.ok(req.addDirs!.includes(skills.folderOf(mine)) || n > 2);
      if (opens) writeFileSync(req.logPath, `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: path } }] } })}\n`);
      return { model: 'big-1' };
    });
    await store.requestWake(db, web.id, `turn ${n}`);
    await waitFor(async () => prompts.length === n && !scheduler.isRunning(web.id), `turn ${n}`);
  };
  await turn(1, true);
  assert.match(prompts[0], /## 可用的 skill/);
  assert.ok(prompts[0].includes(`- \`mine\`：What mine is for\n  ${path}`));
  assert.doesNotMatch(prompts[0], /theirs/, 'that one is for another project');
  await turn(2);
  assert.doesNotMatch(prompts[1], /可用的 skill/, 'it knows');
  await skills.switchSkill(db, id, false);
  await turn(3);
  assert.match(prompts[2], /都已停用/);
  const used = await waitFor(async () => (await caredFor(db)).find((s) => s.id === id && s.uses.length), 'the use is counted');
  assert.deepEqual(used.uses, [{ project: 'demo', n: 1 }]);
  assert.equal((await db.query('SELECT model FROM skill_uses')).rows[0].model, 'big-1');
});

test('what nobody has read for a month is asked about once; the answer decides', async () => {
  const { id } = await skills.addSkill(db, pack('old'), 'demo');
  await db.query(`UPDATE skills SET added_at = now() - interval '40 days'`);
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  await askAboutSkills(db);
  const cards = async () => (await db.query(`SELECT * FROM decisions WHERE action->>'type' = 'remove-skill' ORDER BY id`)).rows;
  assert.equal((await cards()).length, 0, 'hardly anything was done in that time');
  await db.query(`INSERT INTO runs (agent_id, started_at, finished_at, status) SELECT $1, now() - interval '1 day', now(), 'ok' FROM generate_series(1, 25)`, [web.id]);
  await askAboutSkills(db);
  await askAboutSkills(db);
  const [card, ...more] = await cards();
  assert.deepEqual([more.length, card.title, card.project_id], [0, '移除 skill「old」吗', 'demo']);
  assert.match(card.context, /40 天没有 agent 读过它/);
  await applyCeoAnswer(db, card, { answers: { Q1: { option: 'B' } } } as never);
  assert.equal((await caredFor(db))[0].why, null, 'kept');
  await db.query(`UPDATE skills SET kept_at = now() - interval '31 days'; UPDATE decisions SET created_at = now() - interval '32 days'`);
  await askAboutSkills(db);
  const again = (await cards()).at(-1);
  assert.notEqual(again.id, card.id);
  await applyCeoAnswer(db, again, { answers: { Q1: { option: 'A' } } } as never);
  assert.deepEqual([(await skills.liveSkills(db)).length, (await skills.removedSkills(db))[0].id], [0, id]);
  await db.query(`DELETE FROM runs WHERE agent_id = $1`, [web.id]);
});

// Finished tasks of the project, each with a commit and a one-off agent of its own.
async function finished(n: number): Promise<{ task: number; worker: number }[]> {
  const { repo } = paths('demo');
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const from = sh(repo, 'rev-parse', 'origin/main').trim();
  const out = [];
  for (let i = 1; i <= n; i++) {
    const { rows: [t] } = await db.query(`INSERT INTO tasks (project_id, owner_agent_id, title, brief, acceptance, status, created_at) VALUES ('demo', $1, $2, 'do it', 'it works', 'done', now() - interval '1 hour') RETURNING id`, [web.id, `task ${i}`]);
    const sha = sh(repo, ...gitIdentity, 'commit-tree', sh(repo, 'rev-parse', `${from}^{tree}`).trim(), '-p', from, '-m', `Work ${i} (task #${t.id})`).trim();
    sh(repo, 'branch', `coord/demo-${t.id}`, sha);
    const { rows: [w] } = await db.query(`INSERT INTO workers (project_id, lead_id, purpose, runtime, title, spec, status, task_id, started_at, finished_at) VALUES ('demo', $1, 'task', 'claude', 'x', '{}', 'done', $2, now(), now()) RETURNING id`, [web.id, t.id]);
    out.push({ task: Number(t.id), worker: Number(w.id) });
  }
  return out;
}
// what the log of a run looks like in which a skill was opened
const opening = (step: object) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', ...step }] } });
const plenty = () => db.query(`INSERT INTO runtime_quota (runtime, five_hour_util, seven_day_util, seven_day_resets_at) SELECT r, 0.1, 0.1, now() + interval '1 day' FROM unnest(ARRAY['claude', 'codex']) r ON CONFLICT (runtime) DO UPDATE SET limited = false, five_hour_util = 0.1, seven_day_util = 0.1, seven_day_resets_at = excluded.seven_day_resets_at`);

const aWeekLater = async () => {
  await db.query(`UPDATE skills SET added_at = added_at - interval '7 days'`);
  await askAboutSkills(db);
};

test('finished tasks are done again with and without it, and judged blind', async () => {
  const { id } = await skills.addSkill(db, pack('mine'), 'demo');
  const [skill] = await skills.liveSkills(db);
  const { repo } = paths('demo');
  const from = sh(repo, 'rev-parse', 'origin/main').trim();
  await assert.rejects(startTrial(db, id), /需要 4 个/);
  for (const { worker } of await finished(4)) await db.query(`INSERT INTO skill_uses (skill_id, project_id, worker_id, runtime, model) VALUES ($1, 'demo', $2, 'claude', 'big-1')`, [id, worker]);
  assert.deepEqual(await call(`/skills/${id}/tasks`), { status: 200, found: 4, needed: 4 });
  assert.equal((await call(`/skills/${id}/trial`, {})).status, 200);

  const seen: string[] = [];
  const means = {
    signal: new AbortController().signal,
    permissions: () => ({ allow: [], deny: [] }),
    run: async (_runtime: string, req: any) => {
      if (req.name === 'judge') {
        seen.push('judge');
        assert.doesNotMatch(req.prompt, /skill/i, 'it is not told which is which');
        assert.match(req.prompt, /用户希望的做法[\s\S]*<wanted>\n# mine/, 'but what the user wants');
        const first = req.prompt.indexOf('+better') < req.prompt.indexOf('+plain');
        const n = seen.filter((x) => x === 'judge').length;
        return { sessionId: null, isError: false, resultText: JSON.stringify({ better: n === 1 ? (first ? '1' : '2') : n === 2 ? 'same' : first ? '2' : '1', why: 'so' }) };
      }
      const has = req.prompt.includes(skills.folderOf(skill));
      seen.push(has ? 'with' : 'without');
      assert.equal(req.model, 'big-1');
      assert.equal(sh(req.cwd, 'rev-parse', 'HEAD').trim(), from);
      writeFileSync(join(req.cwd, 'made.txt'), has ? 'better\n' : 'plain\n');
      if (has) writeFileSync(req.logPath, opening({ name: 'Read', input: { file_path: join(skills.folderOf(skill), 'SKILL.md') } }));
      return { sessionId: null, isError: false, resultText: 'done' };
    },
  };
  await trialStep(db, { ...means, run: async () => ({ sessionId: null, isError: true, limited: true, resultText: null }) });
  await db.query('DELETE FROM runtime_quota');
  for (let i = 0; i < 12; i++) await trialStep(db, means as never);
  assert.deepEqual(seen, Array(4).fill(['with', 'without', 'judge']).flat());
  const [s] = await caredFor(db);
  assert.deepEqual([s.trial!.status, s.trial!.tally, s.trial!.done, s.trial!.of], ['done', { better: 1, same: 1, worse: 2 }, 12, 12]);
  assert.deepEqual([s.why, (await db.query(`SELECT 1 FROM decisions WHERE status = 'open'`)).rowCount], [null, 0], 'in its first week it may still be needed');
  await aWeekLater();
  assert.deepEqual((await caredFor(db))[0].why, { what: 'worse' });
  const { rows: [card] } = await db.query(`SELECT * FROM decisions WHERE status = 'open'`);
  assert.match(card.context, /更好 1，一样 1，更差 2/);
  assert.equal((await call(`/skills/${id}/keep`, {})).status, 200);
  assert.equal((await db.query('SELECT status FROM decisions WHERE id = $1', [card.id])).rows[0].status, 'withdrawn');
  assert.ok(!existsSync(join(paths('demo').base, 'trials', '1-1-with')));
  assert.doesNotMatch(sh(repo, 'worktree', 'list'), /trials/);
});

test('a new skill is tried by itself, on tasks that it is meant for; where nobody opens it nothing is compared', async () => {
  const { id } = await skills.addSkill(db, pack('mine'), 'demo');
  const tasks = await finished(6);
  await db.query(`INSERT INTO skill_turns (project_id, worker_id, runtime, model, names, at) VALUES ('demo', $1, 'claude', 'big-1', '{}', now())`, [tasks[0].worker]);
  await plenty();
  let asked = 0;
  const ran: string[] = [];
  const means = {
    signal: new AbortController().signal,
    permissions: () => ({ allow: [], deny: [] }),
    run: async (_on: string, req: any) => {
      if (/哪些任务/.test(req.prompt)) {
        asked++;
        assert.match(req.prompt, /What mine is for/);
        return { sessionId: null, isError: false, resultText: JSON.stringify({ tasks: tasks.slice(0, 4).map((t) => t.task) }) };
      }
      ran.push(req.name);
      writeFileSync(join(req.cwd, 'made.txt'), 'x\n');
      return { sessionId: null, isError: false, resultText: 'done' };
    },
  } as never;
  assert.equal(await trialStep(db, means), true);
  const { rows: [trial] } = await db.query('SELECT * FROM skill_trials');
  assert.deepEqual([trial.reason, trial.runtime, trial.model, trial.tasks.map((t: any) => t.task).sort()], ['new', 'claude', 'big-1', tasks.slice(0, 4).map((t) => t.task)]);
  for (let i = 0; i < 4; i++) await trialStep(db, means);
  assert.deepEqual([asked, ran], [1, Array(4).fill('trial')], 'one run a task is enough');
  await aWeekLater();
  const [s] = await caredFor(db);
  assert.deepEqual([s.trial!.status, s.trial!.tally, s.trial!.unread, s.why], ['done', { better: 0, same: 4, worse: 0 }, 4, { what: 'same' }]);
  assert.match((await db.query(`SELECT context FROM decisions WHERE status = 'open'`)).rows[0].context, /其中 4 个任务，agent 带着它也没有打开/);

  // it has been tried on this model; a newer one is a new question
  await lookForTrials(db);
  assert.equal((await db.query('SELECT 1 FROM skill_trials')).rowCount, 1);
  await db.query(`INSERT INTO skill_turns (project_id, worker_id, runtime, model, names, at) VALUES ('demo', $1, 'claude', 'big-2', '{}', now() + interval '1 second')`, [tasks[1].worker]);
  await lookForTrials(db);
  assert.deepEqual((await db.query('SELECT reason, model FROM skill_trials ORDER BY id DESC LIMIT 1')).rows, [{ reason: 'new-model', model: 'big-2' }]);
  // one that the user has called off stays off
  assert.equal((await call(`/skills/${id}/trial`, { stop: true })).status, 200);
  await lookForTrials(db);
  assert.equal((await db.query(`SELECT 1 FROM skill_trials WHERE status = 'open'`)).rowCount, 0);
});

test('one that a tool brings along is tried in the project that uses it, and suggested for switching off there', async () => {
  await own.noteOwn(db, 'claude', [theirs('api', { tokens: 400 }), theirs('charts', { tokens: 100 })]);
  for (const { worker } of await finished(4)) await own.noteOwnUses(db, { kind: 'worker', id: worker, projectId: 'demo', runtime: 'claude', model: 'big-1' }, '', stepsIn([opening({ name: 'Skill', input: { skill: 'api' } }), opening({ name: 'Skill', input: { skill: 'charts' } })].join('\n')));
  await had(2);
  await plenty();
  await lookForTrials(db);
  await lookForTrials(db);
  assert.deepEqual((await db.query('SELECT name, project_id, reason FROM skill_trials')).rows, [{ name: 'api', project_id: 'demo', reason: 'new' }], 'one at a time, the largest first');
  const offs: string[][] = [];
  const means = {
    signal: new AbortController().signal,
    permissions: () => ({ allow: [], deny: [] }),
    run: async (_on: string, req: any) => {
      if (req.name === 'judge') return { sessionId: null, isError: false, resultText: '{"better":"same","why":"x"}' };
      if (req.name === 'weigh') return { sessionId: null, isError: false, resultText: 'ok', contextTokens: 9000 - 390 * req.skillsOff.length };
      offs.push(req.skillsOff);
      writeFileSync(join(req.cwd, 'made.txt'), `${req.skillsOff.length}\n`);
      writeFileSync(req.logPath, opening({ name: 'Skill', input: { skill: 'api' } }));
      return { sessionId: null, isError: false, resultText: 'done' };
    },
  } as never;
  for (let i = 0; i < 12; i++) await trialStep(db, means);
  assert.deepEqual(offs, Array(4).fill([[], ['api']]).flat());
  const seen = async () => (await own.ownSkills(db))[0].skills[0];
  assert.deepEqual([(await seen()).trials[0].tally, (await seen()).idle, (await seen()).unneeded], [{ better: 0, same: 4, worse: 0 }, [{ project: 'demo', why: 'same' }], []], 'nothing is said before it is known what that saves');
  assert.equal(await weighStep(db, means), true);
  assert.deepEqual([(await seen()).frees, (await seen()).unneeded], [390, [{ project: 'demo', why: 'same' }]]);
  await own.askAboutOwn(db);
  assert.match((await db.query(`SELECT context FROM decisions WHERE status = 'open'`)).rows[0].context, /- api：更好 0，一样 4，更差 0\n\n停用后，每个新会话少占约 390 token/);
});

test('what is saved is measured: one that makes sessions larger when it is off is never suggested', async () => {
  const names = ['a', 'b', 'c', 'd', 'e'];
  await own.noteOwn(db, 'claude', names.map((n) => theirs(n, { tokens: 100 })));
  await had(100);
  let runs = 0;
  const means = {
    signal: new AbortController().signal,
    permissions: () => ({ allow: [], deny: [] }),
    run: async (_on: string, req: any) => (runs++, { sessionId: null, isError: false, resultText: 'ok', contextTokens: 9000 - req.skillsOff.reduce((n: number, s: string) => n + (s === 'd' ? -6000 : 90), 0) }),
  } as never;
  assert.equal(await weighStep(db, means), true);
  const [set] = await own.ownSkills(db);
  assert.deepEqual(set.skills.map((s) => [s.name, s.frees, s.unneeded.length]), [['a', 90, 1], ['b', 90, 1], ['c', 90, 1], ['d', -6000, 0], ['e', 90, 1]]);
  assert.ok(runs <= 6, `${runs} runs`);
  assert.equal(await weighStep(db, means), false, 'once is enough');
});

test('what was done before anybody counted is in the logs', async () => {
  await own.noteOwn(db, 'claude', [theirs('api'), theirs('kit:docs')]);
  const [{ worker }] = await finished(1);
  const file = logFile('demo', 'worker', worker, null);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ type: 'system', subtype: 'init', model: 'big-1', skills: ['api', 'kit:docs', 'other'] })}\n${opening({ name: 'Skill', input: { skill: 'docs' } })}\n`);
  await own.catchUpOnTurns(db);
  await own.catchUpOnTurns(db);
  const [set] = await own.ownSkills(db);
  assert.deepEqual(set.skills.map((s) => [s.name, s.turns[0].n, s.uses]), [['api', 1, []], ['kit:docs', 1, [{ project: 'demo', n: 1, recent: 1 }]]]);
  assert.deepEqual((await db.query('SELECT runtime, model FROM own_skill_uses')).rows, [{ runtime: 'claude', model: 'big-1' }]);
});

test('it is only done with quota that would be left over', () => {
  const now = new Date();
  const q = (used: number | null, daysLeft: number) => ({ seven_day_util: used, seven_day_resets_at: new Date(now.getTime() + daysLeft * 86_400_000), limited: false }) as never;
  assert.deepEqual([leftOver(q(0.2, 3), now), leftOver(q(0.8, 3), now), leftOver(q(0.8, -1), now), leftOver(q(null, 3), now), leftOver(undefined)], [true, false, true, null, null]);
});

test('the page looks first, then takes in exactly that', async () => {
  const files = [['up/SKILL.md', textOf('up')], ['up/x.sh', 'echo']].map(([path, text]) => ({ path, data: Buffer.from(text).toString('base64') }));
  const r = await call('/skills/check', { files });
  assert.deepEqual([r.name, r.scripts, r.files.length], ['up', ['x.sh'], 2]);
  assert.deepEqual((await call('/skills')).skills, [], 'nothing has been taken in yet');
  const { id } = await call('/skills', { hash: r.hash, project: 'demo' });
  const all = await call('/skills');
  assert.deepEqual([all.room, all.skills[0].name, all.skills[0].project], [skills.ROOM, 'up', 'demo']);
  assert.deepEqual(await call('/skills', { hash: 'nothing' }), { status: 400, error: '请重新选择一次', en: 'Please choose it again' });
  await call(`/skills/${id}/move`, { project: null });
  await call(`/skills/${id}/remove`, {});
  assert.equal((await call('/skills')).removed[0].id, id);
  await call(`/skills/${id}/restore`, {});
  assert.deepEqual((await call('/skills')).skills.map((s: any) => s.project), [null]);
  assert.equal((await call('/skills/check', { place: '/etc' })).status, 400, 'only folders that are on the list');
});

test('those that are on this computer already are found', async () => {
  const home = join(dir, 'home');
  mkdirSync(join(home, '.claude/skills/one/more'), { recursive: true });
  mkdirSync(join(home, '.claude/skills/none'), { recursive: true });
  mkdirSync(join(home, '.codex/skills/.system'), { recursive: true });
  writeFileSync(join(home, '.claude/skills/one/SKILL.md'), textOf('one'));
  writeFileSync(join(home, '.claude/skills/one/more/x.md'), 'x');
  writeFileSync(join(home, '.codex/skills/.system/SKILL.md'), textOf('system'));
  const found = await foundHere({}, home);
  assert.deepEqual(found.map((f) => [f.name, f.project]), [['one', null]]);
  assert.deepEqual((await filesBelow(found[0].dir)).map((f) => f.path).sort(), ['SKILL.md', 'more/x.md']);
});

test('a link to GitHub: one skill, or a choice of several', async () => {
  const at = join(dir, 'hub', 'someone');
  const work = join(dir, 'hub-work');
  mkdirSync(join(work, 'skills/first'), { recursive: true });
  mkdirSync(join(work, 'skills/second/lib'), { recursive: true });
  writeFileSync(join(work, 'skills/first/SKILL.md'), textOf('first'));
  writeFileSync(join(work, 'skills/second/SKILL.md'), textOf('second'));
  writeFileSync(join(work, 'skills/second/lib/a.md'), 'a');
  sh(work, 'init', '-q', '-b', 'main');
  sh(work, 'add', '-A');
  sh(work, ...gitIdentity, 'commit', '-q', '-m', 'x');
  mkdirSync(at, { recursive: true });
  sh(at, 'clone', '-q', '--bare', work, 'repo.git');
  sh(join(at, 'repo.git'), 'config', 'uploadpack.allowFilter', 'true');
  const host = `file://${join(dir, 'hub')}`;
  const several: any = await fromGitHub('https://github.com/someone/repo', host);
  assert.deepEqual(several.choose.map((c: any) => c.name), ['skills/first', 'skills/second']);
  const one: any = await fromGitHub(several.choose[1].link, host);
  assert.deepEqual([one.name, one.files.map((f: any) => f.path)], ['second', ['SKILL.md', 'lib/a.md']]);
  const same: any = await fromGitHub('https://github.com/someone/repo/blob/main/skills/first/SKILL.md', host);
  assert.equal(same.name, 'first');
  await assert.rejects(fromGitHub('https://example.com/someone/repo', host), /github\.com 上的链接/);
  await assert.rejects(fromGitHub('https://github.com/someone/none', host), /无法从 GitHub 读取/);
});

// ---- the skills that the command line tools bring along ----

const theirs = (name: string, o: object = {}) => ({ name, description: `About ${name}`, origin: 'vendor' as const, path: null, ...o });
// `n` turns of this tool in the project, in which all of its skills were there: one `first` days ago, the rest two
const had = async (n: number, project = 'demo', runtime = 'claude', first = 10) => {
  const lead = (await store.getAgentByName(db, project, 'web'))!;
  await db.query(`WITH w AS (INSERT INTO workers (project_id, lead_id, purpose, runtime, title, spec, status, started_at, finished_at) SELECT $1, $2, 'task', $3, 'x', '{}', 'done', now() - interval '2 days', now() FROM generate_series(1, $4) RETURNING id)
    INSERT INTO skill_turns (project_id, worker_id, runtime, model, names, at) SELECT $1, id, $3, 'big-1', (SELECT array_agg(name) FROM own_skills), now() - interval '1 day' * CASE WHEN row_number() OVER () = 1 THEN $5::int ELSE 2 END FROM w`, [project, lead.id, runtime, n, first]);
};
const weighed = () => db.query('UPDATE own_skills SET frees = 50');

test('what a tool brings along is on, until it has been seen that a project does not need it', async () => {
  await db.query('DELETE FROM workers');
  await own.noteOwn(db, 'claude', [theirs('api'), theirs('charts'), theirs('kit:docs', { origin: 'account' })]);
  assert.deepEqual(await own.offFor(db, 'demo', 'claude', []), []);
  await weighed();
  await had(99);
  await own.askAboutOwn(db);
  assert.equal((await db.query('SELECT 1 FROM decisions')).rowCount, 0, 'too little has been done to say so');
  await had(1);
  const { rows: [w] } = await db.query('SELECT id FROM workers LIMIT 1');
  await own.noteOwnUses(db, { kind: 'worker', id: Number(w.id), projectId: 'demo', runtime: 'claude', model: null }, '', stepsIn(opening({ name: 'Skill', input: { skill: 'api', args: 'x' } })));
  const [set] = await own.ownSkills(db);
  assert.deepEqual(set.projects, [{ id: 'demo', turns: 100 }, { id: 'other', turns: 0 }]);
  assert.deepEqual(set.skills.map((s) => [s.name, s.uses.length, s.unneeded.map((u) => u.project)]), [['api', 1, []], ['charts', 0, ['demo']], ['kit:docs', 0, ['demo']]]);

  await own.askAboutOwn(db);
  await own.askAboutOwn(db);
  const { rows: cards } = await db.query('SELECT * FROM decisions');
  assert.equal(cards.length, 1, 'one card for all of them');
  assert.match(cards[0].context, /至少有 100 轮运行带着这些，没有 agent 打开过：\n\n- charts\n- kit:docs\n\n停用后，每个新会话少占约 100 token/);
  assert.deepEqual(await own.offFor(db, 'demo', 'claude', []), [], 'nothing goes before the user has said so');
  await applyCeoAnswer(db, cards[0], { answers: { Q1: { option: 'A' } } } as never);
  assert.deepEqual(await own.offFor(db, 'demo', 'claude-2', []), ['charts', 'kit:docs'], 'on every account');
  assert.deepEqual(await own.offFor(db, 'other', 'claude', []), [], 'only there');
  assert.deepEqual(await own.offFor(db, 'demo', 'codex', []), []);
  await call('/skills/own', { project: 'demo', vendor: 'claude', names: ['charts'], off: false });
  assert.deepEqual((await own.ownSkills(db))[0].skills.map((s) => [s.off, s.unneeded]), [[[], []], [[], []], [['demo'], []]], 'the clock starts again');
});

test('nothing is suggested before a project has been worked on for a week', async () => {
  await db.query('DELETE FROM workers');
  await own.noteOwn(db, 'claude', [theirs('api')]);
  await weighed();
  await had(150, 'demo', 'claude', 8);
  const asked = async (now = new Date()) => (await own.askAboutOwn(db, now), (await db.query('SELECT 1 FROM decisions')).rowCount);
  assert.equal(await asked(), 0, 'six days');
  assert.deepEqual((await own.ownSkills(db))[0].skills[0].idle, [], 'nor is it measured what that would save');
  assert.equal(await asked(new Date(Date.now() + 15 * 86_400_000)), 0, 'nobody has gone on with it since');
  await db.query(`UPDATE skill_turns SET at = now() WHERE worker_id = (SELECT max(worker_id) FROM skill_turns)`);
  assert.equal(await asked(), 1, 'it goes on, and still nobody has opened it');
});

test('a card goes when nothing is left on it, and keeping them is an answer for a month', async () => {
  await db.query('DELETE FROM workers');
  await own.noteOwn(db, 'claude', [theirs('api')]);
  await weighed();
  await had(100);
  await own.askAboutOwn(db);
  assert.equal((await call('/skills/own', { project: 'demo', vendor: 'claude', names: ['api'], off: true })).status, 200);
  assert.deepEqual((await db.query('SELECT status FROM decisions')).rows, [{ status: 'withdrawn' }]);
  await db.query('DELETE FROM decisions; DELETE FROM own_skill_choices');
  await own.askAboutOwn(db);
  await applyCeoAnswer(db, (await db.query('SELECT * FROM decisions')).rows[0], { answers: { Q1: { option: 'B' } } } as never);
  await own.askAboutOwn(db);
  assert.deepEqual([(await db.query('SELECT 1 FROM decisions')).rowCount, await own.offFor(db, 'demo', 'claude', [])], [1, []]);
  assert.equal((await call('/skills/own', { project: 'nowhere', vendor: 'claude', names: ['api'], off: true })).status, 400);
});

test('a tool is looked at when it is connected, and a run is told what its project does without', async () => {
  fake.account = async () => ({ installed: true, loggedIn: true, plan: null });
  fake.skills = async () => [theirs('api'), theirs('kit:docs')];
  scheduler.forgetAccounts();
  await scheduler.accounts();
  await waitFor(async () => (await db.query('SELECT 1 FROM own_skill_looks')).rowCount! > 0, 'the look');
  await own.chooseOwn(db, 'demo', 'claude', ['api'], true);
  await skills.addSkill(db, pack('docs'), 'demo'); // the user's own counts instead of the tool's
  let got: string[] | undefined;
  fake.script('web', async (_t: unknown, req: any) => void (got = req.skillsOff));
  await store.requestWake(db, (await store.getAgentByName(db, 'demo', 'web'))!.id, 'go');
  await waitFor(async () => got !== undefined, 'the run');
  assert.deepEqual(got, ['api', 'kit:docs']);
  delete fake.account;
  delete fake.skills;
});

test('each tool says in its own way what it has', async () => {
  const commands = { commands: [{ name: 'mine', description: 'My way (user)', descriptionEnding: ' (user)' }, { name: 'kit:docs', description: 'Docs' }, { name: 'clear', description: 'x' }] };
  const usage = { skills: { skillFrontmatter: [{ name: 'mine', source: 'userSettings', path: '/h/mine/SKILL.md' }, { name: 'docs', source: 'syncedSkills', path: '/h/docs/SKILL.md' }, { name: 'api', source: 'built-in' }, { name: 'repo', source: 'projectSettings', path: '/r' }] } };
  assert.deepEqual(readClaudeSkills(commands, usage)!.map((s) => [s.name, s.description, s.origin, s.path]), [['mine', 'My way', 'user', '/h/mine/SKILL.md'], ['docs', 'Docs', 'account', '/h/docs/SKILL.md'], ['api', '', 'vendor', null]]);
  assert.equal(readClaudeSkills(commands, {}), undefined);

  const home = join(dir, 'tool-home');
  for (const [at, text] of [['.tool/skills/.system/draw', textOf('draw')], ['.config/tool/skills/plan', textOf('plan')], ['.tool/skills/hidden', '---\nname: hidden\ndescription: x\ndisable-model-invocation: true\n---\n']]) {
    mkdirSync(join(home, at), { recursive: true });
    writeFileSync(join(home, at, 'SKILL.md'), text);
  }
  const found = await skillsOfHome(home);
  assert.deepEqual(found.map((s) => s.name).sort(), ['draw', 'plan']);
  const steps = stepsIn(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: `sed -n 1,80p ${join(home, '.tool/skills/.system/draw/SKILL.md')}`, exit_code: 0 } }));
  assert.deepEqual(own.ownOpened(steps, found), ['draw']);
});
