import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { gitIdentity, makeRemote, sampleCard, setupEnv, sh, waitFor, writeOrg } from './helpers.ts';

// What the CEO can look at before and after a release: the changes, the tests, and options that are shown.
const dir = setupEnv();
const remote = makeRemote(dir);
writeOrg('demo', remote);
writeOrg('other', remote);

const { config } = await import('../src/config.ts');
const { createPool } = await import('../src/db/pool.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { initProject, loadOrg, paths } = await import('../src/project.ts');
const { Scheduler } = await import('../src/scheduler.ts');
const { createApp } = await import('../src/server.ts');
const { FakeRuntime } = await import('../src/runtimes/fake.ts');
const { underReview } = await import('../src/reviews.ts');
const store = await import('../src/store.ts');
const { addWorkerWorktree, updateWorker } = await import('../src/workers.ts');

const db = createPool(config.testDatabaseUrl);
const server = createServer();
let base = '';
let fake: InstanceType<typeof FakeRuntime>;
let scheduler: InstanceType<typeof Scheduler>;
let web: { id: number };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const p = paths('demo');
const tree = p.worktree('web');
const ask = (path: string) => fetch(`${base}/api/projects/${path}`);
const get = async (path: string): Promise<any> => (await ask(`demo/${path}`)).json();
const put = (root: string, file: string, data: string | Buffer) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), data);
};
const commit = (root: string, message: string): string => {
  sh(root, 'add', '-A');
  sh(root, ...gitIdentity, 'commit', '-qm', message);
  return sh(root, 'rev-parse', 'HEAD');
};
async function tell(tool: string, args: object = {}): Promise<{ text: string; isError: boolean }> {
  let said: { text: string; isError: boolean } | undefined;
  fake.script('web', async (t) => void (said = await t.call(tool, args as any)));
  await store.requestWake(db, web.id, tool);
  return waitFor(async () => said, tool);
}
// a one-off agent with a branch of its own, at work without the scheduler
async function workerOf(title: string): Promise<{ id: number; at: string }> {
  const { rows: [{ id }] } = await db.query(
    `INSERT INTO workers (project_id, lead_id, runtime, purpose, title, spec, status, started_at) VALUES ('demo', $1, 'codex', 'task', $2, '{"base_branch": "coord/web"}', 'running', now()) RETURNING id::int`,
    [web.id, title],
  );
  const at = join(p.base, 'worktrees', `w-${id}`);
  await addWorkerWorktree(p.repo, at, `coord/web-w${id}`, 'coord/web');
  await updateWorker(db, id, { branch: `coord/web-w${id}`, worktree: at });
  return { id, at };
}
const file = (key: string, what: string, sha: string, path: string) => `changes/${key}/${what}?sha=${sha}&path=${encodeURIComponent(path)}`;

before(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  await initProject(db, loadOrg('demo'));
  await initProject(db, loadOrg('other'));
  web = (await store.getAgentByName(db, 'demo', 'web'))!;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake = new FakeRuntime(`${base}/mcp`);
  scheduler = new Scheduler(db, () => fake, { mcpUrl: `${base}/mcp`, tickMs: 60 });
  server.on('request', createApp(db, scheduler));
  scheduler.start();
});
after(async () => {
  await scheduler.stop();
  server.close();
  await db.end();
});

