'use strict';

// ---- everything that is not the conversation, behind one button ----
// A page is { title, html(), load?(), count?(), back?() }. What is pressed carries data-do (a name in DO) and data-v, what is typed
// data-bind (a name in BIND). team.js, skills.js and new.js add their pages and actions here.
const PAGES = {};
const DO = {};
const BIND = {};
const PAGE_GROUPS = [['tasks', 'changes', 'ctx', 'members', 'rights', 'stats'], ['subs', 'skills', 'projects', 'general']]; // of the open project, of all
const UNDER = { tests: 'stats', reports: 'stats' }; // pages that are reached from another one
const ALONE = ['subs', 'projects', 'general']; // what there is before the first project

const pressed = (yes) => `aria-pressed="${Boolean(yes)}"`;
const pickOne = (name, choices, value, label) => `<div class="pick" role="group" aria-label="${esc(label)}">${choices.map(([v, text]) => `<button type="button" data-do="${name}" data-v="${esc(v)}" ${pressed(String(v) === String(value))}>${text}</button>`).join('')}</div>`;
// A list to choose from opens in the page itself, below its button: it pushes what follows down and covers nothing.
// `own`: a hint, if something that is not on the list can be typed in.
let openMenu = '';
function menu(name, choices, value, label, own = '') {
  const open = openMenu === name;
  const now = choices.find(([v]) => String(v) === String(value))?.[1] ?? value;
  return `<div class="menu"><button type="button" data-do="menu" data-v="${esc(name)}" aria-expanded="${open}" aria-label="${esc(label)}: ${esc(now)}"><span>${esc(now)}</span></button>${open ? `<ul>${choices.map(([v, text]) => (v === null ? `<li class="of">${esc(text)}</li>` : `<li><button type="button" data-do="${esc(name)}" data-v="${esc(v)}" ${pressed(String(v) === String(value))}>${esc(text)}</button></li>`)).join('')}${own ? `<li><input data-own="${esc(name)}" placeholder="${esc(own)}" aria-label="${esc(own)}" autocomplete="off" spellcheck="false"></li>` : ''}</ul>` : ''}</div>`;
}
const input = (bind, value, hint = '', label = hint, more = '') => `<input data-bind="${esc(bind)}" value="${esc(value)}" placeholder="${esc(hint)}" aria-label="${esc(label)}" autocomplete="off" ${more}>`;
const area = (bind, value, rows, hint = '', label = hint) => `<textarea data-bind="${esc(bind)}" rows="${rows}" placeholder="${esc(hint)}" aria-label="${esc(label)}">${esc(value)}</textarea>`;
const btn = (act, label, v = '', kind = '') => `<button type="button" class="btn ${kind}" data-do="${esc(act)}" data-v="${esc(v)}">${label}</button>`;
const setting = (name, control, note = '', how = '') => `<div class="s-row${how}"><div><h3>${name}</h3>${note ? `<p>${note}</p>` : ''}</div>${control}</div>`;
const heading = (title, right = '', back = '') => `<header>${back}<h1>${title}</h1>${right}</header>`;
const backTo = (page) => `<button type="button" class="back" data-do="page" data-v="${page}">‹ ${PAGES[page].title()}</button>`;
DO.page = (id) => Settings.show(id);
const none = (text) => `<p class="none">${text}</p>`;
const part = (title, rows) => (rows.length ? `<h2>${title}</h2>${rows.join('')}` : ''); // nothing of it: no heading either
const bar = (share) => `<span class="pc"><i style="width:${Math.min(100, Math.round(share * 100))}%"></i></span>`;
// a line that opens to more
const opened = new Set();
const folded = (key, line, inside) => `<div class="s-fold"><button type="button" data-do="fold" data-v="${esc(key)}" aria-expanded="${opened.has(key)}">${line}</button>${opened.has(key) ? `<div class="s-in">${inside()}</div>` : ''}</div>`;

