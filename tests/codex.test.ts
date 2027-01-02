import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setupIn, signIns } from '../src/runtimes/codex-windows.ts';
import { codexPermissions, CodexRuntime } from '../src/runtimes/codex.ts';
import type { RunRequest } from '../src/runtimes/types.ts';
import { waitFor } from './helpers.ts';

// How codex is called and what is made of its answers; tests/codex-agent.mjs plays the CLI.
const TOKEN = 'the-token-of-the-agent';
const URL_OF_TOOLS = 'http://127.0.0.1:4000/mcp';
let dir: string;
let codex: CodexRuntime;

before(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'codex-')));
  const bin = join(dir, 'codex.mjs');
  copyFileSync(new URL('./codex-agent.mjs', import.meta.url), bin);
  chmodSync(bin, 0o755);
  writeFileSync(join(dir, 'role.md'), 'THE ROLE');
  codex = new CodexRuntime(bin, { CODEX_HOME: join(dir, 'home') });
});
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

async function run(o: Partial<RunRequest> = {}, runtime = codex) {
  const seen = join(dir, 'seen.json');
  rmSync(seen, { force: true });
  const out = await runtime.run({
    name: 'worker', kind: 'code', cwd: dir, prompt: 'THE TASK', roleFile: join(dir, 'role.md'), sessionId: null, mcpConfigPath: '', settingsPath: '',
    permissionMode: 'acceptEdits', model: 'small', effort: 'low', maxTurns: 9, logPath: join(dir, 'run.jsonl'), env: { SEEN: seen }, signal: new AbortController().signal, ...o,
  });
  const { args, prompt, token, home, temp } = JSON.parse(readFileSync(seen, 'utf8')) as { args: string[]; prompt: string; token: string | null; home: string | null; temp: string | null };
  const rights = args.find((a) => a.startsWith('permissions.coordinator.filesystem='))!; // names what this machine has installed
  return { out, prompt, token, home, temp, rights, args: args.map((a) => (a === rights ? 'RIGHTS' : a)) };
}
const standing = (o: Partial<RunRequest> = {}) =>
  run({ name: 'director', kind: undefined, token: TOKEN, toolsUrl: URL_OF_TOOLS, permissionMode: 'dontAsk', autocompactTokens: 250000, ...o });

const FENCE = [
  '--disable', 'apps', '--disable', 'browser_use', '--disable', 'computer_use', '-c', 'web_search="disabled"', '-c', 'project_doc_fallback_filenames=["CLAUDE.md"]',
  '-c', 'default_permissions="coordinator"', '-c', 'RIGHTS', ...(process.platform === 'win32' ? ['-c', 'windows.sandbox="mxc"'] : []), '-c', 'approval_policy="never"',
];
const TEAM = [
  '-c', `mcp_servers.coord={url="${URL_OF_TOOLS}",bearer_token_env_var="CASTORES_TOKEN",default_tools_approval_mode="approve",tool_timeout_sec=600,required=true}`,
  '-c', 'shell_environment_policy.filters={"CASTORES_TOKEN"="exclude"}', '-c', 'model_auto_compact_token_limit=250000',
];