test('what an agent has changed, from the list down to a line, and only what is part of it', async () => {
  assert.deepEqual(await get('changes'), { open: [], live: [], more: false });
  put(tree, 'web/list [a].js', 'one\ntwo\nthree\n');
  put(tree, 'web/logo.png', PNG);
  put(tree, '.env.local', 'KEY=hidden\n');
  put(tree, 'web/data.bin', Buffer.from([0, 1, 2, 0]));
  const sha = commit(tree, 'web: the list');
  sh(tree, 'mv', 'README.md', '说明.md');
  put(tree, 'src/risk/engine.py', 'LIMIT = 2\n');
  const tip = commit(tree, 'web: 说明 moved');
  put(tree, 'web/half.js', '1\n');

  const { open: [one, ...more] } = await get('changes');
  assert.deepEqual([more.length, one.key, one.agent, one.title, one.files, one.minus, one.uncommitted, one.decision], [0, `a${web.id}`, web.id, 'web: 说明 moved', 6, 1, 1, null]);
  const change = await get(`changes/${one.key}`);
  assert.equal(change.sha, tip);
  assert.deepEqual(change.commits.map((c: any) => c.subject), ['web: 说明 moved', 'web: the list']);
  const kinds = Object.fromEntries(change.files.map((f: any) => [f.path, `${f.status} ${f.kind}`]));
  assert.deepEqual(kinds, { '.env.local': 'added secret', 'src/risk/engine.py': 'changed text', 'web/data.bin': 'added binary', 'web/list [a].js': 'added text', 'web/logo.png': 'added picture', '说明.md': 'renamed text' });

  assert.deepEqual(await get(file(one.key, 'diff', tip, 'src/risk/engine.py')), { text: '@@ -1 +1 @@\n-LIMIT = 1\n+LIMIT = 2', cut: 0 });
  assert.match((await get(file(one.key, 'diff', tip, 'web/list [a].js'))).text, /^@@ .*\n\+one\n\+two\n\+three$/);
  assert.deepEqual(await get(file(one.key, 'diff', tip, '说明.md')), { text: '', cut: 0 });
  const picture = await ask(`demo/${file(one.key, 'picture', tip, 'web/logo.png')}`);
  assert.deepEqual([picture.headers.get('content-type'), picture.headers.get('x-content-type-options')], ['image/png', 'nosniff']);
  assert.ok(Buffer.from(await picture.arrayBuffer()).equals(PNG));
  // the page still shows an earlier state of the branch: that is what it gets
  assert.equal((await ask(`demo/${file(one.key, 'diff', sha, 'src/risk/engine.py')}`)).status, 404);

  for (const [what, path] of [['diff', '.env.local'], ['picture', '.env.local'], ['diff', 'web/logo.png'], ['picture', 'web/list [a].js'], ['diff', 'web/half.js'], ['diff', '../../../etc/hosts']]) {
    const res = await ask(`demo/${file(one.key, what, tip, path)}`);
    assert.equal(res.status, 404, `${what} ${path}`);
    assert.doesNotMatch(await res.text(), /hidden/);
  }
  assert.equal((await ask(`demo/${file(one.key, 'diff', '--output=x', 'src/risk/engine.py')}`)).status, 404);
  assert.equal((await ask(`other/changes/${one.key}`)).status, 404, 'of another project');
  for (const key of ['a0', 'x1', 'w1', 'd1']) assert.equal((await ask(`demo/changes/${key}`)).status, 404, key);
});

test('a long change is cut, and says by how much', async () => {
  put(tree, 'web/long.txt', Array.from({ length: 2500 }, (_, i) => (i ? `line ${i}` : 'x'.repeat(5000))).join('\n') + '\n');
  const sha = commit(tree, 'web: long');
  const { text, cut } = await get(file(`a${web.id}`, 'diff', sha, 'web/long.txt'));
  assert.deepEqual([text.split('\n').length, cut], [2000, 501]);
  assert.ok(text.split('\n')[1].length < 1100);
});

test('the branch of a one-off agent, until it is merged', async () => {
  const { id, at } = await workerOf('Icons');
  put(at, 'web/icon.svg', '<svg/>\n');
  commit(at, 'icon');
  const mine = async () => (await get('changes')).open.find((x: any) => x.key === `w${id}`);
  const shown = await mine();
  assert.deepEqual([shown.worker.title, shown.worker.runtime, shown.agent, shown.files, shown.plus], ['Icons', 'codex', web.id, 1, 1]);
  assert.deepEqual((await get(`changes/w${id}`)).files.map((f: any) => f.path), ['web/icon.svg']);

  // the branch it came from gets another history, as it does when it is put onto a newer main
  const was = sh(tree, 'rev-parse', 'HEAD');
  sh(tree, 'reset', '-q', '--hard', 'origin/main');
  assert.deepEqual((await get(`changes/w${id}`)).files.map((f: any) => f.path), ['web/icon.svg'], 'still only its own work');
  sh(tree, 'reset', '-q', '--hard', was);

  // done, and nobody has taken it: for a day it waits
  await db.query(`UPDATE workers SET status = 'done', result = '{}', finished_at = now() - interval '23 hours' WHERE id = $1`, [id]);
  assert.ok(await mine());
  await db.query(`UPDATE workers SET finished_at = now() - interval '25 hours' WHERE id = $1`, [id]);
  assert.equal(await mine(), undefined);
  await db.query('UPDATE workers SET finished_at = now() WHERE id = $1', [id]);
  await updateWorker(db, id, { status: 'done', result: { merged: 'abc' } });
  assert.equal(await mine(), undefined);
});

