import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = (path: string) => readFileSync(join(import.meta.dirname, '..', path), 'utf8');
const HAN = /[\u4e00-\u9fff]/;
// the page's own translation script, with a browser that has just enough to load it
const page = (lang: string | null, browser = 'zh-CN') =>
  runInNewContext(`${read('web/i18n.js').replace(/^if \(LANG.*$/m, '')}\n({ t, serverText, EN, EN_SERVER, LANG, LOCALE })`, {
    localStorage: { getItem: (k: string) => (k === 'lang' ? lang : null), setItem() {} },
    navigator: { language: browser },
    document: { documentElement: {} },
  }) as { t: (s: string, v?: object) => string; serverText: (s: string, word?: (s: string) => string) => string; EN: Record<string, string>; EN_SERVER: Record<string, string>; LANG: string; LOCALE: string };
const en = page('en');
// what t() is called with: a text, or one of two
const CALL = /\bt\((?:[^()'`][^()`\n]*?\? )?'((?:[^'\\]|\\.)*)'(?: : '((?:[^'\\]|\\.)*)')?/g;

test('every text of the dashboard has an English version', () => {
  const app = ['web/app.js', 'web/org.js', 'web/new-project.js'].map(read).join('\n').replace(/^\s*\/\/.*$/gm, '').replace(/ \/\/ [^'"`]*$/gm, '');
  const calls = [...app.matchAll(CALL)].flatMap((m) => [m[1], m[2]]).filter((s): s is string => !!s && HAN.test(s));
  assert.ok(calls.length > 150, `found only ${calls.length}`);
  const html = read('web/index.html').replace(/<script>[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, '');
  const still = [...html.matchAll(/>([^<>]+)<|(?:title|placeholder|aria-label)="([^"]+)"/g)].map((m) => (m[1] ?? m[2]).trim()).filter((s) => HAN.test(s));
  const figures = [...read('web/figures.js').replace(/\/\/.*$/gm, '').matchAll(/'([^']*)'/g)].map((m) => m[1]).filter((s) => HAN.test(s));
  const roles = [...read('src/project.ts').matchAll(/roleText\((.*)\),$/gm)].flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  assert.ok(still.length > 20 && figures.length > 40 && roles.length > 8);
  const missing = [...calls, ...still, ...figures, ...roles].filter((s) => !Object.hasOwn(en.EN, s));
  assert.deepEqual([...new Set(missing)], []);

  // and nothing on the page goes past t(): what is left are the patterns that read the director's table
  const rest = app.replace(CALL, '').split('\n').filter((l) => /[\u4e00-\u9fff，。；：（）、]/.test(l));
  assert.ok(rest.every((l) => /col\(\/|\/状态\|/.test(l)), rest.join('\n'));
});

// The page at /desk/ has a table of its own on top.
const deskWords = () => {
  const table = { ...en.EN };
  runInNewContext(read('web/desk/words.js').replace(/^if \(LANG.*$/m, ''), { EN: table });
  return table;
};
test('every text of the page at /desk/ has an English version', () => {
  const table = deskWords();
  const app = readdirSync(join(import.meta.dirname, '../web/desk')).filter((f) => f.endsWith('.js') && f !== 'words.js').map((f) => read(`web/desk/${f}`)).join('\n').replace(/^\s*\/\/.*$/gm, '').replace(/ \/\/ [^'"`]*$/gm, '');
  const calls = [...app.matchAll(CALL)].flatMap((m) => [m[1], m[2]]).filter((s): s is string => !!s && HAN.test(s));
  const html = read('web/desk/index.html').replace(/<script>[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, '');
  const still = [...html.matchAll(/>([^<>]+)<|(?:title|placeholder|aria-label)="([^"]+)"/g)].map((m) => (m[1] ?? m[2]).trim()).filter((s) => HAN.test(s));
  assert.ok(calls.length > 300 && still.length > 8, `found only ${calls.length} and ${still.length}`);
  assert.deepEqual([...new Set([...calls, ...still])].filter((s) => !Object.hasOwn(table, s)), []);
  assert.deepEqual(app.replace(CALL, '').split('\n').filter((l) => /[\u4e00-\u9fff，。；：（）、]/.test(l)), [], 'nothing goes past t()');
  const used = new Set([...calls, ...still]);
  assert.deepEqual(Object.keys(table).filter((s) => !Object.hasOwn(en.EN, s) && !used.has(s)), [], 'nor is anything translated that nobody uses');
});

test('a translation fills in the same values as the original', () => {
  const names = (s: string) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();
  for (const [zh, text] of [...Object.entries(en.EN), ...Object.entries(deskWords()), ...Object.entries(en.EN_SERVER)]) {
    assert.deepEqual(names(text), names(zh), zh);
    assert.ok(text && !HAN.test(text), zh);
  }
  assert.equal(en.t('{n} 分钟前', { n: 5 }), '5 min ago');
  assert.equal(page('zh').t('{n} 分钟前', { n: 5 }), '5 分钟前');
  assert.equal(en.t('看板主任'), '看板主任', 'what people wrote stays as it is');
  assert.equal(en.t('constructor'), 'constructor');
  assert.equal(page('xx').LANG, 'zh', 'a language there is no table for');
  assert.equal(page(null, 'de-DE').LANG, 'en', 'without a choice: what the browser speaks');
  assert.equal(page('zh', 'en-US').LANG, 'zh');
});

test('what the coordinator answers is translated too', () => {
  assert.equal(en.serverText('想法不能为空'), 'Write something first');
  assert.equal(en.serverText('描述最多 300 个字'), 'At most 300 characters');
  assert.equal(en.serverText('总监、档案员 在用 Claude Code，它不能只做审查'), 'Claude Code cannot be for reviews only: Director, Archivist run on it');
  assert.equal(en.serverText('看板主任 在用 Claude Code，它不能只做审查', (s) => (s === '看板主任' ? 'Dashboard Lead' : s)), 'Claude Code cannot be for reviews only: Dashboard Lead run on it');
  assert.equal(en.serverText('something else'), 'something else');
  assert.equal(page('zh').serverText('想法不能为空'), '想法不能为空');
  // every plain answer in the routes the dashboard uses
  const answers = [read('src/server.ts'), read('src/actions.ts'), read('src/org-edit.ts')].join('\n').matchAll(/error: '([^']+)'|fail\(\d+, '([^']+)'\)|(?:Error|OrgChanged|push)\('([^']+)'\)/g);
  for (const m of answers) {
    const s = m[1] ?? m[2] ?? m[3];
    if (HAN.test(s)) assert.ok(Object.hasOwn(en.EN_SERVER, s) || Object.hasOwn(en.EN, s), s);
  }
  // and what is wrong with a team, whose sentences have names in them
  const problems = [...[read('src/org-tree.ts'), read('src/org-edit.ts')].join('\n').matchAll(/(?:push\(|OrgChanged\()`([^`]+)`/g)].map((m) => m[1].replace(/\$\{[^}]*\}/g, 'x'));
  assert.ok(problems.length >= 7);
  for (const s of problems) assert.doesNotMatch(en.serverText(s), HAN, s);
});
