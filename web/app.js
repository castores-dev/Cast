'use strict';

const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---- tiny markdown renderer (escapes first, so agent output can never inject HTML) ----
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}
// `table(head, rows)` may draw a table its own way; it returns null to leave it to the normal one
function md(src, table) {
  const lines = String(src ?? '').replace(/\r/g, '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (/^\s*\|/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const body = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r));
      const [head, ...rest] = body;
      const own = head && table?.(cells(head), rest.map(cells));
      if (own) {
        out.push(own);
        continue;
      }
      out.push(
        `<table><thead><tr>${cells(head).map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>` +
          rest.map((r) => `<tr>${cells(r).map((c, i) => `<td data-label="${esc(cells(head)[i] ?? '')}">${inline(c)}</td>`).join('')}</tr>`).join('') +
          '</tbody></table>',
      );
    } else if (/^\s*[-*] /.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*] /.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*] /, ''));
      out.push(`<ul>${items.map((it) => `<li>${inline(it)}</li>`).join('')}</ul>`);
    } else if (/^> ?/.test(line)) {
      const quote = [];
      while (i < lines.length && /^> ?/.test(lines[i])) quote.push(lines[i++].replace(/^> ?/, ''));
      out.push(`<blockquote>${quote.map(inline).join('<br>')}</blockquote>`);
    } else if (/^#{1,4} /.test(line)) {
      const level = line.match(/^#+/)[0].length;
      out.push(`<h${level + 1}>${inline(line.replace(/^#+ /, ''))}</h${level + 1}>`);
      i++;
    } else if (line.trim()) {
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(\||[-*] |#{1,4} |>)/.test(lines[i])) para.push(lines[i++]);
      out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    } else i++;
  }
  return out.join('');
}

// ---- icons (drawn for this page) ----
const ICONS = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/>',
  moon: '<path d="M19.5 14.2A8 8 0 0 1 9.8 4.5a8 8 0 1 0 9.7 9.7z"/>',
  tray: '<path d="M4 13l2.5-7.5h11L20 13v4.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M4 13h4.5l1.2 2.5h4.6l1.2-2.5H20"/>',
  doc: '<rect x="5.5" y="4" width="13" height="16" rx="3"/><path d="M9 9h6M9 12.5h6M9 16h3.5"/>',
  list: '<path d="M9.5 6.5H20M9.5 12H20M9.5 17.5H20"/><path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" stroke-width="3"/>',
  bulb: '<path d="M9.5 17.5h5M10.5 20.5h3M9 14.8a6 6 0 1 1 6 0c-.4.3-.5.8-.5 1.3v1.4h-5v-1.4c0-.5-.1-1-.5-1.3z"/>',
  team: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 18.5c.4-3.2 2.5-5 5.5-5s5.1 1.8 5.5 5"/><path d="M15 5.6a3 3 0 0 1 0 5.8M17 13.8c2 .6 3.2 2.2 3.5 4.7"/>',
  book: '<path d="M12 6.5C10 5 7 4.7 4 5v13c3-.3 6 0 8 1.5 2-1.5 5-1.8 8-1.5V5c-3-.3-6 0-8 1.5zM12 6.5v13"/>',
  pause: '<path d="M9 6.5v11M15 6.5v11" stroke-width="2.6"/>',
  play: '<path d="M8.5 6.2v11.6L18 12z" fill="currentColor"/>',
  more: '<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="3"/>',
  bell: '<path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1H5zM10.5 20.5h3"/>',
  pen: '<path d="M4 20l1-4.2L16.2 4.6a1.7 1.7 0 0 1 2.4 0l.8.8a1.7 1.7 0 0 1 0 2.4L8.2 19z"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M10.3 4.2h3.4l.5 2.3 1.6.9 2.2-.7 1.7 2.9-1.7 1.6v1.6l1.7 1.6-1.7 2.9-2.2-.7-1.6.9-.5 2.3h-3.4l-.5-2.3-1.6-.9-2.2.7-1.7-2.9L6 12.8v-1.6L4.3 9.6 6 6.7l2.2.7 1.6-.9z"/>',
  restart: '<path d="M19 12a7 7 0 1 1-2.1-5M19.5 4v4h-4"/>',
  clip: '<path d="M18.5 11.5l-6.4 6.4a4 4 0 0 1-5.7-5.7l6.8-6.7a2.7 2.7 0 0 1 3.8 3.8l-6.7 6.7a1.3 1.3 0 0 1-1.9-1.9l6-5.9"/>',
  right: '<path d="M10 7.5l4.5 4.5-4.5 4.5"/>',
  down: '<path d="M8 10.5l4 4 4-4"/>',
  check: '<path d="M5.5 12.5l4 4 9-9.5"/>',
  up: '<path d="M12 18V6.5M7 11l5-5 5 5" stroke-width="2.3"/>',
  close: '<path d="M7 7l10 10M17 7L7 17" stroke-width="2.2"/>',
  plus: '<path d="M12 6v12M6 12h12" stroke-width="2.2"/>',
  left: '<path d="M14 7.5L9.5 12l4.5 4.5"/>',
  globe: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c3.2 3 3.2 13 0 16M12 4c-3.2 3-3.2 13 0 16"/>',
  folder: '<path d="M4 8a2 2 0 0 1 2-2h3.6l2 2.3H18a2 2 0 0 1 2 2V16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/>',
  sprout: '<path d="M12 20v-8M12 12.2c0-4 2.4-6.4 7-6.4 0 4.4-2.4 6.4-7 6.4zM12 15c0-3-2-4.8-6-4.8 0 3.2 2 4.8 6 4.8z"/>',
};
const ic = (name) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
document.querySelectorAll('i[data-ic]').forEach((el) => (el.innerHTML = ic(el.dataset.ic)));

const hm = (t) => (t ? new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '?');
const fmtDay = (t) => new Date(t).toLocaleDateString(LOCALE, { month: 'numeric', day: 'numeric' });
const dayHm = (t) => (t ? `${fmtDay(t)} ${hm(t)}` : '?');
// 今天 21:10, 明天 09:00, or the date
function fmtTime(at) {
  if (!at) return '';
  const day = (d) => new Date(d).setHours(0, 0, 0, 0);
  const off = Math.round((day(at) - day(Date.now())) / 86400e3);
  return off >= -1 && off <= 1 ? `${[t('昨天'), t('今天'), t('明天')][off + 1]} ${hm(at)}` : dayHm(at);
}
function ago(at) {
  const min = Math.floor((Date.now() - new Date(at)) / 60e3);
  return min < 1 ? t('刚刚') : min < 60 ? t('{n} 分钟前', { n: min }) : min < 1440 ? t('{n} 小时前', { n: Math.floor(min / 60) }) : fmtTime(at);
}
const pct = (u) => (u == null ? '?' : `${Math.round(u * 100)}%`);

// writes only what changed, so that a refresh does not restart the figures' movements
function setHtml(el, html) {
  if (el.shown === html) return false;
  el.shown = html;
  el.innerHTML = html;
  return true;
}

// ---- drop-down lists: the choices open below the button, so they never cover the current one ----
// With `value: null` nothing is chosen, and the button shows the label.
function menu(el, { label, items, value, pick }) {
  el.pick = pick;
  const current = value === null ? null : (items.find((i) => i.value === value) ?? items[0]);
  setHtml(el, `<button type="button" class="menu-button" aria-haspopup="menu" aria-expanded="false" aria-label="${label}${current ? `: ${esc(current.label)}` : ''}"><span>${current ? esc(current.label) : label}</span>${ic('down')}</button>
    <div class="menu-list" role="menu" aria-label="${label}" hidden>${items.map((i) => `<button type="button" ${i.icon ? 'role="menuitem" class="apart"' : `role="menuitemradio" aria-checked="${i === current}"`} data-value="${esc(i.value)}">${i.icon ? ic(i.icon) : ''}<span>${esc(i.label)}</span>${i.icon ? '' : ic('check')}</button>`).join('')}</div>`);
}
function toggleMenu(el, open) {
  const list = el.querySelector('.menu-list');
  list.hidden = !open;
  el.querySelector('.menu-button').setAttribute('aria-expanded', open);
  if (!open) return;
  list.classList.toggle('end', el.getBoundingClientRect().left + list.offsetWidth > innerWidth - 12);
  list.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  el.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
}
// The same list as a field of a form: a hidden input next to it holds the choice. `other` adds a last item
// with which the CEO can type something that is not on the list.
const menuField = (name, label) => `<div class="field"><span>${label}</span><div class="menu boxed" data-field="${name}"></div><input type="hidden" name="${name}" aria-label="${label}"></div>`;
const OTHER = ' other'; // no value starts with a space
function fillField(form, name, field) {
  const { items, value, other, pick } = field;
  const [box, input] = [form.querySelector(`[data-field="${name}"]`), form.elements[name]];
  const all = items.some((i) => i.value === value) ? items : [...items, { value, label: value }];
  box.hidden = false;
  input.type = 'hidden';
  input.value = value;
  menu(box, {
    label: input.getAttribute('aria-label'),
    items: other ? [...all, { value: OTHER, label: t('自己填…') }] : all,
    value,
    pick: (to) => {
      form.dataset.touched = 'yes';
      if (to !== OTHER) {
        fillField(form, name, { ...field, value: to });
        return pick?.(to);
      }
      box.hidden = true;
      input.type = 'text';
      input.value = '';
      input.placeholder = other;
      input.onblur = () => !input.value.trim() && fillField(form, name, field);
      input.focus();
    },
  });
}
const openMenu = () => document.querySelector('.menu:has(> .menu-list:not([hidden]))');
document.addEventListener('click', (e) => {
  const el = e.target.closest('.menu');
  const was = openMenu();
  if (was && was !== el) toggleMenu(was, false);
  if (e.target.closest('.menu-button')) return toggleMenu(el, was !== el);
  const item = e.target.closest('.menu-list > button');
  if (!item) return;
  toggleMenu(el, false);
  el.pick(item.dataset.value); // may draw the button again
  el.querySelector('.menu-button').focus();
});
document.addEventListener('keydown', (e) => {
  const el = openMenu();
  if (!el) return;
  const items = [...el.querySelectorAll('.menu-list > button')];
  const at = items.indexOf(document.activeElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
  if (e.key === 'Escape' || e.key === 'Tab') {
    e.stopImmediatePropagation(); // Escape closes the list, not the drawer it is in
    toggleMenu(el, false);
    el.querySelector('.menu-button').focus();
    return; // Tab goes on from the button
  }
  if (to === undefined) return;
  items.at(to % items.length).focus();
  e.preventDefault();
});

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 3000);
}

async function api(path, body) {
  const res = await fetch(`/api${path}`, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((LANG === 'en' && data.en) || serverText(data.error, word) || res.statusText), { data });
  return data;
}

// ---- state ----
let project = localStorageGet('project');
let state = null;
let decisionsKey = null; // which cards are drawn; null = draw them again, '' = there are none
const picks = {}; // decisionId -> { answers: {qid: {option, other}}, rework: string|null, text: string }