test('a release: its card leads to what it is about, and afterwards it stands with what is live', async () => {
  const main = sh(p.repo, 'rev-parse', 'origin/main');
  sh(tree, 'rm', '-q', '--cached', '.env.local');
  put(tree, '.gitignore', '.env.local\n');
  const tip = commit(tree, 'web: tidy');
  await tell('push_branch');
  const asked = await tell('request_deploy', { summary: '**首页列表**\n第二行', test_result: 'ok', rollback: 'revert' });
  const id = Number(asked.text.match(/#(\d+)/)![1]);
  assert.deepEqual(((await store.getDecision(db, id))!.action as any), { type: 'deploy', branch: 'coord/web', into: 'main', sha: tip, base: main });

  const { open, live } = await get('changes');
  assert.deepEqual([open[0].key, open[0].decision, live], [`a${web.id}`, id, []]);
  const waiting = await get(`changes/d${id}`);
  assert.deepEqual([waiting.open, waiting.sha, waiting.title], [id, tip, '**首页列表**\n第二行']);
  const files = waiting.files.length;

  await waitFor(async () => !(await underReview(db, id)), 'the review'); // until then the page would ask once more
  const res = await fetch(`${base}/api/decisions/${id}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers: { deploy: { option: 'go' } } }) });
  assert.equal(res.status, 200, await res.text());
  const now = await get('changes');
  assert.deepEqual([now.open, now.live.length, now.more], [[], 1, false]);
  assert.deepEqual([now.live[0].key, now.live[0].agent, now.live[0].files], [`d${id}`, web.id, files]);
  const past = await get(`changes/d${id}`);
  assert.deepEqual([past.open, past.files.length], [null, files]);

  // taken back: the files are as they were, what came later stays, and it is done only once
  const undo = async (key = `d${id}`) => {
    const r = await fetch(`${base}/api/projects/demo/changes/${key}/undo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    return { status: r.status, body: await r.json() };
  };
  assert.deepEqual([waiting.undo, past.undo, now.live[0].undone], [undefined, 'can', false]);
  const other = join(dir, 'other-clone');
  sh(dir, 'clone', '-q', remote, other);
  put(other, 'later.txt', 'later\n');
  commit(other, 'later');
  sh(other, 'push', '-q', 'origin', 'HEAD:main');
  const { status, body } = await undo();
  assert.equal(status, 200, body.error);
  sh(other, 'pull', '-q');
  assert.equal(sh(other, 'rev-parse', 'HEAD'), body.sha);
  assert.equal(sh(other, 'diff', '--name-only', main, 'HEAD'), 'later.txt');
  assert.match(sh(other, 'log', '-1', '--format=%s'), new RegExp(`^撤回上线 #${id}: 首页列表$`));
  assert.equal((await get('changes')).live[0].undone, true);
  assert.equal((await get(`changes/d${id}`)).undo, 'done');
  assert.deepEqual([await undo(), (await undo('d999')).status], [{ status: 400, body: { error: '这次上线已经撤回过了', en: 'This release has been undone already' } }, 400]);
  const { rows: told } = await db.query(`SELECT to_agent, body FROM messages WHERE body LIKE '%CEO 撤回了部署卡%'`);
  assert.deepEqual([told.length, told.some((m) => m.to_agent === web.id)], [2, true]);

  // somebody has gone on in the same place: nothing is pushed, and it says what to do
  await db.query(`DELETE FROM events WHERE type = 'deploy.undone'`);
  sh(other, ...gitIdentity, 'revert', '--no-edit', 'HEAD');
  put(other, '.gitignore', 'all of it\n');
  const last = commit(other, 'on top');
  sh(other, 'push', '-q', 'origin', 'HEAD:main');
  assert.match((await undo()).body.error, /后来的改动涉及相同的位置/);
  assert.equal(sh(remote, 'rev-parse', 'main'), last);

  // cards from before the base was written down: from the commits that they list
  await db.query(`UPDATE decisions SET action = action - 'base' WHERE id = $1`, [id]);
  assert.deepEqual((await get(`changes/d${id}`)).files, past.files);
  assert.deepEqual((await get(`changes?before=${id}`)), { open: [], live: [], more: false });
});

test('options that can be told apart by looking carry their pictures', async () => {
  const card = (a: string, b?: string) => ({ ...sampleCard, questions: [{ ...sampleCard.questions[0], options: sampleCard.questions[0].options.map((o, i) => ({ ...o, picture: [a, b][i] })) }] });
  put(tree, 'shots/a.png', PNG);
  put(tree, 'shots/notes.txt', 'text');
  symlinkSync(join(dir, 'seed', 'README.md'), join(tree, 'shots', 'out.png'));
  const before = (await db.query('SELECT count(*)::int AS n FROM decisions')).rows[0].n;
  for (const wrong of ['shots/none.png', 'shots/notes.txt', 'shots/out.png', '../../x.png', '.env.local', '#999']) {
    const said = await tell('raise_decision', card('shots/a.png', wrong));
    assert.ok(said.isError && said.text.includes(wrong), said.text);
  }
  assert.equal((await db.query('SELECT count(*)::int AS n FROM decisions')).rows[0].n, before, 'no card is left behind');

  const { id: worker, at } = await workerOf('Draws');
  put(at, 'art/b.png', PNG);
  commit(at, 'drawn');
  await updateWorker(db, worker, { status: 'done', result: { changed_files: ['art/b.png'] } });

  const said = await tell('raise_decision', card('shots/a.png', `#${worker}`));
  assert.equal(said.isError, false, said.text);
  const d = (await store.getDecision(db, Number(said.text.match(/#(\d+)/)![1])))!;
  const pictures = (d.card as any).questions[0].options.map((o: any) => o.picture);
  assert.ok(pictures.every(Number.isInteger) && new Set(pictures).size === 2, JSON.stringify(pictures));
  for (const n of pictures) {
    const res = await fetch(`${base}/api/attachments/${n}`);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(PNG));
  }
  // whoever answers for the CEO is told where to look
  const { rows: [{ body }] } = await db.query(`SELECT body FROM messages WHERE body LIKE $1 ORDER BY id DESC LIMIT 1`, [`%决策卡 #${d.id}%`]);
  const named = body.match(/(?:[A-Z]:)?[\\/]\S+?\.png/g);
  assert.equal(named.length, 2);
  for (const f of named) assert.ok(readFileSync(f).equals(PNG));
  // a question may have pictures for some of its options only
  assert.equal((await tell('raise_decision', card('shots/a.png'))).isError, false);
});

test('the tests that were run, the latest first, with what they printed', async () => {
  const runs = join(p.runs);
  const log = (id: number, name: string, ...printed: string[]) => writeFileSync(join(runs, `${id}-${name}.jsonl`), printed.map((out, i) => [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${i}`, input: { command: 'npm test' } }] } },
    { type: 'user', timestamp: `2026-01-02T03:0${i}:00.000Z`, message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: out }] } },
  ].map((x) => JSON.stringify(x)).join('\n')).join('\n'));
  const id = await store.startRun(db, web.id, ['task']);
  log(id, 'web', 'ℹ pass 3\nℹ fail 1', 'ℹ pass 4\nℹ fail 0');
  const { list, older } = await get('tests');
  assert.equal(older, null);
  assert.deepEqual(list.map((e: any) => [e.key, e.agent, e.program, e.what, e.runs.map((r: any) => [r.n, r.ok])]), [[`run-${id}-0`, web.id, 'npm test', [], [[0, false], [1, true]]]]);
  assert.deepEqual(await get(`tests/run-${id}-1`), { command: 'npm test', output: 'ℹ pass 4\nℹ fail 0' });
  for (const none of [`run-${id}-7`, `worker-${id}-0`, '..%2F..%2Fx']) assert.equal((await ask(`demo/tests/${none}`)).status, 404, none);
  assert.equal((await ask(`other/tests/run-${id}-0`)).status, 404);
  assert.deepEqual(await (await ask('other/tests')).json(), { list: [], older: null });
});
