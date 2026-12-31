import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { nowIn } from '../src/progress.ts';
import { condenseLog } from '../src/runlog.ts';
import { AcpRuntime, answerTo } from '../src/runtimes/acp.ts';
import { NoProgram, programOf } from '../src/runtimes/program.ts';
import type { RunRequest } from '../src/runtimes/types.ts';

// The whole way: a tool that is a script on Node, in the real sandbox. tests/acp-agent.mjs plays the tool.
const skip = process.platform === 'darwin' ? false : 'macOS only';
let dir: string;
let tool: string;
let tree: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });

before(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'acp-')));
  mkdirSync(join(dir, 'tool'));
  tool = join(dir, 'tool', 'sometool');
  copyFileSync(new URL('./acp-agent.mjs', import.meta.url), tool);
  chmodSync(tool, 0o755);
  writeFileSync(join(dir, 'tool', 'package.json'), '{"type":"module"}');
  const repo = join(dir, 'repo');
  tree = join(dir, 'tree');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'hello\n');
  writeFileSync(join(repo, 'AGENTS.md'), 'PROJECT RULE\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'one');
  git(repo, 'worktree', 'add', '-q', '-b', 'coord/web-w1', tree);
  writeFileSync(join(tree, '.env'), 'SECRET=1\n');
  writeFileSync(join(dir, 'role.md'), 'THE ROLE');
});
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const runtime = (mode: string) => new AcpRuntime([tool, mode], join(dir, 'home'));
const run = (mode: string, o: Partial<RunRequest> = {}) => {
  const logPath = join(dir, `${mode}.jsonl`);
  return runtime(mode).run({
    name: 'worker', kind: 'code', cwd: tree, prompt: 'THE TASK', roleFile: join(dir, 'role.md'), sessionId: null, mcpConfigPath: '', settingsPath: '',
    permissionMode: 'acceptEdits', model: null, effort: null, maxTurns: 9, logPath, signal: new AbortController().signal, ...o,
  });
};

test('a tool that speaks ACP does a task: with its own home, in its worktree, and nothing else', { skip }, async () => {
  process.env.OTHER_API_KEY = 'SECRET';
  const out = await run('work', { model: 'big', effort: 'high' }).finally(() => delete process.env.OTHER_API_KEY);
  assert.equal(out.error, undefined);
  const seen = JSON.parse(out.resultText!);
  assert.match(seen.prompt, /PROJECT RULE[\s\S]*sandbox[\s\S]*THE ROLE[\s\S]*THE TASK/);
  assert.deepEqual(
    [seen.model, seen.a, seen.env, seen.home, seen.homeOfCommand, seen.key, seen.edit, seen.fetch, seen.commit],
    ['big', 'hello', 'refused: EPERM', 'written', 'refused: 1', 'none', 'yes', 'no', 'done'],
  );
  assert.match(git(tree, 'log', '--oneline', 'coord/web-w1'), /b\n/);
  assert.deepEqual([out.contextTokens, out.costUsd, out.isError], [1234, 0.5, false]);

  // the page and the lead read the log as they do anybody else's
  const log = join(dir, 'work.jsonl');
  assert.deepEqual(nowIn(log), { step: { kind: 'write', what: '' }, plan: { done: 1, total: 2 } });
  assert.match(condenseLog(log).join('\n'), /Let me look\.[\s\S]*→ read Read a\.txt/);
  assert.deepEqual(readdirSync(tmpdir()).filter((f) => /^castores-(run|cli)-/.test(f) && existsSync(join(tmpdir(), f, 'bin', 'node'))), [], 'no copy of node stays behind');
});

test('a read-only run changes nothing, whatever the tool tries', { skip }, async () => {
  const before = git(tree, 'rev-parse', 'HEAD');
  rmSync(join(tree, 'b.txt'));
  const seen = JSON.parse((await run('work', { permissionMode: 'dontAsk', kind: 'research' })).resultText!);
  assert.deepEqual([seen.edit, seen.commit], ['no', 'refused: EPERM']);
  assert.equal(git(tree, 'rev-parse', 'HEAD'), before);
  git(tree, 'checkout', '-q', '--', 'b.txt');
});