function localStorageGet(k) {
  try { return localStorage.getItem(k); } catch { return null; }
}
function localStorageSet(k, v) {
  try { localStorage.setItem(k, v); } catch { /* ignore */ }
}

async function loadProjects() {
  const projects = await api('/projects');
  if (!projects.length) return firstProject();
  if (document.body.classList.contains('first')) return location.reload(); // set up somewhere else meanwhile
  if (!projects.some((p) => p.id === project)) project = projects[0].id;
  document.querySelectorAll('.project').forEach((el) =>
    menu(el, {
      label: t('项目'),
      items: [...projects.map((p) => ({ value: p.id, label: p.name })), { value: NEW, label: t('新建或导入项目'), icon: 'plus' }],
      value: project,
      pick: (id) => {
        if (team && !team.fresh && changedOf().length && !confirm(t('放弃这些改动？'))) return;
        if (team && !team.fresh) leaveEditor();
        return id === NEW ? setView('new') : openProject(id);
      },
    }));
}
const NEW = ' new'; // no project's name starts with a space
async function openProject(id) {
  project = id;
  localStorageSet('project', project);
  decisionsKey = null;
  await loadProjects();
  if ($('#main').dataset.view === 'new') setView(localStorageGet(viewKey()) ?? 'today');
  await refresh();
  window.scrollTo({ top: 0 });
}
// Nothing here yet: the page is there to set up the first project, and nothing else of it is of use.
async function firstProject() {
  document.body.classList.add('first');
  const { runtimes, subscriptions } = await api('/new-project').catch(() => ({ runtimes: {}, subscriptions: [] }));
  const none = Object.fromEntries(['quota', 'workers', 'decisions', 'answered', 'ideas', 'agents', 'tasks', 'leadsEver'].map((key) => [key, []]));
  state = { ...none, project: { id: '', name: '', paused: false }, runtimes, subscriptions, roles: {}, bosses: {}, words: {}, settings: {}, avatars: {}, usage: { runs: 0 }, briefing: null };
  setView('new');
}

// ---- version and graceful restart ----
let system = null;
function showSystem(html, { busy = false, ready = false } = {}) {
  $('#system').innerHTML = html;
  $('#system').classList.toggle('busy', busy);
  $('#test-push').hidden = !ready;
  $('#restart').hidden = !ready || busy;
}
async function refreshSystem() {
  let next;
  try {
    const res = await fetch('/api/system');
    // a process from before graceful restart existed: it can only be restarted by hand
    if (res.status === 404) return showSystem(t('旧版本 · 需在终端手动重启一次'), { busy: true });
    if (!res.ok) throw new Error(res.statusText);
    next = await res.json();
  } catch {
    showSystem(`<span class="draining">${t('Coordinator 重启中…')}</span>`, { busy: true });
    setTimeout(refreshSystem, 2000);
    return;
  }
  // a new process came up: load its version of this page too
  if (system && next.commit !== system.commit) return location.reload();
  system = next;
  if (system.draining) {
    showSystem(`<span class="draining">${t('平滑重启中：等 {n} 个运行做完这一轮…', { n: system.running })}</span><button type="button" class="btn danger" id="force-restart">${t('立即重启')}</button>`, { busy: true });
    $('#force-restart').onclick = () => restart(true);
    setTimeout(refreshSystem, 3000);
    return;
  }
  const update = system.diskCommit && system.diskCommit !== system.commit;
  const version = `<span title="${t('版本，启动于 {time}', { time: fmtTime(system.startedAt) })}">${esc(system.commit)}</span>`;
  showSystem(update ? `<button type="button" class="btn primary" id="update">${t('有新版本 · 平滑重启')}</button><span>${version} → ${esc(system.diskCommit)}</span>` : version, { busy: update, ready: true });
  if (update) $('#update').onclick = () => restart(false);
  // a subscription's window reset while the page was open: nothing else would tell
  if (state?.quota.some((q) => [q.five_hour_resets_at, q.seven_day_resets_at].some((at) => at && new Date(at) <= new Date()))) refresh().catch(() => {});
}
$('#restart').addEventListener('click', () => restart(false));
$('#test-push').addEventListener('click', async () => {
  try {
    await api('/notify/test', {});
    toast(t('已发送，看看手机'));
  } catch (err) {
    toast(err.message);
  }
});

async function restart(force) {
  const msg = force
    ? t('立即重启会中断正在运行的 Agent（它们会排队，重启后接着做）。确定？')
    : t('平滑重启：不再开新的运行，等正在跑的这一轮做完后，用磁盘上的新代码重启。确定？');
  if (!confirm(msg)) return;
  try {
    await api('/system/restart', { force });
    toast(force ? t('正在重启') : t('已开始平滑重启'));
  } catch (err) {
    toast(err.message);
  }
  refreshSystem();
}

async function refresh() {
  if (!project) return;
  const asked = project;
  const now = await api(`/projects/${encodeURIComponent(asked)}/state`);
  if (asked !== project) return; // another project was picked meanwhile
  state = now;
  // an older coordinator process may not send every field yet
  state.quota ??= [];
  state.runtimes ??= { claude: { label: 'Claude Code', models: [], efforts: [] } };
  state.settings ??= {};
  state.workers ??= [];
  // director first, then the leads, the archivist last
  const rank = { director: 0, lead: 1, archivist: 2 };
  state.agents.sort((a, b) => rank[a.role] - rank[b.role] || a.id - b.id);
  render();
  loadMemory();
}

// ---- agents: how each one looks, and what it is doing ----
const agentById = (id) => state.agents.find((a) => a.id === id);
// A title or role text: in the project's own translation, else the ready-made one, else as it was written.
const word = (text) => {
  const own = state?.words?.[LANG] ?? {};
  return Object.hasOwn(own, text) ? own[text] : t(text);
};
const titleOf = (a) => word(a?.title || a?.name || '');
const lookPicture = (id) => `/api/agents/${id}/avatar?v=${state.avatars?.[id]?.v}`;
function lookOf(a) {
  const spec = state.avatars?.[a.id]?.spec;
  if (Figures.known(spec)) return spec;
  return Figures.defaultFor(a, state.leadsEver ? state.leadsEver.indexOf(a.name) : state.agents.filter((x) => x.role === 'lead').indexOf(a));
}
// the status in plain words, and the mood of the figure that goes with it
function statusOf(a) {
  const later = a.wake_requested_at && new Date(a.wake_requested_at) > new Date();
  if (a.status === 'running') return { mood: 'work', dot: 'work', label: t('工作中') };
  const rest = state.project.paused ? 'idle' : 'ready';
  if (state.decisions.some((d) => d.raised_by === a.id)) return { mood: state.project.paused ? 'idle' : 'wait', dot: 'wait', label: t('等你决定') };
  if (later) return { mood: rest, dot: '', label: t('{time} 恢复', { time: hm(a.wake_requested_at) }) };
  if (state.subscriptions && (subscription(state.settings[a.name]?.runtime ?? state.main?.now)?.use ?? 'off') === 'off') return { mood: 'idle', dot: '', label: t('停用中') };
  if (a.wake_requested_at) return { mood: rest, dot: '', label: t('排队中') };
  return { mood: 'idle', dot: '', label: t('空闲') };
}
const statusHtml = (a) => {
  const { dot, label } = statusOf(a);
  return `<span class="who ${dot}">${esc(label)}</span>`;
};
const face = (a, mood = 'ready') => (a ? Figures.avatar(lookOf(a), mood, lookPicture(a.id)) : '');
const workersOf = (a) => state.workers.filter((w) => w.lead_id === a.id && ['queued', 'running'].includes(w.status));
function deskOf(a) {
  const workers = workersOf(a);
  const busy = workers.filter((w) => w.status === 'running').length;
  return Figures.desk(lookOf(a), statusOf(a).mood, { src: lookPicture(a.id), busy, queued: workers.length - busy });
}
// after an answer the one who asked nods
function nod(id) {
  document.querySelectorAll(`.person[data-agent="${id}"], .seat[data-agent="${id}"]`).forEach((el) => {
    el.classList.add('nod');
    setTimeout(() => el.classList.remove('nod'), 1800);
  });
}

// ---- pages: `today` shows most of it at once on wide screens, phones show one thing at a time ----
const PAGES = { today: t('今天'), decisions: t('待你决定'), briefing: t('总监汇报'), tasks: t('任务'), ideas: t('想法箱'), org: t('组织'), memory: t('共同记忆'), settings: t('设置'), new: t('新项目') };
const phone = matchMedia('(max-width: 700px)');
const viewKey = () => (phone.matches ? 'tab' : 'view');
function setView(name) {
  if (phone.matches) name = name === 'today' ? 'decisions' : name;
  else if (name === 'briefing') name = 'today';
  if (!PAGES[name]) name = 'today';
  if (name !== 'new' && $('#main').dataset.view === 'new') leaveNew(); // new-project.js
  $('#main').dataset.view = name;
  $('#title').textContent = PAGES[name];
  document.querySelectorAll('#main [data-in]').forEach((s) => (s.hidden = !s.dataset.in.split(' ').includes(name)));
  // phones have no tab for the tasks: they open from the briefing
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  document.querySelectorAll('#tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.view === (name === 'tasks' ? 'briefing' : name)));
  if (state) renderTasks();
  if (name === 'settings') loadAccounts();
  if (name === 'new') {
    window.scrollTo({ top: 0 });
    showNew();
  }
}
function goTo(name) {
  localStorageSet(viewKey(), name);
  setView(name);
  window.scrollTo({ top: 0 });
}
for (const nav of ['#nav', '#tabbar'])
  $(nav).addEventListener('click', (e) => {
    const b = e.target.closest('button[data-view]');
    if (b) goTo(b.dataset.view);
  });
$('#main').addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (b) goTo(b.dataset.go);
});
phone.addEventListener('change', () => {
  $('#rail').classList.remove('open');
  $('#scrim').hidden = $('#drawer').hidden;
  setView(localStorageGet(viewKey()) ?? 'today');
  if (state) render();
});