test('a worker runs once: no session, no tools of the team, no token', async () => {
  const { out, args, prompt, token, rights } = await run({ autocompactTokens: 250000, outputSchemaPath: '/schema.json' });
  assert.deepEqual(args, ['exec', '--json', '--ephemeral', '--ignore-user-config', '-c', 'agents.enabled=false', '--skip-git-repo-check', '-C', dir, ...FENCE, '-m', 'small', '-c', 'model_reasoning_effort="low"', '--output-schema', '/schema.json', '-']);
  assert.match(rights, /":workspace_roots"=\{"\."="write","\*\*\/\.env"="deny"/);
  assert.doesNotMatch(rights, /slash_tmp/);
  assert.deepEqual([prompt, token], ['THE ROLE\n\n---\n\nTHE TASK', null]);
  assert.deepEqual([out.resultText, out.isError, out.inputTokens, out.outputTokens, out.contextTokens], ['done', false, 8000, 30, undefined]);
});

test('an agent of the team has a session that goes on, with the tools of the team', async () => {
  const first = await standing();
  assert.deepEqual(first.args, ['exec', '--json', '--ignore-user-config', '-c', 'agents.enabled=false', '--skip-git-repo-check', '-C', dir, ...FENCE, ...TEAM, '-m', 'small', '-c', 'model_reasoning_effort="low"', '-']);
  assert.match(first.rights, /":slash_tmp"="read".*":workspace_roots"=\{"\."="read"/, 'the main agent writes nowhere');
  assert.equal(first.prompt, 'THE ROLE\n\n---\n\nTHE TASK');
  assert.deepEqual([first.out.isError, first.out.inputTokens, first.out.outputTokens, first.out.contextTokens], [false, 8000, 30, 5010]);

  const { out, args, prompt } = await standing({ sessionId: first.out.sessionId, prompt: 'GO ON' });
  assert.deepEqual(args, ['exec', '--json', '--ignore-user-config', '-c', 'agents.enabled=false', '--skip-git-repo-check', '-C', dir, ...FENCE, ...TEAM, '-m', 'small', '-c', 'model_reasoning_effort="low"', 'resume', first.out.sessionId, '-']);
  assert.equal(prompt, 'GO ON', 'the role is in the session already');
  assert.equal(out.sessionId, first.out.sessionId);
  assert.deepEqual([out.inputTokens, out.outputTokens, out.contextTokens], [8000, 30, 5010], 'the numbers of this run, not of the whole session');
});

test('a project without limits has it in no sandbox, online, and free to write', async () => {
  for (const o of [{}, { kind: 'review', permissionMode: 'dontAsk' }, { kind: 'search', permissionMode: 'dontAsk' }] as Partial<RunRequest>[]) {
    const { args } = await run({ access: 'full', ...o }).catch((e) => assert.fail(e));
    assert.equal(args[args.indexOf('--sandbox') + 1], 'danger-full-access');
    assert.ok(args.includes('web_search="live"'));
    assert.ok(!args.some((a) => /^(default_permissions|windows\.sandbox)=/.test(a)) && !args.includes('shell_tool'));
    assert.ok(args.includes('approval_policy="never"'), 'nobody is there to be asked');
  }
});

test('a run may write to the temporary folder that it is given, and a review to nothing else of its own', { skip: process.platform === 'win32' }, async () => {
  const env = { SEEN: join(dir, 'seen.json'), TMPDIR: '/tmp/own' };
  for (const permissionMode of ['acceptEdits', 'dontAsk'] as const) assert.match((await run({ permissionMode, env })).rights, /"\/tmp\/own"="write"/);
  assert.match((await run({ permissionMode: 'dontAsk', env })).rights, /":workspace_roots"=\{"\."="read"/);
  assert.doesNotMatch((await run()).rights, /\/tmp\/own/);
});

test('this project only: any command and the network, and on macOS no file outside of it', async () => {
  const room = { cache: join(dir, 'cache'), read: [join(dir, 'others')] };
  const { args, rights } = await run({ access: 'project', room });
  assert.ok(args.includes('web_search="live"') && !args.includes('shell_tool'));
  if (process.platform === 'darwin') {
    assert.ok(args.includes('permissions.coordinator.network={enabled=true}') && args.includes('default_permissions="coordinator"') && !args.includes('--sandbox'));
    assert.match(rights, new RegExp(`"${room.read[0]}"="read".*"${room.cache}"="write".*"\\*\\*/\\.env"="deny"`));
  } else assert.equal(args[args.indexOf('--sandbox') + 1], 'danger-full-access', 'its sandbox would keep the run from committing');
  const search = (await run({ access: 'project', room, kind: 'search', permissionMode: 'dontAsk' })).args;
  assert.ok(search.includes('shell_tool') && !search.some((a) => a.startsWith('permissions.coordinator.network')), 'whoever reads web pages runs nothing');
});

// What `codex exec` has taken since 0.160.0 at the latest. A flag that the installed version does not know ends the run.
const LONG_KNOWN = ['--json', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--disable', '--sandbox', '--output-schema', '-i', '-C', '-c', '-m', '-'];
test('an older version is started with nothing that it does not know', async () => {
  const all = [await run({ outputSchemaPath: '/schema.json', images: ['/a.png'], skillsOff: ['x'] }), await run({ access: 'full', kind: 'search' }), await standing(), await run({ kind: 'search' })];
  for (const { args } of all) assert.deepEqual(args.filter((a) => a.startsWith('-') && !LONG_KNOWN.includes(a)), []);
});

test('a newer one gets the flags it lists, as it advises', async () => {
  const bin = join(dir, 'newer.mjs');
  copyFileSync(new URL('./codex-agent.mjs', import.meta.url), bin);
  chmodSync(bin, 0o755);
  writeFileSync(`${bin}.help`, '  -c, --config <key=value>\n      --web-search <MODE>\n      --no-subagents\n      --effort <LEVEL>\n');
  const newer = new CodexRuntime(bin, { CODEX_HOME: join(dir, 'home') });
  const { args, out } = await run({ token: TOKEN, toolsUrl: URL_OF_TOOLS }, newer);
  assert.deepEqual([args[args.indexOf('--web-search') + 1], args[args.indexOf('--effort') + 1], args.includes('--no-subagents')], ['disabled', 'low', true]);
  assert.ok(!args.some((a) => /^(web_search|model_reasoning_effort|agents\.enabled)=/.test(a)));
  const again = await run({ token: TOKEN, toolsUrl: URL_OF_TOOLS, sessionId: out.sessionId }, newer);
  assert.ok(!again.args.includes('--no-subagents'), 'the session keeps it, and codex refuses to be told again');

  // one that only mentions a flag does not take it
  writeFileSync(`${bin}.help`, 'Use --model and --effort to update those defaults.\n');
  const mentions = new CodexRuntime(join(dir, 'mentions.mjs'), { CODEX_HOME: join(dir, 'home') });
  copyFileSync(bin, join(dir, 'mentions.mjs'));
  copyFileSync(`${bin}.help`, join(dir, 'mentions.mjs.help'));
  assert.ok(!(await run({}, mentions)).args.includes('--effort'));
});

test('the token goes by the environment, never by the command line or into the log', async () => {
  const { args, token } = await standing();
  assert.equal(token, TOKEN);
  assert.ok(![...args, readFileSync(join(dir, 'run.jsonl'), 'utf8')].some((s) => s.includes(TOKEN)));
});

test('a lead writes in its worktree', async () => {
  const { rights } = await standing({ permissionMode: 'acceptEdits' });
  assert.match(rights, /":workspace_roots"=\{"\."="write"/);
});

test('a session that is gone is reported as lost', async () => {
  const { out } = await standing({ sessionId: '01a2ca56-0000-7000-8000-000000000429' });
  assert.deepEqual([out.isError, out.sessionLost, out.limited], [true, true, undefined]);
  await assert.rejects(standing({ sessionId: 'ses_of_another_vendor' }), /ENOENT/, 'codex is not even started: it would begin a new session');
  const other = await codex.run({ sessionId: 'ses_of_another_vendor' } as RunRequest);
  assert.deepEqual([other.isError, other.sessionLost], [true, true]);
});

test('pictures go along, before a flag that ends their list', async () => {
  const { args } = await standing({ images: ['/a.png', '/b.png'] });
  assert.deepEqual(args.slice(0, 5), ['exec', '-i', '/a.png', '/b.png', '--json']);
});

test('a connection that came back is no error, a limit is one', async () => {
  const { out } = await standing({ prompt: 'BREAK' });
  assert.deepEqual([out.isError, out.error, out.resultText], [false, undefined, 'done']);
  const full = await standing({ prompt: 'LIMIT' });
  assert.deepEqual([full.out.isError, full.out.limited, full.out.error], [true, true, 'You have hit your usage limit.']);
});

test('codex says that it can carry an agent of the team and look at pictures', async () => {
  const { loggedIn, plan, standing, sees } = await codex.account();
  assert.deepEqual({ loggedIn, plan, standing, sees }, { loggedIn: true, plan: 'free', standing: true, sees: true });
});

test('a sandbox that opens the whole disk is told what stays shut, and only what is there', () => {
  const home = join(dir, 'signed-in');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'auth.json'), '{}');
  assert.ok(signIns(home).includes(join(home, 'auth.json')));
  assert.ok(signIns(home).every((f) => existsSync(f)), 'codex would make a folder of any other');
  const [, , , rights, ...rest] = codexPermissions(false, ['**/.env'], ['/skill'], [], [], 'elevated', ['/auth.json']);
  assert.equal(rights, 'permissions.coordinator.filesystem={":root"="read","/auth.json"="deny","/skill"="read",":workspace_roots"={"."="read","**/.env"="deny"}}');
  assert.deepEqual(rest, ['-c', 'windows.sandbox="elevated"']);
});

const ON_WINDOWS = { skip: process.platform === 'win32' ? false : 'Windows only' };
const setUp = (home: string, version = 5) => {
  for (const [d, f, text] of [['.sandbox', 'setup_marker.json', JSON.stringify({ version, proxy_ports: [7890] })], ['.sandbox-secrets', 'sandbox_users.json', '{}']]) {
    mkdirSync(join(home, d), { recursive: true });
    writeFileSync(join(home, d, f), text);
  }
};

test('a setup of its sandbox counts when it is whole and not of an earlier kind', () => {
  const home = join(dir, 'set-up');
  assert.equal(setupIn(home), null);
  setUp(home, 4);
  assert.equal(setupIn(home), null);
  setUp(home);
  assert.deepEqual(setupIn(home)?.proxy_ports, [7890]);
  rmSync(join(home, '.sandbox-secrets'), { recursive: true });
  assert.equal(setupIn(home), null);
});

test('on Windows it is left alone until something keeps it to the project, and says what to do', ON_WINDOWS, async () => {
  const was = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(dir, 'bare');
  process.env.NO_SANDBOX = 'mxc';
  try {
    const bin = join(dir, 'codex.mjs');
    const { installed, loggedIn, held } = await new CodexRuntime(bin).account();
    assert.deepEqual([installed, loggedIn], [true, true], 'a project without limits can use it');
    assert.ok(held?.trouble);
    assert.match(held.fix!, /run codex:sandbox$/);
    await assert.rejects(run({}, new CodexRuntime(bin)), /ENOENT/, 'it is not even started');
    assert.equal((await run({ access: 'full' }, new CodexRuntime(bin))).out.resultText, 'done');
    for (const kind of ['code', 'search'] as const) {
      const { out, args } = await run({ access: 'project', kind, room: { cache: join(dir, 'cache'), read: [] } }, new CodexRuntime(bin));
      assert.deepEqual([out.resultText, args.includes('danger-full-access'), args.includes('shell_tool')], ['done', true, kind === 'search'], 'no command in a search');
    }

    const second = await new CodexRuntime(bin, { CODEX_HOME: join(dir, 'second') }).account();
    assert.deepEqual([Boolean(second.held?.trouble), second.held?.fix], [true, undefined], 'a second setup would take the first one away');
  } finally {
    delete process.env.NO_SANDBOX;
    if (was === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = was;
  }
});

test('before Windows 11 24H2 its own sandbox is used once it has been set up, without the home directory', ON_WINDOWS, async () => {
  const home = join(dir, 'windows-10');
  setUp(home);
  const old = new CodexRuntime(join(dir, 'codex.mjs'), { CODEX_HOME: home, NO_SANDBOX: 'mxc' });
  const { loggedIn, held } = await old.account();
  assert.deepEqual([loggedIn, held], [true, { listed: true, can: { code: false } }], 'held in it writes no code');
  const seen = await run({}, old);
  assert.match(seen.rights, /\{":root"="read".*":workspace_roots"=\{"\."="write","\*\*\/\.env"="deny"/);
  assert.ok(seen.args.includes('windows.sandbox="elevated"'));
  const without = [...seen.args.find((a) => a.startsWith('shell_environment_policy.filters='))!.matchAll(/"(\w+)"="exclude"/g)].map((m) => m[1].toLowerCase());
  assert.ok(without.includes('https_proxy'));
  assert.equal(new Set(without).size, without.length, 'codex refuses a name that it gets twice, whatever its case');
  assert.notEqual(seen.home, process.env.USERPROFILE);
  assert.deepEqual(readdirSync(seen.home!), []);
  assert.match(seen.temp!, /castores-run-/);
  assert.ok(seen.rights.includes(`${JSON.stringify(seen.temp)}="write"`), 'tests write temporary files');
  await waitFor(async () => !existsSync(seen.temp!), 'the temporary folder goes with the run');
});

test('whoever is stopped before it begins does not go on', async () => {
  const out = await codex.run({
    name: 'worker', kind: 'code', cwd: dir, prompt: 'THE TASK', roleFile: join(dir, 'role.md'), sessionId: null, mcpConfigPath: '', settingsPath: '',
    permissionMode: 'acceptEdits', model: null, effort: null, maxTurns: 9, logPath: join(dir, 'stopped.jsonl'), env: { SEEN: join(dir, 'never.json') }, signal: AbortSignal.abort(),
  });
  assert.deepEqual([out.isError, out.error], [true, 'killed (timeout or pause)']);
});

test('a plain question: nothing to run commands with, no session, the answer out of the last message', async () => {
  process.env.SEEN = join(dir, 'asked.json'); // a question has no environment of its own
  try {
    const ask = (prompt: string, size: 'small' | 'plain' = 'small') => codex.ask({ size, system: 'SYSTEM', prompt, schema: { type: 'object', required: ['n'] } });
    assert.deepEqual(await ask('QUESTION'), { data: { n: 7 }, error: undefined, costUsd: 0 });
    const { args, prompt } = JSON.parse(readFileSync(process.env.SEEN, 'utf8'));
    assert.ok(args.includes('--ephemeral') && args.some((a: string, i: number) => a === 'shell_tool' && args[i - 1] === '--disable'));
    assert.equal(args[args.indexOf('-m') + 1], 'gpt-6-luna');
    assert.match(prompt, /^SYSTEM[\s\S]+"required":\["n"\][\s\S]+QUESTION$/);
    assert.deepEqual((await ask('QUESTION BREAK')).data, { n: 7 }, 'a connection that came back');
    await ask('QUESTION', 'plain');
    assert.ok(!JSON.parse(readFileSync(process.env.SEEN, 'utf8')).args.includes('-m'), 'the model that Codex takes by itself');
    assert.match((await ask('LIMIT')).error!, /usage limit/);
    assert.match((await ask('something else')).error!, /no answer: done/);
  } finally {
    delete process.env.SEEN;
  }
});
