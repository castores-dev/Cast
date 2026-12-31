'use strict';

// ---- what is put into the conversation: every kind in a frame of its own, with the buttons that fit it ----
// A button carries data-out, a name in OUT; what it works on is the nearest .out around it.
const outTool = (act, icon, label, more = '') => `<button type="button" class="tool" data-out="${act}" title="${label}" aria-label="${label}" ${more}>${ic(icon)}</button>`;
// `head`: what it is called; the buttons stand at the end of the same line
const outHead = (head, tools) => `<div class="hd"><span>${head}</span>${tools}</div>`;

const codeHtml = (code, lang = '') => `<div class="out code">${outHead(esc(lang), outTool('copy', 'copy', t('复制')))}<pre tabindex="0"><code>${esc(code)}</code></pre></div>`;
const tableHtml = (table) => `<div class="out sheet">${outHead('', outTool('cells', 'copy', t('复制表格')) + outTool('csv', 'save', t('下载 CSV')))}<div class="fit">${table}</div></div>`;
// what somebody typed stays as it was typed, but for code between fences
function typedHtml(text) {
  let [out, at] = ['', 0];
  for (const m of text.matchAll(/(?:^|\n)```([\w+#.-]*)[^\n]*\n([\s\S]*?)\n```[^\S\n]*(?:\n|$)/g)) {
    out += esc(text.slice(at, m.index)) + codeHtml(m[2], m[1]);
    at = m.index + m[0].length;
  }
  return out + esc(text.slice(at));
}

const KINDS_OF_FILES = [
  ['image', /\.(png|jpe?g|gif|webp|svg)$/i],
  ['video', /\.(mp4|webm)$/i],
  ['audio', /\.(mp3|m4a|wav)$/i],
  ['web', /\.html$/i],
  ['pdf', /\.pdf$/i],
  ['cells', /\.csv$/i],
  ['words', /\.(md|markdown)$/i],
  ['text', /\.(txt|json)$/i],
];
const kindOf = (name) => KINDS_OF_FILES.find(([, re]) => re.test(name))?.[0] ?? 'other';
const READABLE = ['cells', 'words', 'text', 'web'];
const fileUrl = (id) => `/api/attachments/${id}`;
const saveLink = (f) => `<a class="tool" href="${fileUrl(f.id)}?download" download="${esc(f.name)}" title="${t('下载')}" aria-label="${t('下载')} ${esc(f.name)}">${ic('save')}</a>`;
// Browsers copy pictures, and what still has to be fetched, only on a page that is served from this computer or over https.
const COPIES_ALL = Boolean(navigator.clipboard?.write && window.ClipboardItem);
const copyTool = (f) => (COPIES_ALL && (kindOf(f.name) === 'image' || READABLE.includes(kindOf(f.name))) ? outTool('file', 'copy', t('复制')) : '');
const viewed = (f) => `data-out="view" data-id="${f.id}" data-name="${esc(f.name)}"`;

// Files that have been sent. `plain`: inside of a button, where nothing else can be pressed.
function filesHtml(files = [], plain = false) {
  const pics = files.filter((f) => kindOf(f.name) === 'image');
  const rest = files.filter((f) => !pics.includes(f));
  if (plain) return (rest.length ? `<span class="docs">${rest.map((f) => `<span>${esc(f.name)}</span>`).join('')}</span>` : '') + (pics.length ? `<span class="shots">${pics.map((f) => `<img src="${fileUrl(f.id)}" alt="${esc(f.name)}">`).join('')}</span>` : '');
  const doc = (f) => {
    const kind = kindOf(f.name);
    if (kind === 'video' || kind === 'audio') return `<div class="out plays">${outHead(esc(f.name), saveLink(f))}<${kind} controls preload="metadata" src="${fileUrl(f.id)}"></${kind}></div>`;
    const name = `${ic(kind === 'web' ? 'search' : 'page')}<b>${esc(f.name)}</b>`;
    return `<div class="out doc">${kind === 'other' ? `<a href="${fileUrl(f.id)}?download" download="${esc(f.name)}">${name}</a>` : `<button type="button" ${viewed(f)} aria-label="${t('打开')} ${esc(f.name)}">${name}</button>`}${copyTool(f)}${saveLink(f)}</div>`;
  };
  const pic = (f) => `<div class="out shot"><button type="button" ${viewed(f)} aria-label="${t('放大')} ${esc(f.name)}"><img src="${fileUrl(f.id)}" alt="${esc(f.name)}"></button><div class="over-it">${copyTool(f)}${saveLink(f)}</div></div>`;
  return (rest.length ? `<div class="docs">${rest.map(doc).join('')}</div>` : '') + (pics.length ? `<div class="shots">${pics.map(pic).join('')}</div>` : '');
}

