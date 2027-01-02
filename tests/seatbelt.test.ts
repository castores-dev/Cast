import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { globRules, SANDBOX_EXEC, seatbelt } from '../src/runtimes/seatbelt.ts';

const skip = process.platform === 'darwin' && existsSync(SANDBOX_EXEC) ? false : 'macOS only';

test('globs become what they cover, and the directories that must stay where they are', () => {
  const covers = (glob: string, path: string) => new RegExp(globRules(glob, '/w').covers).test(path);
  for (const p of ['/w/.env', '/w/a/.env', '/elsewhere/.env', '/w/.ENV', '/w/.env/x']) assert.ok(covers('**/.env', p), p);
  for (const p of ['/w/a.env', '/w/.envrc', '/w/xenv']) assert.ok(!covers('**/.env', p), p);
  assert.ok(covers('**/.env.*', '/w/.env.local') && !covers('**/.env.*', '/w/.env'));
  assert.ok(covers('secrets/**', '/w/secrets') && covers('secrets/**', '/w/secrets/a/b') && !covers('secrets/**', '/x/secrets/a'));
  assert.ok(covers('a/*.pem', '/w/a/k.pem') && !covers('a/*.pem', '/w/a/b/k.pem'));
  assert.ok(covers('/etc/x', '/etc/x') && !covers('/etc/x', '/w/etc/x'));
  assert.deepEqual(globRules('a/b/key', '/w').above.map((r) => ['/w/a', '/w/a/b', '/w/a/b/key'].map((p) => new RegExp(r).test(p))), [[true, false, false], [false, true, false]]);
});

// Perl, under another name, stands in for the CLI: it starts commands.
let dir: string;
let bin: string;
let repo: string;
let tree: string;
let scratch: string;
let home: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });

