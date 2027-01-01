import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { runInNewContext, Script } from 'node:vm';
import { makeRemote, sampleCard, setupEnv, writeOrg } from './helpers.ts';

const dir = setupEnv();
const remote = makeRemote(dir);
writeOrg('demo', remote);
writeOrg('other', remote);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { createApp } = await import('../src/server.ts');
const { chosen } = await import('../src/history.ts');
const { nowIn } = await import('../src/progress.ts');
const { createWorker, getWorker, updateWorker } = await import('../src/workers.ts');
const store = await import('../src/store.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let base = '';
const get = async (path: string): Promise<any> => (await fetch(`${base}/api${path}`)).json();
let director: { id: number };
let web: { id: number };

// a decision of `days` ago that has been answered
async function decided(title: string, days: number, answer: object, status: 'answered' | 'rework' = 'answered', card: object = sampleCard): Promise<number> {
  const d = await store.insertDecision(db, { projectId: 'demo', raisedBy: web.id, level: 'ceo', kind: 'choice', title, context: `背景 ${title}`, card });
  await store.closeDecision(db, d.id, status, answer, 'ceo');
  await db.query('UPDATE decisions SET answered_at = now() - make_interval(days => $2) WHERE id = $1', [d.id, days]);
  return d.id;
}

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
  await initProject(db, loadOrg('other'));
  director = (await store.getAgentByName(db, 'demo', 'director'))!;
  web = (await store.getAgentByName(db, 'demo', 'web'))!;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on('request', createApp(db, null as never));
});
after(async () => {
  server.close();
  await db.end();
});

test('the page at /desk/ is served, with everything it asks for', async () => {
  const html = await (await fetch(`${base}/desk/`)).text();
  const parts = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((m) => m[1]);
  assert.ok(parts.length >= 9);
  const scripts: string[] = [];
  for (const part of parts) {
    const res = await fetch(new URL(part, `${base}/desk/`));
    assert.equal(res.status, 200, part);
    if (part.endsWith('.js')) scripts.push(await res.text());
  }
  new Script(scripts.join('\n')); // they share one scope: the same name declared twice would stop the page
  // of two functions with one name the later one silently takes the place of the other
  const names = scripts.flatMap((s) => [...s.matchAll(/^(?:async )?function (\w+)/gm)].map((m) => m[1]));
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
  assert.equal((await fetch(`${base}/desk/img/c01.jpg`)).status, 200);
});

test('the conversation holds what was said and decided, in order, page by page; reports and tasks stay beside it', async () => {
  const task = await store.createTask(db, { projectId: 'demo', ownerAgentId: web.id, createdBy: director.id, title: '导出', brief: 'x', acceptance: 'y' });
  await store.updateTask(db, task.id, { status: 'doing', progressPct: 50 }, web.id);
  await store.updateTask(db, task.id, { status: 'done', progressPct: 100, note: '测试通过' }, web.id);
  const { rows: [idea] } = await db.query(`INSERT INTO ideas (project_id, text) VALUES ('demo', '想要导出') RETURNING id`);
  await store.triageIdea(db, 'demo', idea.id, { status: 'planned', note: '已安排', taskId: task.id }, director.id);
  await store.publishBriefing(db, 'demo', { progressMd: '进行中', openQuestion: null } as never);
  const open = await store.insertDecision(db, { projectId: 'demo', raisedBy: web.id, level: 'ceo', kind: 'choice', title: '还没有定', context: '', card: sampleCard });
  const inside = await store.insertDecision(db, { projectId: 'demo', raisedBy: web.id, level: 'director', waitingOn: director.id, kind: 'choice', title: '团队内部', context: '', card: sampleCard });
  const id = await decided('月报', 1, { answers: { Q1: { option: 'B' } }, files: [{ id: 7, name: 'a.png', path: '/secret/a.png' }] });

  const { items, older } = await get('/projects/demo/feed');
  assert.deepEqual(items.map((x: any) => x.kind), ['decision', 'idea', 'reply']);
  assert.equal(older, null);
  assert.equal(items[0].decision.id, id);
  assert.deepEqual(items[0].decision.answer.files, [{ id: 7, name: 'a.png' }], 'not where it lies on this computer');
  assert.deepEqual(items[2].task, { id: task.id, title: '导出', short: null });
  const over = await get('/projects/demo/past-tasks');
  assert.deepEqual([over.list.map((x: any) => [x.id, x.last_note]), over.more], [[[task.id, '测试通过']], false]);
  assert.deepEqual((await get(`/projects/demo/past-tasks?until=${task.id}`)).list.map((x: any) => x.id), [task.id]);
  const { list } = await get('/projects/demo/reports');
  assert.deepEqual(list.map((x: any) => [x.text, x.question]), [['进行中', null]]);
  assert.deepEqual((await get(`/projects/demo/reports?before=${list[0].id}`)).list, []);
  assert.ok(!items.some((x: any) => [open.id, inside.id].includes(x.decision?.id)), 'only what the user has decided');
  assert.deepEqual((await get('/projects/other/feed')).items, []);

  for (let i = 0; i < 70; i++) await decided(`旧决策 ${i}`, 10 + i, { answers: { Q1: { option: 'A' } } });
  const first = await get('/projects/demo/feed');
  assert.equal(first.items.length, 40);
  const second = await get(`/projects/demo/feed?before=${encodeURIComponent(first.older)}`);
  assert.equal(second.older, null);
  const keys = [...second.items, ...first.items].map((x: any) => x.key);
  assert.equal(new Set(keys).size, 73, 'nothing twice, nothing left out');

  const old = second.items[5].decision.id;
  const back = await get(`/projects/demo/feed?decision=${old}`);
  assert.equal(back.items[0].decision.id, old, 'going back to a decision brings everything since');
  assert.equal(back.items.at(-1).key, first.items.at(-1).key);
});

