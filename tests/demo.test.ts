import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from '../demo/build.ts';

const recorded = (language: string) => readFileSync(join(import.meta.dirname, '..', 'demo', 'data', `${language}.json`), 'utf8');

test('the page to try without installing is put together from the files of the dashboard', (t) => {
  const to = mkdtempSync(join(tmpdir(), 'demo-'));
  t.after(() => rmSync(to, { recursive: true, force: true }));
  build(to); // stops where a file of the dashboard no longer has what is to be replaced
  const page = readFileSync(join(to, 'index.html'), 'utf8');
  const scripts = [...page.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(scripts.slice(0, 4), ['i18n.js', 'words.js', 'stand-in.js', 'base.js']); // it answers from the first request on
  for (const name of [...scripts, ...[...page.matchAll(/<link [^>]*href="([^"]+)"/g)].map((m) => m[1]), 'app.html']) assert.ok(existsSync(join(to, name)), name);
});

test('the recording says nothing of the computer it was made on, and both languages have the same', () => {
  const [en, zh] = ['en', 'zh'].map(recorded);
  for (const text of [en, zh]) assert.doesNotMatch(text, /\/(?:Users|home|private|var|tmp)\/|127\.0\.0\.1|localhost:/);
  const asked = (text: string) => Object.keys(JSON.parse(text).said).filter((path) => !path.includes('/diff?')); // those have a commit in them
  assert.deepEqual(asked(en), asked(zh));
});
