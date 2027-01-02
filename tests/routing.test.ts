import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { setupEnv, writeOrg } from './helpers.ts';

setupEnv();
const { loadOrg, saveSubscription } = await import('../src/project.ts');
const { reviewSettings, route, runSettings, usualFor, usualReview, whyNot } = await import('../src/routing.ts');
const subs = await import('../src/subscriptions.ts');
const { addRuntime, isRuntime, runtimes, specOf, wordsOf } = await import('../src/runtimes/catalog.ts');
const { homeEnv } = await import('../src/runtimes/home.ts');
const { config } = await import('../src/config.ts');

let limited: string[] = [];
const later = new Date(Date.now() + 3_600_000);
const db = { query: async () => ({ rows: limited.map((runtime) => ({ runtime, limited: true, five_hour_util: null, seven_day_util: null, seven_day_resets_at: later })) }) } as any;
const go = async (kind: any, o = {}) => {
  const r = await route(db, loadOrg('demo'), kind, o);
  return [r.runtime, r.skipped.map((s) => `${s.id}: ${s.why}`).join(', '), ...(r.trial ? ['trial'] : []), ...(r.waits ? ['waits'] : [])];
};
const signedIn = (id: string, can = {}, o = {}) => subs.noteAccount(id, { installed: true, loggedIn: true, plan: 'pro', can, ...o });
const file = () => join(config.accountsDir, 'subscriptions.json');

beforeEach(() => {
  writeOrg('demo', 'unused');
  limited = [];
  if (existsSync(file())) writeFileSync(file(), '{}');
  signedIn('claude', { search: true, image: false });
  signedIn('codex', { search: true, image: true });
});

test('the order of the subscriptions decides, among those that can do it', async () => {
  assert.deepEqual(await go('code'), ['claude', '']);
  assert.deepEqual(await go('image'), ['codex', 'claude: cannot']);
  subs.orderSubscriptions(['codex', 'claude']);
  assert.deepEqual(subs.listSubscriptions().map((s) => s.id), ['codex', 'claude']);
  assert.deepEqual([await go('code'), await go('image')], [['codex', ''], ['codex', '']]);

  // limits, sign-ins and the CEO's settings
  limited = ['codex'];
  assert.deepEqual(await go('code'), ['claude', 'codex: limit']);
  assert.deepEqual(await go('image'), ['codex', 'codex: limit, claude: cannot', 'waits'], 'it waits for the only one that can');
  limited = [];
  saveSubscription('demo', 'codex', { use: 'review' });
  assert.deepEqual([await go('research'), await go('review'), await go('image')], [['claude', 'codex: reviews-only'], ['codex', ''], [null, 'codex: reviews-only, claude: cannot']]);
  saveSubscription('demo', 'codex', { use: 'off' });
  assert.deepEqual(await go('image'), [null, 'codex: off, claude: cannot']);
  assert.equal(whyNot((await route(db, loadOrg('demo'), 'image')).skipped), 'Codex CLI 目前停用了，Claude Code 做不了这类任务');
  saveSubscription('demo', 'codex', { use: 'full' });
  subs.noteSignedOut('codex');
  assert.deepEqual(await go('code'), ['claude', 'codex: signed-out']);
});

test('a review goes to another vendor than the author’s; before a release to no other', async () => {
  assert.deepEqual(await go('review', { author: 'claude' }), ['codex', 'claude: same-vendor']);
  assert.deepEqual(await go('review', { author: 'codex' }), ['claude', '']);
  limited = ['codex'];
  assert.deepEqual(await go('review', { author: 'claude' }), ['claude', '']);
  assert.deepEqual(await go('review', { author: 'claude', onlyOthers: true }), ['codex', 'claude: same-vendor, codex: limit', 'waits']);
});

test('a tool that is not on this computer is not spoken of: the card then says that there is no other vendor', async () => {
  subs.noteAccount('claude', { installed: true, loggedIn: false, plan: null });
  assert.deepEqual(await go('review', { author: 'codex', onlyOthers: true }), [null, 'claude: signed-out, codex: same-vendor']);
  subs.noteAccount('claude', { installed: false, loggedIn: false, plan: null });
  assert.deepEqual(await go('review', { author: 'codex', onlyOthers: true }), [null, 'codex: same-vendor']);
  assert.deepEqual(await go('code'), ['codex', '']);
});

