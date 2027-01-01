// Records what the dashboard gets from the server for the sample project, once in English and once in Chinese, for the
// page that can be tried without installing anything (build.ts). Run it again when those answers have changed:
//   TEST_DATABASE_URL=postgresql://… node demo/record.ts
// The database is emptied first, so it has to be one for tests.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { gitIdentity, setupEnv, sh } from '../tests/helpers.ts';
import * as code from './code.ts';

const LANGUAGE = process.argv[2];
if (!LANGUAGE) {
  for (const l of ['en', 'zh']) execFileSync(process.execPath, [import.meta.filename, l], { stdio: 'inherit' });
  process.exit();
}
const zh = LANGUAGE === 'zh';
const w = (en: string, chinese: string): string => (zh ? chinese : en);

const dir = setupEnv();
const { config } = await import('../src/config.ts');
if (!/test|door/.test(new URL(config.testDatabaseUrl).pathname)) throw new Error('not a database for tests');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const P = await import('../src/project.ts');
const store = await import('../src/store.ts');
const talk = await import('../src/talk.ts');
const Sub = await import('../src/subscriptions.ts');
const K = await import('../src/skills.ts');
const C = await import('../src/skill-check.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const { recordRateLimit } = await import('../src/quota.ts');
const { Previews } = await import('../src/preview/index.ts');
const { wordsFor } = await import('../src/language.ts');
const { addWorkerWorktree } = await import('../src/workers.ts');
const { memoryRepo } = await import('../src/memory.ts');
const { logFile } = await import('../src/log-store.ts');
void wordsFor;

// ---- two repositories and their teams ----
const MIN = 60_000;
const H = 60 * MIN;
const START = Date.now();
const ago = (ms: number): Date => new Date(START - ms);
const put = (root: string, files: code.Files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};
function commit(root: string, message: string, at: number): string {
  sh(root, 'add', '-A');
  const when = ago(at).toISOString();
  execFileSync('git', [...gitIdentity, 'commit', '-qm', message], { cwd: root, env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
  return sh(root, 'rev-parse', 'HEAD');
}
function repository(name: string, files: code.Files): string {
  const at = join(dir, 'code', name);
  mkdirSync(at, { recursive: true });
  sh(at, 'init', '-q', '-b', 'main');
  put(at, files);
  commit(at, 'Start', 30 * 24 * H);
  sh(at, 'config', 'receive.denyCurrentBranch', 'ignore');
  return at;
}
const notes = repository('notes-app', code.MAIN);
const photos = repository('photo-cli', { 'README.md': '# photo-cli\n' });

const lead = (name: string, title: string, intro: string, duties: string[], owns: string[], more = ''): string =>
  `  - name: ${name}\n    title: ${title}\n    intro: ${intro}\n    duties: ${JSON.stringify(duties)}\n    owns: ${JSON.stringify(owns)}\n    worker: { runtime: codex }\n${more}`;
const ON_CODEX = '    runtime: codex\n    model: gpt-6-luna\n    effort: medium\n';
writeFileSync(join(process.env.PROJECTS_DIR!, 'notes-app.yaml'), `id: notes-app
name: notes-app
repo: ${JSON.stringify(notes)}
language: ${LANGUAGE}
goal: ${JSON.stringify(w('Notes that work offline and sync between phone and computer.', '离线可用、在手机和电脑之间同步的笔记。'))}
limits: { max_concurrent_runs: 4, pause_at_utilization: 0.8, pause_at_weekly_utilization: 0.9 }
protected_paths: [".github/**", "src/server/accounts.ts"]
allowed_bash: ["npm test:*"]
permissions: { access: project, release: ask }
director: { title: ${w('Director', '总监')} }
archivist: { title: ${w('Archivist', '档案员')} }
leads:
${lead('app', w('Interface', '界面'), w('Everything on the screen, the widget included.', '屏幕上的一切，包括小组件。'), zh ? ['页面', '交互', '小组件'] : ['Pages', 'Interaction', 'Widget'], ['src/ui/**', 'src/widget/**'])}${lead('api', w('Server', '服务'), w('Accounts, storage and export.', '账号、存储和导出。'), zh ? ['账号', '存储', '导出'] : ['Accounts', 'Storage', 'Export'], ['src/server/**', 'src/export/**', 'src/sync/**'], ON_CODEX)}${lead('sync', w('Sync', '同步'), w('Keeps the devices at one state.', '让各台设备保持一致。'), zh ? ['同步', '冲突处理'] : ['Sync', 'Conflicts'], ['src/sync/**'], '    reports_to: api\n')}${lead('release', w('Release', '发布'), w('Versions, notes and tags.', '版本、说明和标签。'), zh ? ['版本', '发布说明'] : ['Versions', 'Release notes'], ['docs/**'])}`);
writeFileSync(join(process.env.PROJECTS_DIR!, 'photo-cli.yaml'), `id: photo-cli
name: photo-cli
repo: ${JSON.stringify(photos)}
language: ${LANGUAGE}
director: { title: ${w('Director', '总监')} }
leads:
${lead('core', w('Core', '核心'), w('Reading and writing of pictures.', '图片的读取和写入。'), zh ? ['格式', '性能'] : ['Formats', 'Speed'], ['src/**'])}`);

const db = createPool(config.testDatabaseUrl);
await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
await migrate(db);
await P.initProject(db, P.loadOrg('notes-app'));
await P.initProject(db, P.loadOrg('photo-cli'));
const q = (sql: string, v: unknown[] = []) => db.query(sql, v);
await q(`UPDATE projects SET created_at = $1`, [ago(20 * 24 * H)]);
const at = P.paths('notes-app');
const agent = async (name: string, project = 'notes-app'): Promise<number> => (await store.getAgentByName(db, project, name))!.id;
const [main, app, api, sync, release] = await Promise.all(['director', 'app', 'api', 'sync', 'release'].map((n) => agent(n)));
const core = await agent('core', 'photo-cli');

// ---- the subscriptions ----
const work = Sub.addSubscription('codex', w('Work account', '公司账号'));
const window = (used: number, hours: number) => ({ utilization: used, resetsAt: new Date(START + hours * H) });
await recordRateLimit(db, 'claude', { status: 'allowed', fiveHour: window(0.42, 2.2), sevenDay: window(0.61, 75) });
await recordRateLimit(db, 'codex', { status: 'allowed', fiveHour: window(0.27, 3.4), sevenDay: window(0.35, 98) });
await recordRateLimit(db, work, { status: 'allowed', fiveHour: window(0.08, 4.1), sevenDay: window(0.12, 120) });
const model = (id: string, label: string, effort: string, usual = false) => ({ id, is: id, label, effort, ...(usual && { usual }) });
Sub.noteModels('claude', [model('claude-opus-5-6', 'Opus 5.6', 'high', true), model('sonnet', 'Sonnet 5.6', 'high'), model('haiku', 'Haiku 5.5', 'medium')] as any);
for (const s of ['codex', work]) Sub.noteModels(s, [model('gpt-6-luna', 'GPT-6 Luna', 'medium', true)] as any);

// ---- the work: tasks, decisions, what was said ----
const task = async (owner: number, title: string, short: string, status: string, pct: number, note: string, since: number, moved: number, brief = '', acceptance = ''): Promise<number> => {
  const t = await store.createTask(db, { projectId: 'notes-app', ownerAgentId: owner, createdBy: main, title, short, brief, acceptance });
  await q('UPDATE tasks SET status = $2, progress_pct = $3, last_note = $4, created_at = $5, updated_at = $6 WHERE id = $1', [t.id, status, pct, note, ago(since), ago(moved)]);
  return t.id;
};
const T = {
  search: await task(app, w('Search as you type', '边输入边搜索'), w('Search as you type', '边输入边搜索'), 'done', 100, w('Live.', '已上线。'), 96 * H, 50 * H),
  sync: await task(sync, w('Sync a note between two devices', '两台设备之间同步一篇笔记'), w('Sync two devices', '两台设备同步'), 'done', 100, w('Works on a phone and a laptop.', '手机和电脑之间已跑通。'), 90 * H, 26 * H),
  account: await task(api, w('Delete an account together with its data', '删除账号及其数据'), w('Delete accounts', '删除账号'), 'done', 100, w('Live.', '已上线。'), 30 * H, 3 * H),
  widget: await task(app, w('Build a home screen widget for pinned notes', '制作显示置顶笔记的桌面小组件'), w('Build the widget', '制作桌面小组件'), 'doing', 62, w('Three sizes work, the refresh is next.', '三种尺寸已完成，接着做刷新。'), 27 * H, 6 * MIN,
    w('Pinned notes on the home screen, in three sizes. A tap opens the note.', '在桌面显示置顶笔记，三种尺寸，点击打开笔记。'), w('Shows a new pin within 15 minutes. Tests for every size.', '新置顶的笔记 15 分钟内出现；每种尺寸都有测试。')),
  export: await task(api, w('Export notes as Markdown files', '把笔记导出为 Markdown 文件'), w('Export to Markdown', '导出 Markdown'), 'doing', 35, w('One note works, all notes next.', '单篇已完成，接着做全部导出。'), 26 * H, 9 * MIN,
    w('All notes as a folder of Markdown files, tags included.', '全部笔记导出为一个 Markdown 文件夹，包含标签。'), w('Two notes with one title do not overwrite each other.', '同名笔记不会互相覆盖。')),
  list: await task(app, w('Fix: the list loads twice after waking up', '修复：唤醒后列表加载两遍'), w('Fix double loading', '修复列表重复加载'), 'review', 100, w('Waits for the release.', '等待批准上线。'), 5 * H, 24 * MIN),
  merge: await task(sync, w('Merge edits made on two devices', '合并两台设备上的改动'), w('Merge two edits', '合并两端的改动'), 'blocked', 20, w('Needs the rule for conflicts.', '需要确定冲突规则。'), 25 * H, 18 * MIN,
    w('A note edited offline on two devices ends up the same on both.', '两台设备离线编辑同一篇笔记后，最终内容一致。'), w('No edit is lost without a word.', '不会悄悄丢掉任何一处改动。')),
  release: await task(release, w('Release 1.2: version, notes and tag', '发布 1.2：版本号、说明和标签'), w('Release 1.2', '发布 1.2'), 'todo', 0, '', 24 * H, 24 * H),
};
await talk.keepForLater(db, 'notes-app', w('Share a note by link', '用链接分享笔记'));
await talk.keepForLater(db, 'notes-app', w('Dark icons on Android', '安卓上的深色图标'));

type Option = [id: string, label: string, pros: string[], cons: string[], cost: string, reversible?: boolean];
const choice = (question: string, recommendation: string, confidence: string, options: Option[]) => ({
  questions: [{ id: 'Q1', question, options: options.map(([id, label, pros, cons, cost, reversible = true]) => ({ id, label, pros, cons, cost, reversible })), recommendation, confidence }],
});
const decision = async (by: number, kind: 'choice' | 'deploy', title: string, context: string, card: object, raised: number, more: { action?: object; taskId?: number; answered?: [answer: object, at: number] } = {}): Promise<number> => {
  const d = await store.insertDecision(db, { projectId: 'notes-app', raisedBy: by, level: 'ceo', kind, title, context, card, action: more.action, taskId: more.taskId });
  await q('UPDATE decisions SET created_at = $2 WHERE id = $1', [d.id, ago(raised)]);
  if (more.answered) await q(`UPDATE decisions SET status = 'answered', answer = $2, answered_by = 'ceo', answered_at = $3 WHERE id = $1`, [d.id, more.answered[0], ago(more.answered[1])]);
  return d.id;
};
const picked = (option: string) => ({ answers: { Q1: { option } } });
const day = (n: number) => w(`${n} day${n === 1 ? '' : 's'}`, `${n} 天`);

await decision(app, 'choice', w('Where the search runs', '搜索在哪里运行'), w('Search has to work without a connection.', '没有网络时也要能搜索。'),
  choice(w('Where should the search run?', '搜索放在哪里？'), 'A', 'high', [
    ['A', w('On the device', '在设备上'), [w('works offline', '离线可用'), w('notes stay private', '笔记不外传')], [w('slower above 10,000 notes', '超过 1 万篇会变慢')], day(1)],
    ['B', w('On the server', '在服务器上'), [w('fast with any number of notes', '笔记再多也快')], [w('needs a connection', '需要联网')], day(3)],
  ]), 75 * H, { answered: [picked('A'), 72 * H] });
await decision(api, 'choice', w('Data of deleted accounts', '删除账号后的数据'), w('Somebody who deletes an account may want it back.', '删除账号的人可能会反悔。'),
  choice(w('How long is the data kept?', '数据保留多久？'), 'B', 'high', [
    ['A', w('Delete at once', '立即删除'), [w('simple', '简单')], [w('a mistake is final', '误删无法找回')], day(1), false],
    ['B', w('Keep 30 days', '保留 30 天'), [w('a mistake can be undone', '误删可以找回')], [w('needs a daily cleanup', '需要每天清理')], day(1)],
  ]), 29 * H, { answered: [picked('B'), 28 * H] });

const sum = (what: string, tests: number) => [what, w(`**Tests:** ${tests} passed`, `**测试**：${tests} 个通过`), w('**Going back:** revert the commit', '**回滚**：撤回这个提交')].join('\n\n');
const reviewed = (by: string, text: string) => `\n\n${w(`**Review by ${by}:**`, `**${by} 审查**：`)}${w(' ', '')}${text}`;
const [CLAUDE, CODEX] = ['Claude Code', 'Codex CLI'];
const deploy = (branch: string, sha: string, base: string) => ({
  title: w(`Release ${branch} → main`, `部署 ${branch} → main`),
  card: { questions: [{ id: 'deploy', question: w(`Move main to ${sha.slice(0, 8)}?`, `把 ${sha.slice(0, 8)} 部署到 main？`), recommendation: 'go', confidence: 'high', options: [
    { id: 'go', label: w('Approve', '批准部署'), pros: [], cons: [], cost: '—', reversible: true }, { id: 'hold', label: w('Not yet', '暂不部署'), pros: [], cons: [], cost: '—', reversible: true }] }], protected_hits: [] },
  action: { type: 'deploy', branch, sha, base },
});
const tree = (name: string) => at.worktree(name);
const wentLive = (id: number, when: number) => q(`INSERT INTO events (project_id, type, payload, ts) VALUES ('notes-app', 'deploy', $1, $2)`, [{ decision: id }, ago(when)]);
const moveMain = (name: string) => {
  sh(tree(name), 'push', '-q', 'origin', 'HEAD:main');
  sh(at.repo, 'fetch', '-q', 'origin');
};

// what is live
const before = sh(at.repo, 'rev-parse', 'origin/main');
put(tree('api'), code.ACCOUNTS);
const accounts = commit(tree('api'), 'Keep the data of closed accounts for 30 days', 4 * H);
{
  const d = deploy('coord/api', accounts, before);
  const id = await decision(api, 'deploy', d.title, sum(w('Deleted accounts are kept for 30 days.', '删除的账号保留 30 天。'), 204) + reviewed(CLAUDE, w('nothing that must be fixed.', '没有必须修的问题。')), d.card, 3.3 * H, { action: d.action, taskId: T.account, answered: [{ answers: { deploy: { option: 'go' } } }, 3 * H] });
  await wentLive(id, 3 * H);
  moveMain('api');
}
for (const name of ['app', 'sync', 'release']) sh(tree(name), 'merge', '-q', '--ff-only', name === 'sync' ? 'coord/api' : 'origin/main');
sh(at.repo, 'for-each-ref', '--format=%(refname)').split('\n').filter((r) => /sync/.test(r) && !/heads\/coord\/sync$/.test(r)).forEach((r) => sh(at.repo, 'update-ref', r, accounts));

// what waits, and what is being worked on
put(tree('app'), code.LIST_FIX);
const listFix = commit(tree('app'), 'List: two loads at once are one', 40 * MIN);
put(tree('app'), code.WIDGET_1);
commit(tree('app'), 'Widget: pinned notes in three sizes', 7 * MIN);
put(tree('api'), code.EXPORT_1);
commit(tree('api'), 'Export: one note as Markdown', 12 * MIN);
put(tree('sync'), code.SYNC_1);
commit(tree('sync'), 'Sync: tell which edits overlap', 22 * MIN);
const conflict = await decision(sync, 'choice', w('Edits on two devices', '同时编辑时如何合并'), w('The same note was edited offline on two devices. Which version counts?', '两台设备离线编辑同一篇笔记后，需要确定以哪份为准。'),
  choice(w('How to handle the conflict?', '改动冲突时如何处理？'), 'A', 'medium', [
    ['A', w('Keep both copies', '保留两份'), [w('no edit is lost', '不会丢失改动')], [w('two notes to tidy up', '需要自己整理两份')], day(1)],
    ['B', w('Merge by paragraph', '按段落自动合并'), [w('one note as before', '仍是一篇笔记')], [w('can mix up sentences', '可能把句子混在一起')], day(3)],
    ['C', w('Last edit wins', '以最后一次编辑为准'), [w('nothing to tidy up', '不需要整理')], [w('the other edit is gone', '另一份改动会丢失')], w('0.5 days', '0.5 天'), false],
  ]), 18 * MIN, { taskId: T.merge });
const fix = await (async () => {
  const d = deploy('coord/app', listFix, accounts);
  return decision(app, 'deploy', d.title, sum(w('The list no longer shows every note twice after waking up.', '唤醒后，列表不再把每篇笔记显示两遍。'), 211) + reviewed(CODEX, w('nothing that must be fixed. Later: the test could cover going offline, too.', '没有必须修的问题。以后可做：测试可以再覆盖断网的情况。')), d.card, 24 * MIN, { action: d.action, taskId: T.list });
})();

const say = async (who: 'ceo' | 'agent', text: string, when: number) => {
  const id = who === 'ceo' ? await talk.ceoSays(db, 'notes-app', { text }) : await talk.say(db, 'notes-app', { who, text });
  await q('UPDATE talk SET created_at = $2, seen_at = $2, answered_at = $2 WHERE id = $1', [id, ago(when)]);
};
await say('ceo', w('I want a widget with my pinned notes, and an export to Markdown. Then release 1.2.', '想要一个显示置顶笔记的桌面小组件，再加上导出 Markdown，然后发布 1.2。'), 27.2 * H);
await say('agent', w('All three are assigned.\n\n| Task | Agent |\n|---|---|\n| Widget | Interface |\n| Export | Server |\n| Release 1.2 | Release, once both are live |\n\nSync goes on in the meantime.', '三件事都已分配。\n\n| 任务 | 负责 |\n|---|---|\n| 桌面小组件 | 界面 |\n| 导出 Markdown | 服务 |\n| 发布 1.2 | 发布，等前两项上线后开始 |\n\n同步继续进行。'), 27.1 * H);
await say('ceo', w('The list shows every note twice when I open the laptop.', '打开笔记本电脑后，列表里每篇笔记都出现两次。'), 5.1 * H);
await say('agent', w('Found it: waking up loads the list twice. Interface fixes it before going on with the widget.', '原因已找到：唤醒时列表加载了两遍。界面先修这个，再继续做小组件。'), 5 * H);
await say('ceo', w('How far is sync? Tried on real devices?', '同步做到哪一步了？真机上试过吗？'), 17 * MIN);
await say('agent', w('Sync works between two devices. What is left is the rule for conflicts, see the decision below.', '同步已在两台真机之间跑通。还差冲突规则，见下方决策。'), 16 * MIN);

const report = async (text: string, when: number) => {
  await store.publishBriefing(db, 'notes-app', { progressMd: text });
  await q('UPDATE briefings SET created_at = $1 WHERE id = (SELECT max(id) FROM briefings)', [ago(when)]);
};
await report(w('Search is live. Sync works between a phone and a laptop.\n\n- Widget and export are assigned\n- Accounts can be deleted from tomorrow on', '搜索已上线，手机和电脑之间的同步已跑通。\n\n- 小组件和导出已分配\n- 删除账号明天可用'), 26 * H);
await report(w('Widget and export are on schedule.\n\n| Progress | Task | Owner |\n|---|---|---|\n| 62% | Widget | Interface |\n| 35% | Export to Markdown | Server |\n| 20% | Merge two edits | Sync |', '小组件和导出按计划进行。\n\n| 进度 | 任务 | 负责 |\n|---|---|---|\n| 62% | 桌面小组件 | 界面 |\n| 35% | 导出 Markdown | 服务 |\n| 20% | 合并两端的改动 | 同步 |'), 52 * MIN);

// ---- the turns, with logs ----
const printed = (passed: number, failed = 0) => `${failed ? '✖ two loads at once show every note once (4.2ms)\n  AssertionError: Expected values to be strictly equal:\n  6 !== 3\n' : ''}ℹ tests ${passed + failed}\nℹ suites 0\nℹ pass ${passed}\nℹ fail ${failed}\nℹ cancelled 0\nℹ skipped 0\nℹ duration_ms ${1800 + passed}`;
type Step = { say?: string; tool?: string; input?: object; out?: string; bad?: boolean };
const log = (file: string, steps: Step[], from: number, runtime = 'claude') => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '');
  let n = 0;
  const line = (x: object) => appendFileSync(file, `${JSON.stringify({ ...x, timestamp: new Date(START - from + n++ * 20_000).toISOString() })}\n`);
  if (runtime === 'codex') {
    for (const s of steps) {
      if (s.say) line({ type: 'item.completed', item: { type: 'agent_message', text: s.say } });
      const input = s.input as { file_path?: string; command?: string } | undefined;
      if (s.tool === 'Edit') line({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: input!.file_path, kind: 'update' }] } });
      else if (s.tool) line({ type: 'item.completed', item: { type: 'command_execution', command: input!.command ?? `cat ${input!.file_path}`, aggregated_output: s.out ?? '', exit_code: s.bad ? 1 : 0 } });
    }
    return;
  }
  for (const [i, s] of steps.entries()) {
    if (s.say) line({ type: 'assistant', message: { content: [{ type: 'text', text: s.say }] } });
    if (!s.tool) continue;
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${i}`, name: s.tool, input: s.input ?? {} }] } });
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: `${s.bad ? 'Exit code 1\n' : ''}${s.out ?? ''}`, ...(s.bad && { is_error: true }) }] } });
  }
  line({ type: 'result', subtype: 'success', num_turns: steps.length });
};
const turn = async (who: number, name: string, from: number, minutes: number | null, said: string, steps: Step[], cost: number | null, context: number, fresh = false) => {
  const runtime = who === api ? 'codex' : 'claude';
  const { rows: [{ id }] } = await q(
    `INSERT INTO runs (agent_id, reasons, status, result_text, cost_usd, context_tokens, fresh_session, runtime, started_at, finished_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $10, $8, $9) RETURNING id`,
    [who, [w('message from the director', '总监的消息')], minutes === null ? 'running' : 'ok', minutes === null ? null : said, minutes === null ? null : cost, context, fresh, ago(from), minutes === null ? null : ago(from - minutes * MIN), runtime]);
  const file = logFile('notes-app', 'run', id, name);
  log(file, steps, from, runtime);
  await q('UPDATE runs SET log_path = $2 WHERE id = $1', [id, file]);
};
const npmTest = (passed: number, failed = 0, only = ''): Step => ({ tool: 'Bash', input: { command: `npm test${only && ` -- ${only}`}` }, out: printed(passed, failed), bad: failed > 0 });
const edit = (file: string): Step => ({ tool: 'Edit', input: { file_path: file }, out: 'ok' });
const read = (file: string): Step => ({ tool: 'Read', input: { file_path: file }, out: '' });
await turn(app, 'app', 52 * H, 22, w('Search is ready.', '搜索已完成。'), [{ say: w('The index is built on the device.', '索引建在设备上。') }, edit('src/ui/search.ts'), npmTest(188)], 1.42, 88_000, true);
await turn(sync, 'sync', 27 * H, 31, w('Two devices reach the same state.', '两台设备状态一致。'), [read('src/sync/merge.ts'), edit('src/sync/pull.ts'), npmTest(197, 1), edit('src/sync/pull.ts'), npmTest(198)], 2.06, 121_000, true);
await turn(api, 'api', 4.6 * H, 26, w('Closed accounts stay for 30 days.', '关闭的账号保留 30 天。'), [read('src/server/accounts.ts'), edit('src/server/accounts.ts'), edit('tests/accounts.test.ts'), npmTest(204)], null, 74_000);
await turn(app, 'app', 64 * MIN, 24, w('The list loads once.', '列表只加载一次。'), [{ say: w('Both events load the list. First a test that shows it.', '两个事件都会加载列表。先写能复现的测试。') }, edit('tests/list.test.ts'), npmTest(1, 1, 'tests/list.test.ts'), edit('src/ui/list.ts'), npmTest(2, 0, 'tests/list.test.ts'), npmTest(211)], 0.94, 69_000);
await turn(sync, 'sync', 42 * MIN, 23, w('The rule for conflicts is a decision for you.', '冲突规则需要你决定。'), [read('src/sync/merge.ts'), edit('src/sync/overlap.ts'), npmTest(206)], 0.71, 58_000);
await turn(main, 'director', 16.5 * MIN, 1, w('Answered.', '已回复。'), [{ say: w('Sync works between two devices.', '同步已在两台设备之间跑通。') }], 0.19, 46_000);
await turn(app, 'app', 12 * MIN, null, '', [read('src/note.ts'), edit('src/widget/pinned.ts'), npmTest(214), read('src/store.ts')], 0, 52_000);
await turn(api, 'api', 14 * MIN, null, '', [read('src/note.ts'), edit('src/export/markdown.ts'), npmTest(209)], null, 41_000);
await q(`UPDATE agents SET status = 'running' WHERE id = ANY($1)`, [[app, api, core]]);
await q(`UPDATE agents SET last_run_at = now()`);
await q(`INSERT INTO runs (agent_id, status, runtime, started_at, context_tokens) VALUES ($1, 'running', 'claude', $2, 30000)`, [core, ago(9 * MIN)]);

// ---- agents that are called for one piece of work ----
const worker = async (by: number | null, purpose: 'task' | 'review', kind: string, runtime: string, title: string, short: string, from: number, done: null | { result: object; minutes: number; cost: number }, steps: Step[], branch?: string) => {
  const spec = { kind, base_branch: 'coord/app', route: { kind, asked: false, waits: false, skipped: purpose === 'review' && runtime === 'codex' ? [{ id: 'claude', why: 'same-vendor' }] : [] } };
  const { rows: [{ id }] } = await q(
    `INSERT INTO workers (project_id, lead_id, purpose, runtime, title, short, spec, status, result, cost_usd, created_at, started_at, finished_at) VALUES ('notes-app', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11) RETURNING id::int`,
    [by, purpose, runtime, title, short, spec, done ? 'done' : 'running', done?.result ?? null, (runtime === 'claude' && done?.cost) || null, ago(from), done ? ago(from - done.minutes * MIN) : null]);
  const file = logFile('notes-app', 'worker', id, null);
  log(file, steps, from, runtime);
  await q('UPDATE workers SET log_path = $2 WHERE id = $1', [id, file]);
  if (branch) {
    await addWorkerWorktree(at.repo, tree(`w-${id}`), branch, 'coord/app');
    await q('UPDATE workers SET branch = $2, worktree = $3 WHERE id = $1', [id, branch, tree(`w-${id}`)]);
  }
  return id;
};
const ok = { status: 'done', summary: w('Nothing that must be fixed.', '没有必须修的问题。'), answers: [], issues: [], must_fix: [], later: [] };
const looksAt = (branch: string, ...files: string[]): Step[] => [{ tool: 'Bash', input: { command: `git diff main...${branch}` }, out: '' }, ...files.map(read), { say: ok.summary }];
await worker(null, 'review', 'review', 'claude', w('Review of coord/api', '审查 coord/api'), w('Review', '审查'), 3.5 * H, { result: ok, minutes: 2, cost: 0.11 }, looksAt('coord/api', 'src/server/accounts.ts'));
await worker(api, 'task', 'search', 'claude', w('What the law asks for when an account is deleted', '查法规对删除账号的要求'), w('Look up the rules', '查找法规要求'), 29.5 * H, { result: { ...ok, summary: w('30 days are common practice.', '保留 30 天是常见做法。') }, minutes: 4, cost: 0.23 },
  [{ tool: 'WebSearch', input: { query: 'account deletion retention period' }, out: '' }, { say: w('30 days are common practice.', '保留 30 天是常见做法。') }]);
await worker(null, 'review', 'review', 'codex', w('Review of coord/app', '审查 coord/app'), w('Review', '审查'), 30 * MIN, { result: ok, minutes: 2, cost: 0 }, looksAt('coord/app', 'src/ui/list.ts', 'tests/list.test.ts'));
await worker(app, 'task', 'code', 'codex', w('Bring all icons to one size', '把所有图标统一为一种尺寸'), w('Resize the icons', '统一图标尺寸'), 5 * MIN, null, [read('src/ui/icons.ts'), { say: w('Every icon gets the same box.', '所有图标使用同样的外框。') }, edit('src/ui/icons.ts')], 'coord/app-w1');

// ---- what they have told each other ----
for (const [from, to, kind, text, when, about] of [
  [main, app, 'assign', w('A widget for the pinned notes, in three sizes.', '做显示置顶笔记的桌面小组件，三种尺寸。'), 27 * H, T.widget],
  [main, api, 'assign', w('All notes as a folder of Markdown files.', '把全部笔记导出为一个 Markdown 文件夹。'), 27 * H, T.export],
  [sync, api, 'report', w('Two devices reach the same state. Conflicts come next.', '两台设备状态已一致，接着处理冲突。'), 26 * H, T.sync],
  [api, app, 'note', w('Notes now have a field `device`.', '笔记新增了 `device` 字段。'), 25 * H, null],
  [main, app, 'assign', w('First the list that loads twice, then the widget.', '先修列表重复加载，再做小组件。'), 5 * H, T.list],
  [app, api, 'question', w('Do tags stay in the order in which they were added?', '标签会保持添加时的顺序吗？'), 4.8 * H, null],
  [api, app, 'answer', w('Yes, and the export keeps it, too.', '会，导出时也保持这个顺序。'), 4.7 * H, null],
  [app, main, 'report', w('The list is fixed and asks for its release.', '列表已修好，已申请上线。'), 24 * MIN, T.list],
  [sync, main, 'report', w('The rule for conflicts is up to the user.', '冲突规则需要用户决定。'), 18 * MIN, T.merge],
] as [number, number, string, string, number, number | null][]) {
  const id = await store.sendMessage(db, { projectId: 'notes-app', from, to, kind, body: text, taskId: about });
  await q('UPDATE messages SET created_at = $2, read_at = $2 WHERE id = $1', [id, ago(when)]);
}
await q(`UPDATE agents SET wake_requested_at = NULL, wake_reasons = '{}'`);

// ---- what the team shares ----
{
  const repo = memoryRepo('notes-app');
  const core = [
    `# notes-app ${w('shared context', '共享上下文')}`, '', `## ${w('Conventions', '项目约定')}`, '',
    w('- Every fix starts with a test that fails.', '- 修 bug 先写一个会失败的测试。'), w('- Times are stored in UTC and shown in local time.', '- 时间按 UTC 存储，按本地时间显示。'), '',
    `## ${w('Known traps', '踩过的坑')}`, '', w('- Waking up fires `online` and `visibilitychange` together.', '- 唤醒时 `online` 和 `visibilitychange` 会同时触发。'),
    w('- Storage is limited to 5 MB in a private window.', '- 隐私窗口的存储上限是 5 MB。'), '',
  ].join('\n');
  const rules = [`# ${w('Your decisions', '你的决策')}`, '', `## ${w('In force', '仍然有效')}`, '', w('- Search runs on the device. (#1)', '- 搜索在设备上运行。（#1）'), w('- Data of deleted accounts is kept for 30 days. (#2)', '- 删除账号后，数据保留 30 天。（#2）'), ''].join('\n');
  writeFileSync(join(repo, 'AGENTS.md'), core);
  writeFileSync(join(repo, 'CEO.md'), rules);
  writeFileSync(join(repo, 'DECISIONS.md'), [`# ${w('Your decisions, word for word', '你的决策：原文')}`, '', `## #1 ${w('Where the search runs', '搜索在哪里运行')}`, '', w('On the device', '在设备上'), '', `## #2 ${w('Data of deleted accounts', '删除账号后的数据')}`, '', w('Keep 30 days', '保留 30 天'), ''].join('\n'));
  commit(repo, 'memory: the week', 25 * H);
  const other = memoryRepo('photo-cli');
  writeFileSync(join(other, 'AGENTS.md'), [`# photo-cli ${w('shared context', '共享上下文')}`, '', `## ${w('Conventions', '项目约定')}`, '', w('- Pictures are never changed in place.', '- 不直接改动原图。'), ''].join('\n'));
  for (const [name, title] of [['CEO.md', w('Your decisions', '你的决策')], ['DECISIONS.md', w('Your decisions, word for word', '你的决策：原文')]]) writeFileSync(join(other, name), `# ${title}\n`);
  commit(other, 'memory: start', 25 * H);
  const note = async (by: number, kind: string, text: string, evidence: string, when: number, status: string) => q(
    `INSERT INTO notebook_entries (agent_id, kind, text, evidence, created_at, submitted_at, submit_reason, review_status, reviewed_at) VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8)`,
    [by, kind, text, evidence, ago(when), w('others will meet this, too', '其他成员也会遇到'), status, status === 'pending' ? null : ago(when - 20 * MIN)]);
  await note(app, 'pitfall', w('Waking up fires two events at once.', '唤醒时两个事件会同时触发。'), 'src/ui/list.ts', 50 * MIN, 'accepted');
  await note(api, 'convention', w('File names keep spaces.', '文件名保留空格。'), 'src/export/markdown.ts', 10 * MIN, 'pending');
}
{
  const skill = (name: string, description: string, body: string) => C.packageOf([{ path: 'SKILL.md', data: Buffer.from(`---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`) }]);
  const add = async (p: any, project: string | null) => (await K.addSkill(db, p, project)).id;
  const check = await add(skill('release-check', w('The steps before every release', '上线前的检查步骤'), w('# Before a release\n\n1. All tests pass\n2. Try the migration on a copy first\n3. Write down the way back\n', '# 上线前\n\n1. 全部测试通过\n2. 数据库迁移先在副本上跑一次\n3. 写好退回的步骤\n')), null);
  const tests = await add(skill('write-tests', w('How to write a test for a fix', '修 bug 时怎么写测试'), w('1. Write a test that shows the bug\n2. Change the code until it passes\n3. Run all tests\n', '1. 先写一个能复现问题的测试\n2. 改代码，直到它通过\n3. 再跑全部测试\n')), null);
  const sizes = await add(skill('widget-sizes', w('Sizes and margins of widgets', '小组件的尺寸和边距'), w('| Size | Notes |\n|---|---|\n| small | 1 |\n| medium | 3 |\n| large | 6 |\n', '| 尺寸 | 笔记数 |\n|---|---|\n| 小 | 1 |\n| 中 | 3 |\n| 大 | 6 |\n')), 'notes-app');
  await q('UPDATE skills SET added_at = $1', [ago(20 * 24 * H)]);
  const runs = (await q('SELECT r.id, r.runtime, r.started_at FROM runs r JOIN agents a ON a.id = r.agent_id WHERE a.project_id = $1 ORDER BY r.id', ['notes-app'])).rows;
  const used = (id: number, list: any[]) => Promise.all(list.map((r) => q(`INSERT INTO skill_uses (skill_id, project_id, run_id, runtime, model, at) VALUES ($1, 'notes-app', $2, $3, $4, $5)`, [id, r.id, r.runtime, r.runtime === 'codex' ? 'gpt-6-luna' : 'claude-opus-5-6', r.started_at])));
  await used(check, runs.slice(2, 4));
  await used(tests, runs.slice(0, 5));
  await used(sizes, runs.slice(-2, -1));
}
await talk.say(db, 'photo-cli', { who: 'agent', text: w('HEIC files open now. Writing them comes next.', 'HEIC 文件已能打开，接着做写入。') });
{
  const t = await store.createTask(db, { projectId: 'photo-cli', ownerAgentId: core, createdBy: null, title: w('Write HEIC files', '写入 HEIC 文件'), short: w('Write HEIC files', '写入 HEIC 文件'), brief: '', acceptance: '' });
  await q(`UPDATE tasks SET status = 'doing', progress_pct = 48 WHERE id = $1`, [t.id]);
  await q(`UPDATE talk SET created_at = $1 WHERE project_id = 'photo-cli'`, [ago(70 * MIN)]);
}

