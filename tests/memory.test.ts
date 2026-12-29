import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeRemote, setupEnv, writeOrg } from './helpers.ts';

const dir = setupEnv();
writeOrg('demo', makeRemote(dir));
const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg } = await import('../src/project.ts');
const memory = await import('../src/memory.ts');
const store = await import('../src/store.ts');
const { git } = await import('../src/git.ts');

const db = createPool(config.testDatabaseUrl);
const file = () => join(memory.memoryRepo('demo'), 'AGENTS.md');

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
});
after(() => db.end());

const repo = () => memory.memoryRepo('demo');
const at = (name: string) => join(repo(), name);
const text = (name: string) => readFileSync(at(name), 'utf8');
const agentNamed = async (name: string) => (await store.getAgentByName(db, 'demo', name))!;
const load = async () => (await memory.loadMemory('demo'))!;
const publish = async (summary = 'edit') => memory.publishMemory('demo', summary);
const published = async () => {
  const r = await publish();
  assert.ok('rev' in r, 'error' in r ? r.error : '');
  return r;
};
const refused = async (why: RegExp) => {
  const r = await publish();
  assert.ok('error' in r, 'should have been refused');
  assert.match(r.error, why);
};

test('the project gets an archivist and a memory repo with a section per lead', async () => {
  assert.ok(await store.getAgentByName(db, 'demo', 'archivist'));
  const m = await load();
  assert.match(m.core, /### web/);
  assert.match(m.ceo, /## 仍然有效/);
  assert.match(m.decisions, /原文/);
  assert.deepEqual(m.topics, []);
});

test('each agent reads only its share of the memory', async () => {
  const text = [
    '# demo', '', '## CEO 的决定', '- 用 PostgreSQL', '', '## 项目约定', '- 提交信息用英文', '',
    '## 领域备忘', '', '### web', '- 看板用 FastAPI', '', '### core', '- 风控先过 RiskEngine', '',
  ].join('\n');
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const director = await store.getDirector(db, 'demo');
  const forWeb = memory.memoryFor(web, text);
  assert.match(forWeb, /用 PostgreSQL/);
  assert.match(forWeb, /看板用 FastAPI/);
  assert.doesNotMatch(forWeb, /RiskEngine/, 'another lead’s domain notes stay out');
  const forDirector = memory.memoryFor(director, text);
  assert.match(forDirector, /提交信息用英文/);
  assert.doesNotMatch(forDirector, /FastAPI|RiskEngine/);
});

test('a CEO answer is kept word for word, reaches everybody at once, and nobody can change it', async () => {
  // the archivist is in the middle of an edit when the answer arrives
  writeFileSync(file(), text('AGENTS.md').replace('## 踩过的坑\n', '## 踩过的坑\n\n- 改到一半的条目\n'), 'utf8');
  await memory.recordCeoDecision('demo', '- 2026-12-21 #9「部署节奏」：每步部署后再做下一步');
  const m = await load();
  assert.match(m.decisions, /#9「部署节奏」：每步部署后再做下一步/);
  assert.doesNotMatch(m.core, /改到一半/, 'the unfinished edit is not published along with it');
  assert.match(text('AGENTS.md'), /改到一半/, 'and not lost either');
  const view = memory.viewFor(await agentNamed('web'), m);
  assert.match(view.recent, /每步部署后再做下一步/);
  assert.doesNotMatch(view.core, /每步部署后再做下一步/, 'the cached part stays as it was');

  writeFileSync(at('DECISIONS.md'), text('DECISIONS.md').replace('每步部署后再做下一步', '可以连着部署'), 'utf8');
  await refused(/只能由协调器追加/);
  assert.match(text('DECISIONS.md'), /每步部署后再做下一步/, 'rolled back');
  assert.match(text('AGENTS.md'), /改到一半/, 'the rest of the edit is kept');
  const r = await published();
  assert.deepEqual(r.uncovered, [9]);
  assert.match((await load()).core, /改到一半/);
});

test('CEO rules take effect only once the director has compared them with the originals', async () => {
  await memory.recordCeoDecision('demo', '- 2026-12-22 #10「看板颜色」：绿色');
  await memory.recordCeoDecision('demo', '- 2026-12-23 #12「部署节奏」：测试通过后可以连着部署');
  const rules = (valid: string, retired = '') => writeFileSync(at('CEO.md'), `# CEO\n\n## 仍然有效\n\n${valid}\n\n## 不再适用\n\n${retired}\n`, 'utf8');

  rules('- 测试通过后可以连着部署');
  await refused(/没有注明出处/);
  rules('- 测试通过后可以连着部署（卡 #9、#99）');
  await refused(/没有这些卡：#99/);
  rules('- 测试通过后可以连着部署（卡 #9、#12）', '- 看板颜色已经改完');
  await refused(/「不再适用」要写成/);

  rules('- 可以连着部署（卡 #9、#12）', '- #10：一次性的，已经改完');
  assert.equal((await published()).rules, 'sent');
  assert.equal((await published()).rules, 'waiting', 'not sent twice');
  assert.doesNotMatch((await load()).ceo, /连着部署/, 'not in effect yet');
  const draft = (await memory.rulesDraft('demo'))!;
  assert.equal(draft.items.length, 2);
  assert.match(draft.items[0], /可以连着部署[\s\S]*#9「部署节奏」：每步部署后[\s\S]*#12「部署节奏」：测试通过后/);
  assert.match(draft.items[1], /不再适用[\s\S]*#10「看板颜色」/);

  // sent back: the condition got lost
  assert.ok('rev' in (await memory.resolveRulesDraft('demo', draft.hash, false)));
  assert.equal(await memory.rulesDraft('demo'), null);
  assert.equal((await published()).rules, 'rejected', 'the same text is not sent again');
  rules('- 测试通过后可以连着部署（卡 #9、#12）', '- #10：一次性的，已经改完');
  assert.equal((await published()).rules, 'sent');
  assert.match(((await memory.resolveRulesDraft('demo', draft.hash, true)) as any).error, /又更新了/, 'an outdated version cannot be approved');
  const fixed = (await memory.rulesDraft('demo'))!;
  assert.ok('rev' in (await memory.resolveRulesDraft('demo', fixed.hash, true)));

  const view = memory.viewFor(await agentNamed('director'), await load());
  assert.match(view.core, /测试通过后可以连着部署（卡 #9、#12）/);
  assert.doesNotMatch(view.core, /一次性的/);
  assert.equal(view.recent, '', 'every answer is covered now');

  // a card that was covered cannot silently disappear later
  rules('- 测试通过后可以连着部署（卡 #12）', '- #10：一次性的，已经改完');
  await refused(/漏掉了[\s\S]*#9/);
  rules('- 测试通过后可以连着部署（卡 #9、#12）', '- #10：一次性的，已经改完');
  assert.equal((await published()).rules, 'unchanged');
});

test('topics: only the index goes to everybody; a bad topic file is refused and kept for correction', async () => {
  mkdirSync(at('topics'), { recursive: true });
  writeFileSync(at('topics/deploy.md'), '# 部署\n\n- 先备份\n', 'utf8');
  await refused(/第二行要写/);
  assert.match(text('topics/deploy.md'), /先备份/);
  const before = memory.viewFor(await agentNamed('web'), await load());
  writeFileSync(at('topics/deploy.md'), '# 部署\n> 什么时候读：改部署脚本时\n\n- 先备份数据库\n  - 用 pg_dump\n- 再停机器人\n', 'utf8');
  await published();
  const view = memory.viewFor(await agentNamed('web'), await load());
  assert.match(view.core, /`deploy` 部署。什么时候读：改部署脚本时/);
  assert.doesNotMatch(view.core, /先备份数据库/);
  assert.notEqual(view.core, before.core);

  // a change inside a topic leaves the text everybody has cached alone
  writeFileSync(at('topics/deploy.md'), `${text('topics/deploy.md')}- 最后看日志\n`, 'utf8');
  await published();
  assert.equal(memory.viewFor(await agentNamed('web'), await load()).core, view.core);
  writeFileSync(at('topics/deploy.md'), `${text('topics/deploy.md')}${'- 很长\n'.repeat(1500)}`, 'utf8');
  await refused(/拆成两个主题/);
  await git(repo(), 'checkout', '--', 'topics');

  writeFileSync(at('topics/old.md'), '# 旧\n> 什么时候读：不用读\n\n- 旧\n', 'utf8');
  await published();
  assert.equal((await load()).topics.length, 2);
  writeFileSync(at('topics/old.md'), '', 'utf8');
  await published();
  assert.deepEqual((await load()).topics.map((t) => t.name), ['deploy'], 'an emptied topic is removed');
});

test('an update carries new and reworded entries in full, and names the dropped ones', () => {
  const entry = (n: number) => `- 第 ${n} 条`;
  const before = `# m\n\n## 约定\n\n${entry(1)}\n${entry(2)}\n  - 细节 A\n${entry(3)}\n\n## 主题索引（怎么用）\n- \`x\` 旧说明`;
  assert.equal(memory.memoryDelta(before, before), null);
  assert.equal(memory.memoryDelta(before, before.replace(`${entry(1)}\n${entry(2)}\n  - 细节 A`, `${entry(2)}\n  - 细节 A\n${entry(1)}`)), null, 'a new order says nothing new');
  const d = memory.memoryDelta(before, before.replace('细节 A', '细节 B').replace(`${entry(3)}\n`, '').replace('（怎么用）', '（换了说明）'))!;
  assert.match(d, /新增或改写的条目（全文）：\n\n〔约定〕\n- 第 2 条\n  - 细节 B/);
  assert.match(d, /不再有效的旧条目[\s\S]*〔约定〕第 2 条…?\n- 〔约定〕第 3 条$/);
  assert.doesNotMatch(d, /第 1 条|主题索引/, 'what did not change stays out');
});

test('a new session keeps the cached memory and gets the changes, until they are worth a new version', async () => {
  const web = await agentNamed('web');
  const original = text('AGENTS.md');
  const lines = Array.from({ length: 60 }, (_, i) => `- 约定 ${i}：这是一条长度差不多的普通约定，用来把核心撑大`);
  const write = (extra: string[]) => writeFileSync(file(), original.replace('## 项目约定\n', `## 项目约定\n\n${[...lines, ...extra].join('\n')}\n`), 'utf8');
  write([]);
  const base = (await published()).rev;
  const first = await load();
  const fresh = { resumed: false, seen: null };

  const cold = await memory.sessionMemory(web, first, { ...fresh, base: null });
  assert.deepEqual([cold.base, cold.update, cold.whole], [base, null, null]);
  assert.match(cold.system, /约定 59/);

  write(['- 新约定：先备份']);
  await published();
  const kept = await memory.sessionMemory(web, await load(), { ...fresh, base });
  assert.equal(kept.system, cold.system, 'the same to the letter, so the cache holds');
  assert.equal(kept.base, base);
  assert.match(kept.update!, /新约定：先备份/);
  const expired = await memory.sessionMemory(web, await load(), { ...fresh, base: null });
  assert.match(expired.system, /新约定：先备份/);
  assert.equal(expired.update, null);

  write(Array.from({ length: 15 }, (_, i) => `- 新约定 ${i}：又一条长度差不多的普通约定，攒起来就多了`));
  await published();
  const swapped = await memory.sessionMemory(web, await load(), { ...fresh, base });
  assert.match(swapped.system, /新约定 14/);
  assert.equal(swapped.update, null);
  assert.equal(swapped.base, (await load()).rev);

  // a resumed session keeps its system prompt whatever happens: changes since what it has seen, or all of it
  const seen = (rev: string) => memory.sessionMemory(web, first, { resumed: true, seen: rev, base: null });
  assert.deepEqual([(await seen(base)).update, (await seen(base)).whole], [null, null]);
  assert.match((await seen(swapped.base)).update!, /不再有效的旧条目[\s\S]*新约定 14/);
  assert.match((await seen('0000000')).whole!, /约定 59/, 'an unknown version: everything');

  writeFileSync(file(), original, 'utf8');
  await published();
});

test('search finds entries anywhere, all words first, and says what is outdated', async () => {
  writeFileSync(at('ARCHIVE.md'), '# 存档\n\n## 存档 2026-12-20\n\n- 部署前不用备份（已被 #12 取代）\n', 'utf8');
  await published();
  const m = await load();
  const hits = memory.searchMemory(m, '部署 #12', 8);
  assert.match(hits[0].where, /CEO 的规则/);
  assert.match(hits.at(-1)!.where, /存档（已过时）/);
  assert.deepEqual(memory.searchMemory(m, 'pg_dump', 8).map((h) => h.text), ['- 先备份数据库\n  - 用 pg_dump'], 'the whole entry, not the line');
  assert.equal(memory.searchMemory(m, '#1', 8).length, 0, '#1 is not #12');
  assert.equal(memory.searchMemory(m, '不存在的词', 8).length, 0);
});

test('a memory from before the split keeps every word', async () => {
  const org = { ...loadOrg('demo'), id: 'old' };
  const oldRepo = memory.memoryRepo('old');
  mkdirSync(oldRepo, { recursive: true });
  await git(oldRepo, 'init', '-q');
  const cards = ['- 2026-12-21 #1「语言」：Q1 用什么？ → 中文', '- 2026-12-22 #3「节奏（超时按默认）」：连着做'];
  writeFileSync(
    join(oldRepo, 'AGENTS.md'),
    `# old\n\n## CEO 的决定\n\n（由协调器自动追加，档案员不能修改）\n\n${cards.join('\n')}\n\n## 项目约定\n\n- 用英文提交\n\n## 踩过的坑\n\n## 领域备忘\n\n### web\n\n### core\n`,
    'utf8',
  );
  await git(oldRepo, 'add', '-A');
  await git(oldRepo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'old');
  assert.equal(await memory.ensureMemory(org), true);
  assert.equal(await memory.ensureMemory(org), false, 'only once');
  const m = (await memory.loadMemory('old'))!;
  assert.doesNotMatch(m.core, /CEO 的决定/);
  assert.match(m.core, /用英文提交/);
  assert.deepEqual(memory.decisionLines(m.decisions).map((d) => d.text), cards);
  const view = memory.viewFor(await agentNamed('director'), m);
  for (const c of cards) assert.ok(view.core.includes(c), 'agents still read every decision');
  assert.equal(view.recent, '');
});

test('notebooks are append-only, even at the database level', async () => {
  const web = (await store.getAgentByName(db, 'demo', 'web'))!;
  const id = await store.appendNote(db, { agentId: web.id, kind: 'fact', text: 'pytest 要先 uv sync' });
  await assert.rejects(db.query(`UPDATE notebook_entries SET text = 'changed' WHERE id = $1`, [id]), /cannot be edited/);
  await assert.rejects(db.query(`DELETE FROM notebook_entries WHERE id = $1`, [id]), /cannot be deleted/);

  // submitting and reviewing only touch the review fields; the submitter gets a receipt
  assert.equal(await store.submitNotes(db, web.id, [id], '别人也会遇到'), 1);
  assert.equal(await store.submitNotes(db, web.id, [id], 'again'), 0, 'no double submission');
  await store.reviewNote(db, 'demo', id, 'accepted', '写进了项目约定');
  const notes = await store.readNotes(db, web.id);
  assert.equal(notes.find((n) => n.id === id).review_status, 'accepted');
  assert.match(notes.find((n) => n.kind === 'receipt').text, new RegExp(`#${id} 已采纳`));
});

test('ARCHIVE.md only grows: forgotten entries stay on record', async () => {
  const archive = join(memory.memoryRepo('demo'), 'ARCHIVE.md');
  writeFileSync(archive, `${readFileSync(archive, 'utf8')}- 2026-12-21 旧约定（被 ADR-026 取代）\n`, 'utf8');
  assert.ok('rev' in (await memory.publishMemory('demo', 'archive one entry')));
  writeFileSync(archive, '# 存档\n', 'utf8'); // trying to drop what was archived
  const r = await memory.publishMemory('demo', 'rewrite history');
  assert.ok('error' in r && /只能在末尾追加/.test(r.error));
  assert.match(readFileSync(archive, 'utf8'), /旧约定/, 'rolled back');
});