// ---- rendering ----
function render() {
  const s = state;
  const running = s.agents.filter((a) => a.status === 'running').length;
  $('#stats').textContent = t('工作中 {n}/{all} · 今日 {runs} 轮', { n: running, all: s.agents.length, runs: s.usage.runs });
  renderQuota();
  const paused = s.project.paused;
  document.querySelectorAll('button.pause').forEach((b) => {
    const label = paused ? t('恢复运行') : t('全部暂停');
    setHtml(b, ic(paused ? 'play' : 'pause') + (b.classList.contains('btn') ? label : ''));
    b.title = label;
    b.setAttribute('aria-label', label);
    b.classList.toggle('danger', !paused);
    b.classList.toggle('go', paused);
  });

  setHtml($('#people'), s.agents.map((a) => `<button type="button" class="g person" data-agent="${a.id}">${face(a, statusOf(a).mood)}<h3>${esc(titleOf(a))}</h3>${statusHtml(a)}</button>`).join(''));

  // briefing
  const b = s.briefing;
  showBriefingTime();
  setHtml($('#briefing'), b
    ? `${md(b.progress_md, progressTable)}${b.open_question ? `<h3>${t('开放问题')}</h3><p>${inline(b.open_question)}</p>` : ''}`
    : `<p class="empty">${t('总监还没有发出汇报。')}</p>`);

  // decisions: only re-render when the set of open cards changes, so in-progress picks survive refreshes
  const key = s.decisions.map((d) => d.id).join(',');
  if (key !== decisionsKey) {
    decisionsKey = key;
    if (s.decisions.length && !s.decisions.some((d) => openCards.has(d.id))) openCards.add(s.decisions[0].id);
    $('#decisions').innerHTML = s.decisions.length
      ? s.decisions.map(renderCard).join('')
      : `<div class="g pad empty">${t('没有需要你决定的事。')}</div>`;
    for (const d of s.decisions) {
      restorePicks(d);
      renderChips(d.id);
    }
  }
  for (const d of s.decisions) setHtml($(`.card[data-id="${d.id}"] .face`), face(agentById(d.raised_by)));
  setHtml($('#answered'), s.answered.map((d) => `<div>${esc(d.title)}<div class="muted">#${d.id} · ${statusLabel(d.status)} · ${fmtTime(d.answered_at)}</div>${fileLinks(d.answer?.files)}</div>`).join('') ||
    `<p class="empty">${t('暂无')}</p>`);

  // ideas: the ones still waiting on someone stay open; handled ones fold into the history, one line each
  const ideaBody = (i) =>
    `${fileLinks(i.attachments?.map((a) => ({ id: a.id, name: a.filename })))}${i.note ? `<div class="muted">→ ${esc(i.note)}${i.task_id ? t('（任务 #{id}）', { id: i.task_id }) : ''}</div>` : ''}`;
  setHtml($('#ideas'),
    s.ideas
      .filter(waiting)
      .map((i) => `<li class="clamp${openIdeas.has(i.id) ? ' open' : ''}" data-idea="${i.id}" tabindex="0"><div class="idea-text"><span class="tag gray">${ideaLabel(i)}</span>${esc(i.text)}</div>${ideaBody(i)}${ideaActions(i)}</li>`)
      .join('') ||
      (s.ideas.length ? '' : `<li class="empty">${t('还没有想法。')}</li>`));
  const done = s.ideas.filter((i) => !waiting(i));
  $('#ideas-history').hidden = !done.length;
  $('#ideas-done-count').textContent = done.length ? t('（{n}）', { n: done.length }) : '';
  setHtml($('#ideas-done'), done
    .map((i) => fold(`data-idea="${i.id}"`, openIdeas.has(i.id), ideaLabel(i), i.text, ideaBody(i)))
    .join(''));

  renderTasks();
  renderSettings();
  renderOffice();
  setHtml($('#org'), byRank(s.agents)
    .map((a) => {
      // an older coordinator process does not send the roles yet
      const role = s.roles ? s.roles[a.name] : { intro: t('平滑重启后显示简介和分工'), duties: [] };
      const boss = s.agents.find((x) => x.name === s.bosses?.[a.name] && x.role === 'lead');
      return `<div class="agent g"><button type="button" class="agent-top" data-agent="${a.id}">${face(a, statusOf(a).mood)}<div><h3>${esc(titleOf(a))} <span class="s">${esc(a.name)}</span></h3><div class="s">${boss ? `${t('归{boss}管', { boss: esc(titleOf(boss)) })} · ` : ''}${esc(runLabel(s.settings[a.name]))}</div></div>${statusHtml(a)}</button>
        <div class="role">${role?.intro ? `<p>${esc(word(role.intro))}</p>` : ''}${role?.duties.length ? `<ul>${role.duties.map((d) => `<li>${esc(word(d))}</li>`).join('')}</ul>` : ''}</div></div>`;
    })
    .join(''));

  showOrg(); // org.js

  const counts = { decisions: s.decisions.length, tasks: withStatus('doing').length, ideas: s.ideas.filter(waiting).length, org: s.agents.length };
  for (const [name, n] of Object.entries(counts)) document.querySelectorAll(`[data-count="${name}"]`).forEach((el) => (el.textContent = n || ''));
}

// Everybody below their superior: the director, then each lead with the people under it, the archivist last.
function byRank(agents) {
  const bosses = state.bosses ?? {};
  const under = (name) => agents.filter((a) => a.role === 'lead' && (bosses[a.name] ?? 'director') === name).flatMap((a) => [a, ...under(a.name)]);
  const tree = [...agents.filter((a) => a.role === 'director'), ...under('director')];
  return [...tree, ...agents.filter((a) => !tree.includes(a))];
}

function showBriefingTime() {
  $('#briefing-time').textContent = state?.briefing ? ago(state.briefing.created_at) : '';
}

// The director's progress table (主任 | 当前任务 | 进度 | 状态 | 一句话, or the same in English): the task leads, the rest goes below it.
function progressTable(head, rows) {
  const col = (re) => head.findIndex((h) => re.test(h));
  const [task, who, done] = [col(/任务|task/i), col(/主任|负责|lead|owner/i), col(/进度|progress/i)];
  if (task < 0 || done < 0) return null;
  return `<ul class="progress">${rows
    .map((r) => {
      const share = /^(\d{1,3})\s*%$/.exec(r[done] ?? '')?.[1];
      const state = head.findIndex((h, i) => i !== done && /状态|status/i.test(h));
      const rest = r.map((c, i) => ([task, who, done, state].includes(i) || !c ? '' : inline(c))).filter(Boolean);
      const mark = r[state] ? `<span class="s${/^[a-z]+$/.test(r[state]) ? ' word' : ''}${r[state] === 'queuing' ? ' st queuing' : ''}">${inline(r[state])}</span>` : '';
      return `<li><div class="line"><strong>${inline(r[task] ?? '')}</strong>${share ? `<span class="meter"><b style="width:${Math.min(share, 100)}%"></b></span>` : ''}<span class="s pct">${inline(r[done] ?? '')}</span>${mark}</div>
        <div class="s">${[r[who] ? inline(r[who]) : '', ...rest].filter(Boolean).join(' · ')}</div></li>`;
    })
    .join('')}</ul>`;
}

// ---- tasks: the ones being done on today's page; on their own page one status at a time, by who has them ----
const TASK_ORDER = ['doing', 'review', 'blocked', 'queuing', 'todo', 'done', 'cancelled'];
let taskFilter = 'doing'; // or 'all'
const openTasks = new Set();
// what is over comes newest first, the rest in the order it was handed out
const over = (t) => ['done', 'cancelled'].includes(t.status);
const sortTasks = (list) => [...list].sort((a, b) => TASK_ORDER.indexOf(a.status) - TASK_ORDER.indexOf(b.status) || (over(a) ? new Date(b.updated_at) - new Date(a.updated_at) : a.id - b.id));
const withStatus = (st) => sortTasks(state.tasks.filter((t) => st === 'all' || t.status === st));
function taskRow(t, { owner, status } = {}) {
  const started = t.progress_pct > 0 && t.progress_pct < 100;
  return `<li class="task${openTasks.has(t.id) ? ' open' : ''}" data-task="${t.id}" tabindex="0"><div class="line a28">${owner ? face(owner) : ''}<span class="t">${esc(t.title)}</span>${started ? `<span class="meter"><b style="width:${t.progress_pct}%"></b></span>` : ''}${status ? `<span class="st ${t.status === 'queuing' ? 'queuing' : ''}">${esc(t.status)}</span>` : ''}</div>
    <div class="note s">#${t.id}${owner ? ` · ${esc(titleOf(owner))}` : ''}${started ? ` · ${t.progress_pct}%` : ''}${t.last_note ? ` · ${esc(t.last_note)}` : ''}</div></li>`;
}
function renderTasks() {
  if ($('#main').dataset.view !== 'tasks') {
    const doing = withStatus('doing').map((t) => taskRow(t, { owner: agentById(t.owner_agent_id) }));
    setHtml($('#tasks'), `<ul class="g gl">${doing.join('') || `<li class="empty">${t('现在没有正在做的任务。')}</li>`}</ul>`);
    return;
  }
  setHtml($('#task-filter'), [...TASK_ORDER, 'all']
    .map((st) => [st, withStatus(st).length])
    .filter(([st, n]) => n || st === 'doing' || st === taskFilter)
    .map(([st, n]) => `<button type="button" data-status="${st}" class="${st === taskFilter ? 'active' : ''}">${st === 'all' ? t('全部') : st}<b>${n}</b></button>`)
    .join(''));
  const list = withStatus(taskFilter);
  const now = ['doing', 'all'].includes(taskFilter); // the one-shot workers belong to what goes on now
  const worker = (w) => `<li class="s">Worker #${w.id} ${esc(w.title)} · ${esc(nameOf(w.runtime))} · ${w.status === 'running' ? t('工作中') : t('排队中')}</li>`;
  const group = (a, tasks, nobody) => {
    const rows = [...tasks.map((t) => taskRow(t, { status: taskFilter === 'all' })), ...(a && now ? workersOf(a).map(worker) : [])];
    return rows.length ? `<section><h3 class="a28">${face(a)}${a ? `${esc(titleOf(a))} <span class="s">${esc(a.name)}</span>` : nobody}</h3><ul class="g gl">${rows.join('')}</ul></section>` : '';
  };
  const groups = [...state.agents.map((a) => [a, group(a, list.filter((t) => t.owner_agent_id === a.id))]), 
    [null, group(null, list.filter((x) => x.owner_agent_id && !agentById(x.owner_agent_id)), t('已经离开的人'))],
    [null, group(null, list.filter((x) => !x.owner_agent_id), t('还没分配'))]];
  const free = taskFilter === 'doing' ? groups.filter(([a, html]) => a && !html).map(([a]) => esc(titleOf(a))) : [];
  const hints = [free.length && free.length < state.agents.length ? t('没有正在做的任务：{who}', { who: free.join(COMMA) }) : '', list.some(over) ? t('done 和 cancelled 只列最近 2 天的') : ''].filter(Boolean);
  setHtml($('#tasks'), (groups.map(([, html]) => html).join('') || `<div class="g pad empty">${taskFilter === 'all' ? t('没有任务。') : t('没有 {status} 的任务。', { status: taskFilter })}</div>`) + hints.map((h) => `<p class="s hint">${h}</p>`).join(''));
}
$('#task-filter').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  taskFilter = b.dataset.status;
  renderTasks();
});
$('#main').addEventListener('click', (e) => {
  const li = e.target.closest('.task');
  if (!li || e.target.closest('a')) return;
  const id = Number(li.dataset.task);
  li.classList.toggle('open') ? openTasks.add(id) : openTasks.delete(id);
});
// rows that open on a click open with the keyboard too
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('li[tabindex]')) {
    e.preventDefault();
    e.target.click();
  }
});