// ---- asking for everything that the page asks for ----
const server = createServer();
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const PLANS: Record<string, string> = { claude: 'max', codex: 'plus', [work]: 'pro' };
const scheduler = new Scheduler(db, (id: string) => {
  const r: any = new FakeRuntime(`${url}/mcp`);
  r.account = async () => ({ installed: true, loggedIn: true, plan: PLANS[id] ?? null, standing: true, sees: true, can: { code: true, review: true, research: true, search: true, image: id !== 'claude' } });
  return r;
}, { mcpUrl: `${url}/mcp`, tickMs: 3600_000 });
await scheduler.accounts();
const previews = new Previews(db, { dashboard: 1 });
server.on('request', createApp(db, scheduler, { startedAt: ago(20 * H), commit: 'sample', diskCommit: async () => 'sample', restart: () => {} } as any, { previews } as any));

const said: Record<string, unknown> = {};
async function keep(path: string, into: Record<string, unknown> = said): Promise<any> {
  const res = await fetch(`${url}/api${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return (into[path] = await res.json());
}
const N = '/projects/notes-app';
async function keepChange(key: string, into = said): Promise<void> {
  const c = await keep(`${N}/changes/${key}`, into);
  for (const f of c.files) await keep(`${N}/changes/${key}/diff?sha=${c.sha}&path=${encodeURIComponent(f.path)}`, into);
}
for (const path of ['/overview', '/accounts', '/system', '/skills']) await keep(path);
for (const p of ['notes-app', 'photo-cli']) for (const what of ['state', 'feed', 'decisions?q=', 'reports', 'past-tasks?', 'changes', 'tests', 'now', 'usage?days=7', 'memory', 'org', 'preview']) await keep(`/projects/${p}/${what}`);
for (const s of (said['/skills'] as any).skills) {
  await keep(`/skills/${s.id}`);
  await keep(`/skills/${s.id}/tasks`);
}
for (const a of [...(said[`${N}/state`] as any).agents, ...(said['/projects/photo-cli/state'] as any).agents]) {
  const { runs } = await keep(`/agents/${a.id}`);
  for (const r of runs) await keep(`/runs/${r.id}/log`);
}
for (const x of (said[`${N}/state`] as any).workers) await keep(`/workers/${x.id}/log`);
for (const e of (said[`${N}/tests`] as any).list) for (const r of e.runs) await keep(`${N}/tests/${e.key.replace(/\d+$/, r.n)}`);
for (const c of (said[`${N}/changes`] as any).open) await keepChange(c.key);
for (const c of (said[`${N}/changes`] as any).live) await keepChange(c.key);
await keepChange(`d${fix}`);

// ---- what comes later in the story: the finished branches and the releases they ask for ----
// `then` is in place of the same answer above once the work is done; `ways` has what follows from each way to settle
// the conflict.
const then: Record<string, unknown> = {};
const ways: Record<string, { said: Record<string, unknown>; open: unknown; live: unknown; card: unknown }> = {};
const openNow = async (into: Record<string, unknown>, agentId: number) => {
  const c = ((await (await fetch(`${url}/api${N}/changes`)).json()) as any).open.find((x: any) => x.key === `a${agentId}`);
  await keepChange(c.key, into);
  return c;
};
const cardOf = async (id: number) => ((await (await fetch(`${url}/api${N}/state`)).json()) as any).decisions.find((d: any) => d.id === id);
const approve = async (id: number) => {
  await q(`UPDATE decisions SET status = 'answered', answer = $2, answered_at = now() WHERE id = $1`, [id, { answers: { deploy: { option: 'go' } } }]);
  await wentLive(id, 0);
  return ((await (await fetch(`${url}/api${N}/changes`)).json()) as any).live.find((x: any) => x.key === `d${id}`);
};
const ask = async (by: number, branch: string, sha: string, base: string, text: string, tests: number, review: string, taskId: number) => {
  const d = deploy(branch, sha, base);
  return decision(by, 'deploy', d.title, sum(text, tests) + reviewed(branch === 'coord/api' ? CLAUDE : CODEX, review), d.card, 0, { action: d.action, taskId });
};
put(tree('app'), code.WIDGET_2);
const widget = commit(tree('app'), 'Widget: refresh every 15 minutes', 0);
put(tree('api'), code.EXPORT_2);
const exported = commit(tree('api'), 'Export: all notes as a folder', 0);
const open = { app: await openNow(then, app), api: await openNow(then, api) };
const clean = w('nothing that must be fixed.', '没有必须修的问题。');
const widgetCard = await ask(app, 'coord/app', widget, listFix, w('A widget shows the pinned notes, in three sizes.', '桌面小组件显示置顶笔记，有三种尺寸。'), 219, clean, T.widget);
await keepChange(`d${widgetCard}`, then);
const cards: Record<string, unknown> = { widget: await cardOf(widgetCard) };
const live = { fix: await approve(fix), widget: await approve(widgetCard) };
const overlap = sh(tree('sync'), 'rev-parse', 'HEAD');
const WAYS = {
  A: w('Edits on two devices keep both copies', '两台设备上的改动各留一份'),
  B: w('Edits on two devices are merged by paragraph', '两台设备上的改动按段落合并'),
  C: w('Of edits on two devices the last one counts', '两台设备上的改动以最后一次为准'),
};
for (const [way, says] of Object.entries(WAYS)) {
  const into: Record<string, unknown> = {};
  sh(tree('sync'), 'reset', '-q', '--hard', overlap);
  put(tree('sync'), code.SYNC_2[way]);
  commit(tree('sync'), `Sync: ${{ A: 'overlapping edits keep both copies', B: 'merge overlapping edits by paragraph', C: 'the later edit counts' }[way]}`, 0);
  const done = await openNow(into, sync);
  sh(tree('api'), 'reset', '-q', '--hard', exported);
  sh(tree('api'), ...gitIdentity, 'merge', '-q', '--no-ff', '-m', 'Take over the merge of two edits', 'coord/sync');
  const id = await ask(api, 'coord/api', sh(tree('api'), 'rev-parse', 'HEAD'), accounts, `${w('Notes can be exported as Markdown.', '笔记可以导出为 Markdown。')}${w(' ', '')}${says}${w('.', '。')}`, 226,
    w('one problem found and fixed: two notes with one title wrote the same file.', '发现并修好 1 个问题：同名笔记会写进同一个文件。'), T.export);
  await keepChange(`d${id}`, into);
  ways[way] = { said: into, open: done, card: await cardOf(id), live: await approve(id) };
}

// where it was recorded is nobody's business
const ids = { agents: { main, app, api, sync, release, core }, tasks: T, cards: { conflict, fix } };
const places = [dir, realpathSync(dir)].flatMap((d) => [[`${d}/code`, '~/code'], [d, '~/.castores']]);
const text = places.reduce((s, [from, to]) => s.replaceAll(from, to), JSON.stringify({ at: new Date(START).toISOString(), ids, said, then, open, cards, live, ways }));
writeFileSync(join(import.meta.dirname, 'data', `${LANGUAGE}.json`), `${text}\n`);
console.log(`${LANGUAGE}: ${Object.keys(said).length} answers, ${(text.length / 1000).toFixed(0)} KB`);
server.close();
await scheduler.stop();
await db.end();
process.exit();
