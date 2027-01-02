import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { setupEnv } from './helpers.ts';

setupEnv();
const { buildContextPack, parseWorkerResult, MAX_CONTEXT_CHARS } = await import('../src/workers.ts');
const { readCodexEvent, parseCodexRateLimits, codexPermissions, CodexRuntime } = await import('../src/runtimes/codex.ts');

const root = mkdtempSync(join(tmpdir(), 'coord-pack-'));
mkdirSync(join(root, 'src'));
writeFileSync(join(root, 'src', 'a.py'), Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n'));
writeFileSync(join(root, '.env'), 'SECRET=1');
const spec: any = { return: { questions: ['Q?'], summary_chars: 50, include_changed_files: true } };

test('the context pack carries exactly the chosen lines and snippets', async () => {
  const r = await buildContextPack(root, { files: [{ path: 'src/a.py', lines: '10-12', why: '要改的函数' }], memory: [], snippets: [{ label: '接口', text: 'f(x) -> int' }] }, []);
  assert.ok('text' in r);
  assert.match(r.text, /src\/a\.py（第 10-12 行） — 要改的函数/);
  assert.match(r.text, /line 10\nline 11\nline 12\n```/);
  assert.doesNotMatch(r.text, /line 13/);
  assert.match(r.text, /f\(x\) -> int/);
});

test('the pack refuses paths outside the worktree, denied files and oversized packs', async () => {
  assert.match((await buildContextPack(root, { files: [{ path: '../x' }], memory: [], snippets: [] }, []) as any).error, /不在你的工作目录/);
  assert.match((await buildContextPack(root, { files: [{ path: '.env' }], memory: [], snippets: [] }, ['**/.env', '.env']) as any).error, /禁止读取/);
  const big = Array.from({ length: 10 }, (_, i) => ({ label: `s${i}`, text: 'x'.repeat(7000) }));
  const { error } = (await buildContextPack(root, { files: [], memory: [], snippets: big }, [])) as any;
  assert.match(error, new RegExp(`超过上限 ${MAX_CONTEXT_CHARS}`));
  assert.match(error, /s0 7007、s1 7007/, 'how much each of them takes');
});

test('files that do not fit are named, in the order of the lead, and nothing is sent back', async () => {
  for (const n of ['b', 'c', 'd', 'e']) writeFileSync(join(root, 'src', `${n}.txt`), n.repeat(n === 'e' ? 300 : 30_000));
  const files = ['b', 'c', 'd', 'e'].map((n) => ({ path: `src/${n}.txt`, ...(n === 'd' && { why: '接口' }) }));
  const r = await buildContextPack(root, { files, memory: [], snippets: [{ label: '要点', text: 'x'.repeat(5000) }] }, []);
  assert.ok('text' in r);
  assert.deepEqual(r.named, ['src/d.txt']);
  assert.ok(r.text.length < MAX_CONTEXT_CHARS + 500);
  assert.match(r.text, /bbb\n…（后面没有附上，需要就自己读这个文件）[\s\S]*ccc\n[\s\S]*eee\n```\n\n### 放不下、没有附上的文件\n.*自己读：\n- src\/d\.txt — 接口\n\n### 要点\nxxx/);
  assert.doesNotMatch(r.text, /ddd/);
  const { spawnShape } = await import('../src/workers.ts');
  assert.match(JSON.stringify(z.toJSONSchema(z.object(spawnShape))), new RegExp(`每个文件最多附 20000 字，连 memory 和 snippets 一共 ${MAX_CONTEXT_CHARS} 字`), 'said before, not only afterwards');
});

test('on Windows the temporary folder of a run is emptied and stays a while: it may be the /tmp of Git Bash', async () => {
  const { tempFor } = await import('../src/scheduler.ts');
  const old = tempFor(900_001, true);
  const [at, used] = [old.env.TEMP, tempFor(900_002, true)];
  try {
    for (const t of [old, used]) writeFileSync(join(t.env.TEMP, 'x'), 'x');
    old.clear();
    assert.deepEqual(readdirSync(at), []);
    const before = new Date(Date.now() - 8 * 86_400_000);
    for (const t of [old, used]) utimesSync(t.env.TEMP, before, before);
    tempFor(900_003, true).clear();
    assert.deepEqual([existsSync(at), existsSync(join(used.env.TEMP, 'x'))], [false, true], 'after a week, if nothing is in it');
  } finally {
    used.clear();
    for (const n of readdirSync(dirname(at)).filter((n) => /^cast-w90000[1-3]-/.test(n))) rmSync(join(dirname(at), n), { recursive: true, force: true });
  }
  const here = tempFor(900_004, false);
  here.clear();
  assert.equal(existsSync(here.env.TMPDIR), false);
});

test('a topic of the shared memory goes into the pack by name', async () => {
  const topics = [{ name: 'deploy', text: '# 部署\n> 什么时候读：上线时\n\n- 先备份\n' }];
  const r = await buildContextPack(root, { files: [], memory: ['deploy'], snippets: [] }, [], topics);
  assert.ok('text' in r && /团队共同记忆：deploy[\s\S]*先备份/.test(r.text));
  assert.match((await buildContextPack(root, { files: [], memory: ['nope'], snippets: [] }, [], topics) as any).error, /没有主题 nope。现有：deploy/);
});

test('a worker is told which commands it may run, from its actual permissions', async () => {
  const { workerPermissions } = await import('../src/scheduler.ts');
  const { renderWorkerRole } = await import('../src/prompts.ts');
  const org = { id: 'demo', name: 'demo', permissions: { access: 'listed' }, rules: '', denied_paths: [], allowed_bash: ['uv run pytest:*'], leads: [{ name: 'web', allowed_bash: [], allow_network: false }] } as any;
  const role = (write: boolean, o = org) => renderWorkerRole(o, workerPermissions({ spec: { write }, purpose: 'task' } as any, { name: 'web' } as any, o));
  const line = (text: string, start: string) => text.split('\n').find((l) => l.startsWith(start)) ?? '';
  assert.match(line(role(true), '- **能跑**'), /`git status`.*`uv run pytest`.*`git commit`/);
  assert.match(line(role(true), '- **会被拒**'), /`python`.*`sed -i`.*`git push`/);
  assert.match(role(true), /只用 Edit \/ Write/);
  assert.doesNotMatch(line(role(false), '- **能跑**'), /git commit/);
  assert.match(role(false), /你是只读的/);
  const withPython = { ...org, allowed_bash: ['uv run python:*'] };
  assert.doesNotMatch(line(role(true, withPython), '- **会被拒**'), /python/, 'what the project allows is not called refused');
  assert.doesNotMatch(renderWorkerRole(org, null), /能用的命令|\{\{/, 'a runtime with its own sandbox gets no list');
});

test('only the requested result comes back, clipped to the lead’s limits', () => {
  const final = 'blah blah\n```json\n' + JSON.stringify({ status: 'done', summary: 'S'.repeat(200), answers: [{ question: 'Q?', answer: 'yes' }], issues: ['a', 'b', 'c', 'd', 'e', 'f'] }) + '\n```';
  const r = parseWorkerResult(final, spec);
  assert.equal(r.status, 'done');
  assert.equal(r.summary.length, 51, 'summary clipped to summary_chars (+ ellipsis)');
  assert.equal(r.issues.length, 5);
  assert.equal(r.answers[0].answer, 'yes');

  assert.equal(r.cut, true);
  const long = parseWorkerResult('```json\n' + JSON.stringify({ status: 'done', summary: 's', answers: [{ question: 'Q?', answer: 'a'.repeat(1001) }] }) + '\n```', spec);
  assert.deepEqual([long.cut, long.answers[0].answer.length], [true, 1001], 'clipped, and it says so');
  assert.equal(parseWorkerResult('```json\n{"status":"done","summary":"s"}\n```', spec).cut, undefined);

  const messy = parseWorkerResult('I did things but forgot the format', spec);
  assert.equal(messy.unparsed, true);
  assert.equal(messy.status, 'partial');
});

test('agents get the project’s variables, never the coordinator’s own .env', async () => {
  const { DOTENV_KEYS } = await import('../src/config.ts');
  const { agentEnv } = await import('../src/runtimes/env.ts');
  for (const k of ['DATABASE_URL', 'TEST_DATABASE_URL']) DOTENV_KEYS.add(k); // as if read from .env
  const env = agentEnv({ TEST_DATABASE_URL: 'throwaway' }, { PATH: 'p', DATABASE_URL: 'ours', TEST_DATABASE_URL: 'ours', CLAUDECODE: '1' });
  assert.equal(env.PATH, 'p');
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.TEST_DATABASE_URL, 'throwaway');
  assert.equal(env.CLAUDECODE, undefined);
  // Claude Code reads nothing in a folder whose name is given in its short form
  if (process.platform === 'win32') for (const k of ['TEMP', 'TMP']) assert.doesNotMatch(env[k]!, /~\d/);
});

test('codex events are read: thread, final message, usage, errors and rate limits', () => {
  assert.equal(readCodexEvent({ type: 'thread.started', thread_id: 't1' }).threadId, 't1');
  assert.equal(readCodexEvent({ type: 'item.completed', item: { type: 'agent_message', text: 'hi' } }).message, 'hi');
  assert.deepEqual(readCodexEvent({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 5, output_tokens: 3 } }).usage, { input: 10, output: 3 });
  assert.equal(readCodexEvent({ type: 'turn.failed', error: { message: 'usage limit reached' } }).error, 'usage limit reached');
  const rl = parseCodexRateLimits({
    rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 600 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 9000 } },
  })!;
  assert.equal(rl.status, 'rejected');
  assert.equal(rl.fiveHour?.utilization, 1);
  assert.equal(rl.resetsAt?.getTime(), 600_000);
  assert.equal(rl.sevenDay?.utilization, 0.4);

  // the Free plan has one window of 30 days, and calls it the primary one
  const free = { rateLimits: { primary: { usedPercent: 1, windowDurationMins: 43200, resetsAt: 9000 }, secondary: null, planType: 'free' }, ordinaryUsageAllowed: true };
  const month = parseCodexRateLimits(free)!;
  assert.equal(month.status, 'allowed');
  assert.equal(month.fiveHour, undefined);
  assert.equal(month.sevenDay?.utilization, 0.01);
  assert.equal((month.raw as any).longMinutes, 43200);
  assert.equal(parseCodexRateLimits({ ...free, ordinaryUsageAllowed: false })!.status, 'rejected');
  assert.equal(parseCodexRateLimits(undefined), null);
});