// ---- the office: one row of desks, or a room per row when there are too many for one ----
function renderOffice() {
  const perRow = Math.min(6, Math.max(3, Math.floor(($('#main').clientWidth - 60) / 150)));
  const seat = (a) => `<button type="button" class="seat" data-agent="${a.id}">${deskOf(a)}<span class="plate"><span>${esc(titleOf(a))}</span>${statusHtml(a)}</span></button>`;
  const at = (html, left) => html.replace('class="', `style="left:${left}%" class="`);
  const plants = at(Figures.scenery.plant, 2.2) + at(Figures.scenery.plant, 97.8);
  const { window: win, shelf } = Figures.scenery;
  const rooms = [];
  if (state.agents.length <= perRow) {
    // things on the wall hang between two desks
    const n = state.agents.length;
    rooms.push([n, Array.from({ length: n - 1 }, (_, i) => at([win, shelf][i % 2], ((i + 1) / n) * 100)).join('') + plants + state.agents.map(seat).join('')]);
  } else {
    const leads = state.agents.filter((a) => a.role === 'lead');
    const others = state.agents.filter((a) => a.role !== 'lead');
    rooms.push([others.length + 1, at(shelf, 50) + plants + others.map(seat).join('<span></span>')]);
    const rows = Math.ceil(leads.length / perRow);
    for (let i = 0, from = 0; i < rows; i++) {
      const n = Math.ceil((leads.length - from) / (rows - i));
      const wall = i % 2 ? [shelf, win] : [win, shelf];
      rooms.push([n, Array.from({ length: n - 1 }, (_, k) => at(wall[k % 2], ((k + 1) / n) * 100)).join('') + plants + leads.slice(from, from + n).map(seat).join('')]);
      from += n;
    }
  }
  setHtml($('#office'), rooms.map(([n, html]) => `<div class="room" style="--seats:${n}">${html}</div>`).join(''));
}
window.addEventListener('resize', () => state && renderOffice());

// ---- quota ----
function renderQuota() {
  const s = state;
  const C = 2 * Math.PI * 25;
  const ring = (u, colour) => `<span class="ring"><svg viewBox="0 0 58 58"><circle cx="29" cy="29" r="25" stroke="var(--fill)"/>${u ? `<circle cx="29" cy="29" r="25" stroke="${colour}" stroke-dasharray="${C * Math.min(u, 1)} ${C}"/>` : ''}</svg><b>${u == null ? '–' : Math.round(u * 100)}</b></span>`;
  // a gauge for every subscription in use, also before its vendor has sent any numbers
  const vendors = s.subscriptions?.filter((x) => x.use !== 'off').map((x) => x.id) ?? s.quota.map((q) => q.runtime);
  setHtml($('#quota'), vendors
    .map((runtime) => {
      const q = s.quota.find((x) => x.runtime === runtime) ?? { runtime };
      const colour = (kind) => (q.limited ? 'var(--red)' : q.held === kind ? 'var(--orange)' : 'var(--blue)');
      const all = []; // in words, for when there is no room to show it
      const gauge = (kind, name, util, reset) => {
        const when = reset ? t('{time} 重置', { time: reset }) : util == null ? t('暂无数据') : '';
        all.push(`${name} ${[util != null && pct(util), when].filter(Boolean).join(' · ')}`);
        return `<div class="ringed s ${kind}">${ring(util, colour(kind))}<div><strong>${name}</strong><span class="reset">${when}</span></div></div>`;
      };
      const rings = `
        ${hasShortWindow(q) ? gauge('five_hour', t('{n} 小时', { n: 5 }), q.five_hour_util, q.five_hour_resets_at && hm(q.five_hour_resets_at)) : ''}
        ${gauge('seven_day', t('{n} 天', { n: q.long_days ?? 7 }), q.seven_day_util, q.seven_day_resets_at && dayHm(q.seven_day_resets_at))}`;
      const label = (s.subscriptions ?? vendors).length > 1 ? `<span class="label">${esc(quotaName(q))}</span>` : '';
      return `<div class="sub" title="${esc([quotaName(q), ...all].join('\n'))}">${label}${rings}</div>`;
    })
    .join(''));
  fitQuota();
  // phones: the fullest long window; the rest is behind the ··· button
  const fullest = s.quota.filter((q) => vendors.includes(q.runtime)).sort((a, b) => (b.seven_day_util ?? 0) - (a.seven_day_util ?? 0))[0];
  $('#quota-short').textContent = fullest ? `${t('{n} 天', { n: fullest.long_days ?? 7 })} ${pct(fullest.seven_day_util)}` : '';
  const lines = [s.project.paused ? t('已全部暂停。') : '', ...resting(s), ...s.quota.map((q) => quotaNotice(q, s))].filter(Boolean);
  $('#notice').hidden = !lines.length;
  $('#notice').innerHTML = lines.map(esc).join('<br>');
}
// The gauges share what room there is: smaller first, then two subscriptions in a row, and at the end only
// the long window, three in a row. What does not even fit then, scrolls.
const FITS = [['one', 1], ['one', 0.88], ['one', 0.76], ['two', 0.76], ['two', 0.66], ['long', 0.76], ['long', 0.66]];
function fitQuota() {
  const el = $('#quota');
  for (const [fit, k] of FITS) {
    el.dataset.fit = fit;
    el.style.setProperty('--k', k);
    if (el.scrollHeight <= el.clientHeight + 1) return;
  }
}
window.addEventListener('resize', fitQuota);
// a subscription goes by the CEO's name for it, or by its vendor's
const nameOf = (runtime) => subscription(runtime)?.name ?? state.runtimes[runtime]?.label ?? runtime;
const quotaName = (q) => nameOf(q.runtime);
const subscription = (runtime) => state.subscriptions?.find((x) => x.id === runtime);
// some plans have only one window, a long one
const hasShortWindow = (q) => q.five_hour_util != null || q.seven_day_util == null;
const people = (titles) => titles.map(word).join(COMMA);
const resting = (s) => (s.subscriptions ?? []).filter((x) => x.use === 'off' && x.agents.length)
  .map((x) => t('{name} 停用中，{who}都停着。在“设置”里可以打开。', { name: quotaName({ runtime: x.id }), who: people(x.agents) }));
function quotaNotice(q, s) {
  if (subscription(q.runtime)?.use === 'off') return ''; // resting() says so already
  const name = quotaName(q);
  if (q.limited) return t('{name} 额度用完，{time} 再探测。', { name, time: hm(q.next_probe_at) });
  const at = q.held && pct((subscription(q.runtime)?.pauseAt ?? s.pauseAt)?.[q.held]);
  if (q.held === 'seven_day') return t('{name} 的 {n} 天额度已到 {at}，不再开新的运行，剩下的留给你用。{time} 重置。', { name, n: q.long_days ?? 7, at, time: dayHm(q.seven_day_resets_at) });
  return q.held === 'five_hour' ? t('{name} 的 5 小时额度已到 {at}，剩下的留给你用。{time} 重置。', { name, at, time: hm(q.five_hour_resets_at) }) : '';
}

function runLabel(st) {
  if (!st) return '';
  return [st.runtime ? nameOf(st.runtime) : t('自动选订阅'), st.model || t('默认模型'), st.effort ? t('强度 {effort}', { effort: st.effort }) : null].filter(Boolean).join(' · ');
}

// What an agent runs on: three lists, of which the subscription decides what the other two offer.
const accountChoices = () => state.subscriptions ?? Object.entries(state.runtimes).map(([id, r]) => ({ id, name: r.label, vendor: id }));
// The director may have no subscription of their own: then it is the first that can carry one.
const leading = () => accountChoices().find((s) => s.leads && s.use !== 'off')?.id ?? accountChoices()[0]?.id;
const runFields = () => menuField('runtime', t('订阅')) + menuField('model', t('模型')) + menuField('effort', t('思考强度'));
function fillRunFields(form, st, main) {
  const vendor = (id) => subscription(id || leading())?.vendor ?? id;
  const rt = state.runtimes[vendor(st.runtime)] ?? Object.values(state.runtimes)[0];
  const usual = { value: '', label: t('默认') };
  const list = (ids) => [usual, ...ids.map((id) => ({ value: id, label: id }))];
  fillField(form, 'runtime', {
    items: [...(main ? [{ value: '', label: t('自动选订阅') }] : []), ...accountChoices().filter((s) => !main || s.leads || s.id === st.runtime).map(({ id, name }) => ({ value: id, label: name }))],
    value: st.runtime ?? '',
    pick: (runtime) => vendor(runtime) !== vendor(st.runtime) && fillRunFields(form, { runtime, model: null, effort: form.elements.effort.value }, main),
  });
  fillField(form, 'model', { items: list(rt.models), value: st.model ?? '', other: t('模型名') });
  fillField(form, 'effort', { items: list(rt.efforts), value: st.effort ?? '' });
}

const settingsOf = (name) => state.settings[name] ?? { runtime: 'claude', model: null, effort: null };
function settingsForm() {
  return `<form id="settings-form" class="settings runs g pad">
    ${runFields()}
    <div class="row"><button class="btn primary" type="submit">${t('保存')}</button><button class="btn" type="button" id="wake">${t('唤醒一次')}</button></div>
    <div class="muted">${t('保存后从下一轮运行开始生效（写回 {file}）。', { file: `projects/${esc(project)}.yaml` })}${accountChoices().filter((c) => c.vendor === 'claude').length > 1 ? t('换到另一个订阅会开一个新会话，靠交接记录接着做。') : ''}</div>
  </form>`;
}

const statusLabel = (s) => ({ answered: t('已答复'), defaulted: t('超时按默认'), rework: t('已打回'), withdrawn: t('已撤回') })[s] ?? s;
// which handled ideas are unfolded, so a refresh does not close them
const openIdeas = new Set();
$('#ideas-done').addEventListener(
  'toggle',
  (e) => {
    const id = Number(e.target.dataset?.idea);
    if (id) e.target.open ? openIdeas.add(id) : openIdeas.delete(id);
  },
  true,
);
// ideas still waiting show two lines of text and reply; a tap shows all of it
$('#ideas').addEventListener('click', (e) => {
  const li = e.target.closest('li.clamp');
  if (!li || e.target.closest('a')) return;
  const id = Number(li.dataset.idea);
  if (e.target.closest('[data-answer]')) return showCard(Number(e.target.closest('[data-answer]').dataset.answer));
  if (e.target.closest('[data-close]')) {
    const unread = state.ideas.find((i) => i.id === id)?.status === 'new';
    if (unread && !confirm(t('总监还没处理这条。标为已处理后，他就不会再看了。确定？'))) return;
    api(`/projects/${encodeURIComponent(project)}/ideas/${id}/close`, {}).then(refresh, (err) => toast(err.message));
    return;
  }
  li.classList.toggle('open') ? openIdeas.add(id) : openIdeas.delete(id);
});

