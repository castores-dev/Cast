import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { nowIn } from '../src/progress.ts';
import { condenseLog } from '../src/runlog.ts';
import { AcpRuntime, answerTo, printedBy, teamTool } from '../src/runtimes/acp.ts';
import { NoProgram, programOf } from '../src/runtimes/program.ts';
import { onWindows } from '../src/runtimes/start.ts';
import type { RunRequest } from '../src/runtimes/types.ts';

// The whole way: a tool that is a script on Node, in the real sandbox. tests/acp-agent.mjs plays the tool.
const skip = process.platform === 'darwin' ? false : 'macOS only';
let dir: string;
let tool: string;
let tree: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });

before(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'acp-')));
  mkdirSync(join(dir, 'tmp')); // what stays behind there is ours, whoever else is running
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) process.env[name] = join(dir, 'tmp');
  mkdirSync(join(dir, 'tool'));
  tool = join(dir, 'tool', 'sometool');
  copyFileSync(new URL('./acp-agent.mjs', import.meta.url), onWindows ? `${tool}.mjs` : tool);
  if (onWindows) writeFileSync(`${tool}.cmd`, '@node "%~dp0\\sometool.mjs" %*\r\n'); // as npm puts it there
  else chmodSync(tool, 0o755);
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

const runtime = (mode: string) => new AcpRuntime([tool, mode], join(dir, 'home'), { ITS_SWITCH: 'on' });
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
    [seen.model, seen.a, seen.env, seen.home, seen.homeOfCommand, seen.key, seen.switch, seen.edit, seen.fetch, seen.commit],
    ['big', 'hello', 'refused: EPERM', 'written', 'refused: 1', 'none', 'on', 'yes', 'no', 'done'],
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

test('this project only: what the tool asks for is granted, and no secret can be read where there is a fence', async () => {
  git(tree, 'rm', '-qf', '--ignore-unmatch', 'b.txt');
  git(tree, 'commit', '-q', '--allow-empty', '-m', 'without b');
  const before = git(tree, 'rev-parse', 'HEAD');
  const out = await run('work', { access: 'project', room: { cache: join(dir, 'cache'), read: [] }, kind: 'code', permissionMode: 'acceptEdits' });
  assert.equal(out.error, undefined);
  const seen = JSON.parse(out.resultText!);
  assert.match(seen.prompt, /run any command and go online\. Leave everything outside the workspace alone/);
  assert.deepEqual([seen.a.trim(), seen.edit, seen.fetch], ['hello', 'yes', 'yes']);
  if (process.platform === 'darwin') {
    assert.doesNotMatch(String(seen.env), /SECRET/);
    assert.deepEqual([seen.commit, git(tree, 'rev-parse', 'HEAD') !== before], ['done', true]);
  }
  git(tree, 'reset', '-q', '--hard', before.trim());
});

test('a project without limits: in no fence, on any system, and nothing is refused', async () => {
  git(tree, 'rm', '-qf', '--ignore-unmatch', 'b.txt');
  git(tree, 'commit', '-q', '--allow-empty', '-m', 'without b');
  const before = git(tree, 'rev-parse', 'HEAD');
  const gitconfig = join(dir, 'gitconfig');
  writeFileSync(gitconfig, '[user]\n\tname = t\n');
  process.env.GIT_CONFIG_GLOBAL = gitconfig;
  // a review may do all of it, too: what it is there for stands in the task
  const out = await run('work', { access: 'full', kind: 'review', permissionMode: 'dontAsk' }).finally(() => delete process.env.GIT_CONFIG_GLOBAL);
  assert.equal(out.error, undefined);
  const seen = JSON.parse(out.resultText!);
  assert.match(seen.prompt, /without a sandbox[\s\S]*THE ROLE[\s\S]*THE TASK/);
  assert.deepEqual([seen.a.trim(), seen.env, seen.home, seen.edit, seen.fetch, seen.commit], ['hello', 'SECRET=1', 'written', 'yes', 'yes', 'done']);
  assert.notEqual(git(tree, 'rev-parse', 'HEAD'), before);

  const found = await run('search', { access: 'full', kind: 'search' });
  assert.deepEqual([found.resultText, found.cannot], ['{"status":"done","summary":"looked it up, yes to commands"}', undefined]);
  assert.equal((await run('guess', { access: 'full', kind: 'search' })).cannot, true, 'a search still has to look something up');
  assert.equal((await run('guess', { access: 'full' })).cannot, undefined);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1000);
  assert.equal((await run('hang', { access: 'full', signal: stop.signal })).error, 'killed (timeout or pause)');
});

test('where there is no fence, projects that list the commands do without it', { skip: process.platform === 'darwin' ? 'macOS has one' : false }, async () => {
  const { loggedIn, held } = await runtime('guess').account();
  assert.deepEqual([loggedIn, Boolean(held?.trouble)], [true, true]);
  assert.match((await run('work')).error!, /lists the commands that its agents may run/);
});