test('only a search goes online, and a search that looked nothing up is none', { skip }, async () => {
  const empty = join(dir, 'empty');
  mkdirSync(empty);
  const search = { kind: 'search' as const, cwd: empty, permissionMode: 'dontAsk' as const };
  const found = await run('search', search);
  assert.deepEqual([found.resultText, found.cannot], ['{"status":"done","summary":"looked it up, no to commands"}', undefined]);
  assert.equal((await run('guess', search)).cannot, true);
  const strayed = await run('stray');
  assert.deepEqual([strayed.isError, strayed.limited ?? false], [true, false]);
  assert.match(strayed.error!, /went online/);
});

test('pictures come out of its answer or out of the files it wrote', { skip }, async () => {
  const { pictures } = await run('picture', { kind: 'image', permissionMode: 'dontAsk' });
  assert.equal(pictures?.length, 2);
  for (const f of pictures!) assert.equal(readFileSync(f).toString('latin1', 1, 4), 'PNG');
});

test('how it ends: limit, no sign-in, too many turns, a crash, being stopped', { skip }, async () => {
  const [limit, out, long, crash, newer] = await Promise.all(['limit', 'signed-out', 'long', 'crash', 'new-protocol'].map((m) => run(m)));
  assert.deepEqual([limit.limited, limit.signedOut, limit.isError], [true, false, true]);
  assert.deepEqual([out.limited, out.signedOut, out.isError], [false, true, true]);
  assert.equal(long.hitTurnLimit, true);
  assert.match(crash.error!, /ended \(3\): out of cheese/);
  assert.match(newer.error!, /version 2 of the protocol/);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1500);
  const killed = await run('hang', { signal: stop.signal });
  assert.deepEqual([killed.isError, killed.error, killed.limited], [true, 'killed (timeout or pause)', false]);
});

test('whether it is there and signed in, without a call to a model', { skip }, async () => {
  assert.deepEqual(await runtime('hang').account(), { installed: true, loggedIn: true, plan: null });
  assert.deepEqual(await runtime('signed-out').account(), { installed: true, loggedIn: false, plan: null });
  assert.deepEqual(await new AcpRuntime(['no-such-tool-here'], join(dir, 'home')).account(), { installed: false, loggedIn: false, plan: null });
  assert.match((await runtime('new-protocol').account()).trouble!, /version 2/);
  assert.deepEqual(await runtime('guess').probe(), { ok: true, error: undefined });
  assert.match((await runtime('limit').probe()).error!, /premium requests/);
});

test('which program a command starts', () => {
  const own = (n: string) => (mkdirSync(join(dir, n)), join(dir, n));
  const script = programOf(tool, own('o1'));
  assert.deepEqual([script.bin.startsWith(join(dir, 'o1', 'bin')), script.args, script.pack], [true, [tool], join(dir, 'tool')]);
  assert.throws(() => programOf('no-such-tool-here', own('o2')), (e: any) => e instanceof NoProgram && !e.installed);
  const sh = join(dir, 'wrapper');
  writeFileSync(sh, '#!/bin/sh\nexec sometool "$@"\n', { mode: 0o755 });
  assert.throws(() => programOf(sh, own('o3')), /shell script/);
  // a package.json in the home directory does not open all of it
  assert.ok(![script.pack, ...script.readable].includes(homedir()));
});

test('what a run is allowed to do when the tool asks', () => {
  const options = [{ optionId: 'a', kind: 'allow_always' }, { optionId: 'r', kind: 'reject_once' }];
  const ask = (kind: string, may: object) => (answerTo(kind, options, { write: false, online: false, commands: true, ...may }) as any).outcome.optionId;
  assert.deepEqual([ask('edit', {}), ask('edit', { write: true }), ask('fetch', {}), ask('fetch', { online: true }), ask('execute', { commands: false }), ask('read', {})], ['r', 'a', 'r', 'a', 'r', 'a']);
  assert.deepEqual(answerTo('edit', [options[0]], { write: false, online: false, commands: true }), { outcome: { outcome: 'cancelled' } });
});