// one line with its label; a click shows the whole text and what became of it
const fold = (attr, open, label, text, body) =>
  `<li><details ${attr}${open ? ' open' : ''}><summary><span class="tag gray">${label}</span><span class="text">${esc(text)}</span></summary>${body}</details></li>`;
// An idea waits for the director, or for the CEO while the card with the question is open (card_status is
// missing from an older coordinator process).
const waiting = (i) => i.status === 'new' || (i.status === 'clarify' && (i.card_status === undefined || i.card_status === 'open'));
const IDEA = { new: t('待处理'), planned: t('已立项'), merged: t('已并入'), answered: t('已回复'), clarify: t('待澄清'), rejected: t('建议不做'), ceo: t('你在做'), closed: t('已处理') };
const ideaLabel = (i) => (i.status === 'clarify' && !waiting(i) ? (i.card_status ? statusLabel(i.card_status) : t('已回复')) : (IDEA[i.status] ?? i.status));
const ideaActions = (i) =>
  i.card_status === undefined ? '' : `<div class="idea-actions">${i.card_status === 'open' ? `<button type="button" class="link" data-answer="${i.decision_id}">${t('去回答 #{id}', { id: i.decision_id })}</button>` : ''}<button type="button" class="link" data-close>${t('标为已处理')}</button></div>`;
// unfolds a decision card and brings it into view
function showCard(id) {
  goTo('decisions');
  const card = $(`.card[data-id="${id}"]`);
  if (!card) return;
  if (!openCards.has(id)) card.querySelector('.card-head').click();
  card.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

// ---- decision cards: one is unfolded, the others are one line each until they are clicked ----
const openCards = new Set();
const CONFIDENCE = { high: t('高'), medium: t('中'), low: t('低') };
const ATTACH_BTN =
  `<label class="btn" title="${t('添加附件：文本、Markdown、PDF、照片（也可以粘贴或拖进卡片）')}">${ic('clip')}${t('附件')}<input type="file" class="card-files" multiple accept="image/*,.pdf,.md,.markdown,.txt" hidden></label>`;

function renderCard(d) {
  const kind = { deploy: t('部署'), open: t('开放问题') }[d.kind];
  const meta = [esc(titleOf(agentById(d.raised_by)) || d.raised_by_name), `#${d.id}`, kind, d.default_deadline ? t('{time} 后按默认', { time: fmtTime(d.default_deadline) }) : ''].filter(Boolean).join(' · ');
  const card = (body) => `<article class="card g${openCards.has(d.id) ? ' open' : ''}${d.kind === 'deploy' ? ' deploy' : ''}" data-id="${d.id}">
    <button type="button" class="card-head a48" aria-expanded="${openCards.has(d.id)}"><span class="face"></span><div><div class="card-title">${esc(d.title)}</div><div class="s">${meta}</div></div>${ic('right')}</button>
    <div class="card-body"><div class="md">${md(d.context)}</div>${d.card.adr_path ? `<div class="muted">ADR: <code>${esc(d.card.adr_path)}</code></div>` : ''}${body}</div></article>`;

  if (d.kind === 'open')
    return card(`<div class="question"><div class="question-text"><span>${inline(d.card.question)}</span></div>
      <div class="muted">${t('为什么给不出选项：')}${esc(d.card.why_no_options)}</div>
      <textarea class="answer-text" rows="3" placeholder="${t('你的回答…')}"></textarea></div>
      <div class="chips" data-key="${d.id}"></div>
      <div class="card-actions"><button type="button" class="btn primary" data-act="submit">${t('提交')}</button>${ATTACH_BTN}</div>`);

  const deploy = d.kind === 'deploy';
  const questions = d.card.questions
    .map((q) => `<div class="question" data-q="${esc(q.id)}">
      <div class="question-text"><span>${d.card.questions.length > 1 ? `${esc(q.id)}. ` : ''}${inline(q.question)}</span>${CONFIDENCE[q.confidence] ? `<span class="s">${t('把握：')}${CONFIDENCE[q.confidence]}</span>` : ''}</div>
      <div class="options">${q.options
        .map((o) => `<button type="button" class="option" data-opt="${esc(o.id)}" aria-pressed="false">${Number.isInteger(o.picture) ? `
          <img class="option-picture" src="/api/attachments/${o.picture}" alt="">` : ''}
          <span class="option-label"><span class="key">${esc(o.id)}</span>${esc(o.label)} ${o.id === q.recommendation ? `<span class="tag">${t('推荐')}</span>` : ''}${o.id === q.default_option ? `<span class="tag gray">${t('默认')}</span>` : ''}${o.reversible ? '' : `<span class="tag red">${t('不可逆')}</span>`}</span>
          <span class="s">${esc(o.cost)}</span>${ic('check')}
          <span class="pc">${o.pros.map((x) => `<span>${esc(x)}</span>`).join('')}${o.cons.map((x) => `<span class="con">${esc(x)}</span>`).join('')}</span>
        </button>`)
        .join('')}</div>
      ${deploy ? '' : `<input class="other" placeholder="${t('其他 / 补充说明（可选）')}">`}
    </div>`)
    .join('');

  return card(`${questions}
    ${deploy ? '' : `<div class="chips" data-key="${d.id}"></div>`}
    <div class="card-actions">
      <button type="button" class="btn primary" data-act="submit">${t('提交')}</button>
      ${deploy ? '' : `<button type="button" class="btn" data-act="all-rec">${t('全部按推荐')}</button>${ATTACH_BTN}<button type="button" class="btn" data-act="rework">${t('打回补充')}</button>`}
    </div>
    <div class="rework" hidden><textarea rows="2" placeholder="${t('还需要补充什么？')}"></textarea>
      <div class="card-actions"><button type="button" class="btn" data-act="send-rework">${t('打回')}</button></div></div>`);
}

function pickFor(id) {
  return (picks[id] ??= { answers: {}, rework: null, text: '' });
}

function restorePicks(d) {
  const card = document.querySelector(`.card[data-id="${d.id}"]`);
  const p = picks[d.id];
  if (!card || !p) return;
  for (const [qid, a] of Object.entries(p.answers)) {
    const q = card.querySelector(`.question[data-q="${CSS.escape(qid)}"]`);
    if (!q) continue;
    q.querySelectorAll('.option').forEach((o) => {
      o.classList.toggle('selected', o.dataset.opt === a.option);
      o.setAttribute('aria-pressed', o.dataset.opt === a.option);
    });
    const other = q.querySelector('.other');
    if (other) other.value = a.other ?? '';
  }
  const text = card.querySelector('.answer-text');
  if (text) text.value = p.text;
}

$('#decisions').addEventListener('input', (e) => {
  const card = e.target.closest('.card');
  if (!card) return;
  const p = pickFor(card.dataset.id);
  if (e.target.classList.contains('other')) {
    const qid = e.target.closest('.question').dataset.q;
    (p.answers[qid] ??= {}).other = e.target.value;
  } else if (e.target.classList.contains('answer-text')) p.text = e.target.value;
  else if (e.target.closest('.rework')) p.rework = e.target.value;
});

$('#decisions').addEventListener('click', async (e) => {
  const card = e.target.closest('.card');
  if (!card) return;
  const id = card.dataset.id;
  const d = state.decisions.find((x) => String(x.id) === id);
  const p = pickFor(id);

  const head = e.target.closest('.card-head');
  if (head) {
    const open = card.classList.toggle('open');
    head.setAttribute('aria-expanded', open);
    open ? openCards.add(d.id) : openCards.delete(d.id);
    return;
  }
  const opt = e.target.closest('.option');
  if (opt) {
    const qid = opt.closest('.question').dataset.q;
    const a = (p.answers[qid] ??= {});
    a.option = a.option === opt.dataset.opt ? undefined : opt.dataset.opt;
    restorePicks(d);
    return;
  }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;

  if (act === 'all-rec') {
    for (const q of d.card.questions) (p.answers[q.id] ??= {}).option = q.recommendation;
    restorePicks(d);
    return;
  }
  if (act === 'rework') {
    card.querySelector('.rework').hidden = false;
    return;
  }

  let body;
  if (act === 'send-rework') {
    if (!p.rework?.trim()) return toast(t('写一句需要补充什么'));
    body = { rework: p.rework };
  } else if (d.kind === 'open') {
    if (!p.text.trim() && !filesOf(id).length) return toast(t('先写回答或附上文件'));
    body = { text: p.text };
  } else {
    const answers = {};
    for (const q of d.card.questions) {
      const a = p.answers[q.id] ?? {};
      if (!a.option && !a.other?.trim()) return toast(d.card.questions.length > 1 ? t('{id} 还没选', { id: q.id }) : t('还没选'));
      answers[q.id] = { option: a.option, other: a.other?.trim() || undefined };
    }
    body = { answers };
  }
  card.querySelectorAll('button').forEach((b) => (b.disabled = true));
  let sent = false;
  try {
    const files = filesOf(id).map(({ name, data }) => ({ name, data }));
    if (files.length) toast(t('上传中…'));
    const go = (more) => api(`/decisions/${id}/answer`, { ...body, ...(files.length && { files }), ...more });
    const r = await go().catch((err) => {
      if (err.data?.review && confirm(t('交叉审查还没有完成，仍要批准？'))) return go({ unreviewed: true });
      throw err;
    });
    sent = true;
    delete picks[id];
    delete uploads[id];
    toast(r.error ? t('已记录，但：{error}', { error: serverText(r.error, word) }) : r.deployed ? t('已批准部署 {commit}', { commit: r.deployed.slice(0, 8) }) : t('已提交'));
  } catch (err) {
    toast(err.message);
    card.querySelectorAll('button').forEach((b) => (b.disabled = false));
  }
  await refresh();
  if (sent) nod(d.raised_by);
});

$('#idea-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#idea-text').value.trim();
  if (!text && !filesOf('idea').length) return;
  if (filesOf('idea').length) toast(t('上传中…'));
  try {
    await api(`/projects/${encodeURIComponent(project)}/ideas`, { text, files: filesOf('idea').map(({ name, data }) => ({ name, data })) });
    $('#idea-text').value = '';
    uploads.idea = [];
    renderChips('idea');
    toast(t('已投递，总监会处理'));
  } catch (err) {
    toast(err.message);
  }
  await refresh();
});
$('#idea-text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#idea-form').requestSubmit();
});

// dark / light, remembered per device (the first paint is set in index.html)
function showTheme() {
  const dark = document.documentElement.dataset.theme !== 'light';
  const label = dark ? t('浅色') : t('深色');
  $('#theme').innerHTML = `${ic(dark ? 'sun' : 'moon')}<span>${label}</span>`;
  $('#theme').title = t('换成{theme}', { theme: label });
  $('#theme').setAttribute('aria-label', t('换成{theme}', { theme: label }));
  $('#theme-color').content = dark ? '#0c0c0e' : '#f2f2f7';
}
$('#theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  localStorageSet('theme', next);
  showTheme();
});
showTheme();