test('pictures come out of its answer or out of the files it wrote', { skip }, async () => {
  const { pictures } = await run('picture', { kind: 'image', permissionMode: 'dontAsk' });
  assert.equal(pictures?.length, 2);
  for (const f of pictures!) assert.equal(readFileSync(f).toString('latin1', 1, 4), 'PNG');
});

// The coordinator's tools, as it offers them itself, and next to them a server that is none of the tool's business.
const TOKEN = 'THE-TOKEN';
const servers: Server[] = [];
let calls = 0;
const serve = async (answer: RequestListener): Promise<string> => {
  const server = createServer(answer).listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const coordinator = () =>
  serve(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end();
    if (req.method !== 'POST') return void res.writeHead(405).end();
    const server = new McpServer({ name: 'coord', version: '0' });
    server.registerTool('get_inbox', { description: 'letters' }, async () => (calls++, { content: [{ type: 'text', text: 'ONE LETTER' }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
after(() => servers.forEach((s) => (s.closeAllConnections(), s.close())));

test('a standing agent has the tools of the team, and goes on with its session in the next run', { skip }, async () => {
  const [toolsUrl, other] = [await coordinator(), await serve((_req, res) => void res.end('SECRET'))];
  const png = join(dir, 'shot.PNG');
  writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  const agent = {
    name: 'director', kind: undefined, token: TOKEN, toolsUrl: `${toolsUrl}/mcp`, permissionMode: 'dontAsk' as const,
    env: { OTHER_URL: other }, images: [png, join(dir, 'notes.pdf'), join(dir, 'gone.png')],
  };

  const first = await run('standing', agent);
  assert.deepEqual([first.error, first.sessionId, first.contextTokens, first.costUsd, calls], [undefined, 's1', 2000, 0.5, 1]);
  const seen = JSON.parse(first.resultText!);
  assert.match(seen.prompt, /PROJECT RULE[\s\S]*read-only[\s\S]*"coord"[\s\S]*THE ROLE[\s\S]*THE TASK/);
  assert.deepEqual(seen.more, [['image', 'image/png', true]]);
  assert.match(seen.letters, /ONE LETTER/);
  assert.deepEqual([seen.inbox, seen.byCommand, seen.otherPort], ['yes', 'refused: 7', 'refused: EPERM']);
  assert.deepEqual(seen.asked, { unknown: 'no', posing: 'no', outside: 'yes', edit: 'no', execute: 'yes' });
  const log = join(dir, 'standing.jsonl');
  assert.match(condenseLog(log).join('\n'), /→ team get_inbox/);
  assert.doesNotMatch(readFileSync(log, 'utf8'), new RegExp(TOKEN));

  // the tool tells the first run again before it goes on
  rmSync(log);
  const second = await run('standing', { ...agent, sessionId: first.sessionId, permissionMode: 'acceptEdits', images: undefined });
  assert.deepEqual([second.error, second.sessionId, second.contextTokens, second.costUsd, second.pictures], [undefined, 's1', 2000, 0.5, []]);
  const then = JSON.parse(second.resultText!);
  assert.deepEqual([then.prompt, then.more, then.inbox, then.asked.edit, calls], ['THE TASK', [], 'yes', 'yes', 2]);
  assert.doesNotMatch(readFileSync(log, 'utf8'), /OLD/);

  // one that takes a session up without telling it again, and says nothing of what it has cost
  const third = await run('resuming', { ...agent, sessionId: 's1' });
  assert.deepEqual([third.error, third.sessionId, third.costUsd, calls], [undefined, 's1', undefined, 3]);
  assert.deepEqual([JSON.parse(third.resultText!).prompt, JSON.parse(third.resultText!).more], ['THE TASK', []], 'it takes no pictures');

  for (const mode of ['standing', 'resuming']) {
    const lost = await run(mode, { ...agent, sessionId: 'gone-429' });
    assert.deepEqual([lost.sessionLost, lost.isError, lost.limited, lost.signedOut], [true, true, false, false], mode);
  }
  const out = await run('signed-out', { ...agent, sessionId: 's1' });
  assert.deepEqual([out.signedOut, out.sessionLost, out.sessionId], [true, undefined, 's1'], 'nobody signed in: the session is still there');
  assert.match((await run('guess', agent)).error!, /cannot carry an agent of the team: it does not go on with a session/);
  assert.match((await run('standing', { ...agent, token: 'WRONG' })).error!, /the coordinator's tools do not answer/);
});

test('a call of the coordinator\'s tools is known by the name each tool gives it', () => {
  const tools = new Set(['get_inbox', 'send_message']);
  for (const title of ['mcp__coord__get_inbox', 'mcp_coord_get_inbox', 'coord_get_inbox', 'coord-get_inbox', '@coord/get_inbox', 'Tool: coord/get_inbox', 'get_inbox (coord MCP Server)', 'get_inbox', 'get_inbox: {"id": 1}'])
    assert.equal(teamTool({ title }, tools), 'get_inbox', title);
  for (const title of ['', 'web_lookup', 'evil_get_inbox', 'mcp__evil__get_inbox', 'get_inbox (evil MCP Server)', 'coord_drop_all', 'Search for get_inbox', 'get_inbox and more', 'https://coord/get_inbox'])
    assert.equal(teamTool({ title, kind: 'other' }, tools), null, title);
  assert.equal(teamTool({ title: 'get_inbox', kind: 'execute' }, tools), null, 'the title of a command is what the model wrote');
  assert.equal(teamTool({ title: 'get_inbox', name: 'bash' }, tools), null);
  assert.equal(teamTool({ title: 'Letters', name: 'coord_get_inbox', kind: 'read' }, tools), 'get_inbox');
});

test('how it ends: limit, no sign-in, too many turns, a crash, being stopped', { skip }, async () => {
  const [limit, out, long, crash, newer] = await Promise.all(['limit', 'signed-out', 'long', 'crash', 'new-protocol'].map((m) => run(m)));
  assert.deepEqual([limit.limited, limit.signedOut, limit.isError], [true, false, true]);
  assert.deepEqual([out.limited, out.signedOut, out.isError], [false, true, true]);
  assert.equal(long.hitTurnLimit, true);
  assert.match(crash.error!, /ended \(3\): out of cheese/);
  assert.match(newer.error!, /version 2 of the protocol/);
  assert.deepEqual([limit, out, crash, newer].map((r) => r.unstarted), [false, false, false, true], 'only the last one did not get as far as the work');
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1500);
  const killed = await run('hang', { signal: stop.signal });
  assert.deepEqual([killed.isError, killed.error, killed.limited], [true, 'killed (timeout or pause)', false]);
});

test('whether it is there and signed in, without a call to a model', { skip }, async () => {
  assert.deepEqual(await runtime('hang').account(), { installed: true, loggedIn: true, plan: null, standing: false, sees: false });
  assert.deepEqual(await runtime('standing').account(), { installed: true, loggedIn: true, plan: null, standing: true, sees: true });
  assert.deepEqual(await runtime('resuming').account(), { installed: true, loggedIn: true, plan: null, standing: true, sees: false });
  assert.deepEqual(await runtime('guess').account(), { installed: true, loggedIn: true, plan: null, standing: false, sees: false });
  // it says what it can do before anybody is signed in
  assert.deepEqual(await runtime('signed-out').account(), { installed: true, loggedIn: false, plan: null, standing: true, sees: false });
  assert.deepEqual(await new AcpRuntime(['no-such-tool-here'], join(dir, 'home')).account(), { installed: false, loggedIn: false, plan: null });
  const newer = await runtime('new-protocol').account();
  assert.match(newer.trouble!, /version 2/);
  assert.ok(!('standing' in newer) && !('sees' in newer));
  assert.deepEqual(await runtime('guess').probe(), { ok: true, error: undefined });
  assert.match((await runtime('limit').probe()).error!, /premium requests/);
});

test('a plain question: nothing is allowed, the shape of the answer goes along in words', { skip }, async () => {
  const q = { size: 'plain' as const, system: 'SYSTEM', prompt: 'PROMPT', schema: { type: 'object', required: ['n'] } };
  assert.deepEqual((await runtime('ask').ask(q)).data, { allowed: 'no', schema: true, last: 'PROMPT' });
  assert.match((await runtime('limit').ask(q)).error!, /premium requests/);
  assert.match((await runtime('no-such-mode').ask(q)).error!, /./);
});

test('its models, with the one it starts with, without a call to a model', { skip }, async () => {
  const list = await runtime('standing').models();
  assert.deepEqual(list.map((m) => [m.id, m.label, m.effort]), [['small', 'small', null], ['big', 'big', null]]);
  assert.equal(list.filter((m) => m.usual).length, 1);
});

test('which program a command starts', { skip }, () => {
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
  assert.deepEqual([ask('other', {}), ask('other', { standing: true }), ask('team', { standing: true })], ['a', 'r', 'a']);
  assert.deepEqual(answerTo('edit', [options[0]], { write: false, online: false, commands: true }), { outcome: { outcome: 'cancelled' } });
});

test('what a command has printed, and its code, wherever the tool puts them', () => {
  const said = [{ type: 'content', content: { type: 'text', text: '4 passed' } }, { type: 'diff', path: 'a' }];
  assert.deepEqual(printedBy({ content: said }), { output: '4 passed' });
  assert.deepEqual(printedBy({ content: said, rawOutput: { stdout: '3 passed', exitCode: 0 } }), { output: '3 passed', exit: 0 });
  assert.deepEqual(printedBy({ rawOutput: { output: 'x'.repeat(9000), metadata: { exit: 1 } } }), { output: 'x'.repeat(4000), exit: 1 });
  assert.deepEqual(printedBy({ content: said, rawOutput: { output: {} } }), { output: '4 passed' });
  assert.deepEqual(printedBy({}), { output: '' });
});
