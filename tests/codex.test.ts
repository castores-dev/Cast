import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { CodexRuntime } from '../src/runtimes/codex.ts';
import type { RunRequest } from '../src/runtimes/types.ts';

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

async function run(o: Partial<RunRequest> = {}) {
  const seen = join(dir, 'seen.json');
  rmSync(seen, { force: true });
  const out = await codex.run({
    name: 'worker', kind: 'code', cwd: dir, prompt: 'THE TASK', roleFile: join(dir, 'role.md'), sessionId: null, mcpConfigPath: '', settingsPath: '',
    permissionMode: 'acceptEdits', model: 'small', effort: 'low', maxTurns: 9, logPath: join(dir, 'run.jsonl'), env: { SEEN: seen }, signal: new AbortController().signal, ...o,
  });
  const { args, prompt, token } = JSON.parse(readFileSync(seen, 'utf8')) as { args: string[]; prompt: string; token: string | null };
  const rights = args.find((a) => a.startsWith('permissions.coordinator.filesystem='))!; // names what this machine has installed
  return { out, prompt, token, rights, args: args.map((a) => (a === rights ? 'RIGHTS' : a)) };
}
const standing = (o: Partial<RunRequest> = {}) =>
  run({ name: 'director', kind: undefined, token: TOKEN, toolsUrl: URL_OF_TOOLS, permissionMode: 'dontAsk', autocompactTokens: 250000, ...o });

const FENCE = [
  '--disable', 'apps', '--disable', 'browser_use', '--disable', 'computer_use', '--web-search', 'disabled', '-c', 'project_doc_fallback_filenames=["CLAUDE.md"]',
  '-c', 'default_permissions="coordinator"', '-c', 'RIGHTS', ...(process.platform === 'win32' ? ['-c', 'windows.sandbox="mxc"'] : []), '-c', 'approval_policy="never"',
];
const TEAM = [
  '-c', `mcp_servers.coord={url="${URL_OF_TOOLS}",bearer_token_env_var="CASTORES_TOKEN",default_tools_approval_mode="approve",tool_timeout_sec=600,required=true}`,
  '-c', 'shell_environment_policy.filters={"CASTORES_TOKEN"="exclude"}', '-c', 'model_auto_compact_token_limit=250000',
];

test('a worker runs once: no session, no tools of the team, no token', async () => {
  const { out, args, prompt, token, rights } = await run({ autocompactTokens: 250000, outputSchemaPath: '/schema.json' });
  assert.deepEqual(args, ['exec', '--json', '--ephemeral', '--ignore-user-config', '--no-subagents', '--skip-git-repo-check', '-C', dir, ...FENCE, '-m', 'small', '--effort', 'low', '--output-schema', '/schema.json', '-']);
  assert.match(rights, /":workspace_roots"=\{"\."="write","\*\*\/\.env"="deny"/);
  assert.doesNotMatch(rights, /slash_tmp/);
  assert.deepEqual([prompt, token], ['THE ROLE\n\n---\n\nTHE TASK', null]);
  assert.deepEqual([out.resultText, out.isError, out.inputTokens, out.outputTokens, out.contextTokens], ['done', false, 8000, 30, undefined]);
});

test('an agent of the team has a session that goes on, with the tools of the team', async () => {
  const first = await standing();
  assert.deepEqual(first.args, ['exec', '--json', '--ignore-user-config', '--no-subagents', '--skip-git-repo-check', '-C', dir, ...FENCE, ...TEAM, '-m', 'small', '--effort', 'low', '-']);
  assert.match(first.rights, /":slash_tmp"="read".*":workspace_roots"=\{"\."="read"/, 'the main agent writes nowhere');
  assert.equal(first.prompt, 'THE ROLE\n\n---\n\nTHE TASK');
  assert.deepEqual([first.out.isError, first.out.inputTokens, first.out.outputTokens, first.out.contextTokens], [false, 8000, 30, 5010]);

  const { out, args, prompt } = await standing({ sessionId: first.out.sessionId, prompt: 'GO ON' });
  assert.deepEqual(args, ['exec', '--json', '--ignore-user-config', '--skip-git-repo-check', '-C', dir, ...FENCE, ...TEAM, '-m', 'small', '--effort', 'low', 'resume', first.out.sessionId, '-']);
  assert.equal(prompt, 'GO ON', 'the role is in the session already');
  assert.equal(out.sessionId, first.out.sessionId);
  assert.deepEqual([out.inputTokens, out.outputTokens, out.contextTokens], [8000, 30, 5010], 'the numbers of this run, not of the whole session');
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

test('on Windows it is left alone where its sandbox would not keep to the rules', { skip: process.platform === 'win32' ? false : 'Windows only' }, async () => {
  const { installed, loggedIn, trouble } = await new CodexRuntime(join(dir, 'codex.mjs'), { CODEX_HOME: join(dir, 'home'), NO_SANDBOX: '1' }).account();
  assert.deepEqual([installed, loggedIn], [true, false]);
  assert.match(trouble!, /Windows 11/);
});

test('whoever is stopped before it begins does not go on', async () => {
  const out = await codex.run({
    name: 'worker', kind: 'code', cwd: dir, prompt: 'THE TASK', roleFile: join(dir, 'role.md'), sessionId: null, mcpConfigPath: '', settingsPath: '',
    permissionMode: 'acceptEdits', model: null, effort: null, maxTurns: 9, logPath: join(dir, 'stopped.jsonl'), env: { SEEN: join(dir, 'never.json') }, signal: AbortSignal.abort(),
  });
  assert.deepEqual([out.isError, out.error], [true, 'killed (timeout or pause)']);
});
