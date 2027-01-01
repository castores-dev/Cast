import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupEnv } from './helpers.ts';

setupEnv();
const { compressInbox } = await import('../src/tools.ts');
const { nextRotation, restedRotation } = await import('../src/scheduler.ts');

test('a large inbox keeps urgent messages whole and shortens the rest', () => {
  const msg = (id: number, priority: string, body: string) => ({ id, from_name: 'web', kind: 'report', task_id: null, priority, body });
  const small = compressInbox([msg(1, 'normal', 'x'.repeat(500))]);
  assert.equal(small[0].body.length, 500, 'small inboxes arrive whole');
  const big = compressInbox([msg(1, 'urgent', 'u'.repeat(3000)), msg(2, 'normal', 'n'.repeat(3000)), msg(3, 'info', 'i'.repeat(3000))]);
  assert.equal(big[0].body.length, 3000);
  assert.match(big[1].body, /全文用 get_message\(2\)/);
  assert.ok(big[2].body.length < 260);
});

test('rotation: a session in use goes on to twice the threshold where there is room, a rested one starts over at it', () => {
  const org: any = { limits: { rotate_context_tokens: 80_000 } };
  const next = (rotation: any, resumed: boolean, contextTokens?: number, contextWindow?: number) => nextRotation({ rotation } as any, resumed, { contextTokens, contextWindow }, org);
  assert.deepEqual([30_000, 90_000, 119_000, 121_000, 161_000].map((n) => next(null, true, n, 1_000_000)), [null, null, null, 'last', 'now']);
  assert.deepEqual([100_000, 110_000, 145_000].map((n) => next(null, true, n, 200_000)), [null, 'last', 'now'], 'a smaller model has less room');
  assert.deepEqual([59_000, 62_000, 90_000].map((n) => next(null, true, n)), [null, 'last', 'now'], 'the tool does not say how much fits');
  assert.deepEqual([59_000, 62_000, 90_000].map((n) => next(null, true, n, 32_000)), [null, 'last', 'now'], 'never below the threshold');
  assert.equal(next('last', true, 20_000), 'now', 'after the last turn, always rotate');
  assert.equal(next('last', false, 20_000), null, 'a fresh session starts clean');
  assert.equal(next(null, true), null);

  assert.deepEqual([[null, true], [79_000, false], [90_000, true], [90_000, false]].map(([n, noted]: any) => restedRotation(n, noted, org)), [null, null, 'now', 'last'], 'without a note it gets a turn to write one');
});
