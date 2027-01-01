'use strict';

// ---- the team: a draft of all of it, and what it would mean, before anything happens ----
// A draft is { rev, director, archivist, leads, was: the same as it is now, templates, maxLevels, member: whose page is open }.
// With `fresh` it is the team of a project that is only being set up (new.js), and `language` is what it will speak.
const drafts = {}; // project → its draft
const team = () => (Settings.page === 'projects' ? setup?.team : drafts[project]);
let plan = null; // what the draft would mean, once it has been asked for: the server's answer and { heirs }
let usual = null; // what one-shot agents run on: { project, jobs: { member → by kind }, review }
let agentInfo = null; // { id, runs, messages } of the member whose page is open
let wakeReason = '';
let wish = '';
let drawn = null; // a portrait that a model has made and that is not in use yet: { spec, image, preview }; 'busy' while it is made
let photo = null; // an uploaded picture that is not in use yet: { src: the square of it, full: all of it }
let cartoon = null; // the portrait after that photo, as a picture's address; 'busy' while it is made
let picked = 'photo'; // which of the two is to be used
let watching = 0; // counts up, so that whoever waits for a cartoon of earlier gives up

const isHead = (name) => name === 'director' || name === 'archivist';
const memberOf = (name, all = team()) => (isHead(name) ? all[name] : all.leads.find((l) => l.name === name));
const beforeOf = (name) => memberOf(name, team().was);
const reportsTo = (name) => team().leads.filter((l) => l.reports_to === name);
const levelOf = (name) => (name === 'director' ? 1 : 1 + levelOf(memberOf(name).reports_to));
const height = (name) => Math.max(0, ...reportsTo(name).map((l) => 1 + height(l.name)));
const below = (name) => reportsTo(name).flatMap((l) => [l.name, ...below(l.name)]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const goneOf = () => team().was.leads.filter((l) => !memberOf(l.name));
const changesIn = (d) => [...['director', 'archivist'].filter((n) => !same(d[n], d.was[n])), ...d.leads.filter((l) => !same(l, memberOf(l.name, d.was))).map((l) => l.name), ...d.was.leads.filter((l) => !memberOf(l.name, d)).map((l) => l.name)];
const nameIn = (name) => (name === 'director' ? (team().fresh ? setup.name.trim() || t('主 agent') : here().name) : word(memberOf(name)?.title ?? '') || t('新成员'));

function pictureOf(name, big) {
  if (name === 'director') return `<span class="ring${!team().fresh && here().waiting ? ' need' : ''}">${RING}</span>`;
  const agent = !team().fresh && agentByName(name);
  if (agent) return face(lookOf(agent), big);
  if (isHead(name)) return face({ src: faceFile(FACES.at(-1)) }, big);
  const all = [...new Set([...(team().fresh ? [] : state.leadsEver), ...team().leads.map((l) => l.name)])];
  return face({ src: faceFile(FACES[Math.max(0, all.indexOf(name)) % (FACES.length - 1)]) }, big);
}

// what can carry a member of the team: the vendors whose tool can go on with a session, and what is in use already
const standing = (now) => (state ?? setup.basics).subscriptions.filter((s) => s.id === now || (s.use !== 'off' && (state ?? setup.basics).runtimes[s.vendor].standing));
// The main agent may have none of its own (null): then it takes the first on the list that can carry it.
const leading = () => (state ?? setup.basics).subscriptions.filter((s) => s.leads && s.use === 'full');
const itsOwn = (p) => p.runtime ?? leading()[0]?.id ?? (state ?? setup.basics).subscriptions[0].id;
const mainChoices = (now) => [['', t('自动（{name}）', { name: subName(itsOwn({ runtime: null })) })], ...(state ?? setup.basics).subscriptions.filter((s) => s.id === now || (s.leads && s.use === 'full')).map((s) => [s.id, s.name])];
const runtimeOf = (p) => (state ?? setup.basics).runtimes[subscription(itsOwn(p))?.vendor ?? p.runtime];
const accountOf = (p) => (state ?? setup.basics).subscriptions.find((s) => s.id === itsOwn(p));
const runsOn = (p) => `${subName(itsOwn(p))} · ${modelText(accountOf(p), p.model, p.effort)}`;

function rowsHtml() {
  const all = team();
  const row = (name, depth) => {
    const p = memberOf(name);
    const was = beforeOf(name);
    const tag = all.fresh ? '' : !was ? `<i>${t('新增')}</i>` : same(p, was) ? '' : `<i>${t('已修改')}</i>`;
    const agent = !all.fresh && agentByName(name);
    const more = name !== 'archivist' && depth + 1 < all.maxLevels;
    return `<div class="s-line who" style="--d:${depth}"><button type="button" data-do="member" data-v="${esc(name)}"${p.intro ? ` title="${esc(word(p.intro))}"` : ''}>${pictureOf(name)}<span class="t"><b>${esc(nameIn(name))}${tag}</b><small>${esc(runsOn(p))}</small></span>${all.fresh ? '' : `<time>${!agent ? '' : agent.status === 'running' ? t('运行中') : esc(restOf(agent)) || t('空闲')}</time>`}</button>${more ? `<button type="button" class="plus" data-do="add-member" data-v="${esc(name)}" title="${t('添加下级')}" aria-label="${esc(`${nameIn(name)}: ${t('添加下级')}`)}">${ic('plus')}</button>` : '<span class="plus"></span>'}</div>`;
  };
  const walk = (name, depth) => row(name, depth) + reportsTo(name).map((l) => walk(l.name, depth + 1)).join('');
  const gone = goneOf().map((l) => `<div class="s-line gone">${pictureOf(l.name)}<span class="t"><b>${esc(word(l.title))}</b><small>${t('将被移除')}</small></span>${btn('bring-back', t('恢复'), l.name)}</div>`).join('');
  return walk('director', 0) + row('archivist', 0) + gone;
}
const templatesHtml = () => `<h2>${t('团队模板')}</h2>${team().templates.map((x) => setting(esc(LANG === 'en' ? x.en.name : x.name), btn('template', t('使用'), x.id), esc(x.leads.map((l) => (LANG === 'en' && l.en?.title) || l.title).join(COMMA)))).join('')}`;
function saveHtml() {
  const n = changesIn(team()).length;
  return n ? `<div class="s-save"><span>${t('{n} 名成员有未应用的修改', { n })}</span>${btn('drop-team', t('放弃'))}${btn('plan', t('预览影响'), '', 'main')}</div>` : '';
}

PAGES.members = {
  title: () => t('成员'),
  open() {
    if (drafts[project]) drafts[project].member = null;
    plan = null;
  },
  async load() {
    const asked = project;
    if (drafts[asked] && changesIn(drafts[asked]).length) return; // what has been changed stays
    const { templates, maxLevels, jobs, review, ...now } = await api(inProject('/org'));
    usual = { project: asked, jobs, review };
    drafts[asked] = { ...structuredClone(now), was: now, templates, maxLevels, member: drafts[asked]?.member ?? null };
  },
  html() {
    if (!team()) return heading(t('成员')) + none(t('正在读取…'));
    if (plan) return planHtml();
    if (team().member) return memberHtml(team().member);
    return heading(t('成员')) + rowsHtml() + reviewHtml() + templatesHtml() + saveHtml();
  },
};

// ---- one member ----
// what a form shows of a text; only what has really been rewritten replaces the original
const shown = (v) => (Array.isArray(v) ? v.map(word).join('\n') : word(v ?? ''));
function rewritten(old, typed) {
  if (old !== undefined && typed.trim() === shown(old).trim()) return old;
  return Array.isArray(old) ? typed.split('\n').map((x) => x.trim()).filter(Boolean) : typed;
}
function memberHtml(name) {
  const p = memberOf(name);
  const lead = !isHead(name);
  const agent = !team().fresh && agentByName(name);
  const rt = runtimeOf(p);
  const account = accountOf(p);
  const offers = account.models.filter((m) => !m.old || m === modelOf(account, p.model)).map((m) => [m === modelOf(account, p.model) && p.model ? p.model : m.id, esc(m.label)]);
  const models = [['', esc(usualText(modelOf(account)?.label))], ...(offers.length ? offers : rt.models.map((x) => [x, x]))];
  const mine = [name, ...below(name)];
  const bosses = lead && ['director', ...team().leads.map((l) => l.name)].filter((n) => !mine.includes(n) && levelOf(n) + 1 + height(name) <= team().maxLevels);
  const field = (key, label, control) => `<label>${label}${control(`m:${key}`, shown(p[key]))}</label>`;
  return `<button type="button" class="back" data-do="member" data-v="">‹ ${team().fresh ? t('团队') : t('成员')}</button>`
    + heading(esc(nameIn(name)), lead ? btn('remove-member', t('移除成员'), name) : '')
    + (name === 'director' ? '' : agent ? portraitHtml(agent) : pictureOf(name, 'big'))
    + `<h2>${t('运行')}</h2>${setting(t('订阅'), menu('m-runtime', name === 'director' ? mainChoices(p.runtime) : standing(p.runtime).map((s) => [s.id, s.name]), p.runtime ?? '', t('订阅')))}
      ${setting(t('模型'), menu('m-model', models, p.model ?? '', t('模型'), t('其他模型名称')))}
      ${setting(t('思考强度'), pickOne('m-effort', [['', esc(usualText(modelOf(account, p.model)?.effort))], ...rt.efforts.map((x) => [x, x])], p.effort ?? '', t('思考强度')))}`
    + (!lead ? '' : `
      ${setting(t('上级'), menu('m-boss', bosses.map((n) => [n, nameIn(n)]), p.reports_to, t('上级')))}
      ${(team().fresh ? setup.access : state.permissions.access) !== 'listed' ? '' : setting(t('访问网络'), pickOne('m-network', [['', t('不允许')], ['yes', t('允许')]], p.allow_network ? 'yes' : '', t('访问网络')), p.allow_network ? t('网页可能包含误导 agent 的指令。') : '')}
      ${setting(t('同时运行的临时 agent'), pickOne('m-workers', [0, 1, 2, 3, 4, 5].map((n) => [n, n]), p.max_workers, t('同时运行的临时 agent')))}`) + jobsHtml(name) + (!lead ? '' : `
      <h2>${t('分工')}</h2><div class="s-form">
        ${field('title', t('名称'), (b, v) => input(b, v, t('例如：测试'), t('名称'), 'maxlength="40"'))}
        ${field('intro', t('简介'), (b, v) => input(b, v, '', t('简介'), 'maxlength="300"'))}
        ${field('duties', t('职责'), (b, v) => area(b, v, 4, t('每行一条'), t('职责')))}
        ${field('owns', t('负责的文件'), (b, v) => area(b, v, 3, 'src/web/**', t('负责的文件')))}
        ${field('notes', t('补充要求'), (b, v) => area(b, v, 4, '', t('补充要求')))}</div>`)
    + (agent ? historyHtml(agent) : '') + (team().fresh ? '' : saveHtml());
}
// What does the work that is handed on, by the order of the subscriptions and as this member's entry says.
const jobText = (u) => `<span class="many">${esc(`${subName(u.runtime)} · ${modelText(subscription(u.runtime), u.model, u.effort)}`)}</span>`;
const jobsOf = () => (!team().fresh && usual?.project === project ? usual : null);
const jobsHtml = (name) => part(t('临时 agent'), (jobsOf()?.jobs[name] ?? []).map((u) => {
  const s = subscription(u.runtime);
  const hard = u.hard && modelText(s, u.hard.model, u.hard.effort);
  return setting(KINDS[u.kind](), jobText(u), hard && hard !== modelText(s, u.model, u.effort) ? esc(t('困难任务使用 {model}', { model: hard })) : '');
}));
const reviewHtml = () => (jobsOf()?.review ? part(t('上线前'), [setting(t('交叉审查'), jobText(jobsOf().review))]) : '');
// an uploaded photo: as it is, or a cartoon after it
function photoHtml() {
  const busy = cartoon === 'busy';
  const made = cartoon && !busy;
  const look = (v, src, label) => `<button type="button" data-do="pick-look" data-v="${v}" ${pressed(picked === v)}><img src="${esc(src)}" alt="">${label}</button>`;
  return `<div class="s-face">${face({ src: picked === 'cartoon' ? cartoon : photo.src }, busy ? 'big turns' : 'big')}<div>
    ${made ? `<div class="looks" role="group" aria-label="${t('头像')}">${look('cartoon', cartoon, t('卡通'))}${look('photo', photo.src, t('照片'))}</div>` : ''}
    <div class="s-mix">${made ? `${btn('use-look', t('使用'), '', 'main')}${btn('cartoon', t('重新生成'))}`
      : `<button type="button" class="btn main" data-do="cartoon" data-v=""${busy ? ' disabled' : ''}>${busy ? t('正在生成…') : t('生成卡通头像')}</button>${btn('use-look', t('直接使用照片'))}`}${btn('drop-photo', t('取消'), '', 'quiet')}</div>
    ${made ? '' : `<p>${busy ? t('约需 1 分钟，可以离开此页') : t('照片会发送给生成图片的服务商，计入订阅用量')}</p>`}</div></div>`;
}
function portraitHtml(agent) {
  if (photo) return photoHtml();
  const own = state.avatars[agent.id];
  const now = own?.spec.kind === 'face' ? own.spec.face : own ? '' : faceOf(agent.role, agent.name);
  const busy = drawn === 'busy';
  return `<div class="s-face">${drawn && !busy ? face({ src: drawn.preview, bg: drawn.spec.bg, drawn: true }, 'big') : pictureOf(agent.name, 'big')}<div>
    <div class="faces">${FACES.map((id, i) => `<button type="button" data-do="face" data-v="${id}" ${pressed(id === now)} aria-label="${t('头像 {n}', { n: i + 1 })}"><img src="${faceFile(id)}" alt=""></button>`).join('')}</div>
    ${drawn && !busy ? `<div class="s-mix">${btn('use-drawn', t('使用'), '', 'main')}${btn('draw', t('重新生成'))}${btn('drop-drawn', t('取消'), '', 'quiet')}</div>`
      : `<div class="s-mix">${input('wish', wish, t('描述要生成的头像'), t('描述要生成的头像'), 'maxlength="300" data-enter="draw"')}<button type="button" class="btn" data-do="draw" data-v="" title="${t('约需 10 秒，计入订阅用量')}"${busy ? ' disabled' : ''}>${busy ? t('正在生成…') : t('生成')}</button><label class="btn">${t('上传图片')}<input type="file" accept="image/*" data-file="portrait" aria-label="${t('上传图片')}"></label></div>`}</div></div>`;
}
const RUN = { running: () => t('运行中'), ok: () => t('已完成'), error: () => t('出错'), killed: () => t('已中断') };
const reasonText = (r) => {
  const message = /^message #(\d+)$/.exec(r);
  return message ? t('消息 #{n}', { n: message[1] }) : r === 'resume after coordinator restart' ? t('重启后继续') : r;
};
function historyHtml(agent) {
  const info = agentInfo?.id === agent.id ? agentInfo : null;
  const run = (r) => folded(`run-${r.id}`, `<span class="t"><b>${esc((r.reasons ?? []).map(reasonText).join('; ') || t('运行'))}</b></span><span${r.status === 'error' ? ' class="s-bad"' : ''}>${(RUN[r.status] ?? (() => esc(r.status)))()}</span>${r.cost_usd == null ? '' : `<code style="width:56px">$${Number(r.cost_usd).toFixed(2)}</code>`}<time>${when(r.started_at)}</time>`, () => `${r.error ? `<p class="bad">${esc(r.error)}</p>` : ''}${logs.html(`run-${r.id}`)}`);
  const who = (n) => (n ? titleOf(agentByName(n)) || n : t('系统'));
  const mail = (m) => folded(`mail-${m.id}`, `<span class="t"><b>${esc(m.body)}</b></span><span>${esc(who(m.from_name))} → ${esc(who(m.to_name))}</span><time>${when(m.created_at)}</time>`, () => `<div class="md">${md(m.body)}</div>`);
  return `<h2>${t('运行记录')}</h2><div class="s-mix">${input('wake-reason', wakeReason, t('运行原因，可留空'), t('运行原因'), 'data-enter="wake"')}${btn('wake', t('立即运行'))}</div>${!info ? none(t('正在读取…')) : info.runs.map(run).join('') || none(t('暂无运行记录'))}
    <h2>${t('消息')}</h2>${!info ? none(t('正在读取…')) : info.messages.map(mail).join('') || none(t('暂无消息'))}`;
}
async function loadAgent() {
  const agent = team()?.member && !team().fresh && agentByName(team().member);
  if (!agent) return;
  const { runs, messages } = await api(`/agents/${agent.id}`);
  agentInfo = { id: agent.id, runs, messages };
}

DO.member = (name) => {
  team().member = name || null;
  drawn = photo = cartoon = null;
  watching++;
  wish = wakeReason = '';
  Settings.top();
  return name ? Promise.all([loadAgent(), loadCartoon()]) : undefined;
};
BIND.m = (v, key) => {
  const p = memberOf(team().member);
  const old = beforeOf(team().member)?.[key] ?? (Array.isArray(p[key]) ? [] : undefined);
  p[key] = rewritten(old, v);
};
const editing = () => memberOf(team().member);
DO['m-runtime'] = (id) => {
  const p = editing();
  const before = runtimeOf(p);
  p.runtime = id || null;
  if (runtimeOf(p) !== before) Object.assign(p, { model: null, effort: null }); // another vendor has other models
};
DO['m-model'] = (v) => void (editing().model = v || null);
DO['m-effort'] = (v) => void (editing().effort = v || null);
DO['m-boss'] = (v) => void (editing().reports_to = v);
DO['m-network'] = (v) => void (editing().allow_network = Boolean(v));
DO['m-workers'] = (v) => void (editing().max_workers = Number(v));

// The name that goes into branch names is made here; nobody has to think of one.
function freeName() {
  const taken = [...team().leads, ...team().was.leads].map((l) => l.name);
  for (let n = team().leads.length + 1; ; n++) if (!taken.includes(`lead-${n}`)) return `lead-${n}`;
}
DO['add-member'] = (boss) => {
  const like = reportsTo(boss)[0] ?? (boss === 'director' ? team().leads[0] : memberOf(boss)) ?? team().archivist;
  const p = { name: freeName(), title: '', reports_to: boss, intro: '', duties: [], owns: [], notes: '', allow_network: false, max_workers: 2, runtime: like.runtime ?? team().archivist.runtime, model: like.model, effort: like.effort };
  team().leads.push(p);
  team().member = p.name;
  Settings.top();
  setTimeout(() => $('[data-bind="m:title"]')?.focus());
};
DO['remove-member'] = (name) => {
  const { reports_to } = memberOf(name);
  for (const l of reportsTo(name)) l.reports_to = reports_to;
  team().leads = team().leads.filter((l) => l.name !== name);
  team().member = null;
  Settings.top();
};
DO['bring-back'] = (name) => {
  const p = structuredClone(beforeOf(name));
  if (!memberOf(p.reports_to)) p.reports_to = 'director';
  const place = (n) => team().was.leads.findIndex((l) => l.name === n);
  team().leads.splice(team().leads.findIndex((l) => place(l.name) > place(name)) >>> 0, 0, p);
};
// An English team gets its English texts for good; for a team that exists, the language of the page decides.
const inLanguage = ({ en, ...p }, language) => (language === 'en' ? { ...p, ...en } : { ...p, en });
DO.template = (id) => {
  const all = team();
  const runtime = all.fresh ? all.archivist.runtime : (standing().find((s) => s.use === 'full') ?? standing()[0]).id;
  all.leads = all.templates.find((x) => x.id === id).leads.map((l) => (beforeOf(l.name) ? { ...structuredClone(beforeOf(l.name)), reports_to: l.reports_to } : { ...inLanguage(structuredClone(l), all.language ?? LANG), runtime }));
  Settings.top();
};
DO['drop-team'] = () => {
  if (!confirm(t('放弃未应用的修改？'))) return;
  delete drafts[project];
  return PAGES.members.load();
};
window.addEventListener('beforeunload', (e) => Object.values(drafts).some((d) => changesIn(d).length) && e.preventDefault());

// ---- portraits: they are only looks, so they change at once ----
const saveLook = async (look) => {
  const agent = agentByName(team().member);
  await api(`/agents/${agent.id}/avatar`, look);
  drawn = photo = cartoon = null;
  watching++;
  toast(t('头像已更新'));
  await refresh();
};
DO.face = (id) => saveLook({ spec: id === faceOf(agentByName(team().member).role, team().member) ? null : { kind: 'face', face: id } });
BIND.wish = (v) => (wish = v);
// a square; in a tall picture the face is usually near the top
const square = ({ naturalWidth: w, naturalHeight: h }) => {
  const side = Math.min(w, h);
  return { from: [(w - side) / 2, (h - side) * 0.2, side, side], to: [320, 320] };
};
const asJpeg = async (file, plan) => (await drawImage(file, plan)).toDataURL('image/jpeg', 0.88);
const dataOf = (src) => src.split(',')[1];
const fileOf = (data) => new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]);
const photoOf = async (file) => ({ src: await asJpeg(file, square), full: dataOf(await asJpeg(file, fit(1024))) });
DO.portrait = async (file) => {
  const it = await photoOf(file);
  [photo, cartoon, picked] = [it, null, 'photo'];
};
DO['pick-look'] = (v) => void (picked = v);
DO['use-look'] = () => saveLook({ spec: { kind: 'image', shirt: '#4d7fd6', bg: '#d5d9e0' }, image: dataOf(picked === 'cartoon' ? cartoon : photo.src) });
const portraitAt = () => `/agents/${agentByName(team().member).id}/avatar/portrait`;
DO['drop-photo'] = async () => {
  photo = cartoon = null;
  watching++;
  await api(portraitAt(), { drop: true });
};
DO.cartoon = async () => {
  [cartoon, picked] = ['busy', 'photo'];
  const mine = ++watching;
  try {
    await api(portraitAt(), { photo: photo.full });
  } catch (e) {
    if (mine === watching) cartoon = null;
    throw e;
  }
  void attempt(() => awaitCartoon(portraitAt()));
};
// Asks every two seconds. The coordinator goes on without us, so a phone may sleep meanwhile.
async function awaitCartoon(at) {
  const mine = watching;
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    if (mine !== watching) return;
    const now = await api(at).catch(() => ({ state: 'busy' })); // no connection just now
    if (mine !== watching) return;
    if (now.state !== 'busy') return void (await showCartoon(at, now, mine));
  }
}
async function showCartoon(at, { state: how, picture: data, error }, mine) {
  const src = how === 'done' ? await asJpeg(fileOf(data), square) : null;
  if (mine !== watching) return;
  [cartoon, picked] = [src, src ? 'cartoon' : 'photo'];
  Settings.draw(true);
  if (src) return;
  toast(serverText(error, word) || t('生成失败，请重试'));
  await api(at, { drop: true });
}
// what was begun before the page was closed
async function loadCartoon() {
  const { member } = team();
  if (team().fresh || member === 'director' || !agentByName(member)) return;
  const [at, mine] = [portraitAt(), watching];
  const { photo: data, ...now } = await api(`${at}?photo`);
  const it = data && (await photoOf(fileOf(data)));
  if (!it || mine !== watching) return;
  [photo, cartoon, picked] = [it, now.state === 'busy' ? 'busy' : null, 'photo'];
  if (now.state === 'busy') void attempt(() => awaitCartoon(at));
  else await showCartoon(at, now, mine);
}
// The model answers with an SVG. It only ever becomes a picture: as an image it can run nothing and load nothing.
DO.draw = async () => {
  if (!wish.trim()) return toast(t('请描述要生成的头像'));
  if (drawn === 'busy') return;
  const name = team().member;
  drawn = 'busy';
  Settings.draw(true);
  let made = null;
  try {
    const { svg, spec } = await api(`/agents/${agentByName(name).id}/avatar/draw`, { wish: wish.trim() });
    const canvas = await drawImage(new Blob([svg], { type: 'image/svg+xml' }), (img) => ({ from: [0, 0, img.naturalWidth, img.naturalHeight], to: [320, 420] }), null)
      .catch(() => { throw new Error(t('生成失败，请重试')); });
    const preview = canvas.toDataURL('image/png');
    made = { spec, image: preview.split(',')[1], preview };
  } finally {
    if (team()?.member === name) drawn = made;
  }
};
DO['use-drawn'] = () => saveLook({ spec: drawn.spec, image: drawn.image });
DO['drop-drawn'] = () => void (drawn = null);