// ---- copying ----
async function copyText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  // on a phone the page comes over plain http, and there browsers have only the old way
  const box = Object.assign(document.createElement('textarea'), { value: text, readOnly: true, className: 'copying' });
  (document.querySelector('dialog[open]') ?? document.body).append(box);
  const from = document.activeElement;
  box.select();
  box.setSelectionRange(0, text.length);
  const done = document.execCommand('copy');
  box.remove();
  from?.focus({ preventScroll: true });
  if (!done) throw new Error(t('浏览器不允许复制'));
}
// The button itself says that it is done.
async function copying(b, what) {
  try {
    await what();
  } catch (e) {
    return toast(e.message);
  }
  clearTimeout(b.timer);
  const label = (b.was ??= b.title);
  b.innerHTML = ic('done');
  b.title = t('已复制');
  b.setAttribute('aria-label', t('已复制'));
  b.timer = setTimeout(() => {
    b.innerHTML = ic('copy');
    b.title = label;
    b.setAttribute('aria-label', label);
  }, 1600);
}
const textOf = async (id) => {
  const res = await fetch(fileUrl(id));
  if (!res.ok) throw new Error(t('无法读取这个文件'));
  return res.text();
};
async function asPng(url) {
  const canvas = await drawImage(await (await fetch(url)).blob(), fit(8000), null);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
// what is fetched first is handed over as a promise: some browsers allow no copying a moment after the click
const copyFile = (f) => navigator.clipboard.write([kindOf(f.name) === 'image'
  ? new ClipboardItem({ 'image/png': asPng(fileUrl(f.id)) })
  : new ClipboardItem({ 'text/plain': textOf(f.id).then((s) => new Blob([s], { type: 'text/plain' })) })]);

const cellsOf = (table) => [...table.rows].map((r) => [...r.cells].map((c) => c.innerText.trim()));
const asCsv = (rows) => rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join(',')).join('\r\n');
function fromCsv(text) {
  const rows = [[]];
  for (const m of text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/\n$/, '').matchAll(/(?:"((?:[^"]|"")*)"|([^,\n]*))(,|\n|$)/g)) {
    rows.at(-1).push(m[1]?.replaceAll('""', '"') ?? m[2]);
    if (m[3] === '\n') rows.push([]);
    if (!m[3]) break;
  }
  return rows;
}
function saveAs(name, blob) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

const OUT = {
  copy: (b) => copying(b, () => copyText($('code', b.closest('.out')).textContent)),
  cells: (b) => copying(b, () => {
    const table = $('table', b.closest('.out'));
    const plain = cellsOf(table).map((r) => r.map((c) => c.replace(/\s+/g, ' ')).join('\t')).join('\n');
    if (!COPIES_ALL) return copyText(plain);
    return navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([plain], { type: 'text/plain' }), 'text/html': new Blob([`<table>${table.innerHTML}</table>`], { type: 'text/html' }) })]);
  }),
  // the mark in front is what lets Excel read anything but English
  csv: (b) => saveAs(`${t('表格')}.csv`, new Blob([`\ufeff${asCsv(cellsOf($('table', b.closest('.out'))))}`], { type: 'text/csv' })),
  file: (b) => copying(b, () => copyFile($('[data-id]', b.closest('.out')).dataset)),
  view: (b) => {
    // the pictures of one message are leafed through
    const all = b.closest('.shots') ? [...b.closest('.shots').querySelectorAll('[data-out="view"]')] : [b];
    Viewer.open(all.map((x) => ({ id: x.dataset.id, name: x.dataset.name, kind: x.dataset.kind ?? kindOf(x.dataset.name) })), all.indexOf(b));
  },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-out]');
  if (b) OUT[b.dataset.out](b);
});

