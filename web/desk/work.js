'use strict';

// ---- what the agents have changed: not live yet, and what each release brought. One of them opens in the place of the list ----
let changes = null; // { open, live, more }
let change = null; // the one that is open: { key, sha, commits, files, … }
let opening = null; // the key of the one that is on its way
const diffs = new Map(); // 'file-…', the key of its line → { text, cut }
const sums = (x) => `<span class="sums">${x.plus ? `<b class="add">+${x.plus.toLocaleString()}</b>` : ''}${x.minus ? `<b class="del">−${x.minus.toLocaleString()}</b>` : ''}</span>`;
const portrait = (a) => (a?.role === 'director' ? `<span class="ring">${RING}</span>` : a ? face(lookOf(a)) : '');
// whose it is, and what it goes by: a branch by the agent, a release by what its card says first
function nameOfChange(x) {
  const a = agentById(x.agent);
  return x.worker ? briefly(x.worker) : x.key.startsWith('d') ? gist(x.title) || x.title.replace(/[*#`]/g, '').trim() || titleOf(a) : titleOf(a);
}
const urlOf = (x, path = '') => inProject(`/changes/${x.key}${path}`);
const inChange = (f) => `sha=${change.sha}&path=${encodeURIComponent(f.path)}`;
const lineOf = (f) => `file-${change.key} ${change.sha.slice(0, 12)} ${f.path}`;
const MANY_FILES = 1; // so few are open at once

PAGES.changes = {
  title: () => t('改动'),
  open(key) {
    change = null;
    opening = key ?? null;
  },
  async load() {
    const asked = project;
    if (opening) {
      const got = await api(urlOf({ key: opening })).catch((e) => void toast(e.message));
      if (asked !== project || !opening) return;
      opening = null;
      change = got ?? null;
      if (change?.files.length <= MANY_FILES) for (const f of change.files) opened.add(lineOf(f));
      Settings.draw(true);
      await Promise.all((change?.files ?? []).filter((f) => opened.has(lineOf(f))).map((f) => WANTS.file(lineOf(f))));
      if (change) return;
    }
    if (change) return; // what is being read does not move
    const got = await api(inProject('/changes'));
    if (asked !== project) return;
    const known = changes?.live.filter((x) => !got.live.some((y) => y.key === x.key) && x.at < (got.live.at(-1)?.at ?? '')) ?? [];
    changes = { open: got.open, live: [...got.live, ...known], more: known.length ? changes.more : got.more };
  },
  html() {
    if (change) return changeHtml(change);
    if (opening || !changes) return heading(t('改动')) + none(t('正在读取…'));
    const row = (x) => {
      const says = [x.worker ? subName(x.worker.runtime) : x.key.startsWith('d') ? titleOf(agentById(x.agent)) : x.title, x.undone && t('已撤回上线'), x.uncommitted && t('{n} 个文件未提交', { n: x.uncommitted })].filter(Boolean).join(' · ');
      const waits = x.decision && x.key.startsWith('a') ? `<em class="needs">${t('待确认')}</em>` : '';
      return `<button type="button" class="go" data-do="change" data-v="${x.key}"${x.files ? '' : ' disabled'}>${x.worker ? face(workerLook(x.worker)) : portrait(agentById(x.agent))}<span class="t"><b>${esc(nameOfChange(x))}${waits}</b><small>${esc(says)}</small></span>${x.plus || x.minus ? sums(x) : x.files ? `<small>${t('{n} 个文件', { n: x.files })}</small>` : ''}<time>${when(x.at)}</time></button>`; // a picture has no lines
    };
    return heading(t('改动')) + part(t('未上线'), changes.open.map(row)) + part(t('已上线'), changes.live.map(row))
      + (changes.open.length + changes.live.length ? '' : none(t('暂无改动')))
      + (changes.more ? `<div class="s-more">${btn('more-changes', t('显示更早的改动'), '', 'quiet')}</div>` : '');
  },
};
DO.change = async (key) => {
  const from = change?.key;
  change = null;
  opening = key || null;
  Settings.top();
  await PAGES.changes.load();
  Settings.draw(true);
  $(key ? '.back' : `[data-do="change"][data-v="${from}"]`, $('#set-body'))?.focus({ preventScroll: Boolean(key) }); // the keyboard goes on from there
};
DO['more-changes'] = async () => {
  const got = await api(inProject(`/changes?before=${changes.live.at(-1).key.slice(1)}`));
  changes = { ...changes, live: [...changes.live, ...got.live], more: got.more };
};
DO['undo-release'] = async (key) => {
  if (!confirm(t('撤回这次上线？项目会恢复到这次上线前的内容，之后的其他改动保留。'))) return;
  await api(inProject(`/changes/${key}/undo`), {});
  toast(t('已撤回上线'));
  changes = null;
  await DO.change(key);
};
// back to the card that asks whether this may go live
DO['to-card'] = (id) => {
  Settings.close();
  showCard(Number(id));
};

const STATE = { added: () => t('新增'), deleted: () => t('已删除') };
function changeHtml(x) {
  const pictures = x.files.filter((f) => f.kind === 'picture');
  const rest = x.files.filter((f) => f.kind !== 'picture');
  const all = { plus: x.files.reduce((n, f) => n + f.plus, 0), minus: x.files.reduce((n, f) => n + f.minus, 0) };
  const [last] = x.commits;
  const commit = (c) => `<li><time>${when(c.at)}</time><span>${esc(c.subject)}</span><code>${esc(c.sha)}</code></li>`;
  const file = (f) => {
    const cut = f.path.lastIndexOf('/') + 1;
    const from = f.status === 'renamed' ? f.was : f.path.slice(0, cut).replace(/\/$/, '');
    return folded(lineOf(f), `<span class="t file${f.status === 'deleted' ? ' gone' : ''}"><b>${esc(f.path.slice(cut))}<i>${f.status === 'renamed' ? '← ' : ''}${esc(from)}</i></b></span>${STATE[f.status] ? `<small>${STATE[f.status]()}</small>` : ''}${sums(f)}`, () => diffHtml(f));
  };
  return `<header><button type="button" class="back" data-do="change" data-v="">‹ ${t('改动')}</button><h1 title="${esc(x.title)}">${esc(nameOfChange(x))}</h1></header>`
    + `<p class="s-note facts"><span>${t('{n} 个文件', { n: x.files.length })}</span>${sums(all)}${x.worker || !x.title ? '' : `<span>${esc(titleOf(agentById(x.agent)))}</span>`}${x.key.startsWith('d') ? '' : btn('preview', t('预览'), x.key)}${x.open ? btn('to-card', t('返回决策卡'), x.open) : ''}${x.undo === 'can' ? btn('undo-release', t('撤回上线'), x.key) : x.undo ? `<span>${t('已撤回上线')}</span>` : ''}</p>`
    + (last ? folded(`commits-${x.key}`, `<span class="t"><b>${esc(last.subject)}</b></span><span>${t('{n} 个提交', { n: `${x.commits.length}${x.moreCommits ? '+' : ''}` })}</span><time>${when(last.at)}</time>`, () => `<ul class="commits">${x.commits.map(commit).join('')}</ul>`) : '')
    + (pictures.length ? `<div class="shown">${pictures.map(pictureHtml).join('')}</div>` : '')
    + (rest.length ? `<div class="files">${rest.map(file).join('')}</div>` : '');
}
function pictureHtml(f) {
  const src = (before) => `/api${urlOf(change, `/picture?${inChange(f)}${before ? '&before' : ''}`)}`;
  const one = (before) => `<a href="${src(before)}" target="_blank" rel="noopener"${before ? ' class="old"' : ''}><img src="${src(before)}" alt="" loading="lazy"></a>`;
  const sides = f.status === 'added' ? one() : f.status === 'deleted' ? one(true) : f.status === 'renamed' ? one() : `${one(true)}<i>→</i>${one()}`;
  return `<figure class="${f.status}"><div>${sides}</div><figcaption title="${esc(f.path)}">${esc(f.path.split('/').pop())}${STATE[f.status] ? `<small>${STATE[f.status]()}</small>` : ''}</figcaption></figure>`;
}
// Every line with its number: that of the new file, or of the old one for a line that is gone.
function diffHtml(f) {
  if (f.kind === 'secret') return `<p>${t('受保护的文件，不显示内容')}</p>`;
  if (f.kind === 'binary') return `<p>${t('二进制文件')}</p>`;
  const got = diffs.get(lineOf(f));
  if (!got) return `<p>${t('正在读取…')}</p>`;
  if (!got.text) return `<p>${f.status === 'renamed' ? t('仅移动位置') : t('没有内容改动')}</p>`;
  let [old, now] = [0, 0];
  const lines = got.text.split('\n').map((l, i) => {
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(l);
    if (at) {
      [old, now] = [Number(at[1]), Number(at[2])];
      return i || at[3] ? `<span class="at">${esc(at[3])}</span>` : '';
    }
    if (l[0] === '\\') return '';
    const kind = { '+': 'add', '-': 'del' }[l[0]] ?? '';
    const n = kind === 'del' ? old++ : now++;
    if (!kind) old++;
    return `<span class="${kind}" data-n="${n}">${esc(l.slice(1)) || ' '}</span>`;
  }).join('');
  return `<pre class="diff">${lines}</pre>${got.cut ? `<p>${t('另有 {n} 行未显示', { n: got.cut.toLocaleString() })}</p>` : ''}`;
}
WANTS.file = async (key) => {
  const f = change?.files.find((x) => lineOf(x) === key);
  if (!f || f.kind !== 'text' || diffs.has(key)) return;
  const got = await api(urlOf(change, `/diff?${inChange(f)}`));
  diffs.set(key, got);
  for (const old of diffs.keys()) if (diffs.size > 200) diffs.delete(old);
};

// ---- the tests that the agents have run. The same tests run again in one turn are one line, with a mark for every time ----
let tested = null; // { list, older }, the latest first
const outputs = new Map(); // 'run-12-0' → { command, output }
const looked = {}; // the line → which of its runs is shown, when it is not the latest
const MARKS = 14;
const howMany = (r) => (r.counts ? `${r.counts.passed.toLocaleString()} / ${(r.counts.passed + r.counts.failed).toLocaleString()}` : r.ok ? t('通过') : t('未通过'));
const runShown = (e) => e.runs.find((r) => r.n === looked[e.key]) ?? e.runs.at(-1);
const runKey = (e, r) => e.key.replace(/\d+$/, r.n);
PAGES.tests = {
  title: () => t('测试'),
  async load() {
    const asked = project;
    const got = await api(inProject('/tests'));
    if (asked !== project) return;
    const known = tested?.list.filter((x) => !got.list.some((y) => y.key === x.key) && x.at < (got.list.at(-1)?.at ?? '')) ?? [];
    tested = { list: [...got.list, ...known], older: known.length ? tested.older : got.older };
    await Promise.all(tested.list.filter((e) => opened.has(`test-${e.key}`)).map((e) => WANTS.test(`test-${e.key}`)));
  },
  html() {
    if (!tested) return heading(t('测试')) + none(t('正在读取…'));
    const row = (e) => {
      const last = e.runs.at(-1);
      const who = e.worker ? briefly(e.worker) : titleOf(agentById(e.agent));
      const what = e.what.length ? e.what.slice(0, 3).join(COMMA) + (e.what.length > 3 ? ` +${e.what.length - 3}` : '') : t('全部测试');
      const marks = e.runs.length > 1 ? `<span class="marks" title="${esc(t('运行 {n} 次', { n: e.runs.length }))}">${e.runs.slice(-MARKS).map((r) => `<i class="${r.ok ? '' : 'bad'}"></i>`).join('')}</span>` : '';
      return folded(`test-${e.key}`, `<span class="t"><b title="${esc(e.what.join('\n'))}">${esc(what)}</b><small>${esc([who, e.program].filter(Boolean).join(' · '))}</small></span>${marks}<code class="count${last.ok ? '' : ' bad'}">${howMany(last)}</code><time>${when(last.at)}</time>`, () => testHtml(e));
    };
    return heading(t('测试'), '', backTo('stats')) + (tested.list.map(row).join('') || none(t('暂无测试')))
      + (tested.older ? `<div class="s-more">${btn('more-tests', t('显示更早的测试'), '', 'quiet')}</div>` : '');
  },
};
function testHtml(e) {
  const r = runShown(e);
  const got = outputs.get(runKey(e, r));
  const times = e.runs.length > 1 ? pickOne(`test-run:${e.key}`, e.runs.slice(-MARKS).map((x) => [x.n, `<span${x.ok ? '' : ' class="bad"'}>${hm(x.at)}</span>`]), r.n, t('选择运行')) : '';
  return times + (got ? `<pre class="cmd">${esc(got.command)}</pre><pre>${esc(got.output.trim())}</pre>` : `<p>${t('正在读取…')}</p>`);
}
WANTS.test = async (key) => {
  const e = tested.list.find((x) => `test-${x.key}` === key);
  const run = e && runKey(e, runShown(e));
  if (!run || outputs.has(run)) return;
  outputs.set(run, await api(inProject(`/tests/${run}`)));
  for (const old of outputs.keys()) if (outputs.size > 100) outputs.delete(old);
};
DO['test-run'] = (n, key) => {
  looked[key] = Number(n);
  return WANTS.test(`test-${key}`);
};
DO['more-tests'] = async () => {
  const got = await api(inProject(`/tests?before=${encodeURIComponent(tested.older)}`));
  tested = { list: [...tested.list, ...got.list], older: got.older };
};