BIND['wake-reason'] = (v) => (wakeReason = v);
DO.wake = async () => {
  await api(`/agents/${agentByName(team().member).id}/wake`, { reason: wakeReason.trim() });
  wakeReason = '';
  toast(t('已加入队列'));
};

// ---- what the draft would mean ----
const EFFECTS = {
  joins: (e) => [t('新增“{who}”，上级为“{boss}”。分配任务后才产生用量。', { who: word(e.title), boss: bossName(e.boss) }), e.back ? t('沿用同名成员以前的记录，代码从新分支开始。') : ''],
  moves: (e) => [
    t('“{who}”的上级由“{from}”改为“{to}”。', { who: word(e.title), from: bossName(e.from), to: bossName(e.to) }),
    e.tasks ? t('{n} 个进行中的任务由新上级审阅。', { n: e.tasks }) : '',
    e.cards ? t('{n} 项待原上级处理的决策改由新上级处理。', { n: e.cards }) : '',
    e.commits ? t(e.top ? '{n} 个提交转到 main 上；原上级未发布的代码不会随之发布。' : '{n} 个提交转到新上级的分支上。', { n: e.commits }) : '',
  ],
  renamed: (e) => [t('“{from}”更名为“{to}”。', { from: word(e.from), to: word(e.to) })],
  runs: (e) => [t('“{who}”从下次运行起使用新的运行设置。', { who: e.name === 'director' ? here().name : word(e.title) }), e.account ? t('更换订阅后开启新会话，并交接未完成的工作。') : ''],
  network: (e) => [t(e.on ? '“{who}”可以访问网络。网页可能包含误导 agent 的指令。' : '“{who}”不能再访问网络。', { who: word(e.title) })],
  role: (e) => [t('“{who}”的职责已修改，下次运行开启新会话。', { who: word(e.title) })],
  text: (e) => [t('“{who}”的介绍已修改，不影响运行。', { who: word(e.title) })],
  deeper: (e) => [t('团队变为 {n} 层，每个任务的用量和耗时都会增加。', { n: e.levels })],
  wide: (e) => [t('“{who}”有 {n} 名直接下级，建议不超过 6 名。', { who: e.name === 'director' ? here().name : word(e.title), n: e.n })],
  queue: (e) => [t('最多 {n} 名成员同时运行，其余排队。', { n: e.max })],
};
const bossName = (title) => (title === team().director.title || title === team().was.director.title ? here().name : word(title));
const isWarning = (e) => ['deeper', 'wide'].includes(e.kind) || (e.kind === 'network' && e.on);
const DROP = ' drop'; // no internal name starts with a space
const proposal = (heirs = {}) => ({ rev: team().rev, director: team().director, archivist: team().archivist, leads: team().leads, heirs });
DO.plan = async () => {
  if (team().leads.some((l) => !l.title.trim())) return toast(t('请填写成员名称'));
  plan = { ...(await api(inProject('/org/plan'), proposal())), heirs: {} };
  Settings.top();
};
DO.unplan = () => void (plan = null);
DO.heir = (to, name) => void (plan.heirs[name] = to);
function planHtml() {
  const line = (texts, warn) => `<li${warn ? ' class="warn"' : ''}>${texts.filter(Boolean).map((x, i) => (i ? `<small>${esc(x)}</small>` : esc(x))).join('')}</li>`;
  const leaves = (l) => {
    const facts = [
      l.running && t('正在运行的步骤会停止。'),
      l.workers && t('{n} 个临时 agent 会停止。', { n: l.workers }),
      l.dirty && t('未提交的改动先保存为一个提交。'),
      l.commits && t('{n} 个未合并的提交保留在本地分支。', { n: l.commits }),
      l.cards.length && t('撤回 {n} 项决策：{cards}', { n: l.cards.length, cards: l.cards.map((c) => c.title).join(COMMA) }),
      l.tasks.length && t('未完成的任务：{tasks}', { tasks: l.tasks.map((x) => x.title).join(COMMA) }),
    ].filter(Boolean);
    const heirs = [...l.heirs.map((h) => [h.name, word(h.title)]), [DROP, t('不转交，任务取消，代码保留')]];
    return `<li>${esc(t('移除“{who}”。已完成的工作和记录保留。', { who: word(l.title) }))}${facts.map((x) => `<small>${esc(x)}</small>`).join('')}${l.asks ? `<small>${t('未完成的工作转交给')}</small>${menu(`heir:${l.name}`, heirs, plan.heirs[l.name] ?? t('请选择'), t('接手的成员'))}` : ''}</li>`;
  };
  const back = `<button type="button" class="back" data-do="unplan" data-v="">‹ ${t('成员')}</button>`;
  if (plan.problems.length) return back + heading(t('需要修改后才能应用')) + `<ul class="s-list">${plan.problems.map((p) => line([serverText(p, word)], true)).join('')}</ul><div class="s-end">${btn('unplan', t('返回修改'), '', 'main')}</div>`;
  const ready = plan.leaving.every((l) => !l.asks || plan.heirs[l.name]);
  return back + heading(t('预览影响')) + `<ul class="s-list">${plan.leaving.map(leaves).join('')}${plan.effects.map((e) => line(EFFECTS[e.kind]?.(e) ?? [e.kind], isWarning(e))).join('')}</ul><div class="s-end">${btn('unplan', t('返回修改'))}<button type="button" class="btn main" data-do="apply" data-v=""${ready ? '' : ' disabled'}>${t('应用')}</button></div>`;
}
DO.apply = async () => {
  const heirs = Object.fromEntries(Object.entries(plan.heirs).map(([k, v]) => [k, v === DROP ? null : v]));
  await api(inProject('/org'), proposal(heirs));
  plan = null;
  delete drafts[project];
  await Promise.all([PAGES.members.load(), refresh()]);
  toast(t('已应用'));
};
