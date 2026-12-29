import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gitIdentity, makeRemote, setupEnv, sh } from './helpers.ts';

const dir = setupEnv();
const { commandsFor, createProject, projectFile } = await import('../src/new-project.ts');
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
      assert.equal(/[\u4e00-\u9fff]/.test(projectFile({ id, repo: 'x', team, language }, [])), language === 'zh', `${id} is written in one language`);
    }
  assert.equal(loadOrg('en-layered').leads.filter((l) => l.reports_to !== 'director').length, 4);
  assert.throws(() => projectFile({ id: 'x', repo: 'x', team: 'huge', language: 'en' }, []), /huge \(solo, standard, layered\)/);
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
  await assert.rejects(createProject({ ...p, id: 'folder', repo: seed }), 'a folder somebody works in');
  const other = join(dir, 'master.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'master', other]);
  await assert.rejects(createProject({ ...p, id: 'master', repo: other }), /main/);
  assert.ok(!existsSync(file('master')) && !existsSync(paths('master').base), 'nothing is left behind');
});

test('new-project: what agents may run follows from the files', () => {
  assert.deepEqual(commandsFor(['README.md']), []);
  assert.deepEqual(commandsFor(['package.json', 'index.js']), ['npm install:*', 'npm test:*', 'npm run:*']);
  assert.deepEqual(commandsFor(['package.json', 'pnpm-lock.yaml']), ['pnpm install:*', 'pnpm test:*', 'pnpm run:*']);
  assert.ok(commandsFor(['pyproject.toml', 'uv.lock']).includes('uv run pytest:*'));
});

test('the language of a project reaches everybody who writes, and a Chinese one reads as before', () => {
  const web = { role: 'lead', name: 'builder', title: 'Lead Developer' } as any;
  const director = { role: 'director', name: 'director', title: 'Director' } as any;
  const archivist = { role: 'archivist', name: 'archivist', title: 'Archivist' } as any;
  const roles = (id: string) => [...[web, director, archivist].map((a) => renderRole(a, loadOrg(id))), renderWorkerRole(loadOrg(id), null)];
  for (const role of roles('en-solo')) assert.match(role, /## Language: English[\s\S]+is in English/);
  for (const role of roles('zh-solo')) assert.doesNotMatch(role, /## Language/);
});