test('every decision can be found again, by any of its words', async () => {
  const all = await get('/projects/demo/decisions');
  assert.equal(all.entries.length, 60);
  assert.equal(all.more, true);
  assert.deepEqual([all.entries[0].title, all.entries[0].answer, all.entries[0].question], ['月报', 'CSV + xlsx', 'CSV 还是 Excel？']);
  const rest = await get(`/projects/demo/decisions?before=${all.entries.at(-1).id}`);
  assert.equal(rest.entries.length, 11);
  assert.equal(rest.more, false);

  const find = async (q: string) => (await get(`/projects/demo/decisions?q=${encodeURIComponent(q)}`)).entries.map((x: any) => x.title);
  await decided('价格', 2, { rework: '缺少同类产品的 100% 对比' }, 'rework');
  assert.deepEqual(await find('月报'), ['月报']);
  assert.deepEqual(await find('背景 价格'), ['价格']);
  assert.deepEqual(await find('100%'), ['价格'], 'a per cent sign is only a per cent sign');
  assert.equal((await find('不支持多表')).length, 60, 'the options count too');
  assert.deepEqual(await find('没有这样的词'), []);
});

test('what was decided, in a few words', () => {
  assert.equal(chosen({ card: sampleCard, answer: { answers: { Q1: { option: 'A' } } } }), '只做 CSV');
  assert.equal(chosen({ card: sampleCard, answer: { answers: { Q1: { other: '两种都不要' } } } }), '两种都不要');
  assert.equal(chosen({ card: { question: '名称？' }, answer: { text: 'Notes' } }), 'Notes');
  assert.equal(chosen({ card: sampleCard, answer: { rework: '写清楚成本' } }), '写清楚成本');
  assert.equal(chosen({ card: sampleCard, answer: null }), '');
});

test('what a run does right now is read from its log, whichever tool writes it', () => {
  const file = join(dir, 'run.jsonl');
  const say = (...events: object[]) => appendFileSync(file, events.map((e) => `${JSON.stringify(e)}\n`).join(''));
  const claude = (name: string, input: object) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
  assert.deepEqual(nowIn(file), { step: null, plan: null }, 'no log yet');

  writeFileSync(file, '');
  say({ type: 'system' }, claude('Read', { file_path: '/private/place/app.ts' }));
  assert.deepEqual(nowIn(file).step, { kind: 'read', what: 'app.ts' }, 'the name of the file, not where it lies');
  say(claude('TodoWrite', { todos: [{ status: 'completed' }, { status: 'pending' }] }), claude('Bash', { command: 'npm test\nsecond line' }));
  assert.deepEqual(nowIn(file), { step: { kind: 'execute', what: 'npm test' }, plan: { done: 1, total: 2 } });
  say(claude('mcp__coord__update_task', {}));
  assert.deepEqual(nowIn(file).step, { kind: 'team', what: 'update_task' });
  appendFileSync(file, '{"type":"assistant","mess');
  assert.equal(nowIn(file).step?.kind, 'team', 'a line that is still being written waits');
  appendFileSync(file, `age":{"content":[{"type":"text","text":"好"}]}}\nnot an event\n`);
  assert.equal(nowIn(file).step?.kind, 'write');

  writeFileSync(file, ''); // the same file, started over
  say({ type: 'item.updated', item: { type: 'todo_list', items: [{ completed: true }, { completed: false }, { completed: false }] } }, { type: 'item.started', item: { type: 'command_execution', command: 'ls' } });
  assert.deepEqual(nowIn(file), { step: { kind: 'execute', what: 'ls' }, plan: { done: 1, total: 3 } });
  say({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: '/x/a.ts' }, { path: '/x/b.ts' }] } });
  assert.deepEqual(nowIn(file).step, { kind: 'edit', what: 'b.ts' });
});

