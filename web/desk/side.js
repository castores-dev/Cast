'use strict';

// ---- the ring of the logo, always drawn as in the logo ----
// It turns while somebody works and nobody is waited for. When the user is needed it comes to rest in the logo's own
// position and its dot turns yellow.
const RING = '<svg viewBox="10 10 80 80" aria-hidden="true"><g class="turn"><path d="M80.82 46.69A31 31 0 0 1 63.52 77.90M44.69 80.54A31 31 0 0 1 19.46 55.31M22.10 36.48A31 31 0 0 1 53.31 19.18" fill="none" stroke="url(#ring-ink)" stroke-width="15" stroke-linecap="round"/><circle class="dot" cx="71.92" cy="28.08" r="9.4" fill="#fff"/></g></svg>';
const SPEED = 38; // degrees a second
const rings = new Map(); // project → { angle, speed }
let ringing = false;
const turns = (p) => p.running > 0 && !p.waiting && !p.paused && !p.archived;
function ringFrame(at) {
  const dt = Math.min(0.05, (at - (ringFrame.last ?? at)) / 1000);
  ringFrame.last = at;
  let busy = false;
  for (const box of document.querySelectorAll('#projs .proj')) {
    const p = projects.find((x) => x.id === box.dataset.project);
    if (!p) continue;
    const r = rings.get(p.id) ?? { angle: 0, speed: 0 };
    rings.set(p.id, r);
    if (turns(p) && !calm) {
      r.speed += (SPEED - r.speed) * dt * 1.5;
      r.angle += r.speed * dt;
      busy = true;
    } else if (r.angle % 360) {
      const left = 360 - (r.angle % 360);
      r.speed = Math.max(24, Math.min(r.speed + 260 * dt, left * 2.4));
      r.angle = left <= r.speed * dt ? 0 : r.angle + r.speed * dt;
      busy = true;
    } else r.speed = 0;
    r.angle %= 360;
    $('.turn', box).style.transform = `rotate(${r.angle}deg)`;
  }
  ringing = busy;
  if (busy) requestAnimationFrame(ringFrame);
  else ringFrame.last = undefined;
}
function ring() {
  if (ringing) return;
  ringing = true;
  requestAnimationFrame(ringFrame);
}

// ---- the projects, and the agents of the open one ----
const projectLine = (p) => (p.archived ? t('已归档') : p.paused ? t('已暂停') : p.waiting ? t('{n} 项待确认', { n: p.waiting }) : p.running ? t('{n} 个 agent 运行中', { n: p.running }) : t('空闲'));

const AROUND = 2 * Math.PI * 14.9;
// a portrait inside a ring that shows how far the task is
const faceWith = (look, share) => face(look).replace(/<\/span>$/, `<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="14.9"/>${share == null ? '' : `<circle class="p" cx="16" cy="16" r="14.9" stroke-dasharray="${AROUND}" stroke-dashoffset="${AROUND * (1 - share / 100)}"/>`}</svg></span>`);

const STEPS = {
  read: () => t('读取'), edit: () => t('修改'), search: () => t('搜索'), execute: () => t('运行'), fetch: () => t('查阅'),
  team: () => t('与团队同步'), write: () => t('撰写说明'), other: () => t('使用'),
};
// what somebody does at this moment, in the words of the page
function stepText(n) {
  if (!n?.step) return t('运行中');
  const { kind, what } = n.step;
  return kind === 'team' || !what ? (STEPS[kind] ?? STEPS.other)() : `${(STEPS[kind] ?? STEPS.other)()} ${what}`;
}
const taskOf = (a) => {
  const mine = state.tasks.filter((x) => x.owner_agent_id === a.id);
  return ['doing', 'review', 'blocked'].map((st) => mine.find((x) => x.status === st)).find(Boolean);
};
// why somebody does not work right now
function restOf(a) {
  const sub = subscription(state.settings[a.name]?.runtime ?? state.main.now);
  if (state.project.archived) return t('已归档');
  if (state.decisions.some((d) => d.raised_by === a.id)) return t('待确认');
  if (state.project.paused) return t('已暂停');
  if (sub?.use === 'off') return t('{name} 已停用', { name: sub.name });
  if (a.wake_requested_at && new Date(a.wake_requested_at) > new Date()) return t('{time} 继续', { time: when(a.wake_requested_at) });
  return a.wake_requested_at ? t('排队中') : '';
}
const workersOf = (a) => state.workers.filter((w) => w.lead_id === a.id && ['queued', 'running'].includes(w.status));