const Settings = (() => {
  const root = $('#set');
  const nav = $('#set-nav');
  const body = $('#set-body');
  let cur = 'tasks';
  let held = false; // a slider is being moved

  const navItem = (id) => `<button type="button" data-page="${id}"${id === (UNDER[cur] ?? cur) ? ' aria-current="page"' : ''}>${PAGES[id].title()}<i>${PAGES[id].count?.() || ''}</i></button>`;
  // what is typed must not be drawn anew under the fingers, unless something was pressed
  function draw(force) {
    if (root.hidden || (!state && !ALONE.includes(cur))) return;
    const active = document.activeElement;
    const inside = body.contains(active);
    if (!force && (held || (inside && active.matches('textarea, input:not([type])')))) return;
    const focused = nav.contains(active) && active.dataset.page;
    const all = `<h2>${t('全部项目')}</h2>${PAGE_GROUPS[1].filter((id) => state || ALONE.includes(id)).map(navItem).join('')}`;
    if (setHtml(nav, state ? `<h2>${esc(here()?.name)}</h2>${PAGE_GROUPS[0].map(navItem).join('')}${all}` : all) && focused) $(`[data-page="${focused}"]`, nav).focus();
    const key = inside && ['do', 'bind', 'limit', 'grip'].filter((k) => active.dataset[k] !== undefined).map((k) => `[data-${k}="${CSS.escape(active.dataset[k])}"]${k === 'do' ? `[data-v="${CSS.escape(active.dataset.v)}"]` : ''}`)[0];
    const [from, to] = [active?.selectionStart, active?.selectionEnd];
    const scrolled = [...body.querySelectorAll('[data-scroll]')].map((x) => [x.dataset.scroll, x.scrollTop]);
    if (!setHtml(body, PAGES[cur].html())) return;
    for (const [name, top] of scrolled) $(`[data-scroll="${CSS.escape(name)}"]`, body)?.scrollTo(0, top);
    if (!key) return;
    const again = $(key, body);
    again?.focus({ preventScroll: true });
    if (again?.matches('textarea, input:not([type])')) again.setSelectionRange(from, to);
  }
  const load = () => (PAGES[cur].load ? attempt(async () => { await PAGES[cur].load(); draw(); }) : undefined);
  function show(page = cur, arg) {
    cur = page;
    openMenu = '';
    root.hidden = false;
    $('#set-open').setAttribute('aria-expanded', true);
    $('#app').classList.remove('aside');
    $('#side-open').setAttribute('aria-expanded', false);
    PAGES[page].open?.(arg);
    body.dataset.of = page;
    body.shown = null;
    draw(true);
    body.scrollTop = 0;
    $('[aria-current]', nav)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // on a phone the pages are one long row
    $('[aria-expanded="true"][data-do="fold"]', body)?.scrollIntoView({ block: 'nearest' });
    body.focus({ preventScroll: true });
    load();
  }
  function close() {
    if (root.hidden) return;
    root.hidden = true;
    $('#set-open').setAttribute('aria-expanded', false);
    toEnd();
    $('#set-open').focus({ preventScroll: true });
  }

  $('#set-open').addEventListener('click', () => (root.hidden ? show(state || ALONE.includes(cur) ? cur : 'projects') : close()));
  $('#set-close').addEventListener('click', close);
  nav.addEventListener('click', (e) => {
    const page = e.target.closest('[data-page]')?.dataset.page;
    if (page) show(page);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || root.hidden || e.isComposing) return;
    if (openMenu) {
      openMenu = '';
      draw(true);
    } else if (PAGES[cur].back?.()) draw(true);
    else close();
  });
  const below = (b) => b?.parentElement.querySelector(':scope > :is(ul, .s-in, .o-in)');
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-do]');
    if (!b) return;
    const { do: act, v } = b.dataset;
    const name = act.split(':')[0]; // 'use:codex' is the action 'use' for 'codex'
    const unfolds = act === 'menu' || act === 'fold';
    if (!unfolds) openMenu = '';
    attempt(async () => {
      if (unfolds && b.ariaExpanded === 'true' && !(await slide(below(b), false))) return;
      const going = DO[name](v, act.slice(name.length + 1), b);
      draw(true);
      if (unfolds) slide(below($(`[data-do="${act}"][data-v="${CSS.escape(v)}"][aria-expanded="true"]`, body)), true);
      await going;
      if (going) draw(true);
    });
  });
  body.addEventListener('input', (e) => {
    const { bind, limit } = e.target.dataset;
    if (limit) {
      held = true;
      BIND.limit(e.target);
    } else if (bind) BIND[bind.split(':')[0]](e.target.value, bind.split(':')[1]);
  });
  body.addEventListener('change', (e) => {
    const { limit, file } = e.target.dataset;
    if (limit) {
      held = false;
      attempt(() => DO.limit(e.target.value / 100, limit).then(() => draw(true)));
    }
    if (file && e.target.files[0]) attempt(async () => {
      await DO[file](e.target.files[0]);
      draw(true);
    });
  });
  body.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const choices = step ? [...(e.target.closest('.menu')?.querySelectorAll('li > *') ?? [])] : [];
    if (choices.length) {
      e.preventDefault();
      choices[(choices.indexOf(e.target) + step + choices.length) % choices.length].focus();
      return;
    }
    if (e.key !== 'Enter' || e.isComposing || !e.target.matches('input:not([type])')) return;
    const { own, bind, enter } = e.target.dataset;
    if (own) {
      openMenu = '';
      if (e.target.value.trim()) DO[own.split(':')[0]](e.target.value.trim(), own.split(':')[1]);
      draw(true);
    } else if (enter) $(`[data-do="${enter}"]`, body)?.click();
    else if (bind) e.target.blur();
  });
  body.addEventListener('focusout', (e) => {
    if (e.target.dataset.leave) attempt(() => DO[e.target.dataset.leave](e.target.value, e.target.dataset.bind.split(':')[1]).then(() => draw()));
    else if (e.target.dataset.bind) setTimeout(() => body.contains(document.activeElement) || draw(), 150);
  });
  return { show, close, draw, load, hold: (on) => (held = on), top: () => (body.scrollTop = 0), get open() { return !root.hidden; }, get page() { return cur; } };
})();
DO.menu = (name) => {
  openMenu = openMenu === name ? '' : name;
};
DO.fold = (key) => {
  if (opened.has(key)) return void opened.delete(key);
  opened.add(key);
  return WANTS[key.split('-', 1)[0]]?.(key);
};
// what is only fetched once a line is opened, by what the key of the line begins with
const WANTS = { run: (key) => logs.want(key), worker: (key) => logs.want(key) };

// ---- what a run did, read from its log when its line is opened: 'run-12', 'worker-3' ----
const logs = {
  known: {},
  async want(key) {
    const [kind, id] = key.split('-');
    this.known[key] = (await api(`/${kind}s/${id}/log`)).lines;
  },
  html(key) {
    const lines = this.known[key];
    return !lines ? `<p>${t('正在读取…')}</p>` : lines.length ? `<pre>${esc(lines.join('\n'))}</pre>` : `<p>${t('暂无记录')}</p>`;
  },
};

