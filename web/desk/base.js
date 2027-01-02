'use strict';

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const el = (html) => {
  const box = document.createElement('div');
  box.innerHTML = html;
  return box.firstElementChild;
};
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- what is known: every project at a glance, and everything about the open one ----
let projects = []; // [{ id, name, paused, archived, waiting, running }]
let project = null; // the id of the open one
let state = null; // its /state
let now = { agents: {}, workers: {} }; // who does what at this moment
let accounts = null; // how each subscription is connected; null = not asked yet

const stored = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* a private window */ } },
};
const here = () => projects.find((p) => p.id === project);
const inProject = (path = '') => `/projects/${encodeURIComponent(project)}${path}`;

// a title or a role text: in the project's own translation, else the ready-made one, else as it was written
const word = (text) => {
  const own = state?.words?.[LANG] ?? {};
  return Object.hasOwn(own, text) ? own[text] : LANG === 'zh' ? text : NAMES[text] ?? text;
};
async function api(path, body) {
  const res = await fetch(`/api${path}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {
    throw new Error(t('连不上 Cast，正在重新连接。一直连不上时，请在运行它的电脑上重新启动 Cast'));
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((LANG === 'en' && data.en) || serverText(data.error, word) || res.statusText), { data });
  return data;
}
// `label` and `act`: a way back from what has just been done
function toast(text, label, act) {
  const box = $('#toast');
  box.textContent = text;
  if (label) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
    b.addEventListener('click', () => {
      box.hidden = true;
      act();
    });
    box.append(b);
  }
  box.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (box.hidden = true), label ? 7000 : 3200);
}
// for what is only tried: says what went wrong and goes on
const attempt = (what) => what().catch((e) => void toast(e.message));

// writes only what has changed, so that a refresh neither closes nor moves anything
function setHtml(box, html) {
  if (box.shown === html) return false;
  box.shown = html;
  box.innerHTML = html;
  return true;
}

// What hangs below a line opens and closes instead of being there at once. False: it is still moving.
async function slide(box, open) {
  if (!box || calm) return true;
  if (box.getAnimations().length) return false;
  const { height, paddingTop, paddingBottom } = getComputedStyle(box);
  const way = [{ height: 0, paddingTop: 0, paddingBottom: 0, opacity: 0, overflow: 'clip' }, { height, paddingTop, paddingBottom, opacity: 1, overflow: 'clip' }];
  await box.animate(open ? way : way.reverse(), { duration: open ? 280 : 200, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: open ? 'none' : 'forwards' }).finished.catch(() => {});
  return true;
}

// ---- icons ----
const ICONS = {
  gear: '<circle cx="12" cy="12" r="3"/><path d="M10.3 4.2h3.4l.5 2.3 1.6.9 2.2-.7 1.7 2.9-1.7 1.6v1.6l1.7 1.6-1.7 2.9-2.2-.7-1.6.9-.5 2.3h-3.4l-.5-2.3-1.6-.9-2.2.7-1.7-2.9L6 12.8v-1.6L4.3 9.6 6 6.7l2.2.7 1.6-.9z"/>',
  clip: '<path d="M18.5 11.5l-6.4 6.4a4 4 0 0 1-5.7-5.7l6.8-6.7a2.7 2.7 0 0 1 3.8 3.8l-6.7 6.7a1.3 1.3 0 0 1-1.9-1.9l6-5.9"/>',
  list: '<path d="M5 7h14M5 12h14M5 17h14"/>',
  grip: '<path d="M9 6v.01M15 6v.01M9 12v.01M15 12v.01M9 18v.01M15 18v.01"/>',
  computer: '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M3 19h18"/>',
  phone: '<rect x="7.5" y="3.5" width="9" height="17" rx="2"/><path d="M11 17.5h2"/>',
  again: '<path d="M19 12a7 7 0 1 1-2.2-5.1M19 4.5V8h-3.5"/>',
  point: '<path d="M5 5l5.2 13.5 2.1-5.7 5.7-2.1z"/><path d="M13.5 13.5L19 19"/>',
  camera: '<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7H8l1.4-2h5.2L16 7h2.5A1.5 1.5 0 0 1 20 8.5v8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5z"/><circle cx="12" cy="12.4" r="3"/>',
  out: '<path d="M13 5h6v6M19 5l-8 8M16 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1h4"/>',
  close: '<path d="M7 7l10 10M17 7L7 17"/>',
  folder: '<path d="M4 17.5V6.5A1.5 1.5 0 0 1 5.5 5H10l2 2.5h6.5A1.5 1.5 0 0 1 20 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/>',
  branch: '<circle cx="7" cy="5.5" r="2"/><circle cx="7" cy="18.5" r="2"/><circle cx="17" cy="8" r="2"/><path d="M7 7.5v9M17 10c0 3.5-3.5 4-10 4.5"/>',
  github: '<path transform="translate(2.8 2.8) scale(1.15)" fill="currentColor" stroke="none" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/>',
  plus: '<path d="M12 6v12M6 12h12"/>',
  full: '<path d="M14 5h5v5M19 5l-6 6M10 19H5v-5M5 19l6-6"/>',
  shelve: '<path d="M4 5h16v4H4zM5.5 9v9.5A.5.5 0 0 0 6 19h12a.5.5 0 0 0 .5-.5V9M10 12.5h4"/>',
  back: '<path d="M9 6L5 10l4 4M5.5 10H14a5 5 0 0 1 0 10h-3"/>',
  copy: '<rect x="9" y="9" width="10.5" height="10.5" rx="1.5"/><path d="M15 9V6A1.5 1.5 0 0 0 13.5 4.5H6A1.5 1.5 0 0 0 4.5 6v7.5A1.5 1.5 0 0 0 6 15h3"/>',
  done: '<path d="M5.5 12.5l4 4 9-9.5"/>',
  save: '<path d="M12 4.5V15M7.8 11l4.2 4 4.2-4M5 19h14"/>',
  page: '<path d="M7 4h7l4 4v11.5a.5.5 0 0 1-.5.5h-10a.5.5 0 0 1-.5-.5zM14 4v4h4"/>',
  left: '<path d="M14 6.5L8.5 12l5.5 5.5"/>',
  right: '<path d="M10 6.5l5.5 5.5-5.5 5.5"/>',
  pause: '<path d="M9 6.5v11M15 6.5v11"/>',
  play: '<path d="M8.5 6.5v11l9-5.5z"/>',
  // the kinds of work
  code: '<path d="M8.5 7L4 12l4.5 5M15.5 7L20 12l-4.5 5"/>',
  review: '<path d="M3 12s3.2-6 9-6 9 6 9 6-3.2 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.6"/>',
  research: '<circle cx="11" cy="11" r="6"/><path d="M15.5 15.5L20 20"/>',
  search: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.4 2.2 3.6 4.9 3.6 8s-1.2 5.8-3.6 8c-2.4-2.2-3.6-4.9-3.6-8S9.6 6.2 12 4z"/>',
  image: '<rect x="4" y="5" width="16" height="14" rx="1.5"/><circle cx="9" cy="10" r="1.4"/><path d="M4.5 17l5-4.5 3 2.5 3.5-4 4 4"/>',
};
const ic = (name) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
document.querySelectorAll('i[data-ic]').forEach((i) => (i.innerHTML = ic(i.dataset.ic)));

// ---- times and shares ----
const hm = (at) => (at ? new Date(at).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');
const dayOf = (at) => new Date(at).setHours(0, 0, 0, 0);
function dayName(at) {
  const off = Math.round((dayOf(at) - dayOf(Date.now())) / 86400e3);
  if (off >= -1 && off <= 1) return [t('昨天'), t('今天'), t('明天')][off + 1];
  const d = new Date(at);
  return d.toLocaleDateString(LOCALE, { month: 'long', day: 'numeric', ...(Math.abs(off) > 180 && d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
}
const isToday = (at) => dayOf(at) === dayOf(Date.now());
const when = (at) => (!at ? '' : isToday(at) ? hm(at) : `${dayName(at)} ${hm(at)}`);
const pct = (share) => `${Math.round(share * 100)}%`;

// ---- a small Markdown renderer: it escapes first, so nothing an agent writes can become markup ----
const inline = (s) => esc(s)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
// `table(head, rows)` may draw a table in its own way; it returns null to leave it to the usual one
function md(text, table) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n');
  const out = [];
  const take = (re) => {
    const got = [];
    for (; at < lines.length && re.test(lines[at]); at++) got.push(lines[at]);
    return got;
  };
  let at = 0;
  while (at < lines.length) {
    const line = lines[at];
    if (/^\s*```/.test(line)) {
      const [, lang] = /^\s*```\s*([\w+#.-]*)/.exec(lines[at++]);
      const code = take(/^(?!\s*```)/);
      at++;
      out.push(codeHtml(code.join('\n'), lang));
    } else if (/^\s*\|/.test(line)) {
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const [head = [], ...rows] = take(/^\s*\|/).filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r)).map(cells);
      out.push(table?.(head, rows) ?? tableHtml(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`));
    } else if (/^\s*[-*] /.test(line)) out.push(`<ul>${take(/^\s*[-*] /).map((l) => `<li>${inline(l.replace(/^\s*[-*] /, ''))}</li>`).join('')}</ul>`);
    else if (/^\s*\d+[.)] /.test(line)) out.push(`<ol>${take(/^\s*\d+[.)] /).map((l) => `<li>${inline(l.replace(/^\s*\d+[.)] /, ''))}</li>`).join('')}</ol>`);
    else if (/^> ?/.test(line)) out.push(`<blockquote>${take(/^> ?/).map((l) => inline(l.replace(/^> ?/, ''))).join('<br>')}</blockquote>`);
    else if (/^#{1,6} /.test(line)) {
      out.push(`<h4>${inline(line.replace(/^#+ /, ''))}</h4>`);
      at++;
    } else if (line.trim()) out.push(`<p>${take(/^(?!\s*(\||[-*] |\d+[.)] |```|#{1,6} |>))\s*\S/).map(inline).join('<br>') || inline(lines[at++])}</p>`);
    else at++;
  }
  return out.join('');
}

// ---- work in a few words: the phrase its author gave it, else how its title begins; the whole title is on the page of the tasks ----
function briefly(x) {
  if (x.short) return x.short;
  const parts = x.title.split(/[\uff1a\uff08\uff0c\uff1b\u3002]|: | \(|, |; /).map((s) => s.replace(/^(?:ADR-?\d+|#\d+)\s*/i, '').trim());
  return parts.find((s) => s && !/^\D{0,6}\d+\s*\S{0,2}$/.test(s)) ?? x.title; // a number alone ("Batch 3") says nothing
}

// ---- the team: who is who, and how each one looks ----
const agentById = (id) => state?.agents.find((a) => a.id === id);
const agentByName = (name) => state?.agents.find((a) => a.name === name);
const director = () => state?.agents.find((a) => a.role === 'director');
// the main agent goes by the project's name
const titleOf = (a) => (!a ? '' : a.role === 'director' ? here()?.name ?? '' : word(a.title || a.name));

const FACES = [1, 5, 6, 8, 7, 9, 15, 16, 11, 14, 3, 13, 4, 2, 10, 12].map((n) => `c${String(n).padStart(2, '0')}`);
const faceFile = (id) => `img/${id}.jpg`;
// A picture of one's own (or one that a model has drawn) if there is one, else a portrait; the last one is the archivist's.
function faceOf(role, name) {
  if (role === 'archivist') return FACES.at(-1);
  return FACES[Math.max(0, state?.leadsEver?.indexOf(name) ?? 0) % (FACES.length - 1)];
}
function lookOf(a) {
  const own = state?.avatars?.[a.id];
  if (own && ['image', 'drawn'].includes(own.spec.kind)) return { src: `/api/agents/${a.id}/avatar?v=${own.v}`, bg: own.spec.bg, drawn: own.spec.kind === 'drawn' };
  return { src: faceFile(own?.spec.kind === 'face' && FACES.includes(own.spec.face) ? own.spec.face : faceOf(a.role, a.name)) };
}
const picture = ({ src, bg, drawn }) => `<img src="${esc(src)}" alt=""${drawn ? ` class="drawn" style="background:${esc(bg)}"` : ''}>`;
const face = (look, big = '') => `<span class="face ${big}"><span>${picture(look)}</span></span>`;
// a one-shot agent borrows a portrait that nobody has or had, so that it keeps it when the team changes
function workerLook(w) {
  const taken = new Set([...state.agents.map((a) => lookOf(a).src), ...state.leadsEver.map((name) => faceFile(faceOf('lead', name)))]);
  const free = FACES.map(faceFile).filter((src) => !taken.has(src));
  const all = free.length ? free : FACES.map(faceFile);
  return { src: all[w.id % all.length] };
}

// ---- subscriptions, whichever vendors they are with ----
// Before the first project there is no state yet, only what every new project starts from: { kits, folder, system, runtimes,
// subscriptions, quota, permissions }.
let basics = null;
const ground = () => state ?? basics;
const loadBasics = async () => (basics = await api('/new-project'));
const subscription = (id) => ground()?.subscriptions?.find((s) => s.id === id);
const subName = (id) => subscription(id)?.name ?? ground()?.runtimes?.[id]?.label ?? id;
// The windows a subscription is counted in: two, one or none, as its vendor has them. `kind` is what the limit is saved under.
function windowsOf(s) {
  const q = ground().quota.find((x) => x.runtime === s.id);
  if (!q || (q.five_hour_util == null && q.seven_day_util == null)) return [];
  return [
    q.five_hour_util != null && { kind: 'five_hour', name: t('{n} 小时', { n: 5 }), used: q.five_hour_util, reset: q.five_hour_resets_at },
    q.seven_day_util != null && { kind: 'seven_day', name: t('{n} 天', { n: q.long_days ?? 7 }), used: q.seven_day_util, reset: q.seven_day_resets_at },
  ].filter(Boolean).map((w) => ({ ...w, at: s.pauseAt[w.kind] }));
}
// What keeps it from starting: for everybody, or only where a project holds its agents in.
const troubleOf = (s) => {
  const a = accounts?.[s.id];
  const { access } = ground().permissions;
  return a?.trouble || s.broken ? { trouble: a?.trouble || s.broken } : (access !== 'full' && a?.installed && (access === 'listed' || !a.held?.listed) && a.held) || {};
};
// why nothing starts on it right now, in a word or two; '' = it is in use
function restingWhy(s) {
  const q = ground().quota.find((x) => x.runtime === s.id);
  if (accounts?.[s.id] && !accounts[s.id].installed) return t('未安装');
  const { trouble, fix } = troubleOf(s);
  if (trouble) return fix ? t('未设置') : t('无法启动');
  if (accounts?.[s.id] && !accounts[s.id].loggedIn) return t('未登录');
  if (s.use === 'off') return t('已停用');
  return q?.limited || q?.held ? t('已到上限') : '';
}

// ---- files that go along with a message or an answer: photos are made smaller first ----
const KNOWN_FILES = /\.(txt|md|markdown|pdf|png|jpe?g|gif|webp|heic|heif)$/i;
const MAX_FILES = 8;
const MAX_SIDE = 1600;
const base64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});
// Draws a picture on a canvas; `plan(img)` says which part of it (from) and how big (to). JPEG has no transparency, so there
// is a ground behind it unless it is null.
async function drawImage(file, plan, ground = '#fff') {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => Object.assign(img, { onload: resolve, onerror: () => reject(new Error(t('无法读取这张图片'))), src: url }));
    const { from, to } = plan(img);
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = to;
    const ctx = canvas.getContext('2d');
    if (ground) {
      ctx.fillStyle = ground;
      ctx.fillRect(0, 0, ...to);
    }
    ctx.drawImage(img, ...from, 0, 0, ...to);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}
// all of a picture, no side longer than `max`
const fit = (max) => ({ naturalWidth: w, naturalHeight: h }) => {
  const k = Math.min(1, max / Math.max(w, h));
  return { from: [0, 0, w, h], to: [Math.round(w * k), Math.round(h * k)] };
};
async function smaller(file) {
  const canvas = await drawImage(file, fit(MAX_SIDE));
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  return { name: `${(file.name || t('截图')).replace(/\.[^.]+$/, '')}.jpg`, data: await base64(blob), preview: canvas.toDataURL('image/jpeg', 0.5) };
}
async function addFiles(list, files) {
  for (const file of files) {
    const isImage = file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name);
    if (!isImage && !KNOWN_FILES.test(file.name)) toast(t('不支持 {name}：只支持文本、Markdown、PDF 和图片', { name: file.name }));
    else if (list.length >= MAX_FILES) return toast(t('一次最多 8 个附件'));
    else {
      try {
        list.push(isImage ? await smaller(file) : { name: file.name, data: await base64(file) });
      } catch (e) {
        toast(`${file.name || t('截图')}: ${e.message}`);
      }
    }
  }
}
const chipsOf = (list) => list.map((f, i) => `<button type="button" data-unfile="${i}" class="${f.preview ? 'shot' : ''}" title="${esc(f.name)}" aria-label="${t('移除')} ${esc(f.name)}">${f.preview ? `<img src="${f.preview}" alt="">` : esc(f.name)}<i>×</i></button>`).join('');
const toSend = (list) => list.map(({ name, data }) => ({ name, data }));
