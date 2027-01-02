import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gitIdentity, makeRemote, setupEnv, sh } from './helpers.ts';

const dir = setupEnv();
const { addFolder, addressOf, createProject, foldersIn, locate, placeOf, projectFile } = await import('../src/new-project.ts');
const { commandsOf, kitsFor, scan } = await import('../src/scan.ts');
const { suggest } = await import('../src/suggest.ts');
const { loadOrg, paths } = await import('../src/project.ts');
const { renderRole, renderWorkerRole } = await import('../src/prompts.ts');
const { config } = await import('../src/config.ts');
const file = (id: string) => join(config.projectsDir, `${id}.yaml`);

test('new-project: the file it writes loads, in both languages and with every team', async () => {
  for (const language of ['en', 'zh'] as const)
    for (const [team, size] of [['solo', 1], ['standard', 3], ['layered', 6]] as const) {
      const id = `${language}-${team}`;
      writeFileSync(file(id), projectFile({ id, repo: 'https://example.com/a.git', team, language }, ['npm test:*']));
      const org = loadOrg(id);
      assert.equal(org.leads.length, size);
      assert.equal(org.language, language);
      assert.deepEqual(org.allowed_bash, ['npm test:*']);
      assert.deepEqual([org.permissions, org.limits.pause_at_utilization, org.limits.pause_at_weekly_utilization], [{ access: 'project', release: 'ask' }, 1, 1], 'this project only, until the user says otherwise');
      assert.equal(/[\u4e00-\u9fff]/.test(projectFile({ id, repo: 'x', team, language }, [])), language === 'zh', `${id} is written in one language`);
    }
  assert.equal(loadOrg('en-layered').leads.filter((l) => l.reports_to !== 'director').length, 4);
  assert.throws(() => projectFile({ id: 'x', repo: 'x', team: 'huge', language: 'en' }, []), /huge.*solo, standard, layered/);
});

test('the team can commit on a computer where Git does not know its user, and otherwise commits as the user', async () => {
  const { ensureClone, git } = await import('../src/git.ts');
  const remote = makeRemote(join(dir, 'ident'));
  const author = async (name: string, env: Record<string, string>) => {
    const before = { ...process.env };
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.useConfigOnly', GIT_CONFIG_VALUE_0: 'true', ...env });
    try {
      const clone = join(dir, 'ident', name);
      await ensureClone(remote, clone);
      await git(clone, 'commit', '--allow-empty', '-qm', 'x');
      return await git(clone, 'log', '-1', '--format=%an <%ae>');
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
      Object.assign(process.env, before);
    }
  };
  assert.equal(await author('unknown', {}), 'Castores <coordinator@localhost>');
  const mine = join(dir, 'ident', 'gitconfig');
  writeFileSync(mine, '[user]\n\tname = Ada\n\temail = ada@example.org\n');
  assert.equal(await author('known', { GIT_CONFIG_GLOBAL: mine }), 'Ada <ada@example.org>');
});

