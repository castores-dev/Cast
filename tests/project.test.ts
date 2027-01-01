import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setupEnv, writeOrg } from './helpers.ts';

setupEnv();
const { agentSettings, loadOrg, mayStart, pauseLimits, roles, runtimeUse, saveAgentSettings, savePermissions, saveSubscription } = await import('../src/project.ts');
const file = join(process.env.PROJECTS_DIR!, 'demo.yaml');

test('settings from the dashboard are written back without losing comments', () => {
  writeOrg('demo', 'unused');
  writeFileSync(file, `# keep me\n${readFileSync(file, 'utf8')}`);
  saveAgentSettings('demo', 'web', { runtime: 'claude', model: 'opus', effort: 'high' });
  saveAgentSettings('demo', 'director', { runtime: 'claude', model: 'opus', effort: 'xhigh' });
  const org = loadOrg('demo');
  assert.deepEqual(agentSettings(org, 'web'), { runtime: 'claude', model: 'opus', effort: 'high' });
  assert.deepEqual(agentSettings(org, 'director'), { runtime: 'claude', model: 'opus', effort: 'xhigh' });
  assert.match(readFileSync(file, 'utf8'), /# keep me/);

  saveAgentSettings('demo', 'web', { runtime: 'claude', model: null, effort: null });
  assert.deepEqual(agentSettings(loadOrg('demo'), 'web'), { runtime: 'claude', model: null, effort: null });
});

test('every role has an intro and duties for the dashboard; a lead without duties shows its paths', () => {
  writeOrg('demo', 'unused');
  const org = loadOrg('demo');
  const before = roles(org);
  assert.ok(before.director.intro && before.director.duties.length && before.archivist.intro && before.archivist.duties.length);
  assert.deepEqual(before.web, { intro: '', duties: org.leads[0].owns });
  assert.equal(org.archivist.model, 'claude-opus-5-6');

  org.leads[0].intro = '负责页面';
  org.leads[0].duties = ['首页'];
  assert.deepEqual(roles(org).web, { intro: '负责页面', duties: ['首页'] });
});

test('titles and role texts can have an English version, which only the dashboard gets', async () => {
  const { roleWords } = await import('../src/project.ts');
  const { renderRole } = await import('../src/prompts.ts');
  writeOrg('demo', 'unused');
  const plain = loadOrg('demo');
  assert.deepEqual(roleWords(plain), { en: {} });
  writeFileSync(file, readFileSync(file, 'utf8').replace('title: 看板主任', `title: 看板主任
    intro: 负责页面
    duties: [首页, 登录页]
    en: { title: Dashboard Lead, duties: [Home page, Sign-in page] }`));
  const org = loadOrg('demo');
  assert.deepEqual(roleWords(org), { en: { 看板主任: 'Dashboard Lead', 首页: 'Home page', 登录页: 'Sign-in page' } });
  for (const agent of ['director', 'web', 'archivist']) {
    const role = (o: typeof org) => renderRole({ role: agent === 'web' ? 'lead' : agent, name: agent, title: '看板主任', project_id: 'demo' } as any, o);
    assert.equal(role(org), role(plain), agent);
  }
  org.leads[0].en!.duties = ['Home page'];
  assert.deepEqual(roleWords(org), { en: { 看板主任: 'Dashboard Lead' } }, 'a list that does not match the duties is not used');
});

test('what the agents may do is written back; what makes no sense is refused', () => {
  writeOrg('demo', 'unused');
  assert.deepEqual(loadOrg('demo').permissions, { access: 'listed', release: 'ask' }, 'a project from before there was a choice');
  savePermissions('demo', { access: 'full', commands: ['npm test', ' go build:* ', ''] });
  assert.deepEqual([loadOrg('demo').permissions, loadOrg('demo').allowed_bash], [{ access: 'full', release: 'ask' }, ['npm test:*', 'go build:*']]);
  savePermissions('demo', { release: 'auto' });
  assert.deepEqual([loadOrg('demo').permissions, loadOrg('demo').allowed_bash.length], [{ access: 'full', release: 'auto' }, 2]);
  savePermissions('demo', { access: 'project' });
  assert.equal(loadOrg('demo').permissions.access, 'project');
  const before = readFileSync(join(process.env.PROJECTS_DIR!, 'demo.yaml'), 'utf8');
  for (const bad of [{ access: 'none' }, { release: 'never' }, { commands: ['a)b'] }] as any[]) assert.throws(() => savePermissions('demo', bad));
  assert.equal(readFileSync(join(process.env.PROJECTS_DIR!, 'demo.yaml'), 'utf8'), before);
});

test('invalid settings are refused and the file is left alone', () => {
  writeOrg('demo', 'unused');
  const before = readFileSync(file, 'utf8');
  assert.throws(() => saveAgentSettings('demo', 'web', { runtime: 'claude', model: 'opus', effort: 'turbo' }), /turbo/);
  assert.throws(() => saveAgentSettings('demo', 'web', { runtime: 'claude', model: 'op us; rm', effort: null }), /模型名/);
  assert.throws(() => saveAgentSettings('demo', 'nobody', { runtime: 'claude', model: null, effort: null }));
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('each subscription has its own limits and use; without any it goes by the project\'s', () => {
  writeOrg('demo', 'unused');
  writeFileSync(file, `# keep me\n${readFileSync(file, 'utf8')}`);
  const before = loadOrg('demo');
  assert.equal(pauseLimits(before, 'codex').pause_at_utilization, 0.9);
  assert.equal(runtimeUse(before, 'codex'), 'full');

  saveSubscription('demo', 'codex', { seven_day: 0.5, use: 'review' });
  saveSubscription('demo', 'claude', { five_hour: 0.7 });
  let org = loadOrg('demo');
  const own = (id: string) => [pauseLimits(org, id).pause_at_utilization, pauseLimits(org, id).pause_at_weekly_utilization];
  assert.deepEqual(own('codex'), [0.9, 0.5]);
  assert.deepEqual(own('claude'), [0.7, 0.95]);
  assert.match(readFileSync(file, 'utf8'), /# keep me/);

  const later = new Date(Date.now() + 3_600_000);
  const quota = (util: number) => ({ limited: false, five_hour_util: null, five_hour_resets_at: null, seven_day_util: util, seven_day_resets_at: later }) as any;
  assert.equal(mayStart(org, 'codex', quota(0.4), 'review'), true);
  assert.equal(mayStart(org, 'codex', quota(0.4)), false, 'kept for reviews');
  assert.equal(mayStart(org, 'codex', quota(0.6), 'review'), false, 'above its own limit');
  assert.equal(mayStart(org, 'claude', quota(0.6)), true, 'the other one is not affected');

  saveSubscription('demo', 'codex', { use: 'off' });
  org = loadOrg('demo');
  assert.deepEqual([org.disabled_runtimes, org.review_only_runtimes], [['codex'], []]);
  assert.equal(mayStart(org, 'codex', undefined, 'review'), false);
  saveSubscription('demo', 'codex', { use: 'full' });
  org = loadOrg('demo');
  assert.deepEqual([org.disabled_runtimes, org.review_only_runtimes, own('codex')], [[], [], [0.9, 0.5]], 'back on, with its limits');
  assert.equal(mayStart(org, 'codex', undefined), true);
});

test('subscription settings that make no sense are refused and the file is left alone', () => {
  writeOrg('demo', 'unused');
  const before = readFileSync(file, 'utf8');
  assert.throws(() => saveSubscription('demo', 'claude', { use: 'review' }), /^Error: 看板主任、档案员 .*不能只做审查/);
  assert.throws(() => saveSubscription('demo', 'codex', { use: 'sometimes' as any }), /full/);
  for (const n of [0, 0.05, 1.2, NaN, '0.5' as any, null as any]) assert.throws(() => saveSubscription('demo', 'codex', { five_hour: n }), /10% 到 100%/, String(n));
  assert.throws(() => saveSubscription('demo', 'constructor' as any, { use: 'off' }), /unknown runtime/);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('accounts: agents name a vendor, the settings decide which account does the work', async () => {
  const { accountEnv, addSubscription, isSubscriptionId, listSubscriptions, loginCommand, removeSubscription, renameSubscription } = await import('../src/subscriptions.ts');
  const { accountFor } = await import('../src/project.ts');
  const { config } = await import('../src/config.ts');
  writeOrg('demo', 'unused');
  assert.deepEqual(listSubscriptions().map((s) => [s.id, s.name]), [['claude', 'Claude Code'], ['codex', 'Codex CLI']]);
  assert.deepEqual([accountEnv('claude'), loginCommand('codex')], [{}, 'codex login'], 'the first account is the one the CLI has');
  assert.deepEqual(['claude', 'claude-2', 'codex-10', 'claude-1', 'claude-0', 'claude-02', 'claude-x', 'constructor'].map(isSubscriptionId), [true, true, true, false, false, false, false, false]);

  const second = addSubscription('codex', '');
  const claude2 = addSubscription('claude', '公司');
  assert.deepEqual(listSubscriptions().map((s) => s.name), ['Claude Code', '公司', 'Codex CLI', 'Codex CLI 2']);
  assert.deepEqual(accountEnv(second), { CODEX_HOME: join(config.accountsDir, second) });
  assert.equal(loginCommand(claude2, 'linux').replaceAll("'", ''), `CLAUDE_CONFIG_DIR=${join(config.accountsDir, claude2)} claude auth login`);
  assert.match(loginCommand(claude2, 'win32'), /^cmd \/c "set CLAUDE_CONFIG_DIR=.*claude-2&& claude auth login"$/, 'the same in both shells of Windows');
  assert.throws(() => renameSubscription('codex', '公司'), /已经有一个/);
  assert.throws(() => renameSubscription('codex', 'x'.repeat(25)), /最多 24/);
  assert.throws(() => renameSubscription('claude-9', 'x'), /没有这个/);
  assert.throws(() => removeSubscription('claude'), /没有这个/, 'the first account can only be switched off');

  // the account of the one who asks, else the first that is on for it
  const pick = (...a: [string, ('work' | 'review')?, string?]) => accountFor(loadOrg('demo'), ...a);
  assert.deepEqual([pick('claude'), pick('claude', 'work', claude2), pick('codex', 'work', claude2), pick(second)], ['claude', claude2, 'codex', second]);
  saveSubscription('demo', 'codex', { use: 'review' });
  assert.deepEqual([pick('codex'), pick('codex', 'review')], [second, 'codex']);
  saveSubscription('demo', second, { use: 'off', seven_day: 0.3 });
  assert.equal(pick('codex'), 'codex', 'none is on: as asked');
  assert.equal(pauseLimits(loadOrg('demo'), second).pause_at_weekly_utilization, 0.3);

  // an account that is not on this machine starts nothing, and agents cannot sit on one kept for reviews
  assert.equal(runtimeUse(loadOrg('demo'), 'claude-7'), 'off');
  saveSubscription('demo', claude2, { use: 'review' });
  assert.throws(() => saveAgentSettings('demo', 'web', { runtime: claude2, model: null, effort: null }), /只做审查/);
  saveSubscription('demo', claude2, { use: 'full' });
  saveAgentSettings('demo', 'web', { runtime: claude2, model: null, effort: null });
  assert.equal(agentSettings(loadOrg('demo'), 'web').runtime, claude2);
});