document.querySelectorAll('button.pause').forEach((b) =>
  b.addEventListener('click', async () => {
    const paused = state?.project.paused;
    if (!paused && !confirm(t('暂停后会立刻中断所有正在运行的 Agent（状态保留，恢复后继续）。确定？'))) return;
    await api(`/projects/${encodeURIComponent(project)}/${paused ? 'resume' : 'pause'}`, {});
    await refresh();
  }),
);

// ---- settings ----
const pickOne = (choices, value, attr) => choices.map(([id, label]) => `<button type="button" data-${attr}="${id}" data-key="${attr}-${id}" aria-pressed="${id === value}">${label}</button>`).join('');
$('#language').innerHTML = pickOne(Object.entries(LANGUAGES), LANG, 'lang');
$('#language').addEventListener('click', (e) => {
  const next = e.target.closest('button')?.dataset.lang;
  if (!next || next === LANG) return;
  localStorageSet('lang', next);
  location.reload();
});

// How each account is connected; asked when the page opens, since the answer takes a second or two, and
// again when the CEO comes back to it, maybe from signing in.
let accounts = null;
async function loadAccounts() {
  accounts = await api('/accounts').catch(() => ({}));
  if (state) renderSettings();
}
window.addEventListener('focus', () => $('#main').dataset.view === 'settings' && loadAccounts());
function connection({ id, vendor, extra, login }) {
  const name = esc(state.runtimes[vendor].label);
  if (!accounts) return t('正在查看连接情况…');
  const a = accounts[id];
  if (!a) return t('查不到连接情况');
  if (!a.installed) return t('还没装 {name}', { name });
  if (!a.loggedIn) return `${extra ? t('还没登录。在终端运行这一行，在打开的网页里登录这个账号：') : t('还没登录，在终端运行：')} <code>${esc(login)}</code>`;
  return `${t('已登录')}${a.plan ? ` · ${t('{plan} 套餐', { plan: esc(a.plan[0].toUpperCase() + a.plan.slice(1)) })}` : ''}`;
}
function limitRow(sub, kind, name, util, reset) {
  const at = sub.pauseAt[kind];
  const now = [util == null ? t('还没有用量数据，用过一次就有') : t('已用 {used}', { used: pct(util) }), reset && t('{time} 重置', { time: reset }), (util ?? 0) >= at ? t('已到上限，重置后再用') : at < 1 && t('留 {rest} 给你自己', { rest: pct(1 - at) })];
  return `<div class="limit"><div class="row"><h3>${name}</h3><span class="sp"></span><output class="m">${limitText(at)}</output></div>
    <input type="range" min="0" max="100" step="5" value="${Math.round(at * 100)}" data-limit="${kind}" data-key="${sub.id}-${kind}" aria-label="${name}" aria-valuetext="${limitText(at)}" style="--at:${at};--used:${Math.min(util ?? 0, 1)}">
    <p class="s">${now.filter(Boolean).join(' · ')}</p></div>`;
}
const limitText = (at) => (at < 1 ? t('最多用到 {at}', { at: pct(at) }) : t('不留，全部用完'));
function renderSettings() {
  // a slider that is being moved must not be drawn anew under the finger, nor a name that is being typed
  if ($('#main').dataset.view !== 'settings' || renderSettings.moving || document.activeElement?.matches('#subscriptions [data-name]')) return;
  $('#add-subscription').closest('details').hidden = !state.subscriptions;
  if (!state.subscriptions) return void setHtml($('#subscriptions'), `<div class="g pad empty">${t('平滑重启后可用')}</div>`);
  const focused = document.activeElement?.closest('#subscriptions') && document.activeElement.dataset.key;
  const changed = setHtml($('#subscriptions'), state.subscriptions.map((sub) => {
    const q = state.quota.find((x) => x.runtime === sub.id) ?? { runtime: sub.id };
    const name = esc(quotaName(q));
    const who = esc(people(sub.agents));
    // what agents run on cannot be kept for reviews
    const uses = [['full', t('正常使用')], ...(sub.agents.length ? [] : [['review', t('只做审查')]]), ['off', t('停用')]];
    const what = sub.agents.length
      ? { full: t('{who}在用', { who }), off: t('停用中，{who}都停着，等你重新打开', { who }) }
      : {
          full: t('按订阅的顺序接一次性的活和审查'),
          review: t('按订阅的顺序做审查'),
          off: t('停用中，什么都不会派给它'),
        };
    const label = esc(state.runtimes[sub.vendor].label);
    const long = q.long_days ?? 7;
    return `<div class="g gl subscription" data-runtime="${esc(sub.id)}">
      <div class="set"><div><label class="rename" title="${t('改名')}"><input data-name data-key="${esc(sub.id)}-name" value="${name}" placeholder="${label}" maxlength="24" aria-label="${t('名字')}" autocomplete="off" spellcheck="false">${ic('pen')}</label>
        <p class="s">${name === label ? '' : `${label} · `}${connection(sub)}</p><p class="s">${what[sub.use]}</p></div><div class="pickone" role="group" aria-label="${name}: ${t('怎么用')}">${pickOne(uses, sub.use, 'use').replaceAll('data-key="', `data-key="${esc(sub.id)}-`)}</div></div>
      ${sub.use === 'off' ? '' : (hasShortWindow(q) ? limitRow(sub, 'five_hour', t('{n} 小时额度', { n: 5 }), q.five_hour_util, q.five_hour_resets_at && hm(q.five_hour_resets_at)) : '')
        + limitRow(sub, 'seven_day', t('{n} 天额度', { n: long }), q.seven_day_util, q.seven_day_resets_at && dayHm(q.seven_day_resets_at))}
      ${sub.extra ? `<div><button type="button" class="link remove" data-remove>${t('移除这个账号')}</button></div>` : ''}</div>`;
  }).join(''));
  if (changed && focused) $(`#subscriptions [data-key="${focused}"]`)?.focus();
}
async function changeSubscription(path, body, done = t('已保存')) {
  let result = null;
  try {
    result = await api(path, body);
    toast(done);
  } catch (err) {
    toast(err.message);
    $('#subscriptions').shown = null; // show what is stored again
  }
  await refresh();
  return result;
}
const saveSubscription = (runtime, body) => changeSubscription(`/projects/${encodeURIComponent(project)}/subscriptions/${encodeURIComponent(runtime)}`, body);
$('#subscriptions').addEventListener('keydown', (e) => e.target.matches('[data-name]') && e.key === 'Enter' && !e.isComposing && e.target.blur());
$('#subscriptions').addEventListener('focusout', (e) => {
  if (!e.target.matches('[data-name]')) return;
  const { runtime } = e.target.closest('[data-runtime]').dataset;
  if (e.target.value.trim() === nameOf(runtime)) setTimeout(renderSettings);
  else changeSubscription(`/subscriptions/${encodeURIComponent(runtime)}/name`, { name: e.target.value });
});
$('#subscriptions').addEventListener('click', (e) => {
  if (e.target.closest('[data-remove]')) {
    const { runtime } = e.target.closest('[data-runtime]').dataset;
    if (confirm(t('移除 {name}？它的登录信息还留在这台电脑上，但不会再用到。', { name: nameOf(runtime) }))) changeSubscription(`/subscriptions/${encodeURIComponent(runtime)}/remove`, {}, t('已移除'));
    return;
  }
  const b = e.target.closest('[data-use]');
  if (!b || b.getAttribute('aria-pressed') === 'true') return;
  const { runtime } = b.closest('[data-runtime]').dataset;
  const { agents } = subscription(runtime);
  if (b.dataset.use === 'off' && agents.length && !confirm(t('停用 {name}？{who}都在用它，会停下来等，直到你重新打开。', { name: quotaName({ runtime }), who: people(agents) }))) return;
  saveSubscription(runtime, { use: b.dataset.use });
});
$('#subscriptions').addEventListener('input', (e) => {
  const el = e.target;
  if (!el.dataset.limit) return;
  renderSettings.moving = true;
  el.value = Math.max(10, el.value); // less would hardly start anything
  el.style.setProperty('--at', el.value / 100);
  const text = limitText(el.value / 100);
  el.setAttribute('aria-valuetext', text);
  el.parentElement.querySelector('output').textContent = text;
});
$('#subscriptions').addEventListener('change', (e) => {
  if (!e.target.dataset.limit) return;
  renderSettings.moving = false;
  saveSubscription(e.target.closest('[data-runtime]').dataset.runtime, { [e.target.dataset.limit]: e.target.value / 100 });
});
// A further account at a vendor: put on the list here, signed in by the CEO in a terminal.
$('#add-subscription').closest('details').addEventListener('toggle', () => {
  const items = Object.entries(state.runtimes).filter(([, r]) => r.offered !== false).map(([id, r]) => ({ value: id, label: r.label }));
  fillField($('#add-subscription'), 'vendor', { items, value: items[0].value });
});
$('#add-subscription').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const added = await changeSubscription('/subscriptions', { vendor: form.vendor.value, name: form.name.value }, t('已添加，再登录一次就能用'));
  if (!added) return;
  form.reset();
  form.closest('details').open = false;
  await loadAccounts();
  $(`#subscriptions [data-runtime="${added.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
});
$('#to-settings').addEventListener('click', () => {
  closeOverlays();
  goTo('settings');
});

// ---- the phone's ··· sheet and the drawer share the dimmed background ----
$('#more').addEventListener('click', () => {
  $('#rail').classList.add('open');
  $('#scrim').hidden = false;
  fitQuota();
});
function closeOverlays() {
  $('#rail').classList.remove('open');
  $('#drawer').hidden = $('#scrim').hidden = true;
  drawerAgent = draft = null;
  $('#look').hidden = false;
}
$('#scrim').addEventListener('click', closeOverlays);
$('#drawer-close').addEventListener('click', closeOverlays);
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeOverlays());

// ---- drill-down drawer ----
let drawerAgent = null;
$('#main').addEventListener('click', (e) => {
  const el = e.target.closest('[data-agent]');
  if (el) openAgent(Number(el.dataset.agent));
});

async function openAgent(id) {
  if (drawerAgent !== id) {
    draft = null;
    $('#drawer').scrollTop = 0;
  }
  drawerAgent = id;
  const { agent, runs, messages } = await api(`/agents/${id}`);
  if (drawerAgent !== id) return; // closed, or another one opened meanwhile
  setHtml($('#drawer-title'), `${esc(titleOf(agent))} <span class="s">${esc(agent.name)}</span>`);
  renderLook();
  $('#drawer-body').innerHTML = `
    <h3>${t('运行设置')}</h3>${settingsForm()}
    <h3>${t('运行记录')}</h3><div class="g gl">
    ${runs.map((r) => `<div class="run ${r.status === 'error' ? 'error' : ''}">#${r.id} ${fmtTime(r.started_at)} · ${esc(r.status)}${r.cost_usd != null ? ` · $${Number(r.cost_usd).toFixed(2)}` : ''}
      <div class="muted">${esc((r.reasons || []).join('; ')).slice(0, 300)}</div>
      ${r.error ? `<div>${esc(r.error).slice(0, 500)}</div>` : ''}
      <button type="button" class="btn small" data-log="${r.id}">${t('看过程')}</button><div class="log" id="log-${r.id}" hidden></div></div>`).join('') || `<p class="empty">${t('还没运行过')}</p>`}</div>
    <h3>${t('消息')}</h3><div class="g gl">
    ${messages.map((m) => `<div class="msg"><span class="muted">#${m.id} ${esc(m.from_name ?? 'coordinator')} → ${esc(m.to_name)} · ${esc(m.kind)} · ${fmtTime(m.created_at)}</span>\n${esc(m.body)}</div>`).join('') || `<p class="empty">${t('没有消息')}</p>`}</div>`;
  $('#drawer').hidden = $('#scrim').hidden = false;
  fillRunFields($('#settings-form'), settingsOf(agent.name), agent.role === 'director');
  $('#settings-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    delete e.target.dataset.touched;
    try {
      await api(`/projects/${encodeURIComponent(project)}/agents/${encodeURIComponent(agent.name)}/settings`, Object.fromEntries(f));
      toast(t('已保存，下一轮生效'));
      await refresh();
    } catch (err) {
      toast(err.message);
    }
  };
  $('#wake').onclick = async () => {
    const reason = prompt(t('唤醒原因（会作为提示交给它）'), t('CEO 手动唤醒：检查收件箱并汇报现状'));
    if (reason === null) return;
    await api(`/agents/${id}/wake`, { reason });
    toast(t('已排队'));
  };
}

$('#drawer-body').addEventListener('click', async (e) => {
  const id = e.target.dataset?.log;
  if (!id) return;
  const box = $(`#log-${id}`);
  if (!box.hidden) return void (box.hidden = true);
  const { lines } = await api(`/runs/${id}/log`);
  box.textContent = lines.join('\n') || t('（无记录）');
  box.hidden = false;
});

// ---- how an agent looks: a ready-made figure and its parts, one that a model draws, or a picture of one's own ----
const LOOK_TABS = { ready: t('现成的'), draw: t('AI 画'), image: t('自己的图片') };
// the look being edited: { tab, look, kept: { tab: look }, wish, drawing }; a look: { spec, image (base64), preview }
let draft = null;
const tabOf = (spec) => ({ drawn: 'draw', image: 'image' })[spec.kind] ?? 'ready';
const sameLook = (a, b) => Object.keys({ ...a, ...b }).every((k) => a[k] === b[k]);

function renderLook() {
  const a = agentById(drawerAgent);
  if (!a) return;
  const spec = draft?.look.spec;
  const src = draft?.look.preview ?? lookPicture(a.id);
  const figure = draft ? Figures.desk(spec, draft.drawing ? 'work' : 'ready', { src }) : deskOf(a);
  // an older coordinator process cannot store a look yet
  const change = !state.avatars ? `<span class="s">${t('平滑重启后可以换形象')}</span>` : draft ? '' : `<button type="button" class="btn" data-look="edit">${t('换形象')}</button>`;
  const random = draft?.tab === 'ready' ? `<button type="button" class="btn" data-look="random">${t('随机')}</button>` : '';
  setHtml($('#look'), `<div class="stage g${draft?.drawing ? ' drawing' : ''}">${figure}<div class="stage-side">${draft ? Figures.avatar(spec, 'ready', src) : statusHtml(a)}${change}${random}</div></div>${draft ? editorHtml() : ''}`);
}
function editorHtml() {
  const { tab, look: { spec }, wish = '', drawing } = draft;
  const mine = tabOf(spec) === tab;
  const button = (attrs, on, body) => `<button type="button" ${attrs} class="${on ? 'active' : ''}">${body}</button>`;
  const top = {
    ready: () => `<div class="faces">${Figures.PRESETS.map((p, i) => button(`data-look="preset" data-i="${i}" aria-label="${t('形象 {n}', { n: i + 1 })}"`, sameLook(p, spec), Figures.avatar(p))).join('')}</div>`,
    draw: () => `<textarea id="look-wish" rows="2" maxlength="300" aria-label="${t('想要什么样子')}" placeholder="${t('想要什么样子？比如：戴圆眼镜的水獭，蓝色毛衣')}" ${drawing ? 'disabled' : ''}>${esc(wish)}</textarea>
       <div class="row wish"><button type="button" class="btn" data-look="draw" ${drawing ? 'disabled' : ''}>${drawing ? t('正在画…') : mine ? t('再画一张') : t('画一张')}</button><span class="s">${t('约 10 秒，会用一点 Claude 额度')}</span></div>`,
    image: () => `<div class="row"><label class="btn">${t('选一张图片')}<input type="file" id="look-file" accept="image/*" hidden></label></div>
       <p class="s" style="margin-top:8px">${t('喜欢的人物、宠物照片都可以。会裁成方形，只存在你自己的机器上。')}</p>`,
  }[tab]();
  const parts = !mine ? '' : Figures.options(spec)
    .map(([part, { label, values, swatch }]) => {
      const choices = Object.entries(values ?? swatch).map(([key, v]) =>
        values
          ? button(`data-look="part" data-part="${part}" data-value="${key}"`, spec[part] === key, t(v))
          : `<button type="button" data-look="part" data-part="${part}" data-value="${key}" class="swatch${spec[part] === key ? ' active' : ''}" style="background:${v}" aria-label="${t(label)} ${key}"></button>`);
      return `<div><span class="s">${t(label)}</span><div class="choices">${choices.join('')}</div></div>`;
    })
    .join('');
  return `<div class="editor g pad"><div class="seg">${Object.entries(LOOK_TABS).map(([k, label]) => button(`data-look="tab" data-tab="${k}"`, k === tab, label)).join('')}</div>
    ${top}<div class="parts">${parts}</div>
    <div class="card-actions"><button type="button" class="btn primary" data-look="save" ${drawing ? 'disabled' : ''}>${t('保存')}</button><button type="button" class="btn" data-look="cancel">${t('取消')}</button>${state.avatars[drawerAgent] ? `<button type="button" class="btn" data-look="reset">${t('恢复默认')}</button>` : ''}</div></div>`;
}
async function saveLook(look) {
  const id = drawerAgent;
  try {
    await api(`/agents/${id}/avatar`, look ? { spec: look.spec, image: look.image } : { spec: null });
    draft = null;
    toast(look ? t('形象已换好') : t('已恢复默认'));
    await refresh();
    renderLook();
    nod(id);
  } catch (err) {
    toast(err.message);
  }
}
// The model answers with an SVG. It only ever becomes a picture: as an image it can run nothing and load nothing.
async function drawLook() {
  const mine = draft;
  const wish = (mine.wish ?? '').trim();
  if (!wish) return toast(t('写一句想要什么样子'));
  mine.drawing = true;
  renderLook();
  try {
    const { svg, spec } = await api(`/agents/${drawerAgent}/avatar/draw`, { wish });
    const canvas = await drawImage(new Blob([svg], { type: 'image/svg+xml' }), (img) => ({ from: [0, 0, img.naturalWidth, img.naturalHeight], to: [320, 420] }), null)
      .catch(() => { throw new Error(t('这张没画好，再试一次')); });
    const preview = canvas.toDataURL('image/png');
    mine.kept.draw = { spec, image: preview.split(',')[1], preview };
    if (mine.tab === 'draw') mine.look = mine.kept.draw;
  } catch (err) {
    if (draft === mine) toast(err.message);
  } finally {
    mine.drawing = false;
    if (draft === mine) renderLook();
  }
}
$('#look').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-look]');
  if (!b) return;
  const act = b.dataset.look;
  if (act === 'edit') {
    const spec = { ...lookOf(agentById(drawerAgent)) };
    draft = { tab: tabOf(spec), look: { spec }, kept: {} };
  } else if (act === 'cancel') draft = null;
  else if (act === 'tab') {
    // each tab keeps its own figure, so looking around loses nothing; until a tab has one, the last one stays in view
    const { tab } = b.dataset;
    draft.kept[tabOf(draft.look.spec)] = draft.look;
    draft.look = draft.kept[tab] ?? (tab === 'ready' ? { spec: { ...Figures.PRESETS[0] } } : draft.look);
    draft.tab = tab;
  } else if (act === 'random') draft.look = { spec: Figures.random() };
  else if (act === 'preset') draft.look = { spec: { ...Figures.PRESETS[b.dataset.i] } };
  else if (act === 'part') draft.look.spec[b.dataset.part] = b.dataset.value;
  else if (act === 'draw') return drawLook();
  else if (act === 'reset') return saveLook(null);
  else if (act === 'save') {
    if (tabOf(draft.look.spec) !== draft.tab) return toast(draft.tab === 'draw' ? t('先画一张') : t('先选一张图片'));
    return saveLook(draft.look);
  }
  renderLook();
});
$('#look').addEventListener('input', (e) => {
  if (e.target.id === 'look-wish' && draft) draft.wish = e.target.value;
});
$('#look').addEventListener('change', async (e) => {
  if (e.target.id !== 'look-file' || !e.target.files[0]) return;
  try {
    const { data, preview } = await squareImage(e.target.files[0]);
    if (!draft) return;
    const { shirt = '#4d7fd6', bg = '#d5d9e0' } = draft.look.spec;
    draft.look = { spec: { kind: 'image', shirt, bg }, image: data, preview };
    renderLook();
  } catch (err) {
    toast(err.message);
  }
});
// a square for the round portrait; in a tall picture the face is usually near the top
async function squareImage(file) {
  const canvas = await drawImage(file, (img) => {
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    return { from: [(img.naturalWidth - side) / 2, (img.naturalHeight - side) * 0.2, side, side], to: [320, 320] };
  });
  const preview = canvas.toDataURL('image/jpeg', 0.88);
  return { data: preview.split(',')[1], preview };
}

