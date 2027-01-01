import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { wordsFor } from '../src/language.ts';
import { privateIn, privateLines } from '../src/private-data.ts';
import { gitIdentity, sh } from './helpers.ts';

// Nothing in here belongs to anybody: numbers that are made up or kept for fiction, and keys put together as the test runs.
const key = `sk-${'a1B2'.repeat(8)}`;
const line = '-'.repeat(5);

test('what a release would make public: found by its form, shown in part, and not twice', async () => {
  const at = mkdtempSync(join(tmpdir(), 'private-'));
  execFileSync('git', ['init', '-q', '-b', 'main', at]);
  const commit = (files: Record<string, string>): string => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(at, name)), { recursive: true });
      writeFileSync(join(at, name), text);
    }
    sh(at, 'add', '-A');
    sh(at, ...gitIdentity, 'commit', '-qm', 'x');
    return sh(at, 'rev-parse', 'HEAD');
  };
  const before = commit({ 'index.html': '<p>hello@studio.cafe</p>\n' });
  const now = commit({
    'index.html': '<p>hello@studio.cafe</p>\n<p>电话：139 1357 2468</p>\n<a href="mailto:lin.mei@post.cafe">mail</a>\n<p>上海市静安区长乐路 88 号</p>\n<p>12 Long Hill Road</p>\n<p>+44 20 7946 0958, (212) 555-9876</p>\n',
    'id.txt': '11010519491231002X 110105194912310021\n',
    'config.js': `const key = '${key}';\nconst at = 1767225600000, n = 13912345678, v = '1.13.913572468';\n`,
    'server.txt': `${line}BEGIN RSA PRIVATE KEY${line}\n${line}BEGIN PRIVATE KEY${line}\n${line}BEGIN PUBLIC KEY${line}\n${'AKIA'}${'Q7'.repeat(8)}\n`,
    'page.js': `import x from 'react@18.2.0'; // git@github.com you@company.com me@example.com icon@2x.png 555-0142 212-555-0142\n`,
    'tests/a.test.js': `call('139 1357 2468'); call('139 2468 1357'); const k = '${key}x';\n`,
    'package-lock.json': '{ "x": "lin.wei@post.cafe" }\n',
    'public/resume.pdf': '%PDF',
  });
  const found = await privateIn(at, before, now);
  assert.deepEqual(found.items.map((x) => [x.kind, `${x.path}:${x.line}`, x.shown]).sort(), [
    ['address', 'index.html:4', '上海市… 号'],
    ['address', 'index.html:5', '12 …ad'],
    ['email', 'index.html:3', 'li…@post.cafe'],
    ['id', 'id.txt:1', '110…2X'],
    ['key', 'config.js:1', 'sk-a…'],
    ['key', 'server.txt:1', '----…'],
    ['key', 'server.txt:2', '----…'],
    ['key', 'server.txt:4', 'AKIA…'],
    ['key', 'tests/a.test.js:1', 'sk-a…'],
    ['phone', 'index.html:2', '139…68'],
    ['phone', 'index.html:6', '(21…76'],
    ['phone', 'index.html:6', '+44…58'],
  ].sort());
  assert.deepEqual(found.unread, ['public/resume.pdf']);

  const [says, documents] = privateLines(found, wordsFor('zh'));
  assert.match(says, /上线后会公开.*电话号码 139…68（index\.html:2）/);
  assert.match(documents, /没有检查过.*public\/resume\.pdf/);
  assert.doesNotMatch(says, /1357|lin\.mei|a1B2a/, 'the card does not spread it');
  assert.doesNotMatch(privateLines(found, wordsFor('en')).join(''), /[\u4e00-\u9fff]{5}/);

  // what has been public already is no news, wherever it moves to
  const moved = commit({ 'index.html': '<p>new</p>\n', 'contact.html': '<p>139 1357 2468</p>\n' });
  assert.deepEqual(await privateIn(at, now, moved), { items: [], unread: [] });
  assert.deepEqual(privateLines({ items: [], unread: [] }, wordsFor('zh')), []);
});
