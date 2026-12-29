import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setupEnv, waitFor, writeOrg } from './helpers.ts';

const dir = setupEnv();
const { loadOrg, paths } = await import('../src/project.ts');
const { projectEnv } = await import('../src/test-queue.ts');

writeOrg('demo', 'unused');
const org = { ...loadOrg('demo'), agent_env: { TEST_DATABASE_URL: 'throwaway' }, test_queue: true };
const queueDir = paths('demo').testQueue;

test('the queue is part of the agents’ environment only when the project asks for it', () => {
  assert.equal(loadOrg('demo').test_queue, false);
  assert.deepEqual(projectEnv({ ...org, test_queue: false }), { TEST_DATABASE_URL: 'throwaway' });

  const env = projectEnv({ ...org, agent_env: { PYTHONPATH: 'mine', PYTEST_PLUGINS: 'theirs' } });
  assert.match(env.PYTHONPATH, /plugins[\\/]pytest[:;]mine$/);
  assert.equal(env.PYTEST_PLUGINS, 'nc_test_queue,theirs');
  assert.equal(env.NC_TEST_QUEUE_DIR, queueDir);
  assert.ok(existsSync(queueDir));
});

// The rest runs real pytest processes, as the agents do.
const pytest = ['run', '--no-project', '--with', 'pytest>=8.2', 'pytest', '-q', '-p', 'no:cacheprovider'];
const skip = process.platform === 'win32' || spawnSync('uv', [...pytest, '--version']).status !== 0 ? 'needs uv and pytest (not on Windows)' : false;
const events = join(dir, 'events.log');

// A checkout with `files` test files per part; every test notes when it starts and ends.
function checkout(name: string, files: number, seconds: number): string {
  const at = join(dir, name);
  mkdirSync(join(at, 'tests'), { recursive: true });
  writeFileSync(join(at, 'pytest.ini'), '[pytest]\n');
  for (const part of ['a', 'b']) {
    for (let i = 0; i < files; i++) {
      writeFileSync(
        join(at, 'tests', `test_${part}${i}.py`),
        `import time\n\ndef note(what):\n    with open(${JSON.stringify(events)}, "a") as f:\n        f.write(f"${name}-${part} {time.time()} {what}\\n")\n\ndef test_it():\n    note("start")\n    time.sleep(${seconds})\n    note("end")\n`,
      );
    }
  }
  return at;
}

function run(at: string, ...args: string[]) {
  const child = spawn('uv', [...pytest, ...args], { cwd: at, env: { ...process.env, ...projectEnv(org) } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const done = new Promise<{ code: number | null; out: string }>((resolve) => child.on('close', (code) => resolve({ code, out })));
  return { done, output: () => out };
}

const part = (at: string, p: string) => readdirSync(join(at, 'tests')).filter((f) => f.startsWith(`test_${p}`)).map((f) => `tests/${f}`);
const tickets = () => (existsSync(queueDir) ? readdirSync(queueDir).filter((f) => f.endsWith('.ticket')) : []);

// first start and last end of what ran under this name
function span(name: string): [number, number] {
  const times = readFileSync(events, 'utf8').split('\n').filter((l) => l.startsWith(name)).map((l) => Number(l.split(' ')[1]));
  return [Math.min(...times), Math.max(...times)];
}
const started = (name: string) => existsSync(events) && readFileSync(events, 'utf8').includes(`${name} `);

test('one checkout at a time runs its suite, its own parts run together, small runs do not wait', { skip }, async () => {
  const [one, two] = [checkout('one', 20, 0.15), checkout('two', 20, 0.02)];
  const first = [run(one, ...part(one, 'a')), run(one, ...part(one, 'b'))];
  await waitFor(async () => started('one-a') && started('one-b'), 'both parts of the first suite');
  const second = run(two, 'tests');
  await waitFor(async () => second.output().includes('[测试排队]'), 'the second suite to queue');

  const small = await run(two, 'tests/test_a0.py').done;
  assert.equal(small.code, 0);
  assert.doesNotMatch(small.out, /测试排队/);
  assert.equal(tickets().length, 3, 'the first suite is still running');

  for (const r of [...first, second]) assert.equal((await r.done).code, 0);
  const [a, b] = [span('one-a'), span('one-b')];
  assert.ok(a[0] < b[1] && b[0] < a[1], 'the parts of one suite overlap');
  // two-a includes the small run, so look at the part only the full suite ran
  assert.ok(span('two-b')[0] >= Math.max(a[1], b[1]), 'the second suite began after the first one was over');
  assert.match(second.output(), /one 的整套测试排在前面/);
  assert.match(second.output(), /总用时里有 \d+ 秒是在排队/);
  assert.match(second.output(), /40 passed/);
  assert.deepEqual(tickets(), []);
});

test('a killed run frees its place; listing the tests never queues', { skip }, async () => {
  const [stuck, next] = [checkout('stuck', 20, 5), checkout('next', 20, 0.01)];
  const killed = run(stuck, 'tests');
  await waitFor(async () => started('stuck-a'), 'the first suite');
  const waiting = run(next, 'tests');
  await waitFor(async () => waiting.output().includes('[测试排队]'), 'the second suite to queue');

  const listed = await run(next, '--collect-only', 'tests').done;
  assert.equal(listed.code, 0);
  assert.doesNotMatch(listed.out, /测试排队/);

  // the ticket's name begins with the process id of its pytest
  const holder = tickets().find((t) => readFileSync(join(queueDir, t), 'utf8').includes('stuck'))!;
  process.kill(Number(holder.split('-')[0]), 'SIGKILL');
  assert.equal((await waiting.done).code, 0);
  await killed.done;
  assert.deepEqual(tickets(), []);
});

test('a run that goes on for too long, or a broken queue, never stops the tests', { skip }, async () => {
  const [slow, next] = [checkout('slow', 20, 0.4), checkout('later', 20, 0.01)];
  const long = run(slow, ...part(slow, 'a'));
  await waitFor(async () => started('slow-a'), 'the slow suite');
  const file = join(queueDir, tickets()[0]);
  const t = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...t, started: t.started - 16 * 60 }));
  const r = await run(next, 'tests').done;
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /测试排队/);
  assert.equal(tickets().length, 1, 'the slow suite is still going');
  assert.equal((await long.done).code, 0);

  writeFileSync(join(dir, 'not-a-folder'), '');
  const child = spawnSync('uv', [...pytest, 'tests'], {
    cwd: next,
    env: { ...process.env, ...projectEnv(org), NC_TEST_QUEUE_DIR: join(dir, 'not-a-folder') },
    encoding: 'utf8',
  });
  assert.equal(child.status, 0);
  assert.match(child.stdout, /排队没有用上.*直接开始跑/);
  assert.match(child.stdout, /40 passed/);
});