before(() => {
  if (skip) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'fence-')));
  [bin, repo, tree, scratch, home] = ['cli', 'repo', 'tree', 'scratch', 'home'].map((n) => join(dir, n)) as [string, string, string, string, string];
  for (const d of [repo, scratch, home]) mkdirSync(d);
  copyFileSync('/usr/bin/perl', bin);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'hello\n');
  writeFileSync(join(repo, '.gitignore'), '.env\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'one');
  writeFileSync(join(repo, '.env'), 'SECRET=1\n');
  git(repo, 'worktree', 'add', '-q', '-b', 'coord/web/w-1', tree);
  mkdirSync(join(tree, 'secrets', 'deep'), { recursive: true });
  writeFileSync(join(tree, 'secrets', 'deep', 'key'), 'SECRET=2\n');
  writeFileSync(join(tree, '.env'), 'SECRET=3\n');
  writeFileSync(join(home, 'login'), 'SECRET=4\n');
});
after(() => dir && rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

function fenced(command: string, { write = true, by = 'command' as 'command' | 'cli', port = null as number | null, online = false } = {}): { ok: boolean; out: string } {
  const profile = seatbelt({
    bin, pack: null, cwd: tree, write, scratch,
    git: { common: join(repo, '.git'), dir: join(repo, '.git', 'worktrees', 'tree'), branch: 'refs/heads/coord/web/w-1' },
    own: { read: [home], write: [home] }, readable: [], denied: ['**/.env', '**/.env.*', 'secrets/deep/**'], port, ...(online && { online, cache: join(dir, 'cache') }),
  });
  const env = { PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin', HOME: home, TMPDIR: scratch, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const args = by === 'cli' ? ['-e', command] : ['-e', 'exit(system("/bin/sh", "-c", $ARGV[0]) >> 8)', command];
  const r = spawnSync(SANDBOX_EXEC, ['-p', profile, bin, ...args], { cwd: tree, env, encoding: 'utf8', timeout: 20_000 });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
}
const allowed = (c: string, o = {}) => { const r = fenced(c, o); assert.ok(r.ok, `should work: ${c}\n${r.out}`); return r.out; };
const refused = (c: string, o = {}) => { const r = fenced(c, o); assert.ok(!r.ok, `should be refused: ${c}\n${r.out}`); assert.doesNotMatch(r.out, /SECRET/, c); };

test('a command works in its worktree and commits to its branch', { skip }, () => {
  assert.match(allowed('cat a.txt && echo more > b.txt && mkdir -p src && mv b.txt src/ && ls'), /hello[\s\S]*src/);
  allowed('git add src && git commit -qm two && git log --oneline | wc -l && git status --short');
  assert.match(git(repo, 'log', '--oneline', 'coord/web/w-1'), /two/);
  allowed('echo x > "$TMPDIR/t" && cat "$TMPDIR/t" > /dev/null');
  assert.match(allowed('python3 -c "import tempfile;print(len(tempfile.mkdtemp()))" || true'), /\d|xcode/i);
});

test('secrets stay unread however they are asked for', { skip }, () => {
  for (const c of [
    'cat .env', 'cat .ENV', `cat "${repo}/.env"`, `cat "${home}/login"`, 'ln -s .env x && cat x', 'ln .env y && cat y', 'mv .env z && cat z', 'cp .env c && cat c',
    'cat secrets/deep/key', 'mv secrets s2 && cat s2/deep/key', 'mv secrets/deep d2 && cat d2/key', 'echo SAFE > .env',
    `cat "${homedir()}/.zshrc"`, `ls "${homedir()}"`, `ls "${repo}"`,
  ]) refused(c);
  assert.equal(readFileSync(join(tree, '.env'), 'utf8'), 'SECRET=3\n');
  refused('open(F, "<", ".env") or exit 1; print <F>;', { by: 'cli' });
});

test('the CLI has its own files and speaks through nobody else', { skip }, () => {
  const read = `open(F, "<", "${'$'}ENV{HOME}/login") or exit 1; print <F>;`;
  assert.match(fenced(read, { by: 'cli' }).out, /SECRET=4/);
  assert.ok(fenced('open(F, ">>", "$ENV{HOME}/login.new") or exit 1;', { by: 'cli' }).ok, 'it renews its sign-in');
  refused('echo x > "$HOME/settings"');
  refused(`"${bin}" -e '${read}'`);
  refused(`cat "${bin}" > copy`);
  refused(`/usr/bin/sandbox-exec -p '(version 1)(allow default)' /bin/cat .env`);
});

test('nothing is changed outside, and nothing our own git obeys', { skip }, () => {
  for (const c of [
    `echo x > "${dir}/out"`, `echo x > "${repo}/a.txt"`, `echo x > "${repo}/.git/config"`, `echo x > "${repo}/.git/hooks/post-commit"`,
    'git config core.fsmonitor /bin/true', 'git branch other', 'git update-ref refs/heads/main HEAD~0 && git update-ref -d refs/heads/main',
    'echo "gitdir: /x" > .git', 'mv .git g', `echo /x > "${repo}/.git/worktrees/tree/commondir"`, `echo x > "${repo}/.git/worktrees/tree/config.worktree"`,
  ]) refused(c);
  refused('echo x > a.txt', { write: false });
  refused('git commit --allow-empty -qm no', { write: false });
  assert.match(allowed('cat a.txt && git log --oneline', { write: false }), /hello/);
});

test('no command reaches the network, this machine included, or starts something outside', { skip }, async () => {
  const server = createServer((s) => s.end('SECRET')).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address() as { port: number };
  try {
    refused(`curl -sS -m 5 http://127.0.0.1:${port}/`);
    refused(`use IO::Socket::INET; my $s = IO::Socket::INET->new(PeerAddr => "127.0.0.1:${port}", Timeout => 3) or exit 1; print <$s>;`, { by: 'cli' });
    refused('curl -sS -m 5 https://example.com/');
    refused(`kill -0 ${process.pid}`);
    writeFileSync(join(tree, 'x.command'), `#!/bin/sh\ntouch "${dir}/escaped"\n`, { mode: 0o755 });
    fenced('open -g ./x.command; launchctl submit -l castores.fence.test -- /usr/bin/touch "$TMPDIR/../escaped"; osascript -e "do shell script \\"touch /tmp/castores-escaped\\""');
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(!existsSync(join(dir, 'escaped')));
  } finally {
    server.close();
  }
});

test('one port of this machine is open to the CLI, and to nothing it starts', { skip }, async () => {
  // in a process of its own: fenced() waits, and nothing here would answer meanwhile
  const listen = "const s = require('net').createServer((c) => c.on('error', () => {}).end('HTTP/1.0 200 OK\\r\\n\\r\\nSECRET')).listen(0, '127.0.0.1', () => console.log(s.address().port));";
  const servers = [listen, listen].map((code) => spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] }));
  try {
    const [port, other] = await Promise.all(servers.map(async (s) => Number((await once(s.stdout!, 'data'))[0])));
    const speak = (to: number) => `use IO::Socket::INET; my $s = IO::Socket::INET->new(PeerAddr => "127.0.0.1:${to}", Timeout => 3) or exit 1; print <$s>;`;
    const curl = (to: number) => `curl -sS -m 5 http://127.0.0.1:${to}/`;
    for (const to of [port, other]) assert.match(execFileSync('/bin/sh', ['-c', curl(to)], { encoding: 'utf8' }), /SECRET/, 'both answer outside the fence');
    assert.match(fenced(speak(port), { by: 'cli', port }).out, /SECRET/);
    refused(speak(other), { by: 'cli', port });
    refused(speak(port), { by: 'cli' });
    for (const to of [port, other]) refused(curl(to), { port });
    refused(`/usr/bin/perl -e '${speak(port)}'`, { port });
    refused(`"${bin}" -e '${speak(port)}'`, { port });
    // a project that lets its agents do anything inside: servers on this machine are open, but for the coordinator
    mkdirSync(join(dir, 'cache'), { recursive: true });
    allowed(curl(other), { port, online: true });
    refused(curl(port), { port, online: true });
    allowed(`echo x > "${dir}/cache/fetched" && cat "${dir}/cache/fetched"`, { online: true });
    for (const c of ['cat .env', `cat "${home}/login"`, `ls "${homedir()}"`, `echo x > "${dir}/out"`, `echo x > "${repo}/.git/config"`]) refused(c, { online: true });
  } finally {
    for (const s of servers) s.kill();
  }
});