// ---- one of them, large ----
const Viewer = (() => {
  const box = $('#viewer');
  const MAX_ROWS = 500;
  let list = [];
  let at = 0;

  const inside = {
    image: (f) => `<button type="button" data-view="zoom" aria-label="${t('原始大小')}"><img src="${fileUrl(f.id)}" alt="${esc(f.name)}"></button>`,
    // a page is a stranger here: it runs, but cannot reach the dashboard
    web: (f) => `<iframe src="${fileUrl(f.id)}" title="${esc(f.name)}" sandbox="allow-scripts allow-popups"></iframe>`,
    pdf: (f) => `<iframe src="${fileUrl(f.id)}" title="${esc(f.name)}"></iframe>`,
    cells: (f, text) => {
      const [head = [], ...rows] = fromCsv(text);
      const cut = rows.length - MAX_ROWS;
      return `<div class="md"><table><thead><tr>${head.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, MAX_ROWS).map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>${cut > 0 ? `<p>${t('另有 {n} 行未显示', { n: cut.toLocaleString() })}</p>` : ''}</div>`;
    },
    words: (f, text) => `<div class="md">${md(text)}</div>`,
    text: (f, text) => `<pre>${esc(text)}</pre>`,
  };
  async function show() {
    const f = list[at];
    const tool = (act, icon, label, more) => outTool(act, icon, label, more).replace('data-out', 'data-view');
    const reads = READABLE.includes(f.kind);
    box.innerHTML = `<header><b>${esc(f.name)}</b>${list.length > 1 ? `<span>${at + 1} / ${list.length}</span>${tool('step', 'left', t('上一张'), 'data-by="-1"')}${tool('step', 'right', t('下一张'), 'data-by="1"')}` : ''}${reads || (f.kind === 'image' && COPIES_ALL) ? tool('copy', 'copy', t('复制')) : ''}${saveLink(f)}<a class="tool" href="${fileUrl(f.id)}" target="_blank" rel="noopener" title="${t('在新标签页打开')}" aria-label="${t('在新标签页打开')}">${ic('out')}</a>${tool('close', 'close', t('关闭'))}</header><div class="body ${f.kind}" tabindex="-1"></div>`;
    try {
      f.text ??= reads ? await textOf(f.id) : '';
    } catch (e) {
      f.text = null;
      if (list[at] === f) $('.body', box).innerHTML = `<p>${esc(e.message)}</p>`;
      return;
    }
    if (list[at] === f) $('.body', box).innerHTML = inside[f.kind](f, f.text);
  }
  const step = (by) => {
    at = (at + by + list.length) % list.length;
    show();
  };
  const DO_HERE = {
    close: () => box.close(),
    step: (b) => {
      const { by } = b.dataset;
      step(Number(by));
      $(`[data-by="${by}"]`, box).focus();
    },
    zoom: (b) => b.classList.toggle('whole'),
    copy: (b) => copying(b, () => (list[at].kind === 'image' ? copyFile(list[at]) : copyText(list[at].text ?? ''))),
  };
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]');
    if (b) DO_HERE[b.dataset.view](b);
    else if (e.target === box) box.close(); // beside it
  });
  box.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the page below has keys of its own
    if (list.length > 1 && ['ArrowLeft', 'ArrowRight'].includes(e.key)) step(e.key === 'ArrowLeft' ? -1 : 1);
  });
  box.addEventListener('close', () => {
    if (box.open) return; // told a moment later: the next one is there already
    box.innerHTML = ''; // what plays or runs in it stops
    list = [];
  });
  return {
    open(files, first = 0) {
      [list, at] = [files, first];
      show();
      box.showModal();
      $('.body', box).focus();
    },
  };
})();