test('a codex run reads its worktree and the tools, not the rest of the disk', () => {
  const [, chosen, , fs] = codexPermissions(false, ['**/.env'], ['/opt/tools', '/clone/.git']);
  assert.equal(chosen, 'default_permissions="coordinator"');
  assert.equal(fs, 'permissions.coordinator.filesystem={":minimal"="read","/opt/tools"="read","/clone/.git"="read",":workspace_roots"={"."="read","**/.env"="deny"}}');
  assert.match(codexPermissions(true, [], [])[3], /":workspace_roots"=\{"\."="write"\}/);
  // to commit it writes to its own branch in the clone, and to nothing that our own git obeys
  assert.match(codexPermissions(true, [], ['/clone/.git'], ['/clone/.git/objects'], ['/clone/.git/worktrees/w/gitdir'])[3], /"\/clone\/\.git"="read","\/clone\/\.git\/objects"="write","\/clone\/\.git\/worktrees\/w\/gitdir"="read",":workspace_roots"/);
});

test('a codex run: what it is started with, its answer, and the usage numbers afterwards', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-'));
  const bin = join(dir, 'codex');
  let answer: any = { rateLimits: { primary: { usedPercent: 7, windowDurationMins: 43200, resetsAt: 9000 } } };
  // stands in for the CLI: writes down its arguments, answers, and serves the usage numbers
  const install = (events: object[], exit = 0) =>
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
if (process.argv[2] === 'app-server') {
  require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.id) console.log(JSON.stringify({ id: m.id, result: m.method === 'initialize' ? {} : ${JSON.stringify(answer)} }));
  });
} else {
  let text = '';
  process.stdin.on('data', (d) => (text += d)).on('end', () => {
    writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args: process.argv.slice(2), text }));
    for (const e of ${JSON.stringify(events)}) console.log(JSON.stringify(e));
    process.exitCode = ${exit};
  });
}
`,
      { mode: 0o755 },
    );
  writeFileSync(join(dir, 'role.md'), 'ROLE');
  const reported: any[] = [];
  const run = () =>
    new CodexRuntime(bin).run({
      name: 'reviewer', cwd: dir, prompt: 'TASK', roleFile: join(dir, 'role.md'), sessionId: null, mcpConfigPath: '', settingsPath: '', permissionMode: 'dontAsk',
      deniedPaths: ['secret/**'], model: 'm1', effort: 'high', maxTurns: 5, logPath: join(dir, 'log.jsonl'), signal: AbortSignal.timeout(20_000), onRateLimit: (i) => reported.push(i),
    });

  install([{ type: 'item.completed', item: { type: 'agent_message', text: 'fine' } }, { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 2 } }]);
  const good = await run();
  assert.deepEqual([good.resultText, good.isError, good.inputTokens], ['fine', false, 10]);
  assert.equal(reported[0].sevenDay.utilization, 0.07);
  const { args, text } = JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8'));
  assert.match(text, /^ROLE[\s\S]*TASK$/);
  assert.ok(!args.includes('--sandbox') && !args.includes('-s'), 'it would replace the permissions');
  assert.ok(args.some((a: string) => a.startsWith('permissions.coordinator.filesystem=') && a.includes('"."="read"') && a.includes('"secret/**"="deny"')));
  assert.ok(args.includes('default_permissions="coordinator"') && args.includes('approval_policy="never"'));
  assert.ok(args.includes('project_doc_fallback_filenames=["CLAUDE.md"]'), 'the project rules reach it');
  assert.ok(args.includes('web_search="disabled"') && args.includes('model_reasoning_effort="high"'));

  // refused with an error that does not say why: the numbers do
  answer = { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 43200, resetsAt: 9000 } } };
  install([{ type: 'turn.failed', error: { message: 'something went wrong' } }], 1);
  const out = await run();
  assert.equal(out.limited, true);
  assert.equal(out.quotaResetAt?.getTime(), 9_000_000);
  const probe = await new CodexRuntime(bin).probe();
  assert.equal(probe.ok, false);
  assert.equal(probe.info?.status, 'rejected');
});

test('how a CLI is connected: installed, signed in, on which plan', async () => {
  const { ClaudeCodeRuntime } = await import('../src/runtimes/claude.ts');
  const dir = mkdtempSync(join(tmpdir(), 'cli-'));
  const cli = (name: string, code: string) => (writeFileSync(join(dir, name), `#!/usr/bin/env node\n${code}`, { mode: 0o755 }), join(dir, name));
  const json = (o: object, exit = 0) => `console.log(${JSON.stringify(JSON.stringify(o))}); process.exitCode = ${exit};`;

  const claude = (code: string) => new ClaudeCodeRuntime(cli('claude', code)).account();
  const can = { code: true, review: true, research: true, search: true, image: false };
  assert.deepEqual(await claude(json({ loggedIn: true, subscriptionType: 'max', email: 'x@example.com' })), { installed: true, loggedIn: true, plan: 'max', can });
  assert.deepEqual(await claude(json({ loggedIn: false }, 1)), { installed: true, loggedIn: false, plan: null, can });
  assert.deepEqual(await claude(`console.log('Signed in');`), { installed: true, loggedIn: true, plan: null, can }, 'an older CLI answers in words');
  assert.deepEqual(await new ClaudeCodeRuntime(join(dir, 'nothing')).account(), { installed: false, loggedIn: false, plan: null, can });

  const codex = await new CodexRuntime(
    cli('codex', `
if (process.argv[2] === 'login') process.exit(0);
require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  const said = { 'account/rateLimits/read': { rateLimits: { planType: 'free', primary: { usedPercent: 7, windowDurationMins: 43200, resetsAt: 9000 } } }, 'modelProvider/capabilities/read': { imageGeneration: false, webSearch: true } };
  if (m.id) console.log(JSON.stringify({ id: m.id, result: said[m.method] ?? {} }));
});`),
  ).account();
  assert.deepEqual([codex.can?.search, codex.can?.image, codex.can?.code], [true, false, true], 'what its plan includes');
  if (process.platform !== 'darwin') assert.equal(codex.held?.can?.code ?? false, false, 'where a project limits its agents, it can commit only inside the macOS sandbox');
  assert.deepEqual([codex.installed, codex.loggedIn, codex.plan, codex.info?.sevenDay?.utilization], [true, true, 'free', 0.07]);
  const out = await new CodexRuntime(cli('codex', 'process.exit(1);')).account();
  assert.deepEqual([out.installed, out.loggedIn, out.plan], [true, false, null]);
});

