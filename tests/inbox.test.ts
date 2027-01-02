import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupEnv } from './helpers.ts';

setupEnv();
const { asksToLook, compressInbox, repoName } = await import('../src/tools.ts');
const { nextRotation, restedRotation } = await import('../src/scheduler.ts');

test('a large inbox keeps urgent messages whole and shortens the rest', () => {
  const msg = (id: number, priority: string, body: string) => ({ id, from_name: 'web', kind: 'report', task_id: null, priority, body });
  const small = compressInbox([msg(1, 'normal', 'x'.repeat(500))]);
  assert.equal(small[0].body.length, 500, 'small inboxes arrive whole');
  const handed = { ...msg(4, 'normal', 'w'.repeat(3000)), from_name: null };
  assert.equal(compressInbox([handed, msg(5, 'normal', 'n'.repeat(3000))])[0].body.length, 3000, 'what a one-shot agent hands in has a limit of its own');
  const big = compressInbox([msg(1, 'urgent', 'u'.repeat(3000)), msg(2, 'normal', 'n'.repeat(3000)), msg(3, 'info', 'i'.repeat(3000))]);
  assert.equal(big[0].body.length, 3000);
  assert.match(big[1].body, /全文用 get_message\(2\)/);
  assert.ok(big[2].body.length < 260);
});

test('a message that asks for a look at the page is told from one that only speaks of the preview', () => {
  for (const text of ['首页做好了，没有报错，点「预览」就能看到。', '请在预览里看一下首页。', '预览已更新，请确认。', 'The page is done. Open the preview to see it.']) assert.equal(asksToLook(text), true, text);
  for (const text of ['以后要试一下预览功能。', '请先不要批准上线：发现一个问题。预览不受影响，仍是原来的版本。', '预览还没准备好。', 'We can add a preview feature later.']) assert.equal(asksToLook(text), false, text);
});

test('a repository is named without what signs in to it; a folder on this computer has no name', () => {
  for (const url of ['https://github.com/a/b.git', 'https://user:secret@github.com/a/b', 'git@github.com:a/b.git', 'ssh://git@github.com:22/a/b/']) assert.equal(repoName(url), 'github.com/a/b', url);
  for (const url of ['', '/home/me/x', 'C:\\Users\\me\\x', 'D:/x', '../x', 'file:///x']) assert.equal(repoName(url), null, url);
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
