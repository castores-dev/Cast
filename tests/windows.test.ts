import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setupEnv, waitFor } from './helpers.ts';

const dir = setupEnv();
const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { behind, programOf, start, stop } = await import('../src/runtimes/start.ts');
const { agentEnv } = await import('../src/runtimes/env.ts');
const { ruleFor } = await import('../src/scheduler.ts');
const { ownOpened } = await import('../src/own-skills.ts');
const { foldersIn, addFolder, shortPath } = await import('../src/new-project.ts');
const { move, clear } = await import('../src/files.ts');
const { runValue } = await import('../scripts/windows/background.ts');

const windows = process.platform === 'win32';
const only = { skip: windows ? false : 'Windows only' };
const inCi = { skip: windows && process.env.CI ? false : 'changes what this user starts at logon: only on a machine that is thrown away' };

// as npm writes them
const shim = (target: string, node = true) => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n${node
  ? `\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`
  : `"%dp0%\\${target}"   %*\r\n`}`;

test('a program behind a .cmd file of npm is found, so that it can be started without cmd.exe', () => {
  const at = join(dir, 'npm');
  const cmd = join(at, 'codex.cmd');
  assert.deepEqual(behind(cmd, shim('node_modules\\@openai\\codex\\bin\\codex.js')), [process.execPath, join(at, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')]);
  assert.deepEqual(behind(cmd, shim('node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe', false)), [join(at, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')]);
  assert.deepEqual(behind(cmd, '@"%~dp0\\..\\global\\5\\node_modules\\x\\cli.mjs" %*'), [process.execPath, join(dir, 'global', '5', 'node_modules', 'x', 'cli.mjs')], 'as pnpm writes them');
  assert.equal(behind(cmd, '@echo off\r\necho something else %*'), null);
  assert.equal(behind(cmd, shim('node_modules\\x\\run.sh', false)), null, 'nothing that Windows could start');
});

test('it is looked for in the order of the PATH; what is not there stays as it is', () => {
  const [one, two] = ['one', 'two'].map((d) => join(dir, 'path', d));
  mkdirSync(join(two, 'node_modules', 'tool'), { recursive: true });
  mkdirSync(one, { recursive: true });
  writeFileSync(join(two, 'tool.cmd'), shim('node_modules\\tool\\cli.js'));
  const path = [one, two].join(windows ? ';' : ':');
  assert.deepEqual(programOf('tool', path), ['tool'], 'what the .cmd file names is not there');
  writeFileSync(join(two, 'node_modules', 'tool', 'cli.js'), '');
  assert.deepEqual(programOf('tool', path), [process.execPath, join(two, 'node_modules', 'tool', 'cli.js')]);
  writeFileSync(join(one, 'tool.exe'), '');
  assert.deepEqual(programOf('tool', path), ['tool'], 'a real program comes first and needs no help');
  assert.deepEqual(programOf('nowhere', path), ['nowhere']);
});

test('every argument arrives as it was given, and stopping takes the whole tree along', only, async () => {
  const at = join(dir, 'bin with a space');
  mkdirSync(join(at, 'node_modules', 'echo'), { recursive: true });
  writeFileSync(join(at, 'echo-args.cmd'), shim('node_modules\\echo\\cli.js'));
  writeFileSync(join(at, 'node_modules', 'echo', 'cli.js'), `if (process.argv[2] === 'wait') { const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000); } else console.log(JSON.stringify(process.argv.slice(2)));`);
  const args = ['两行\n第二行', '{"a":"b c","d":["%PATH%"]}', 'x & y | z > w ^ (q)', 'C:\\Users\\张三\\', '', '--flag="v"', '!x!'];
  let out = '';
  const child = start(join(at, 'echo-args.cmd'), args, { stdio: ['ignore', 'pipe', 'inherit'] });
  child.stdout!.setEncoding('utf8').on('data', (d) => (out += d));
  await new Promise((r) => child.on('close', r));
  assert.deepEqual(JSON.parse(out), args);

  const tree = start(join(at, 'echo-args'), ['wait'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const below = await new Promise<number>((r) => tree.stdout!.once('data', (d) => r(Number(String(d)))));
  const alive = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };
  assert.ok(alive(below));
  stop(tree);
  await waitFor(async () => !alive(below), 'what it had started to end');
  stop(tree); // twice does no harm
});

test('the agents use Bash on Windows, too: what they may run is written down for that', () => {
  const env = agentEnv({}, { CLAUDE_CODE_GIT_BASH_PATH: 'D:\\Git\\bin\\bash.exe', CLAUDE_CODE_SESSION: 'x' });
  assert.equal(env.CLAUDE_CODE_GIT_BASH_PATH, 'D:\\Git\\bin\\bash.exe');
  assert.equal(env.CLAUDE_CODE_SESSION, undefined);
  assert.equal(env.CLAUDE_CODE_USE_POWERSHELL_TOOL, windows ? '0' : undefined);
});

test('paths as the permission rules want them, from either kind of computer', () => {
  assert.equal(ruleFor('/Users/me/.castores'), '//Users/me/.castores');
  assert.equal(ruleFor('C:\\Users\\张三\\.castores'), '//c/Users/张三/.castores');
});

test('a skill that was opened counts, however its path was written', () => {
  const path = 'C:\\Users\\me\\.codex\\skills\\tidy\\SKILL.md';
  const step = (touched: string) => [{ name: 'Read', asked: '', touches: [touched], got: null, failed: false }];
  assert.deepEqual(ownOpened(step(path), [{ name: 'tidy', path }]), ['tidy']);
  assert.deepEqual(ownOpened(step('C:/Users/me/.codex/skills/tidy/SKILL.md'), [{ name: 'tidy', path }]), ['tidy']);
  assert.deepEqual(ownOpened(step('C:/Users/me/.codex/skills/tidy-up/SKILL.md'), [{ name: 'tidy', path }]), []);
});

test('the folders: from the home directory up to the drives', only, () => {
  const home = foldersIn('');
  assert.equal(home.shown, '~');
  let at = home;
  for (let i = 0; i < 20 && at.up && at.up !== '/'; i++) at = foldersIn(at.up);
  assert.match(at.at, /^[A-Z]:\\$/);
  assert.equal(at.up, '/');
  const drives = foldersIn('/');
  assert.ok(drives.folders.some((f) => f.path.toLowerCase() === at.at.toLowerCase()));
  assert.deepEqual([drives.up, drives.shown], [null, '']);
  assert.throws(() => addFolder('/', 'x'), /磁盘/);
  assert.match(shortPath(join(process.env.USERPROFILE!, 'code', 'shop')), /^~\\code\\shop$/);
});

test('a folder moves and goes although a file in it is held for a moment', async () => {
  const from = join(mkdtempSync(join(tmpdir(), 'move-')), 'from');
  mkdirSync(from);
  writeFileSync(join(from, 'a'), 'x');
  chmodSync(join(from, 'a'), 0o444);
  const holder = spawn(process.execPath, ['-e', `const fs = require('fs'); fs.openSync(${JSON.stringify(join(from, 'a'))}, 'r'); console.log('held'); setTimeout(() => {}, 700)`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => holder.stdout!.once('data', r));
  await move(from, `${from}-to`);
  assert.equal(readFileSync(join(`${from}-to`, 'a'), 'utf8'), 'x');
  await assert.rejects(move(from, `${from}-2`), { code: 'ENOENT' });
  clear(`${from}-to`);
  assert.equal(existsSync(`${from}-to`), false);
});

test('what starts at logon fits into the registry', () => {
  const value = runValue('C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\张三\\castores');
  assert.equal(value, 'conhost.exe --headless "C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\张三\\castores\\scripts\\windows\\background.ts" start');
  assert.ok(value.length < 260);
});

test('in the background: started, started at logon, and stopped again', { ...inCi, timeout: 240_000 }, async () => {
  const db = createPool(config.testDatabaseUrl);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await db.end();
  const port = await new Promise<number>((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
  const env = { ...process.env, DATABASE_URL: config.testDatabaseUrl, PORT: String(port) };
  const script = (command: string) => spawnSync(process.execPath, ['scripts/windows/background.ts', command], { env, encoding: 'utf8' });
  const system = () => fetch(`http://127.0.0.1:${port}/api/system`).then((r) => r.json() as Promise<any>, () => null);
  const log = () => readFileSync('logs/coordinator.log', 'utf8');

  const first = script('start');
  assert.equal(first.status, 0, `${first.stdout}${first.stderr}${existsSync('logs/coordinator.log') ? log() : ''}`);
  assert.equal((await system()).supervised, true);
  assert.match(script('start').stdout, /running already|已经在运行/);
  assert.equal(script('stop').status, 0);
  assert.equal(await system(), null);
  assert.match(log(), /stopping:/, 'it was asked, not killed');

  assert.equal(script('install').status, 0);
  assert.equal((await system()).supervised, true);
  const key = ['HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'Castores'];
  const value = /REG_SZ\s+(.+)/.exec(spawnSync('reg', ['query', ...key], { encoding: 'utf8' }).stdout)![1].trim();
  script('stop');
  assert.equal(await system(), null);
  // as at a logon: by the shell of Windows, without input and output, which conhost would take for a terminal
  spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Start-Process conhost.exe -ArgumentList $env:REST'], { env: { ...env, REST: value.replace('conhost.exe ', '') } });
  await waitFor(system, 'the start at logon', 90_000);
  assert.equal(script('remove').status, 0);
  assert.equal(await system(), null);
  assert.notEqual(spawnSync('reg', ['query', ...key]).status, 0);
});

test('a program that quits before it has read its task does not take Cast along', async () => {
  const child = start(process.execPath, ['-e', 'process.exit(2)'], { stdio: ['pipe', 'ignore', 'ignore'] });
  const code = new Promise((r) => child.on('close', r));
  for (let i = 0; i < 20; i++) child.stdin!.write('x'.repeat(100_000));
  child.stdin!.end();
  assert.equal(await code, 2);
  await new Promise((r) => setTimeout(r, 50)); // the broken pipe is heard of a little later
});