// ---- tasks: their status keeps its English name ----
const STATUSES = ['doing', 'review', 'blocked', 'queuing', 'todo', 'done', 'cancelled'];
let statusShown = 'all';
let earlier = []; // closed longer ago than the state goes back
let moreEarlier = true;
const allTasks = () => [...state.tasks, ...earlier.filter((x) => !state.tasks.some((y) => y.id === x.id))];
const byEnd = (a, b) => new Date(b.updated_at) - new Date(a.updated_at) || b.id - a.id;
async function loadEarlier(query) {
  const asked = project;
  const r = await api(inProject(`/past-tasks?${query}`));
  if (asked !== project) return;
  earlier = [...earlier, ...r.list.filter((x) => !earlier.some((y) => y.id === x.id))].sort(byEnd);
  moreEarlier = r.more;
}
PAGES.tasks = {
  title: () => t('任务'),
  count: () => state.tasks.filter((x) => !isOver(x)).length,
  // a task, or 'later': the list for another time
  open(id) {
    if (!id) return;
    statusShown = id === 'later' ? 'later' : 'all';
    if (id !== 'later') opened.add((this.wanted = `task-${id}`));
  },
  async load() {
    const id = Number(this.wanted?.slice(5));
    this.wanted = null;
    if (!id || allTasks().some((x) => x.id === id)) return;
    await loadEarlier(`until=${id}`);
    Settings.draw(true);
    $(`#set-body [data-v="task-${id}"]`)?.scrollIntoView({ block: 'center' });
  },
  html() {
    const all = allTasks();
    const count = (st) => st === 'later' ? state.later.length : all.filter((x) => st === 'all' || x.status === st).length;
    const shown = ['all', ...STATUSES, 'later'].filter((st) => count(st) || st === 'all' || st === 'doing' || st === statusShown);
    const list = all.filter((x) => statusShown === 'all' || x.status === statusShown)
      .sort((a, b) => STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status) || (isOver(a) ? byEnd(a, b) : a.id - b.id));
    const row = (x) => {
      const owner = agentById(x.owner_agent_id);
      const who = owner ? titleOf(owner) : x.owner_name ? word(x.owner_name) : t('未分配');
      const at = isOver(x) ? '' : `${bar(x.progress_pct / 100)}<code>${x.progress_pct}%</code>`;
      const line = `<span class="t"><b>${esc(x.title)}</b><small>${esc([who, x.last_note].filter(Boolean).join(' · '))}</small></span>${at}<em lang="en">${esc(x.status)}</em>`;
      return folded(`task-${x.id}`, line, () => `<dl>
        <dt>${t('说明')}</dt><dd>${esc(x.brief)}</dd><dt>${t('验收标准')}</dt><dd>${esc(x.acceptance)}</dd>${x.last_note ? `<dt>${t('最近进展')}</dt><dd>${esc(x.last_note)}</dd>` : ''}<dt>${t('更新时间')}</dt><dd>${when(x.updated_at)}</dd></dl>${isOver(x) ? '' : `<div class="s-mix">${btn('change-task', t('修改'), x.id)}${btn('stop-task', t('停止'), x.id)}</div>`}`);
    };
    const later = (x) => `<div class="s-line"><span class="t wrap"><b>${esc(x.text)}</b>${filesHtml(x.files)}<small>${when(x.created_at)}</small></span>${btn('start-later', t('开始'), x.id)}${btn('drop-later', t('删除'), x.id, 'quiet')}</div>`;
    const WORKER = { queued: t('排队中'), running: t('运行中'), done: t('已完成'), killed: t('已停止'), failed: t('出错') };
    const helper = (w) => folded(`worker-${w.id}`, `<span class="t"><b>${esc(w.title)}</b><small>${esc([subName(w.runtime), w.model, w.lead && titleOf(agentByName(w.lead))].filter(Boolean).join(' · '))}</small></span><span>${WORKER[w.status] ?? esc(w.status)}</span><time>${when(w.started_at ?? w.created_at)}</time>`, () => `${w.route ? `<p class="s-note">${esc(routeText(w))}</p>` : ''}${logs.html(`worker-${w.id}`)}${['queued', 'running'].includes(w.status) && w.purpose !== 'review' ? `<div class="s-mix">${btn('stop-worker', t('停止'), w.id)}</div>` : ''}`);
    return heading(t('任务'), pickOne('status', shown.map((st) => [st, `<span lang="en">${st}</span>${st === 'all' && moreEarlier ? '' : ` <i>${count(st)}</i>`}`]), statusShown, t('状态')))
      + (statusShown === 'later' ? state.later.map(later).join('') || none(t('暂无任务')) : (list.map(row).join('') || none(t('暂无任务'))) + (moreEarlier && ['all', 'done', 'cancelled'].includes(statusShown) ? `<div class="s-more">${btn('earlier', t('显示更早的任务'), '', 'quiet')}</div>` : ''))
      + (state.workers.length ? `<h2>${t('临时 agent')}</h2>${state.workers.map(helper).join('')}` : '');
  },
};
DO.status = (st) => void (statusShown = st);
DO.earlier = () => {
  const last = allTasks().filter(isOver).sort(byEnd).at(-1);
  return loadEarlier(last ? `before=${last.id}` : '');
};
// what a task is to be instead is said to the main agent, in the conversation
DO['change-task'] = (id) => {
  Settings.close();
  writeAbout(allTasks().find((x) => x.id === Number(id)));
};
DO['stop-task'] = async (id) => {
  const x = allTasks().find((y) => y.id === Number(id));
  if (!confirm(t('停止“{title}”？它的下级任务和临时 agent 一起停止，已提交的改动保留。', { title: briefly(x) }))) return;
  await api(`/tasks/${id}/stop`, {});
  toast(t('已停止'));
  await refresh();
};
DO['stop-worker'] = async (id) => {
  if (!confirm(t('停止“{title}”？', { title: briefly(state.workers.find((w) => w.id === Number(id))) }))) return;
  await api(`/workers/${id}/stop`, {});
  toast(t('已停止'));
  await refresh();
};
DO['start-later'] = async (id) => {
  await api(inProject(`/later/${id}/start`), {});
  stick = true;
  Settings.close();
  await Promise.all([refresh(), loadFeed()]);
};
DO['drop-later'] = async (id) => {
  if (!confirm(t('删除这一条？'))) return;
  await api(inProject(`/later/${id}/drop`), {});
  await refresh();
};