function agentRow(a, depth) {
  const task = taskOf(a);
  const running = a.status === 'running';
  const waits = !state.project.archived && state.decisions.some((d) => d.raised_by === a.id);
  const line = running ? t('运行中') : restOf(a) || (task ? task.status : t('空闲'));
  const name = titleOf(a);
  const more = running ? stepText(now.agents[a.id]) : line; // what it does at this very moment, for whoever points at it
  return `<li class="job${waits ? ' wait' : ''}${running || task || waits ? '' : ' idle'}" data-key="a${a.id}" style="--d:${depth}">${faceWith(lookOf(a), task?.progress_pct)}
    <div title="${esc([name, task?.title, more].filter(Boolean).join('\n'))}"><b>${esc(task ? briefly(task) : name)}</b><small>${esc(task ? `${name} · ${line}` : line)}</small></div>${task ? `<span class="n">${task.progress_pct}<i>%</i></span>` : ''}</li>`;
}
function workerRow(w, depth) {
  const n = now.workers[w.id];
  const running = w.status === 'running';
  const share = n?.plan ? Math.round((100 * n.plan.done) / n.plan.total) : null;
  return `<li class="job one" data-key="w${w.id}" style="--d:${depth}">${faceWith(workerLook(w), share)}
    <div title="${esc(`${w.title}\n${running ? stepText(n) : t('排队中')}`)}"><b>${esc(briefly(w))}</b><small>${esc(`${subName(w.runtime)} · ${running ? t('运行中') : t('排队中')}`)}</small></div>${share == null ? '' : `<span class="n">${share}<i>%</i></span>`}</li>`;
}
// The whole team below the main agent: who reports to whom shows in how far in a row stands. The archivist, who works for
// everybody, only has a row while at work.
function teamHtml() {
  const order = Object.keys(state.bosses ?? {}); // as in the file of the project
  const leads = state.agents.filter((a) => a.role === 'lead').sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  const bossOf = (a) => (leads.some((x) => x.name === state.bosses?.[a.name]) ? state.bosses[a.name] : 'director');
  const seen = new Set();
  const under = (boss, depth) => leads.filter((a) => !seen.has(a.id) && bossOf(a) === boss).map((a) => {
    seen.add(a.id);
    return agentRow(a, depth) + workersOf(a).map((w) => workerRow(w, depth + 1)).join('') + under(a.name, depth + 1);
  }).join('');
  const main = director();
  const archivist = state.agents.find((a) => a.role === 'archivist' && a.status === 'running');
  return (main ? workersOf(main).map((w) => workerRow(w, 0)).join('') : '') + under('director', 0) + (archivist ? agentRow(archivist, 0) : '');
}
// What is archived is only there when it is searched for, or open.
let seeking = '';
const seekable = (p) => `${p.name} ${p.id} ${p.place?.name ?? ''}`.toLowerCase();
function listed() {
  if (!seeking) return projects.filter((p) => !p.archived || p.id === project);
  const words = seeking.toLowerCase().split(/\s+/);
  return projects.filter((p) => words.every((w) => seekable(p).includes(w))).sort((a, b) => a.archived - b.archived);
}
function renderSide() {
  const box = $('#projs');
  const rows = listed();
  const ids = rows.map((p) => `${p.id} ${p.archived}`).join('\n') || (seeking && '-');
  if (box.shown !== ids) {
    box.shown = ids;
    box.innerHTML = rows.map((p) => {
      const does = p.archived ? t('恢复') : t('归档');
      return `<section class="proj${p.archived ? ' gone' : ''}" data-project="${esc(p.id)}"><button type="button" class="root"><span class="ring">${RING}</span><span><b>${esc(p.name)}</b><small></small></span></button><button type="button" class="put" title="${does}" aria-label="${esc(`${does} ${p.name}`)}">${ic(p.archived ? 'back' : 'shelve')}</button><ul class="team"></ul></section>`;
    }).join('') || (seeking ? `<p class="none">${t('没有匹配的项目')}</p>` : '');
  }
  for (const row of box.querySelectorAll('.proj')) {
    const p = projects.find((x) => x.id === row.dataset.project);
    const open = p.id === project;
    row.classList.toggle('on', open);
    row.classList.toggle('need', p.waiting > 0 && !p.archived);
    $('.root', row).setAttribute('aria-current', open);
    $('.root b', row).textContent = p.name;
    $('.root small', row).textContent = projectLine(p);
    renderTeam($('.team', row), open && state && !seeking ? teamHtml() : '');
  }
  ring();
}
// Only rows that are new come in with a movement; the others change where they stand.
function renderTeam(box, html) {
  const known = new Set([...box.children].map((li) => li.dataset.key));
  if (!setHtml(box, html)) return;
  for (const li of box.children) li.classList.toggle('still', !known.size || known.has(li.dataset.key));
}
$('#projs').addEventListener('click', (e) => {
  const id = e.target.closest('.root, .put')?.closest('.proj').dataset.project;
  if (!id) return;
  if (e.target.closest('.put')) return void attempt(() => (projects.find((p) => p.id === id).archived ? restore(id) : archive(id)));
  seek('');
  Settings.close();
  $('#app').classList.remove('aside');
  $('#side-open').setAttribute('aria-expanded', false);
  if (id !== project) openProject(id);
});