test('new-project: it clones the repository, sees what it is made of, and cleans up when it cannot go on', async () => {
  const remote = makeRemote(dir);
  const seed = join(dir, 'seed');
  writeFileSync(join(seed, 'go.mod'), 'module demo\n');
  sh(seed, 'add', '.');
  sh(seed, ...gitIdentity, 'commit', '-m', 'go');
  sh(seed, 'push', 'origin', 'main');
  const p = { id: 'shop', repo: remote, team: 'solo', language: 'en' as const };
  const { org, commands } = await createProject(p);
  assert.deepEqual(commands, ['go build:*', 'go test:*', 'go vet:*']);
  assert.deepEqual(org.allowed_bash, commands);
  await assert.rejects(createProject(p), /shop/, 'an existing project is never written over');
  assert.ok(existsSync(file('shop')));

  await assert.rejects(createProject({ ...p, id: '../up' }));
  await assert.rejects(createProject({ ...p, id: 'again' }), /shop/, 'one team per project');
  const other = join(dir, 'master.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'master', other]);
  await assert.rejects(createProject({ ...p, id: 'master', repo: other }), /main/);
  assert.ok(!existsSync(file('master')) && !existsSync(paths('master').base), 'nothing is left behind');
});

test('new-project: what agents may run follows from the files', () => {
  const commandsFor = (files: string[]) => commandsOf(kitsFor(files));
  assert.deepEqual(commandsFor(['README.md']), []);
  assert.deepEqual(commandsFor(['package.json', 'index.js']), ['npm install:*', 'npm test:*', 'npm run:*']);
  assert.deepEqual(commandsFor(['package.json', 'pnpm-lock.yaml']), ['pnpm install:*', 'pnpm test:*', 'pnpm run:*']);
  assert.ok(commandsFor(['pyproject.toml', 'uv.lock']).includes('uv run pytest:*'));
  assert.deepEqual(kitsFor(['web/package.json', 'server/go.mod', 'server/vendor/x/Cargo.toml']), ['node', 'go'], 'one folder down, not deeper');
});

test('new-project: only addresses that Git reaches over https or ssh, and none with a password', () => {
  assert.equal(addressOf(' https://github.com/you/shop.git '), 'https://github.com/you/shop.git');
  assert.equal(addressOf('github.com/you/shop'), 'https://github.com/you/shop');
  assert.equal(addressOf('https://www.github.com/you/shop/tree/main/src?tab=readme#top'), 'https://github.com/you/shop');
  assert.equal(addressOf('git clone git@github.com:you/shop.git'), 'git@github.com:you/shop.git');
  assert.equal(addressOf('ssh://git@example.org:2222/you/shop.git'), 'ssh://git@example.org:2222/you/shop.git');
  assert.equal(addressOf('https://git.example.org/group/sub/shop/'), 'https://git.example.org/group/sub/shop');
  for (const bad of ['shop', '--upload-pack=touch /tmp/x', 'ext::sh -c touch% /tmp/x', 'file:///etc', '-oProxyCommand=x:y', 'https://github.com', 'https://a.example/x y', 'ftp://a.example/x'])
    assert.throws(() => addressOf(bad), { name: 'Error' }, bad);
  for (const secret of ['https://me:ghp_secret@github.com/you/shop', 'https://ghp_secret@github.com/you/shop'])
    assert.throws(() => addressOf(secret), (e: any) => /token/.test(e.message) && !/ghp_secret/.test(e.message + e.en));
});

test('new-project: a folder on this computer', async () => {
  const at = join(dir, 'mine');
  mkdirSync(join(at, 'plain'), { recursive: true });
  writeFileSync(join(at, 'plain', 'notes.txt'), 'x');
  await assert.rejects(locate('folder', join(at, 'plain')), /git init/);
  await assert.rejects(locate('folder', join(at, 'nowhere')), /nowhere/);

  const own = join(at, 'own');
  execFileSync('git', ['init', '-q', '-b', 'main', own]);
  mkdirSync(join(own, 'src'));
  writeFileSync(join(own, 'src', 'a.py'), 'x\n');
  sh(own, 'add', '.');
  sh(own, ...gitIdentity, 'commit', '-qm', 'a');
  const place = await locate('folder', join(own, 'src'));
  assert.match(place.folder!, /mine[\\/]own$/, 'the project, not the part of it that was chosen');
  assert.equal(place.repo, place.folder);

  // it comes from a server: the team works with that, and what only this computer has is counted
  sh(own, 'remote', 'add', 'origin', 'https://github.com/you/own.git');
  sh(own, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  sh(own, ...gitIdentity, 'commit', '-qm', 'b', '--allow-empty');
  writeFileSync(join(own, 'new.txt'), 'x');
  assert.deepEqual(await locate('folder', own), { repo: 'https://github.com/you/own.git', name: 'own', unseen: { files: 1, commits: 1 } });
  sh(own, 'remote', 'set-url', 'origin', 'https://me:ghp_secret@github.com/you/own.git');
  await assert.rejects(locate('folder', own), /token/);

  const list = foldersIn(at);
  assert.deepEqual(list.folders.map((f) => [f.name, f.git]), [['own', true], ['plain', false]]);
  assert.equal(list.up, dir);
  assert.throws(() => foldersIn(join(at, 'nowhere')), /nowhere/);

  // a new one, in the folder that is open: a project can start there, even inside of another one
  const { path } = addFolder(at, ' a/new one ');
  assert.equal(path, join(at, 'a-new one'));
  assert.deepEqual(await locate('folder', path), { repo: path, name: 'a-new one', folder: path, isNew: true });
  assert.equal((await locate('folder', addFolder(own, 'inside').path)).isNew, true);
  assert.throws(() => addFolder(at, 'a-new one'), /已经存在|already/);
  assert.throws(() => addFolder(at, '../..'), /名称|name/);
  await assert.rejects(createProject({ id: 'empty', repo: path, team: 'solo', language: 'en' }), /nothing in this project|还是空的/);
});

test('where a project is, in short', () => {
  const at = (repo: string, branch = 'main') => { const p = placeOf({ repo, branch }); return [p.name, p.shown, p.branch, p.url]; };
  for (const repo of ['https://github.com/you/shop.git', 'git@github.com:you/shop.git', 'ssh://git@github.com:22/you/shop', 'https://me:secret@github.com/you/shop'])
    assert.deepEqual(at(repo), ['shop', 'you/shop', 'main', 'https://github.com/you/shop/tree/main'], repo);
  assert.deepEqual(at('https://git.example.com/a/b/shop.git'), ['shop', 'git.example.com/a/b/shop', 'main', null]);
  assert.deepEqual(at('https://github.com/you/shop', 'feature/new#1').slice(2), ['feature/new#1', 'https://github.com/you/shop/tree/feature/new%231']);
  assert.deepEqual(at(join(homedir(), 'code', 'shop')), ['shop', join('~', 'code', 'shop'), null, null], 'a folder on this computer: nothing is connected');
});

// A repository with these files, one commit for each list.
function repoWith(name: string, ...commits: string[][]): string {
  const at = join(dir, name);
  execFileSync('git', ['init', '-q', '-b', 'main', at]);
  commits.forEach((files, i) => {
    for (const f of files) {
      mkdirSync(join(at, f, '..'), { recursive: true });
      writeFileSync(join(at, f), `SECRET-${i}\n`.repeat(100));
    }
    sh(at, 'add', '-A');
    sh(at, ...gitIdentity, 'commit', '-qm', `SUBJECT ${i}`);
  });
  return at;
}

test('scan: folders with their size and changes, the big ones split, and nothing left out', async () => {
  const pages = Array.from({ length: 8 }, (_, i) => `src/web/page${i}.tsx`);
  const at = repoWith('scan', ['README.md', '.gitignore', 'docs/a.md', 'src/main.ts', 'src/[id]/x.ts', 'src/server/api.ts', 'src/server/db.py', 'package.json', ...pages], ['src/web/page0.tsx', 'src/server/api.ts'], ['src/web/page1.tsx', 'src/server/api.ts']);
  const s = await scan(at, 'main');
  assert.equal(s.files, 16);
  assert.equal(s.commits, 3);
  assert.deepEqual(s.languages, ['TypeScript', 'Python']);
  assert.deepEqual(s.kits, ['node']);
  assert.deepEqual(s.parts.map((p) => p.id).sort(), ['*', 'docs/**', 'src/*', 'src/[id]/**', 'src/server/**', 'src/web/**']);
  assert.equal(s.parts.reduce((n, p) => n + p.files, 0), 16, 'every file is in exactly one part');
  assert.deepEqual(s.parts.find((p) => p.id === 'src/[id]/**')!.globs, ['src/?id?/**'], 'brackets mean something in a glob');
  assert.deepEqual(s.together[0], { parts: ['src/server/**', 'src/web/**'], commits: 3 });
  assert.doesNotMatch(JSON.stringify(s), /SECRET|SUBJECT|page0/, 'folders and numbers only');

  const many = await scan(repoWith('many', Array.from({ length: 120 }, (_, i) => `part${i}/a.go`)), 'main');
  assert.equal(many.parts.length, 40);
  assert.equal(many.parts.reduce((n, p) => n + p.globs.length, 0), 90, 'small ones go with the first part');
  assert.equal((await scan(repoWith('tiny', ['a.txt']), 'main')).parts[0].id, '*');
});

test('suggest: the program checks what the model says, asks once more, and has a team ready if that fails', async () => {
  const s = await scan(join(dir, 'scan'), 'main');
  const all = s.parts.map((p) => p.id);
  const person = (name: string, owns: string[]) => ({ name, title: '网页主任', intro: '管网页。', duties: ['网页'], owns, en: { title: 'Web Lead', intro: 'Pages.', duties: ['Pages'] } });
  const good = { leads: [person('web', all.filter((p) => p !== 'src/server/**')), person('money', ['src/server/**'])], careful: ['src/server/**'], why: '两块很少一起改。', grow: '页面多了再加人。' };
  const wishes = { goal: '加一个登录页', careful: '付款', pace: 'normal' as const, language: 'zh' as const };
  const asking = (...answers: any[]) => {
    const seen: any[] = [];
    const ask = async (req: any) => {
      seen.push(req);
      const data = answers.shift();
      return { data, error: data ? undefined : 'not signed in', costUsd: 0.02 };
    };
    return { seen, ask };
  };

  const first = asking(good);
  const r = await suggest(first.ask, s, wishes);
  assert.equal(r.by, 'model');
  assert.deepEqual(r.leads.map((l) => l.name), ['web', 'money']);
  assert.ok(r.leads[0].owns.includes('src/?id?/**'));
  assert.deepEqual(r.protect, ['src/server/**']);
  assert.match(first.seen[0].prompt, /加一个登录页[\s\S]+付款/);
  assert.equal(first.seen[0].model, 'sonnet');

  const cases: [string, any, RegExp][] = [
    ['a part nobody looks after', { ...good, leads: [person('web', all.slice(1))] }, /没有人管：\*/],
    ['two people for one part', { ...good, leads: [person('web', all), person('money', ['docs/**'])] }, /两个人管：docs/],
    ['a folder that is not there', { ...good, leads: [person('web', [...all, 'src/pay/**'])] }, /没有这些部分：src\/pay/],
    ['a name that is taken', { ...good, leads: [person('director', all)] }, /name director 不能用/],
    ['what must not go wrong, in two hands', { ...good, careful: ['src/server/**', 'docs/**'] }, /归同一个人/],
    ['too many people', { ...good, leads: ['a', 'b', 'c', 'd'].map((n) => person(n, all)) }, /leads/],
  ];
  for (const [what, bad, said] of cases) {
    const twice = asking(bad, good);
    assert.equal((await suggest(twice.ask, s, wishes)).by, 'model', what);
    assert.match(twice.seen[1].prompt, said, what);
    const never = await suggest(asking(bad, bad).ask, s, wishes);
    assert.deepEqual([never.by, never.because, never.leads.length, never.protect, never.costUsd], ['template', 'failed', 1, [], 0.04], what);
  }
  const offline = asking(null, good);
  assert.equal((await suggest(offline.ask, s, wishes)).by, 'template');
  assert.equal(offline.seen.length, 1, 'no second question when nobody answers');

  // nothing there yet: there are no folders to hand out
  const nothing = asking({ ...good, leads: [person('builder', [])], careful: [] });
  assert.deepEqual((await suggest(nothing.ask, null, wishes)).leads[0].owns, []);
  assert.match(nothing.seen[0].prompt, /从零开始/);
});

test('the language of a project reaches everybody who writes, and a Chinese one reads as before', () => {
  const web = { role: 'lead', name: 'builder', title: 'Lead Developer' } as any;
  const director = { role: 'director', name: 'director', title: 'Director' } as any;
  const archivist = { role: 'archivist', name: 'archivist', title: 'Archivist' } as any;
  const roles = (id: string) => [...[web, director, archivist].map((a) => renderRole(a, loadOrg(id))), renderWorkerRole(loadOrg(id), null)];
  for (const role of roles('en-solo')) assert.match(role, /## Language: English[\s\S]+is in English/);
  for (const role of roles('zh-solo')) assert.doesNotMatch(role, /## Language/);
});