// ---- the reports of the main agent ----
let reported = null; // { list, more }, the latest first
PAGES.reports = {
  title: () => t('汇报'),
  open(id) {
    if (id) opened.add(`report-${id}`);
  },
  async load() {
    const asked = project;
    const r = await api(inProject('/reports'));
    if (asked !== project) return;
    const known = reported?.list.filter((x) => x.id < (r.list.at(-1)?.id ?? 0)) ?? [];
    reported = { list: [...r.list, ...known], more: known.length ? reported.more : r.more };
  },
  html() {
    if (!reported) return heading(t('汇报')) + none(t('正在读取…'));
    return heading(t('汇报'), '', backTo('stats')) + (reported.list.map((r) => folded(`report-${r.id}`, `<span class="t"><b>${esc(gist(r.text))}</b></span><time>${when(r.at)}</time>`, () => reportHtml(r))).join('') || none(t('暂无汇报')))
      + (reported.more ? `<div class="s-more">${btn('more-reports', t('显示更早的汇报'), '', 'quiet')}</div>` : '');
  },
};
DO['more-reports'] = async () => {
  const r = await api(inProject(`/reports?before=${reported.list.at(-1).id}`));
  reported = { list: [...reported.list, ...r.list], more: r.more };
};

// ---- the shared context ----
let memory = null;
let memoryFile = 'core';
let instruction = '';
PAGES.ctx = {
  title: () => t('上下文'),
  async load() {
    const asked = project;
    const m = await api(inProject('/memory'));
    if (asked === project) memory = m;
  },
  html() {
    if (!memory) return heading(t('上下文')) + none(t('正在读取…'));
    const { size, lastReview, files: all, pending, recent } = memory;
    const VERDICT = { accepted: t('已采纳'), merged: t('已并入'), rejected: t('未采纳') };
    const file = all.find((f) => f.name === memoryFile) ?? all[0];
    const used = size ? `<p class="s-note"${size.adjust ? ` title="${esc(size.adjustReason)}"` : ''}>${size.tokens.toLocaleString()} / ${size.budget.toLocaleString()} token${size.adjust ? ` (${size.adjust > 0 ? '+' : '−'}${Math.abs(size.adjust)}%)` : ''}${bar(size.share)}</p>` : '';
    return heading(t('上下文'), used)
      + (all.length ? `${pickOne('memory-file', all.map((f) => [f.name, esc(MEMORY[f.name]?.() ?? f.label)]), file.name, t('文件'))}<div class="md" style="padding-top:12px">${md(contentOf(file.text))}</div>` : none(t('暂无共享上下文')))
      + part(t('待审核'), pending.map((p) => folded(`note-${p.id}`, `<span class="t"><b>${esc(p.text)}</b></span><span>${esc(titleOf(agentByName(p.agent)) || p.agent)}</span>`, () => `<p>${esc(p.submit_reason || t('未填写原因'))}</p>`)))
      + part(t('审核记录'), (lastReview ? [`<div class="s-line"><span class="t"><b>${t(lastReview.level === 'T4' ? '全面压缩' : '全面整理')}</b></span><time>${when(lastReview.at)}</time></div>`] : []).concat(recent.map((r) => folded(`note-${r.id}`, `<span class="t"><b>${esc(r.text)}</b></span><span>${esc(titleOf(agentByName(r.agent)) || r.agent)}</span><time>${VERDICT[r.review_status] ?? esc(r.review_status)}</time>`, () => `<p>${esc(r.review_note || t('未填写原因'))}</p>`))))
      + `<h2>${t('修改上下文')}</h2><div class="s-form">${area('instruction', instruction, 2, t('例如：删除关于旧账号表的条目'), t('修改上下文'))}<div>${btn('instruct', t('发送'), '', 'main')}</div></div>`;
  },
};
// a file opens with its title and with what agents have to know about it
const contentOf = (text) => text.replace(/^\s*(?:# [^\n]*(?:\n\s*|$))?(?:>[^\n]*(?:\n\s*|$))*/, '');
const MEMORY = { core: () => t('核心'), ceo: () => t('你的决策'), decisions: () => t('决策原文'), archive: () => t('存档') };
DO['memory-file'] = (name) => void (memoryFile = name);
BIND.instruction = (v) => (instruction = v);
DO.instruct = async () => {
  if (!instruction.trim()) return toast(t('请输入修改内容'));
  await api(inProject('/memory/instruct'), { text: instruction.trim() });
  instruction = '';
  toast(t('已发送'));
};

// ---- what the agents may do, for the user to limit ----
let newCommand = '';
// What is said of a choice is true for the system that Cast runs on: not every one can keep a command to a folder.
const ACCESS = {
  project: () => {
    const byRule = {
      win32: t('在 Windows 上，系统不会阻止命令打开项目外的文件，只靠规则约束。需要更严格时，选择“只运行指定的命令”。'),
      linux: t('在 Linux 上，只有 Claude Code 能阻止命令打开项目外的文件，并且需要安装 bubblewrap 和 socat；其他工具只靠规则约束。'),
    }[ground().system];
    return byRule ? t('可以改代码、运行任何命令、联网和提交，不使用项目外的文件。') + byRule : t('可以改代码、运行任何命令、联网和提交，但打不开项目外的文件。');
  },
  listed: () => t('只能读写项目文件、使用 Git，以及运行下面的命令。需要其他命令时会请你确认。'),
  full: () => t('可以使用这台电脑上你能使用的一切，包括密钥和已登录的账号。'),
};
const accessHtml = (act, now) => setting(t('文件、命令和网络'), pickOne(act, [['project', t('只限本项目')], ['listed', t('只运行指定的命令')], ['full', t('不限制')]], now, t('文件、命令和网络')), ACCESS[now](), ' under');
const plainCommand = (c) => c.replace(/:\*$/, '');
PAGES.rights = {
  title: () => t('权限'),
  html() {
    const { access, release, commands } = state.permissions;
    const list = commands.map((c) => setting(`<code>${esc(plainCommand(c))}</code>`, btn('drop-command', t('移除'), c, 'quiet'))).join('');
    return heading(t('权限')) + accessHtml('access', access)
      + setting(t('上线'), pickOne('release', [['ask', t('需要我批准')], ['auto', t('自动上线')]], release, t('上线')), t('自动上线时，交叉审查没有必须修的问题就直接上线，否则仍由你决定。'))
      + (access !== 'listed' ? '' : `<h2>${t('允许在本机运行的命令')}</h2>${list || none(t('只能读取文件和使用 Git'))}<div class="s-mix" style="padding-top:12px">${input('command-new', newCommand, t('例如：npm test'), t('添加命令'), 'maxlength="200" data-enter="add-command" spellcheck="false"')}${btn('add-command', t('添加'))}</div><p class="s-note" style="padding-top:12px">${t('访问网络在“成员”中逐个设置。')}</p>`);
  },
};
async function saveRights(changes) {
  Object.assign(state.permissions, changes);
  try {
    await api(inProject('/permissions'), changes);
    toast(t('已保存，从下次运行起生效'));
  } finally {
    await refresh();
  }
}
DO.access = (access) => saveRights({ access });
DO.release = (release) => saveRights({ release });
DO['drop-command'] = (c) => saveRights({ commands: state.permissions.commands.filter((x) => x !== c) });
BIND['command-new'] = (v) => (newCommand = v);
DO['add-command'] = async () => {
  if (!newCommand.trim()) return toast(t('请输入命令'));
  const commands = [...state.permissions.commands, newCommand.trim()];
  newCommand = '';
  await saveRights({ commands });
};

// ---- what it cost, and how accurate it was ----
let usage = null;
const money = (usd) => (usd ? `$${usd.toFixed(2)}` : '–'); // not every tool says what a run would have cost
PAGES.stats = {
  title: () => t('统计'),
  async load() {
    const asked = project;
    const u = await api(inProject('/usage?days=7'));
    if (asked === project) usage = u;
  },
  html() {
    if (!usage) return heading(t('统计')) + none(t('正在读取…'));
    const k = (n) => (n == null ? '–' : `${Math.round(n / 1000)}k`);
    const { agents, workers, messages: m, accuracy: a } = usage;
    const of = (n, all) => `<code>${n} / ${all}</code>`;
    return heading(t('统计'), `<span class="k-acts">${btn('page', t('测试'), 'tests', 'quiet')}${btn('page', t('汇报'), 'reports', 'quiet')}</span>`)
      + `<p class="s-note">${t('近 {n} 天', { n: usage.days })}</p>`
      + `<div class="scroll" style="overflow-x:auto"><table><thead><tr><th>${t('成员')}</th><th>${t('运行')}</th><th>${t('折算费用')}</th><th>${t('平均上下文')}</th><th>${t('最大上下文')}</th><th>${t('新会话')}</th></tr></thead><tbody>${agents.map((x) => `<tr><th>${esc(titleOf(agentByName(x.name)) || word(x.title))}</th><td>${x.runs}</td><td>${money(x.cost)}</td><td>${k(x.avg_context)}</td><td>${k(x.max_context)}</td><td>${x.fresh_sessions}</td></tr>`).join('')}</tbody></table></div>`
      + (workers.length ? `<h2>${t('临时 agent')}</h2><table><thead><tr><th>${t('模型')}</th><th>${t('运行')}</th><th>${t('折算费用')}</th></tr></thead><tbody>${workers.map((w) => `<tr><th>${esc(subName(w.runtime))} · ${esc(t(w.model))}</th><td>${w.n}</td><td>${money(w.cost)}</td></tr>`).join('')}</tbody></table>` : '')
      + `<h2>${t('准确性')}</h2>${setting(t('退回补充的决策'), of(a.reworked, a.answered))}${setting(t('交叉审查发现必须修的问题'), of(a.reviews_with_issues, a.reviews))}`
      + `<h2>${t('消息')}</h2>${[[t('立即唤醒'), m.urgent], [t('合并唤醒'), m.normal], [t('不唤醒'), m.info], [t('拦截的无效消息'), m.refused]].map(([name, n]) => setting(name, `<code>${n}</code>`)).join('')}`;
  },
};

// ---- the subscriptions: one list, however long, in the order they are used in; the first two have the dials in the sidebar ----
const OTHER = 'other'; // a tool that is not on the list, by the command that starts it
const newAccount = { vendor: null, name: '', command: '' };
const names = {}; // what is being typed as the name of a subscription
const vendorOf = (s) => ground().runtimes[s.vendor];
// The model and the effort that it really runs with: what has been chosen, else what the tool takes by itself.
const modelOf = (s, id) => s?.models.find((m) => (id ? m.id === id || m.is === id : m.usual));
const modelText = (s, id, effort) => [modelOf(s, id)?.label ?? (id || t('默认模型')), effort || modelOf(s, id)?.effort].filter(Boolean).join(' · ');
const usualText = (what) => (what ? t('默认（{what}）', { what }) : t('默认'));
const usersOf = (s) => s.agents.map((title) => state?.agents.find((a) => a.title === title)).filter(Boolean);
const namesOf = (s) => usersOf(s).map(titleOf).join(COMMA);
const manual = (tool) => `<a href="${esc(tool.site)}" target="_blank" rel="noopener">${t('安装说明')}</a>`;
// How to sign in, for an account that is not; nothing while all is well.
function connection(s) {
  const a = accounts?.[s.id];
  const { within } = vendorOf(s); // where the command only opens the tool
  const { trouble, fix } = troubleOf(s);
  if (a && !a.installed && vendorOf(s).site) return setting(t('未安装'), manual(vendorOf(s)));
  if (!a?.installed || (a.loggedIn && !trouble)) return '';
  if (trouble && !fix) return setting(t('无法启动'), '', `${s.broken ? `${t('稍后自动重试。如果一直无法启动，请更新或重新安装这个工具。')}<br>` : ''}<code>${esc(trouble)}</code>`);
  return setting(fix ? t('在终端设置隔离，需要管理员确认') : t('在终端登录'), btn('copy-login', t('复制'), s.id), `<code>${esc(fix ?? s.login)}</code>${fix || within === undefined ? '' : `<br>${within ? t('打开后输入 {word}', { word: `<code>${esc(within)}</code>` }) : t('打开后按提示登录')}`}`);
}
DO['copy-login'] = async (id) => {
  await navigator.clipboard.writeText(troubleOf(subscription(id)).fix ?? subscription(id).login);
  toast(t('已复制'));
};
const limitText = (at) => t('上限 {at}', { at: pct(at) });
// what is used and where it stops, on one scale; the handle moves the end
const limitHtml = (s, w) => `<div class="s-limit"><h3>${w.name}</h3><input type="range" min="0" max="100" step="5" value="${Math.round(w.at * 100)}" data-limit="${esc(s.id)}:${w.kind}" aria-label="${esc(`${s.name} ${w.name} ${t('用量上限')}`)}" aria-valuetext="${limitText(w.at)}" style="--at:${w.at};--u:${Math.min(w.used ?? 0, 1)}"><output>${w.used == null ? '–' : pct(w.used)} / <i>${pct(w.at)}</i></output><time>${w.reset ? t('{time} 重置', { time: isToday(w.reset) ? hm(w.reset) : dayName(w.reset) }) : ''}</time></div>`;
// before the first use nothing is known of the windows: the usual two, so that a limit can be set at once
const limitsOf = (s) => (windowsOf(s).length ? windowsOf(s) : [['five_hour', t('{n} 小时', { n: 5 })], ['seven_day', t('{n} 天', { n: 7 })]].map(([kind, name]) => ({ kind, name, used: null, reset: null, at: s.pauseAt[kind] })));
// what each can do: found out by the coordinator, never set here
const KINDS = { code: () => t('编码'), review: () => t('审查'), research: () => t('调研'), search: () => t('联网搜索'), image: () => t('生图') };
// Lit: it can. Dim: not known before the first use. Struck through: it cannot.
function canHtml(s, words) {
  const one = (k) => {
    const yes = s.can?.[k];
    const name = KINDS[k]();
    const says = yes === false ? t('不支持：{kinds}', { kinds: name }) : yes ? name : t('首次使用时识别：{kinds}', { kinds: name });
    const lit = yes && (words || s.use !== 'review' || k === 'review'); // in the list: what it is used for
    return `<span class="${lit ? 'yes' : yes === false ? 'no' : ''}" title="${esc(says)}">${ic(k)}${words ? name : ''}</span>`;
  };
  return `<span class="cans"${words ? '' : ' aria-hidden="true"'}>${Object.keys(KINDS).map(one).join('')}</span>`;
}
const CREW = 4;
// the main agent goes from one to the next, so it is with the one it is on now
const crewOf = (s) => [...(state?.main.now === s.id ? [director()] : []), ...usersOf(s)];
function crewHtml(s) {
  const all = crewOf(s);
  const seen = all.length > CREW ? all.slice(0, CREW - 1) : all;
  return `<span class="crew" title="${esc(all.map(titleOf).join(COMMA))}">${seen.map((a) => (a.role === 'director' ? `<span class="ring">${RING}</span>` : face(lookOf(a)))).join('')}${all.length > seen.length ? `<i>+${all.length - seen.length}</i>` : ''}</span>`;
}
// what was passed over before a one-shot agent got the subscription it runs on, and why
const SKIPPED = {
  off: (name) => t('{name} 已停用', { name }), 'reviews-only': (name) => t('{name} 仅用于审查', { name }), 'signed-out': (name) => t('{name} 未登录', { name }), broken: (name) => t('{name} 无法启动', { name }),
  cannot: (name, kind) => t('{name} 不支持{kind}', { name, kind }), limit: (name) => t('{name} 已到上限', { name }), 'same-vendor': (name) => t('{name} 与作者同属一家', { name }),
  unsure: (name, kind) => t('{name} 是否支持{kind}尚未确认', { name, kind }),
};
const MANY = 3;
function routeText(w) {
  const r = w.route;
  if (!r) return '';
  const kind = KINDS[r.kind]();
  if (r.asked) return `${kind} · ${t('指定的订阅')}`;
  const why = r.skipped.filter((s) => s.id !== w.runtime).slice(0, MANY).map((s) => SKIPPED[s.why](subName(s.id), kind));
  if (r.skipped.length > MANY) why.push(t('另有 {n} 个不可用', { n: r.skipped.length - MANY }));
  return [kind, r.waits && t('等待用量重置'), why.join(COMMA)].filter(Boolean).join(' · ');
}
PAGES.subs = {
  title: () => t('订阅'),
  async load() {
    if (!state) await loadBasics();
    accounts = await api('/accounts').catch(() => ({}));
    renderDials();
    await loadSkills();
  },
  open(id) {
    if (id) opened.add(`sub-${id}`);
  },
  html() {
    if (!ground()) return heading(t('订阅'));
    const top = topSubs();
    const row = (s, i, all) => {
      const key = `sub-${s.id}`;
      const { plan, at } = accounts?.[s.id] ?? {};
      const win = windowsOf(s);
      const rest = restingWhy(s);
      const facts = [s.name === vendorOf(s).label ? '' : vendorOf(s).label, at ?? (plan && plan[0].toUpperCase() + plan.slice(1)), rest || (s.use === 'review' ? t('仅审查') : ''), win.map((w) => `${w.name} ${pct(w.used)}`.replaceAll(' ', '\u00a0')).join(' · ') || (rest ? '' : t('未提供用量'))].filter(Boolean).join(' · ');
      const uses = [['full', t('正常使用')], ...(s.agents.length ? [] : [['review', t('仅审查')]]), ['off', t('停用')]]; // what agents run on cannot be kept for reviews
      const limits = !state || s.use === 'off' || (vendorOf(s).command && !win.length) ? [] : limitsOf(s);
      const inside = !opened.has(key) ? '' : `<div class="o-in">
        ${connection(s)}
        ${setting(t('名称'), `<input class="name" data-bind="sub-name:${esc(s.id)}" data-leave="rename" value="${esc(names[s.id] ?? s.name)}" placeholder="${esc(vendorOf(s).label)}" maxlength="24" aria-label="${t('名称')}" autocomplete="off" spellcheck="false">`)}
        ${state ? setting(t('用途'), pickOne(`use:${s.id}`, uses, s.use, t('用途'))) : '' /* each project has its own */}
        ${limits.map((w) => limitHtml(s, w)).join('')}
        ${setting(t('能力'), canHtml(s, true))}
        ${modelOf(s) ? setting(t('默认模型'), `<code>${esc(modelText(s))}</code>`) : ''}
        ${ownOf(s.vendor) ? setting(t('自带 skill'), btn('own-of', ownOf(s.vendor).skills.length, s.vendor)) : ''}
        ${crewOf(s).length ? setting(t('成员'), `<span class="many">${esc(crewOf(s).map(titleOf).join(COMMA))}</span>`) : ''}
        ${s.extra ? `<div class="s-end">${btn('remove-sub', t('移除账号'), s.id)}</div>` : ''}</div>`;
      return `<section class="o-row${top.includes(s) ? ' top' : ''}${rest ? ' off' : ''}" data-id="${esc(s.id)}"${s.use === 'off' ? '' : ' data-on'}>${all.length > 1 ? `<button type="button" class="grip" data-grip="${esc(s.id)}" title="${t('拖动排序')}" aria-label="${esc(t('调整 {name} 的顺序：第 {i} 位，共 {n} 位，按上下键移动', { name: s.name, i: i + 1, n: all.length }))}">${ic('grip')}</button>` : '<span></span>'}<button type="button" data-do="fold" data-v="${esc(key)}" aria-expanded="${opened.has(key)}"><span class="o-dial">${dialSvg(win)}</span><span><b>${esc(s.name)}${vendorOf(s).untried ? `<i>${t('实验性')}</i>` : ''}</b><small>${esc(facts)}</small></span>${canHtml(s)}${crewHtml(s)}</button>${inside}</section>`;
    };
    return heading(t('订阅'), btn('adding', adding ? t('取消') : t('添加账号'))) + (adding ? addHtml() : '') + `<div id="subs-list">${ground().subscriptions.map(row).join('')}</div>`;
  },
};
let adding = false;
function addHtml() {
  const tools = Object.entries(ground().runtimes).filter(([, r]) => r.offered !== false).sort(([, a], [, b]) => a.label.localeCompare(b.label, 'en'));
  const gone = ([id, r]) => (r.here ?? accounts?.[id]?.installed) === false;
  const missing = tools.filter(gone);
  const vendors = tools.filter((x) => !gone(x)).concat(tools.some(([, r]) => r.command) ? [[OTHER, { label: t('其他 CLI') }]] : [], missing.length ? [[null, { label: t('未安装') }]] : [], missing).map(([id, r]) => [id, r.label]);
  // most likely the tool that is on this computer and not connected yet
  newAccount.vendor ??= (tools.find(([id, r]) => r.here && !ground().subscriptions.some((s) => s.vendor === id)) ?? tools[0])[0];
  const lacks = missing.find(([id]) => id === newAccount.vendor)?.[1];
  return `<div class="s-add"><div class="s-mix">${menu('vendor', vendors, newAccount.vendor, t('选择 CLI'))}${newAccount.vendor === OTHER ? input('command', newAccount.command, t('启动命令，例如：npx -y amp-acp'), t('启动命令'), 'data-enter="add-sub"') : ''}${input('account-name', newAccount.name, t('名称，可留空'), t('名称'), 'maxlength="24" data-enter="add-sub"')}${btn('add-sub', t('添加'), '', 'main')}</div>${lacks?.site ? `<p class="s-note">${t('未安装')} · ${manual(lacks)}</p>` : ''}</div>`;
}
DO.adding = () => {
  adding = !adding;
  if (adding) setTimeout(() => $('#set-body .s-add .menu button')?.focus());
};
BIND['sub-name'] = (v, id) => (names[id] = v);
BIND['account-name'] = (v) => (newAccount.name = v);
BIND.command = (v) => (newAccount.command = v);
BIND.limit = (slider) => {
  slider.value = Math.max(10, slider.value); // with less hardly anything would start
  const at = slider.value / 100;
  slider.style.setProperty('--at', at);
  slider.setAttribute('aria-valuetext', limitText(at));
  $('i', slider.nextElementSibling).textContent = pct(at);
};
const saveSub = async (id, body) => {
  await api(inProject(`/subscriptions/${encodeURIComponent(id)}`), body);
  await refresh();
};
DO.limit = async (at, key) => {
  const [id, kind] = key.split(':');
  try {
    await saveSub(id, { [kind]: at });
    toast(t('已保存'));
  } finally {
    $('#set-body').shown = null; // the slider goes back to what is stored
  }
};
DO.use = async (use, id) => {
  const s = subscription(id);
  if (s.use === use) return;
  if (use === 'off' && s.agents.length && !confirm(t('停用 {name}？{who}正在使用，停用后暂停运行，重新启用后继续。', { name: s.name, who: namesOf(s) }))) return;
  await saveSub(id, { use });
  toast(t('已保存'));
};
DO.rename = async (name, id) => {
  delete names[id];
  if (name.trim() === subName(id)) return;
  await api(`/subscriptions/${encodeURIComponent(id)}/name`, { name });
  toast(t('已保存'));
  await refresh();
};
DO['remove-sub'] = async (id) => {
  if (!confirm(t('移除 {name}？登录信息仍保留在本机，但不再使用。', { name: subName(id) }))) return;
  await api(`/subscriptions/${encodeURIComponent(id)}/remove`, {});
  toast(t('已移除'));
  await refresh();
};
DO.vendor = (id) => void (newAccount.vendor = id);
DO['add-sub'] = async () => {
  const { vendor, name, command } = newAccount;
  const { id } = await api('/subscriptions', vendor === OTHER ? { command: command || ' ', name } : { vendor, name });
  Object.assign(newAccount, { name: '', command: '' });
  opened.add(`sub-${id}`);
  adding = false;
  await Promise.all([refresh(), PAGES.subs.load()]);
  toast(t('已添加'));
  setTimeout(() => $(`#set-body [data-v="sub-${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' })); // it stands with the others of its kind, not at the end
};

// The order, by dragging a row at its grip or with the arrow keys: the others make way, and the two that then are the
// first are marked at once. Nothing is drawn anew meanwhile.
const order = (() => {
  const body = $('#set-body');
  const rows = () => [...$('#subs-list').children];
  const mark = () => {
    const first = rows().filter((r) => 'on' in r.dataset).slice(0, DIALS);
    for (const r of rows()) r.classList.toggle('top', first.includes(r));
  };
  let saves = 0;
  async function save() {
    const ids = rows().map((r) => r.dataset.id);
    if (ids.join() === ground().subscriptions.map((s) => s.id).join()) return;
    ground().subscriptions = ids.map((id) => subscription(id));
    body.shown = null;
    Settings.draw(true);
    renderDials();
    const turn = ++saves;
    try {
      await api('/subscriptions/order', { ids });
      if (turn === saves) toast(t('已保存'));
    } finally {
      if (turn === saves) await refresh(); // a later move is already on its way
    }
  }
  body.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.grip');
    if (!grip || e.button) return;
    e.preventDefault();
    grip.focus({ preventScroll: true });
    grip.setPointerCapture(e.pointerId);
    Settings.hold(true);
    const row = grip.closest('.o-row');
    row.classList.add('held');
    let y = e.clientY;
    let from = e.clientY + body.scrollTop; // where the pointer would be with the row in its place
    const place = () => {
      const by = () => y + body.scrollTop - from;
      for (let next; (next = row.nextElementSibling) && by() > next.offsetHeight / 2; mark()) {
        from += next.offsetHeight;
        row.before(next);
      }
      for (let prev; (prev = row.previousElementSibling) && -by() > prev.offsetHeight / 2; mark()) {
        from -= prev.offsetHeight;
        row.after(prev);
      }
      row.style.transform = `translateY(${by()}px)`;
    };
    // near an edge the list goes on by itself: it can be long
    const timer = setInterval(() => {
      const { top, bottom } = body.getBoundingClientRect();
      const step = y < top + 50 ? -10 : y > bottom - 50 ? 10 : 0;
      if (step) {
        body.scrollTop += step;
        place();
      }
    }, 16);
    const move = (m) => {
      y = m.clientY;
      place();
    };
    const end = () => {
      clearInterval(timer);
      grip.removeEventListener('pointermove', move);
      row.classList.remove('held');
      row.style.transform = '';
      Settings.hold(false);
      attempt(save);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('lostpointercapture', end, { once: true });
  });
  body.addEventListener('keydown', (e) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    const row = step && e.target.closest('.grip')?.closest('.o-row');
    if (!row) return;
    e.preventDefault();
    // the neighbour moves, not the row: a row that is taken out loses the focus
    if (step < 0) row.previousElementSibling && row.after(row.previousElementSibling);
    else row.nextElementSibling && row.before(row.nextElementSibling);
    mark();
    attempt(save);
  });
})();

// ---- general: how it looks, the language, notifications, the version ----
let system = null;
const theme = () => document.documentElement.dataset.theme ?? 'auto';
PAGES.general = {
  title: () => t('通用'),
  html() {
    const s = system;
    const next = s?.diskCommit && s.diskCommit !== s.commit ? s.diskCommit : '';
    const now = s && [s.version, s.commit].filter(Boolean).join(' · ');
    const change = next && (s.diskVersion && s.diskVersion !== s.version ? `${s.version} → ${s.diskVersion}` : `${now} → ${next}`);
    const version = !s ? setting(t('版本'), '', t('正在读取…'))
      : s.draining ? setting(`${t('版本')} <code>${esc(now)}</code>`, btn('restart', t('立即重启'), 'now'), t('等待 {n} 个 agent 完成当前步骤', { n: s.running }))
        : setting(`${t('版本')} <code>${esc(change || now)}</code>`, next ? btn('restart', t('更新并重启'), '', 'main') : btn('restart', t('重启')));
    return heading(t('通用'))
      + setting(t('外观'), pickOne('theme', [['auto', t('跟随系统')], ['light', t('浅色')], ['dark', t('深色')]], theme(), t('外观')))
      + setting(t('语言'), pickOne('language', Object.entries(LANGUAGES), LANG, t('语言')))
      + setting(t('手机通知'), btn('test-push', t('发送测试通知')))
      + version;
  },
};
DO.theme = (v) => {
  if (v === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = v;
  stored.set('desk-theme', v);
};
DO.language = (v) => {
  if (v === LANG) return;
  stored.set('lang', v);
  location.reload();
};
DO['test-push'] = async () => {
  await api('/notify/test', {});
  toast(t('测试通知已发送'));
};
DO.restart = async (v) => {
  if (!confirm(v === 'now' ? t('立即重启？正在运行的步骤会中断，重启后重新排队继续。') : t('重启？不再开始新的步骤，等待正在运行的步骤完成后重启。'))) return;
  await api('/system/restart', { force: v === 'now' });
  toast(t('已开始重启'));
  refreshSystem();
};
