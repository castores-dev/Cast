import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { setupEnv } from './helpers.ts';

// One command line tool is enough, whichever vendor it is from: nothing that Cast does needs a certain one.
const dir = setupEnv();
const { projectFile } = await import('../src/new-project.ts');
const { workersFor } = await import('../src/org-edit.ts');
const { firstFor } = await import('../src/main-agent.ts');
const { runtimeFor } = await import('../src/runtimes/index.ts');
const { MAX_LABEL, runtimes, wordsOf } = await import('../src/runtimes/catalog.ts');
const { inWords, modelFor, objectIn } = await import('../src/runtimes/ask.ts');
const { installedTools } = await import('../src/runtimes/here.ts');
const { addSubscription, listSubscriptions, noteAccount } = await import('../src/subscriptions.ts');

const signedIn = (...ids: string[]) => {
  for (const { id } of listSubscriptions()) noteAccount(id, { installed: ids.includes(id), loggedIn: ids.includes(id), plan: null, standing: true });
};
const team = (language: 'zh' | 'en' = 'zh') => parse(projectFile({ id: 'x', repo: 'https://example.com/x.git', team: 'standard', language }, []));
const rules = { disabled_runtimes: [], review_only_runtimes: [], permissions: { access: 'project' as const }, director: {} };

test('every tool answers plain questions', () => {
  for (const vendor of Object.keys(runtimes())) assert.equal(typeof runtimeFor(vendor === 'claude' || vendor === 'codex' ? vendor : addSubscription(vendor, '')).ask, 'function', vendor);
});

test('a new team starts on the tool that is signed in, and nobody in it is with another', () => {
  signedIn('codex');
  for (const language of ['zh', 'en'] as const) {
    const { director, archivist, leads } = team(language);
    assert.equal(director.runtime, undefined, 'whichever is on top');
    assert.equal(archivist.runtime, 'codex');
    assert.equal(archivist.model, undefined, 'its own choice');
    assert.deepEqual(leads.map((l: any) => [l.runtime, l.worker]), leads.map(() => ['codex', { runtime: 'codex' }]));
  }
  const kimi = listSubscriptions().find((s) => s.vendor === 'kimi')!.id;
  signedIn(kimi);
  assert.doesNotMatch(projectFile({ id: 'x', repo: 'https://example.com/x.git', team: 'standard', language: 'en' }, []), /claude|codex/);
  assert.equal(team().archivist.runtime, kimi);

  signedIn('claude', 'codex');
  assert.deepEqual([team().archivist.runtime, team().archivist.model, team().leads[0].worker], ['claude', 'claude-opus-5-6', { runtime: 'claude', model: 'sonnet' }]);
});

test('which one that is: signed in, on for all work, able to carry an agent, in the order of the user', () => {
  signedIn('claude', 'codex');
  assert.equal(firstFor(rules), 'claude');
  assert.equal(firstFor({ ...rules, director: { runtime: 'codex' } }), 'codex', 'as in the project the user comes from');
  assert.equal(firstFor({ ...rules, disabled_runtimes: ['claude'] }), 'codex');
  assert.equal(firstFor({ ...rules, review_only_runtimes: ['claude'] }), 'codex');
  const kiro = listSubscriptions().find((s) => s.vendor === 'kiro')!.id;
  signedIn(kiro);
  noteAccount(kiro, { installed: true, loggedIn: true, plan: null, standing: false });
  assert.notEqual(firstFor(rules), kiro, 'does one-shot tasks only');
  signedIn();
  assert.equal(firstFor(rules), 'claude', 'with nobody signed in it is the first of the list');
});

test('the model for everyday work is that of a vendor that is there', () => {
  signedIn('codex');
  assert.deepEqual(workersFor('codex'), { runtime: 'codex' });
  signedIn('claude', 'codex');
  assert.deepEqual(workersFor('codex'), { runtime: 'claude', model: 'sonnet' }, 'for the work that lands there');
  assert.deepEqual(workersFor('claude'), { runtime: 'claude', model: 'sonnet' });
  assert.deepEqual(workersFor('claude-nobody'), { runtime: 'claude', model: 'sonnet' }, 'the check of the team says what is wrong');
});

test('a question in words, and the answer out of what comes back', () => {
  const words = inWords({ size: 'small', system: 'SYSTEM', prompt: 'PROMPT', schema: { type: 'object', required: ['n'] } });
  assert.match(words, /^SYSTEM[\s\S]+"required":\["n"\][\s\S]+PROMPT$/);
  assert.deepEqual([modelFor('claude', 'small'), modelFor('claude', 'plain'), modelFor('codex', 'plain'), modelFor('kimi', 'small')], ['haiku', 'sonnet', null, null]);
  for (const text of ['{"n":{"m":1}}', 'Here it is:\n```json\n{"n":{"m":1}}\n```\nAnything else?', 'In the form {n}: {"n":{"m":1}}']) assert.deepEqual(objectIn(text), { n: { m: 1 } }, text);
  for (const text of ['', null, undefined, 'no', '{"n":', '}{', '[1]']) assert.equal(objectIn(text), null, String(text));
});

test('the vendors’ own tools are on the list, Chinese and American ones alike', () => {
  const all = Object.entries(runtimes());
  for (const id of ['qwen', 'kimi', 'codebuddy', 'trae', 'qoder', 'minimax', 'copilot', 'antigravity', 'gemini', 'grok', 'opencode', 'muse', 'devin', 'kiro']) assert.ok(runtimes()[id]?.acp, id);
  const starts = all.flatMap(([, r]) => (r.acp ? [r.acp.join(' ')] : []));
  assert.equal(new Set(starts).size, starts.length);
  for (const [id, r] of all) {
    assert.match(id, /^[a-z][a-z0-9]*$/, 'a number behind it is that of an account');
    assert.ok([...r.label].length <= MAX_LABEL, r.label);
    assert.match(r.site!, /^https:\/\//, id);
    if (!r.acp) continue;
    assert.deepEqual(wordsOf(r.acp.join(' ')), r.acp, id);
    // the command to sign in is the tool's own; where it has none the tool is opened, and the dashboard says what comes next
    assert.equal(r.login.includes(' '), r.within === undefined, id);
  }
});

test('which tools this computer has', () => {
  const at = join(dir, 'bin');
  mkdirSync(at);
  assert.deepEqual(installedTools(at), []);
  const put = (name: string) => {
    const file = join(at, process.platform === 'win32' ? `${name}.cmd` : name);
    writeFileSync(file, '#!/bin/sh\n');
    chmodSync(file, 0o755);
  };
  put('codex');
  put('opencode');
  assert.deepEqual(installedTools(at).map((t) => t.id).sort(), ['codex', 'opencode']);
});