// ---- finding a project ----
const seeker = $('#seek input');
function seek(text) {
  if (seeker.value.trim() !== text) seeker.value = text;
  if (seeking === text) return;
  seeking = text;
  $('#projs').scrollTop = 0;
  renderSide();
}
seeker.addEventListener('input', () => seek(seeker.value.trim()));
seeker.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Enter' && seeking) $('#projs .root')?.click();
  if (e.key !== 'Escape') return;
  e.stopPropagation(); // the settings stay open
  if (seeker.value) seek('');
  else seeker.blur();
});
$('#side').addEventListener('keydown', (e) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  const all = [seeker, ...document.querySelectorAll('#projs .root')];
  const at = all.indexOf(e.target);
  if (!step || at < 0 || e.isComposing) return;
  e.preventDefault();
  all[at + step]?.focus();
});
document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'k' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  e.preventDefault();
  if (getComputedStyle($('#side')).display === 'none') $('#side-open').click();
  seeker.focus();
  seeker.select();
});

// ---- putting a project away, and back ----
async function archive(id) {
  const p = projects.find((x) => x.id === id);
  if (p.running && !confirm(t('归档 {name}？正在运行的步骤会立即中断，进度保留，恢复后接着做。', { name: p.name }))) return;
  await api(`/projects/${encodeURIComponent(id)}/archive`, {});
  p.archived = true;
  const next = id === project && projects.find((x) => !x.archived);
  toast(t('{name} 已归档', { name: p.name }), t('撤销'), () => attempt(async () => {
    await restore(id);
    if (next) await openProject(id);
  }));
  if (next) await openProject(next.id);
  await loadProjects();
  if (id === project) await refresh();
  Settings.draw(true);
}
async function restore(id) {
  const p = projects.find((x) => x.id === id);
  await api(`/projects/${encodeURIComponent(id)}/restore`, {});
  p.archived = false;
  toast(t('{name} 已恢复', { name: p.name }));
  await loadProjects();
  if (id === project) await refresh();
  Settings.draw(true);
}

// ---- the dials: what is used of the first two subscriptions that are in use ----
// The arc is as long as the number in it says: the shortest window a subscription is counted in. With nothing reported
// it stays empty.
const DIALS = 2;
const SWEEP = 250;
const DIAL_R = 30;
const degrees = (share) => -SWEEP / 2 + SWEEP * share;
function arc(r, share) {
  const point = (a) => {
    const rad = ((a - 90) * Math.PI) / 180;
    return `${(44 + r * Math.cos(rad)).toFixed(2)} ${(44 + r * Math.sin(rad)).toFixed(2)}`;
  };
  return `M${point(degrees(0))}A${r} ${r} 0 ${SWEEP * share > 180 ? 1 : 0} 1 ${point(degrees(share))}`;
}
function dialSvg([short]) {
  const used = Math.min(1, short?.used ?? 0);
  return `<svg viewBox="12 12 64 52" aria-hidden="true"><path d="${arc(DIAL_R, 1)}"/>${used > 0.005 ? `<path class="lit" d="${arc(DIAL_R, used)}"/>` : ''}</svg>`;
}
const topSubs = () => (state?.subscriptions ?? []).filter((s) => s.use !== 'off').slice(0, DIALS);
function renderDials() {
  const twice = (a, b) => (b ? `<u>${a}</u><u>${b}</u>` : a);
  const reset = (w) => w.reset && t('{time} 重置', { time: isToday(w.reset) ? hm(w.reset) : dayName(w.reset) });
  setHtml($('#meters'), topSubs().map((s) => {
    const win = windowsOf(s);
    const [short, long] = win;
    const rest = restingWhy(s);
    const says = win.map((w) => `${w.name} ${pct(w.used)}${w.reset ? `, ${reset(w)}` : ''}`).join('; ') || t('未提供用量');
    return `<button type="button" class="sub${rest ? ' full' : ''}" data-sub="${esc(s.id)}" aria-label="${esc(`${s.name}: ${says}${rest ? `. ${rest}` : ''}`)}"><span class="dial">${dialSvg(win)}<b>${short ? Math.round(short.used * 100) : '–'}</b><i>${short ? twice(short.name, reset(short)) : ''}</i></span><b>${esc(s.name)}</b><small>${rest || (long ? twice(`${long.name} ${pct(long.used)}`, reset(long)) : short ? '&nbsp;' : t('未提供用量'))}</small></button>`;
  }).join(''));
}
$('#meters').addEventListener('click', (e) => {
  const id = e.target.closest('[data-sub]')?.dataset.sub;
  if (id) Settings.show('subs', id);
});