test('who is at work, in one project and in all of them', async () => {
  const run = await store.startRun(db, web.id, ['test']);
  await db.query(`UPDATE agents SET status = 'running' WHERE id = $1`, [web.id]);
  mkdirSync(paths('demo').runs, { recursive: true });
  writeFileSync(join(paths('demo').runs, `${run}-web.jsonl`), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: 'export' } }] } })}\n`);
  const worker = await createWorker(db, { projectId: 'demo', leadId: web.id, purpose: 'task', runtime: 'codex', model: null, effort: null, title: 'x', spec: {} });
  await updateWorker(db, worker, { status: 'running' });

  const now = await get('/projects/demo/now');
  assert.deepEqual(now.agents[web.id].step, { kind: 'search', what: 'export' });
  assert.deepEqual([now.workers[worker].step, now.workers[worker].plan], [null, null]);
  assert.deepEqual(await get('/projects/other/now'), { agents: {}, workers: {} });

  const all = await get('/overview');
  assert.deepEqual(all.map((p: any) => [p.id, p.waiting, p.running, p.paused]), [['demo', 1, 2, false], ['other', 0, 0, false]]);

  // a coordinator that went down in the middle: nobody is at work any more, and the sub agent starts again
  await store.recoverStaleRuns(db);
  assert.equal((await getWorker(db, worker))!.status, 'queued');
});

test('no two parts of the page at /desk/ use the same name for an action', () => {
  const where = join(import.meta.dirname, '../web/desk');
  const names = readdirSync(where).filter((f) => f.endsWith('.js')).flatMap((f) => [...readFileSync(join(where, f), 'utf8').matchAll(/^(DO|BIND|PAGES)(?:\.(\w+)|\['([^']+)'\]) = /gm)].map((m) => `${m[1]} ${m[2] ?? m[3]}`));
  assert.ok(names.length > 80, `found only ${names.length}`);
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []); // the later one would win, without a word
});

// The scripts of the page, with a browser that has just enough to load them.
function deskScripts(...files: string[]): any {
  const none: any = new Proxy(() => none, { get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : none), set: () => true });
  const text = files.map((f) => readFileSync(join(import.meta.dirname, '../web', f), 'utf8')).join('\n').replaceAll("'use strict';", '');
  return runInNewContext(`${text}\n({ md, typedHtml, filesHtml, fromCsv, asCsv })`, {
    localStorage: { getItem: () => 'zh', setItem() {} }, navigator: { language: 'en' }, matchMedia: () => ({ matches: false }), window: {}, URL,
    document: { documentElement: {}, querySelector: () => none, querySelectorAll: () => [], addEventListener() {} },
  });
}
test('code stands in a box with its language and a button, tables can be taken along, and nothing written becomes markup', () => {
  const { md, typedHtml, filesHtml, fromCsv, asCsv } = deskScripts('i18n.js', 'desk/words.js', 'desk/base.js', 'desk/output.js');
  const code = md('Run this:\n```bash\nnpm test && echo "<b>"\n```\nDone.');
  assert.match(code, /<div class="out code"><div class="hd"><span>bash<\/span><button [^>]*data-out="copy"/);
  assert.match(code, /<code>npm test &amp;&amp; echo &quot;&lt;b&gt;&quot;<\/code>/);
  assert.match(code, /<p>Done\.<\/p>$/);
  assert.match(md('```\nnever closed'), /<code>never closed<\/code>/);
  assert.match(md('| a | b |\n|---|---|\n| 1 | 2 |'), /data-out="csv".*<table>.*<td>2<\/td>/s);

  assert.equal(typedHtml('a < b\nand ``` inside'), 'a &lt; b\nand ``` inside');
  assert.match(typedHtml('look:\n```js\nlet a = 1;\n```\nwhy?'), /^look:<div class="out code">.*<span>js<\/span>.*<code>let a = 1;<\/code><\/pre><\/div>why\?$/s);

  const files = [{ id: 1, name: 'a.png' }, { id: 2, name: '"><img src=x>.csv' }, { id: 3, name: 'b.zip' }, { id: 4, name: 'c.mp4' }];
  const html = filesHtml(files);
  assert.equal([...html.matchAll(/\?download"/g)].length, 5, 'each can be downloaded; what cannot be opened is by its name, too');
  assert.ok(!html.includes('<img src=x>'));
  assert.match(html, /<video controls/);
  assert.doesNotMatch(filesHtml(files, true), /<(button|a) /);

  const rows = [['名称', 'price'], ['a, "b"', '1'], ['two\nlines', '']];
  assert.deepEqual(JSON.parse(JSON.stringify(fromCsv(asCsv(rows)))), rows);
  assert.deepEqual(JSON.parse(JSON.stringify(fromCsv('a,b\n1,2\n'))), [['a', 'b'], ['1', '2']]);
});

test('a card that is confirmed without a choice takes the recommended option', () => {
  const talk = readFileSync(join(import.meta.dirname, '../web/desk/talk.js'), 'utf8');
  const part = talk.slice(talk.indexOf('const isOpen ='), talk.indexOf('function confirmCard('));
  const answersTo = runInNewContext(`${part}\nanswersTo`) as (questions: object[], picked: object) => object;
  const questions = ['Q1', 'Q2', 'Q3', 'Q4'].map((id) => ({ id, recommendation: 'B', options: [{ id: 'A' }, { id: 'B' }] }));
  const sent = answersTo(questions, { Q1: { option: 'A' }, Q2: { option: undefined, other: ' ' }, Q3: { other: ' neither ' } });
  // what was written counts as the answer: the recommended option is not put beside it
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), { Q1: { option: 'A' }, Q2: { option: 'B' }, Q3: { other: 'neither' }, Q4: { option: 'B' } });
});