// ---- live updates ----
let pending = null;
function scheduleRefresh() {
  clearTimeout(pending);
  pending = setTimeout(async () => {
    await refresh();
    if (drawerAgent !== null && !$('#drawer').hidden && !document.querySelector('.log:not([hidden])') && !draft && !$('#settings-form')?.contains(document.activeElement) && !$('#settings-form')?.dataset.touched) openAgent(drawerAgent);
  }, 300);
}
const events = new EventSource('/api/events');
events.onmessage = (e) => {
  const c = JSON.parse(e.data);
  if (c.type === 'system') refreshSystem();
  if (c.type === 'project') loadProjects();
  if (c.projectId === project || c.projectId === '*') scheduleRefresh();
};

(async () => {
  setView(localStorageGet(viewKey()) ?? 'today');
  await loadProjects();
  await refresh();
  await refreshSystem();
  setInterval(refreshSystem, 60_000); // notice new code on disk
  setInterval(showBriefingTime, 60_000);
})();
// the stream drops while the coordinator restarts; pick up the new process when it is back
events.onerror = () => setTimeout(refreshSystem, 2000);

// ---- shared memory panel ----
// which notebook entries are unfolded, so a reload does not close them
const openNotes = new Set();
$('#memory-panel').addEventListener(
  'toggle',
  (e) => {
    const id = Number(e.target.dataset?.note);
    if (id) e.target.open ? openNotes.add(id) : openNotes.delete(id);
  },
  true,
);