test('Claude Code with the models of another vendor', async () => {
  const { ClaudeCodeRuntime } = await import('../src/runtimes/claude.ts');
  const dir = mkdtempSync(join(tmpdir(), 'there-'));
  const [bin, seen, role] = ['cli', 'seen', 'role.md'].map((f) => join(dir, f));
  writeFileSync(role, 'role');
  // says what it was asked for, and answers with what stands in the file `says`
  writeFileSync(bin, `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0); }
writeFileSync(${JSON.stringify(seen)}, args[args.indexOf('--model') + 1]);
const error = readFileSync(${JSON.stringify(join(dir, 'says'))}, 'utf8');
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: Boolean(error), result: error || 'ok', total_cost_usd: 1 }));`, { mode: 0o755 });
  const with_ = (env: Record<string, string>) => (writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env })), new ClaudeCodeRuntime(bin, { CLAUDE_CONFIG_DIR: dir }));
  const run = async (claude: InstanceType<typeof ClaudeCodeRuntime>, model: string, says = '') => {
    writeFileSync(join(dir, 'says'), says);
    const out = await claude.run({ name: 'web', cwd: dir, prompt: 'p', roleFile: role, sessionId: null, mcpConfigPath: role, settingsPath: role, permissionMode: 'dontAsk', model, effort: null, maxTurns: 1, logPath: join(dir, 'log'), signal: new AbortController().signal, env: {} });
    return { ...out, asked: readFileSync(seen, 'utf8') };
  };
  const there = { ANTHROPIC_BASE_URL: 'https://open.example.cn/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'k' };

  const mapped = with_({ ...there, ANTHROPIC_DEFAULT_OPUS_MODEL: 'big-1', ANTHROPIC_MODEL: 'all-1' });
  assert.equal((await run(mapped, 'claude-opus-5-6')).asked, 'opus', 'stands for the model that the user has put there');
  assert.equal((await run(mapped, 'claude-sonnet-5-6')).asked, 'all-1', 'the one for everything else');
  assert.equal((await run(mapped, 'their-own')).asked, 'their-own');
  assert.equal((await run(with_(there), 'claude-opus-5-6')).asked, 'claude-opus-5-6', 'their servers have to know');
  assert.equal((await run(mapped, 'opus')).costUsd, undefined, 'the prices of Claude are not theirs');
  const account = await mapped.account();
  assert.deepEqual([account.loggedIn, account.plan, account.at, account.can?.search, account.can?.code], [true, null, 'open.example.cn', false, true]);

  for (const says of ['API Error: Request rejected (429) · 已达到 5 小时的使用上限。', 'API Error: 402 Insufficient Balance']) assert.equal((await run(mapped, 'opus', says)).limited, true, says);
  const refused = await run(mapped, 'opus', 'Failed to authenticate. API Error: 401 invalid api key');
  assert.deepEqual([refused.limited, refused.signedOut, refused.unstarted], [false, true, false]);

  const claude = await run(with_({}), 'claude-opus-5-6', 'API Error: 402 x');
  assert.deepEqual([claude.asked, claude.costUsd, claude.limited, (await with_({}).account()).can?.search], ['claude-opus-5-6', 1, false, true], 'at Anthropic nothing changes');
});

