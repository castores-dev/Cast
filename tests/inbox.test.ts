import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupEnv } from './helpers.ts';

setupEnv();
const { compressInbox } = await import('../src/tools.ts');
const { nextRotation } = await import('../src/scheduler.ts');

test('a large inbox keeps urgent messages whole and shortens the rest', () => {
  const msg = (id: number, priority: string, body: string) => ({ id, from_name: 'web', kind: 'report', task_id: null, priority, body });
  const small = compressInbox([msg(1, 'normal', 'x'.repeat(500))]);
  assert.equal(small[0].body.length, 500, 'small inboxes arrive whole');
  const big = compressInbox([msg(1, 'urgent', 'u'.repeat(3000)), msg(2, 'normal', 'n'.repeat(3000)), msg(3, 'info', 'i'.repeat(3000))]);
  assert.equal(big[0].body.length, 3000);
  assert.match(big[1].body, /全文用 get_message\(2\)/);
  assert.ok(big[2].body.length < 260);
});

test('rotation: one last turn past 75% of the threshold, a new session past it', () => {
  const org: any = { limits: { rotate_context_tokens: 80_000 } };
  const agent = (rotation: any) => ({ rotation }) as any;
  assert.equal(nextRotation(agent(null), true, 30_000, org), null);
  assert.equal(nextRotation(agent(null), true, 62_000, org), 'last');
  assert.equal(nextRotation(agent(null), true, 90_000, org), 'now');
  assert.equal(nextRotation(agent('last'), true, 20_000, org), 'now', 'after the last turn, always rotate');
  assert.equal(nextRotation(agent('last'), false, 20_000, org), null, 'a fresh session starts clean');
});