let memoryFiles = [];
let memoryFile = 'core';
function showMemoryFile() {
  const items = memoryFiles.map((f) => ({ value: f.name, label: `${f.name.startsWith('topic:') ? t('主题：') : ''}${t(f.label)}` }));
  menu($('#memory-file'), {
    label: t('要看哪个文件'),
    items,
    value: memoryFile,
    pick: (name) => {
      memoryFile = name;
      showMemoryFile();
      $('#memory-text').scrollTop = 0;
    },
  });
  const text = memoryFiles.find((f) => f.name === memoryFile)?.text;
  setHtml($('#memory-text'), text ? md(text) : `<p class="empty">${t('还没有共同记忆。')}</p>`);
}

async function loadMemory() {
  if (!project) return;
  let m;
  try {
    m = await api(`/projects/${encodeURIComponent(project)}/memory`);
  } catch {
    setHtml($('#memory-text'), `<p class="empty">${t('这个版本的 Coordinator 还没有共同记忆（平滑重启后就有）。')}</p>`);
    return;
  }
  const size = m.size;
  $('#memory-size').hidden = !size;
  if (size) {
    const share = Math.round(size.share * 100);
    $('#memory-size').innerHTML =
      `${m.rev ? `${t('版本')} ${esc(m.rev)} · ` : ''}${t('占用')} <span class="meter"><b style="width:${Math.min(share, 100)}%"></b></span> ${share}% · ${t('约 {n} / {all} token', { n: size.tokens.toLocaleString(), all: size.budget.toLocaleString() })}` +
      (size.adjust ? ` · ${t(size.adjust > 0 ? '档案员把预算加了 {n}%：' : '档案员把预算减了 {n}%：', { n: Math.abs(size.adjust) })}${esc(size.adjustReason)}` : '') +
      (m.lastReview
        ? ` · ${t(m.lastReview.level === 'T4' ? '上次全局压缩 {day}' : '上次全局整理 {day}', { day: fmtDay(m.lastReview.at) })}${m.lastReview.asked ? t('，{n} 道考题都答得上来', { n: m.lastReview.asked }) : ''}`
        : '');
  }
  memoryFiles = m.files ?? [{ name: 'core', label: t('核心'), text: m.text }];
  if (!memoryFiles.some((f) => f.name === memoryFile)) memoryFile = 'core';
  showMemoryFile();
  $('#memory-pending-count').textContent = m.pending.length || '';
  // one line per entry; a click shows the whole text and the reason / verdict
  const entry = (e, label, detail) =>
    fold(`data-note="${e.id}"`, openNotes.has(e.id), label, e.text, `<div class="muted">${detail}</div>`);
  $('#memory-pending').innerHTML =
    m.pending.map((p) => entry(p, `${esc(p.agent)} · ${esc(p.kind)}`, esc(p.submit_reason ?? ''))).join('') || `<li class="empty">${t('没有待审的提交')}</li>`;
  const verdict = { accepted: t('已采纳'), merged: t('已并入'), rejected: t('未采纳') };
  $('#memory-recent-count').textContent = m.recent.length ? t('（{n}）', { n: m.recent.length }) : '';
  $('#memory-recent').innerHTML =
    m.recent.map((r) => entry(r, verdict[r.review_status] ?? r.review_status, `→ ${esc(r.review_note ?? '')} (${esc(r.agent)})`)).join('') ||
    `<li class="empty">${t('还没有审阅记录')}</li>`;
}

$('#memory-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#memory-instruct').value.trim();
  if (!text) return;
  try {
    await api(`/projects/${encodeURIComponent(project)}/memory/instruct`, { text });
    $('#memory-instruct').value = '';
    toast(t('已发给档案员'));
  } catch (err) {
    toast(err.message);
  }
});

// ---- attachments for the idea box and for answers: files, photos (resized to JPEG), pasted screenshots ----
const ATTACH_EXT = /\.(txt|md|markdown|pdf|png|jpe?g|gif|webp|heic|heif)$/i;
const MAX_IMAGE_SIDE = 1600;
const uploads = {}; // 'idea' or a decision id → [{ name, data (base64), preview? }]
const filesOf = (key) => (uploads[key] ??= []);

function fileLinks(files) {
  return files?.length
    ? `<div class="idea-files">${files.map((a) => `<a href="/api/attachments/${a.id}" target="_blank" rel="noopener">${ic('clip')}${esc(a.name)}</a>`).join('')}</div>`
    : '';
}

const toBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

// Draws a picture file on a canvas; `plan(img)` says which part of it (from) and how big (to).
// `ground`: the colour behind it, since JPEG has no transparency; null keeps a PNG see-through.
async function drawImage(file, plan, ground = '#fff') {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error(t('无法读取这张图片')));
      i.src = url;
    });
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

// Photos go out as JPEG, at most 1600px on the long side: faster to upload and cheaper for the agents to read.
async function shrinkImage(file) {
  const canvas = await drawImage(file, ({ naturalWidth: w, naturalHeight: h }) => {
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(w, h));
    return { from: [0, 0, w, h], to: [Math.round(w * scale), Math.round(h * scale)] };
  });
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  const name = (file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg';
  return { name: name === '.jpg' ? 'photo.jpg' : name, data: await toBase64(blob), preview: canvas.toDataURL('image/jpeg', 0.5) };
}

async function addFiles(list, key = 'idea') {
  const pendingFiles = filesOf(key);
  for (const file of list) {
    const name = file.name || (file.type.startsWith('image/') ? `${t('截图')}-${Date.now()}.png` : 'file');
    if (!ATTACH_EXT.test(name) && !file.type.startsWith('image/')) {
      toast(t('不支持 {name}：只支持文本、Markdown、PDF 和图片', { name }));
      continue;
    }
    if (pendingFiles.length >= 8) {
      toast(t('一次最多 8 个附件'));
      break;
    }
    try {
      pendingFiles.push(file.type.startsWith('image/') || /\.(heic|heif)$/i.test(name) ? await shrinkImage(file) : { name, data: await toBase64(file) });
    } catch (err) {
      toast(t('{name}：{error}（可以先转成 JPG 再发）', { name, error: err.message }));
    }
  }
  renderChips(key);
}

function renderChips(key = 'idea') {
  const el = document.querySelector(`.chips[data-key="${key}"]`);
  if (el) el.innerHTML = filesOf(key)
    .map((f, i) => `<span class="chip">${f.preview ? `<img src="${f.preview}" alt="">` : ic('doc')}<span>${esc(f.name)}</span><button type="button" data-remove="${i}" aria-label="${t('移除')}">×</button></span>`)
    .join('');
}

document.addEventListener('click', (e) => {
  const i = e.target.dataset?.remove;
  const key = e.target.closest('.chips')?.dataset.key;
  if (i === undefined || !key) return;
  filesOf(key).splice(Number(i), 1);
  renderChips(key);
});
$('#idea-files').addEventListener('change', async (e) => {
  await addFiles([...e.target.files]);
  e.target.value = '';
});
$('#idea-text').addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length) {
    e.preventDefault();
    addFiles(files);
  }
});
const ideasPanel = $('#ideas-panel');
ideasPanel.addEventListener('dragover', (e) => {
  e.preventDefault();
  ideasPanel.classList.add('dropping');
});
ideasPanel.addEventListener('dragleave', () => ideasPanel.classList.remove('dropping'));
ideasPanel.addEventListener('drop', (e) => {
  e.preventDefault();
  ideasPanel.classList.remove('dropping');
  addFiles([...(e.dataTransfer?.files ?? [])]);
});

// the same on decision cards (not deploy cards): 📎, paste into any of the card's text boxes, or drop on the card
const attachCard = (e) => {
  const card = e.target.closest('.card[data-id]');
  return card && !card.classList.contains('deploy') ? card : null;
};
$('#decisions').addEventListener('change', async (e) => {
  const card = attachCard(e);
  if (!card || !e.target.classList.contains('card-files')) return;
  await addFiles([...e.target.files], card.dataset.id);
  e.target.value = '';
});
$('#decisions').addEventListener('paste', (e) => {
  const card = attachCard(e);
  const files = [...(e.clipboardData?.files ?? [])];
  if (!card || !files.length) return;
  e.preventDefault();
  addFiles(files, card.dataset.id);
});
$('#decisions').addEventListener('dragover', (e) => {
  const card = attachCard(e);
  if (!card) return;
  e.preventDefault();
  card.classList.add('dropping');
});
$('#decisions').addEventListener('dragleave', (e) => attachCard(e)?.classList.remove('dropping'));
$('#decisions').addEventListener('drop', (e) => {
  const card = attachCard(e);
  if (!card) return;
  e.preventDefault();
  card.classList.remove('dropping');
  addFiles([...(e.dataTransfer?.files ?? [])], card.dataset.id);
});

// ---- usage ----
async function loadUsage() {
  if (!project) return;
  let u;
  try {
    u = await api(`/projects/${encodeURIComponent(project)}/usage?days=7`);
  } catch {
    $('#usage').innerHTML = `<p class="empty">${t('平滑重启后可用')}</p>`;
    return;
  }
  const k = (n) => (n == null ? '—' : `${Math.round(n / 1000)}k`);
  const rows = u.agents
    .map((a) => `<tr><td>${esc(titleOf(a))}</td><td>${a.runs}</td><td>$${a.cost.toFixed(2)}</td><td>${k(a.avg_context)}</td><td>${k(a.max_context)}</td><td>${a.fresh_sessions}</td></tr>`)
    .join('');
  const workers = u.workers.map((w) => `${esc(nameOf(w.runtime))}/${esc(w.model)} × ${w.n} $${w.cost.toFixed(2)}`).join(COMMA) || t('还没有');
  const m = u.messages;
  const acc = u.accuracy;
  $('#usage').innerHTML = `
    <table class="usage-table"><thead><tr><th>Agent</th><th>${t('轮数')}</th><th>${t('折算花费')}</th><th>${t('平均上下文')}</th><th>${t('最大上下文')}</th><th>${t('新会话')}</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="muted">${t('消息：马上唤醒 {urgent} · 合并唤醒 {normal} · 不唤醒 {info} · 拦下的无效消息 {refused}', m)}</div>
    <div class="muted">Worker: ${workers}</div>
    <div class="muted">${t('准确性：你打回的卡 {reworked}/{answered} · 交叉审查发现必须修的问题 {reviews_with_issues}/{reviews}', acc)}</div>`;
}
$('#usage-box').addEventListener('toggle', (e) => e.target.open && loadUsage());