test('a tool that nobody knows yet: added by its command, tried after the ones that surely can, and remembered', async () => {
  const id = addRuntime('  some-agent --acp "a b" ', 'Some Agent');
  assert.deepEqual([id, runtimes()[id].acp, isRuntime(id), specOf(id).label], ['someagent', ['some-agent', '--acp', 'a b'], true, 'Some Agent']);
  assert.equal(addRuntime('some-agent --acp "a b"', ''), id, 'the same command is the same tool');
  assert.equal(addRuntime('copilot --acp', ''), 'copilot', 'one of the list');
  assert.equal(addRuntime('/opt/x/claude --acp', ''), 'claudex2');
  for (const bad of ['', '  ', 'a; rm -rf x', 'a | b', 'a $(b)', 'a > b']) assert.throws(() => wordsOf(bad), /启动命令/, bad);

  assert.ok(!subs.listSubscriptions().some((s) => s.vendor === id), 'the tool is there, an account not yet');
  assert.equal(subs.addSubscription(id, ''), id);
  assert.deepEqual(subs.listSubscriptions().map((s) => [s.id, s.name]).at(-1), [id, 'Some Agent']);
  assert.equal(subs.addSubscription(id, 'Work'), `${id}-2`);
  // each of its accounts has a home directory, the first one, too
  assert.deepEqual([subs.accountEnv(id), subs.accountEnv(`${id}-2`)], [homeEnv(join(config.accountsDir, id)), homeEnv(join(config.accountsDir, `${id}-2`))]);
  assert.match(subs.loginCommand('copilot', 'darwin'), /^HOME=\S+copilot'? copilot login$/);
  assert.match(subs.loginCommand('copilot', 'win32'), /^cmd \/c "set HOME=.*&& set USERPROFILE=.*&& set APPDATA=.*&& set LOCALAPPDATA=.*&& copilot login"$/);

  subs.orderSubscriptions([id, 'claude', 'codex', `${id}-2`]);
  signedIn(id);
  assert.deepEqual(await go('code'), [id, '']);
  assert.deepEqual(await go('image'), ['codex', `${id}: unsure, claude: cannot`], 'one that surely can comes first');
  subs.noteSignedOut('codex');
  assert.deepEqual(await go('image'), [id, '', 'trial']);
  subs.learn(id, 'image', false);
  assert.deepEqual(await go('image', { not: [{ id: `${id}-2`, why: 'cannot' }] }), [null, `${id}: cannot, claude: cannot, codex: signed-out, ${id}-2: cannot`]);
  assert.deepEqual(subs.abilitiesOf(id, ['code', 'search', 'image'], 'full'), { code: true, image: false });
  signedIn(id, {}, { plan: 'max' });
  assert.equal(subs.canDo(id, 'image', 'full'), undefined, 'another plan, another try');
  const all = JSON.parse(readFileSync(file(), 'utf8'));
  all.learned[id].image = { yes: false, plan: 'max', at: new Date(Date.now() - 8 * 86400_000).toISOString() };
  writeFileSync(file(), JSON.stringify(all));
  assert.equal(subs.canDo(id, 'image', 'full'), undefined, 'and after a week');

  subs.removeSubscription(`${id}-2`);
  assert.ok(isRuntime(id));
  subs.removeSubscription(id);
  assert.ok(!isRuntime(id) && isRuntime('copilot'), 'a tool the user added goes with its last account');
  assert.throws(() => subs.removeSubscription('claude'), /没有这个订阅/);
  // a project that still names it loads, and leaves it out
  writeFileSync(join(process.env.PROJECTS_DIR!, 'demo.yaml'), `${readFileSync(join(process.env.PROJECTS_DIR!, 'demo.yaml'), 'utf8')}\nreview_only_runtimes: [${id}]\n`);
  assert.deepEqual(await go('code'), ['claude', '']);
});

test('the order: what is wrong is refused, what is new goes to the end', () => {
  for (const bad of [null, 'claude', ['claude', 'claude'], ['nobody'], [1]]) assert.throws(() => subs.orderSubscriptions(bad), /顺序/);
  subs.orderSubscriptions(['codex']);
  assert.deepEqual(subs.listSubscriptions().map((s) => s.id), ['codex', 'claude']);
  const many = Array.from({ length: 40 }, () => subs.addSubscription('claude', ''));
  assert.deepEqual(subs.listSubscriptions().slice(0, 2).map((s) => s.id), ['codex', 'claude']);
  subs.orderSubscriptions([many[39], 'claude']);
  assert.deepEqual(subs.listSubscriptions().slice(0, 4).map((s) => s.id), [many[39], 'claude', 'codex', many[0]]);
  for (const id of many) subs.removeSubscription(id);
});

test('the model: what the vendor has of what was asked for, else what fits the work', () => {
  const lead = { runtime: 'claude', model: 'opus', worker: { runtime: 'claude', model: 'sonnet' } } as any;
  assert.deepEqual(runSettings('claude', {}, lead), { model: 'sonnet', effort: null });
  assert.deepEqual(runSettings('claude', { level: 'hard' }, lead), { model: 'claude-opus-5-6', effort: null });
  assert.deepEqual(runSettings('claude', { model: 'haiku', effort: 'low' }, lead), { model: 'haiku', effort: 'low' });
  assert.deepEqual(runSettings('codex', { model: 'haiku', level: 'hard' }, lead), { model: null, effort: null }, 'another vendor’s model means nothing there');
  assert.deepEqual(runSettings('codex', { model: 'gpt-9', asked: true }, lead), { model: 'gpt-9', effort: null });
  assert.deepEqual(runSettings('claude-2', {}, { ...lead, worker: { runtime: 'codex', model: 'x' } }), { model: 'opus', effort: null });
  const org = (review: object) => ({ review: { enabled: true, ...review } }) as any;
  assert.deepEqual(reviewSettings(org({ runtime: 'codex', model: 'gpt-9', effort: 'high' }), 'codex'), { model: 'gpt-9', effort: 'high' });
  assert.deepEqual(reviewSettings(org({ runtime: 'codex', model: 'gpt-9' }), 'claude'), { model: null, effort: null });
  assert.deepEqual(reviewSettings(org({ model: 'gpt-6-luna' }), 'codex'), { model: 'gpt-6-luna', effort: null });
});

test('the page is told what one-shot agents and the review really run on', async () => {
  const org = loadOrg('demo');
  const jobs = Object.fromEntries((await usualFor(db, org, org.leads[0])).map((u) => [u.kind, u]));
  assert.deepEqual([jobs.code.runtime, jobs.review.runtime, jobs.image.runtime], ['claude', 'codex', 'codex'], 'as the work would be handed out');
  assert.deepEqual({ model: jobs.code.model, effort: jobs.code.effort }, runSettings('claude', {}, org.leads[0]));
  assert.equal(jobs.code.hard?.model, specOf('claude').hard, 'hard work gets the strong model');
  assert.equal((await usualReview(db, org))?.runtime, 'codex', 'another vendor than the author');

  const open = { ...org, review: { ...org.review, runtime: undefined } } as typeof org; // names nobody
  limited = ['codex'];
  assert.equal((await usualReview(db, open))?.runtime, 'codex', 'it waits for the quota');
  subs.noteAccount('codex', { installed: true, loggedIn: false, plan: null });
  assert.equal(await usualReview(db, open), null, 'nobody else is left to review');
  assert.equal((await usualFor(db, org, org.leads[0])).some((u) => u.kind === 'image'), false, 'what nobody can do is left out');
});

test('a model counts as known once the tool has offered it, by its short name or the full one', () => {
  assert.equal(subs.hasModel('codex', 'gpt-new'), false);
  assert.equal(runSettings('codex', { model: 'gpt-new' }).model, null);
  subs.noteModels('codex', [{ id: 'new', is: 'gpt-new', label: 'GPT New', effort: 'low', usual: true }]);
  assert.deepEqual([subs.hasModel('codex', 'gpt-new'), subs.hasModel('codex', 'new'), subs.hasModel('claude', 'gpt-new')], [true, true, false]);
  assert.equal(runSettings('codex', { model: 'gpt-new' }).model, 'gpt-new');
  subs.noteModels('codex', []);
});

test('two accounts of one tool whose models come from different vendors can review each other', () => {
  signedIn('claude', {}, { at: 'a.example.cn' });
  signedIn('claude-2', {}, { at: 'b.example.cn' });
  assert.equal(subs.sameMaker('claude', 'claude-2'), false);
  signedIn('claude-2', {}, { at: 'a.example.cn' });
  assert.equal(subs.sameMaker('claude', 'claude-2'), true);
  assert.equal(subs.sameMaker('claude', 'codex'), false);
});
