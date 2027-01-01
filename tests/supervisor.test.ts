import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pauseAfter, supervise } from '../src/supervisor.ts';

test('exit code 75 restarts the child; exit 0 ends supervision', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coord-sup-'));
  const marker = join(dir, 'started-once');
  const script = join(dir, 'child.mjs');
  // first start asks for a restart, the second one exits normally
  writeFileSync(
    script,
    `import { existsSync, writeFileSync } from 'node:fs';
     if (!existsSync(${JSON.stringify(marker)})) { writeFileSync(${JSON.stringify(marker)}, '1'); process.exit(75); }
     if (process.env.COORD_SUPERVISED !== '1') process.exit(3);
     process.exit(0);`,
  );
  const exits: number[] = [];
  const code = await supervise(script, [], (c) => exits.push(c));
  assert.deepEqual(exits, [75, 0]);
  assert.equal(code, 0);
  assert.ok(existsSync(marker));
});

test('stopping the supervisor stops the child and does not start it again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coord-sup-'));
  const script = join(dir, 'child.mjs');
  writeFileSync(script, "process.on('disconnect', () => process.exit(0)); setInterval(() => {}, 1000);"); // on Windows it is told that way
  const stop = new AbortController();
  const exits: number[] = [];
  setTimeout(() => stop.abort(), 500);
  assert.equal(await supervise(script, [], (c) => exits.push(c), stop.signal), 0);
  assert.equal(exits.length, 1);
});

test('one that keeps crashing is started again all the same, less often', async () => {
  assert.deepEqual([1, 4, 5, 50].map(pauseAfter), [5_000, 5_000, 60_000, 60_000]);
  const dir = mkdtempSync(join(tmpdir(), 'coord-sup-'));
  const script = join(dir, 'child.mjs');
  writeFileSync(script, 'process.exit(1);');
  const stop = new AbortController();
  assert.equal(await supervise(script, [], () => setTimeout(() => stop.abort(), 50), stop.signal), 0, 'it can be stopped between two starts');
});