test('the temporary folder of a run is what Claude Code gives its commands', { skip: process.platform === 'win32' }, async () => {
  const { ClaudeCodeRuntime } = await import('../src/runtimes/claude.ts');
  const dir = mkdtempSync(join(tmpdir(), 'temp-'));
  const [bin, role] = ['cli', 'role.md'].map((f) => join(dir, f));
  writeFileSync(role, 'role');
  writeFileSync(bin, `#!/usr/bin/env node\nconsole.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: [process.env.TMPDIR, process.env.CLAUDE_CODE_TMPDIR].join(' ') }));`, { mode: 0o755 });
  const out = await new ClaudeCodeRuntime(bin).run({ name: 'web', cwd: dir, prompt: 'p', roleFile: role, sessionId: null, mcpConfigPath: role, settingsPath: role, permissionMode: 'dontAsk', model: 'opus', effort: null, maxTurns: 1, logPath: join(dir, 'log'), signal: new AbortController().signal, env: { TMPDIR: '/tmp/own' } } as any);
  assert.equal(out.resultText, '/tmp/own /tmp/own');
});

test('a further account: every call of the CLI is pointed at its own directory', async () => {
  const { ClaudeCodeRuntime } = await import('../src/runtimes/claude.ts');
  const dir = mkdtempSync(join(tmpdir(), 'cli-'));
  const seen = join(dir, 'seen');
  const bin = join(dir, 'cli');
  writeFileSync(bin, `#!/usr/bin/env node\nrequire('node:fs').appendFileSync(${JSON.stringify(seen)}, (process.env.CLAUDE_CONFIG_DIR ?? '-') + ' ' + (process.env.CODEX_HOME ?? '-') + '\\n'); process.exit(1);`, { mode: 0o755 });
  const role = join(dir, 'role.md');
  writeFileSync(role, 'role');
  const req: any = { name: 'web', cwd: dir, prompt: 'p', roleFile: role, sessionId: null, mcpConfigPath: role, settingsPath: role, permissionMode: 'dontAsk', model: null, effort: null, maxTurns: 1, logPath: join(dir, 'log'), signal: new AbortController().signal, env: { CLAUDE_CONFIG_DIR: 'project', CODEX_HOME: 'project' } };
  const used = (at: 0 | 1) => { const l = readFileSync(seen, 'utf8').trim().split('\n').map((x) => x.split(' ')[at]); writeFileSync(seen, ''); return [...new Set(l)]; };
  const claude = new ClaudeCodeRuntime(bin, { CLAUDE_CONFIG_DIR: '/a' });
  assert.equal((await claude.run(req)).unstarted, true, 'it ended without a word');
  assert.deepEqual(used(0), ['/a'], 'a project cannot move it');
  await Promise.all([claude.account(), claude.probe(), claude.ask({ size: 'plain', system: 's', prompt: 'p', schema: {} })]);
  assert.deepEqual(used(0), ['/a']);
  const codex = new CodexRuntime(bin, { CODEX_HOME: '/b' });
  assert.equal((await codex.run({ ...req, access: 'full' })).unstarted, true); // on Windows nothing else would start without its sandbox
  assert.deepEqual(used(1), ['/b']);
  await Promise.all([codex.account(), codex.probe(), codex.ask({ size: 'plain', system: 's', prompt: 'p', schema: {} })]);
  assert.deepEqual(used(1), ['/b']);
});
