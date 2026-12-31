'use strict';

// ---- the user's skills: on the left which ones there are and how many fit, on the right the one that is open ----
let skillSet = null; // the server's answer: { room, projects, skills, removed, own }
let skillOpen = null; // the id of the one on the right
let skillFull = null; // what only the open one has: { id, version, files } and, a moment later, { found, needed }: tasks to compare it with
let skillFile = 'SKILL.md';
let skillText = null; // its SKILL.md while it is edited
let skillNew = null; // what is being added: { project, out, link, busy, error, choose, found, it: what the check has said }
let skillSide = ''; // on the right instead of a skill: 'new', 'removed', 'own'
let ownOpen = ''; // the one of a tool's own that is on the right: 'vendor/name'
let ownText = null; // { key, text }: its instructions; null for text: the tool keeps them to itself
const ownAll = new Set(); // the tools whose whole list is shown
let skillNear = false; // on a phone the right side takes the place of the list

const MAX_PACK = { files: 300, bytes: 8 * 1024 * 1024 };
const skillAt = (id) => skillSet.skills.find((s) => s.id === Number(id));
const skillsIn = (at) => skillSet.skills.filter((s) => (s.project ?? '') === at);
const skillPlaces = () => [['', t('全部项目')], ...skillSet.projects.map((p) => [p.id, p.name])];
const placeName = (at) => skillPlaces().find(([id]) => id === (at ?? ''))?.[1] ?? at;
const roomIn = (at) => (at ? skillSet.room.project : skillSet.room.all);
const isFull = (at) => skillsIn(at).length >= roomIn(at);
const fullText = (at) => t('“{where}”已满 {n}/{n}', { where: placeName(at), n: roomIn(at) });
const kb = (n) => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1000).toFixed(1)} KB` : `${(n / 1e6).toFixed(1)} MB`);
const usesOf = (s) => s.uses.reduce((n, u) => n + u.n, 0);
const noBetter = (what) => (what === 'same' ? t('不用它，结果一样') : t('不用它，结果更好'));
const whyText = ({ why }) => (!why ? '' : why.what === 'idle' ? t('{n} 天未使用', { n: why.days }) : noBetter(why.what));
const thousands = (n) => (n < 1000 ? n : `${(n / 1000).toFixed(1)}K`);

async function loadSkills() {
  skillSet = await api('/skills');
  if (!skillAt(skillOpen)) [skillOpen, skillText] = [skillSet.skills[0]?.id ?? null, null];
  if ((skillSide === 'removed' && !skillSet.removed.length) || (skillSide === 'own' && !ownAt(ownOpen))) skillSide = '';
}
async function openedSkill() {
  const id = skillOpen;
  if (!id) return;
  const it = await api(`/skills/${id}`);
  if (id !== skillOpen) return;
  skillFull = it;
  if (!it.files.some((f) => f.path === skillFile)) skillFile = 'SKILL.md';
  attempt(async () => {
    const tasks = await api(`/skills/${id}/tasks`);
    if (skillFull !== it) return;
    Object.assign(it, tasks);
    Settings.draw();
  });
}

// Whether what has been typed into a SKILL.md may go; true if there is nothing to lose.
const letsGo = () => skillText === null || skillText === skillFull?.files.find((f) => f.path === 'SKILL.md')?.text || confirm(t('放弃未应用的修改？'));

// ---- the list ----
const skillRow = (s) => `<button type="button" class="k-row" draggable="true" data-do="skill" data-v="${s.id}" aria-current="${!skillSide && s.id === skillOpen}"><b${s.enabled ? '' : ' class="off"'}>${esc(s.name)}${s.why ? '<i class="mark"></i>' : ''}</b><span>${s.enabled ? usesOf(s) : t('停用')}</span><small>${esc(whyText(s) || s.description)}</small></button>`;
const skillList = () => skillPlaces().map(([at, name]) => `<section data-at="${esc(at)}"><h2>${esc(name)}<i>${skillsIn(at).length}/${roomIn(at)}</i></h2>${skillsIn(at).map(skillRow).join('')}</section>`).join('') + skillSet.own.map(ownList).join('');

// ---- the open one ----
const placePick = (act, at) => pickOne(act, skillPlaces().map(([id, name]) => [id, `${esc(name)} <i>${skillsIn(id).length}/${roomIn(id)}</i>`]), at ?? '', t('用于'));
const runningHtml = (r) => `<span>${r.done ? `${t('对照中')} <code>${r.done}/${r.of}</code>` : t('对照已排队，额度空闲时运行')}</span>${r.done ? bar(r.done / r.of) : ''}`;
function triesHtml(r) {
  const marks = (n, kind) => `<i class="${kind}"></i>`.repeat(n);
  return `<span class="tries" aria-hidden="true">${marks(r.tally.better, 'g')}${marks(r.tally.same, 's')}${marks(r.tally.worse, 'w')}</span><span>${t('更好 {better} · 一样 {same} · 更差 {worse}', r.tally)}</span>${r.unread ? `<span>${t('{n} 次没有打开', { n: r.unread })}</span>` : ''}`;
}
function trialHtml(s) {
  const { trial: r } = s;
  const known = skillFull?.id === s.id && skillFull.needed;
  const enough = known && skillFull.found >= known;
  const again = enough ? btn('try-skill', t('对照一次'), s.id) : '';
  if (r?.status === 'open') return `<div class="k-ev">${runningHtml(r)}${btn('stop-trial', t('取消'), s.id, 'quiet')}</div>`;
  if (r?.status === 'done') {
    if (s.why && s.why.what !== 'idle') return asksHtml(s, triesHtml(r));
    return `${s.why ? asksHtml(s) : ''}<div class="k-ev">${triesHtml(r)}<time>${[r.model, dayName(r.at)].filter(Boolean).map(esc).join(' · ')}</time></div>`;
  }
  const state = r?.status === 'failed' ? `<span>${esc(t('对照失败：{error}', r))}</span>` : `<span>${t('未对照')}</span>`;
  const few = known && !enough ? `<span>${t('适用的已完成任务')} <code>${skillFull.found}/${known}</code></span>` : '';
  return `${s.why ? asksHtml(s) : ''}<div class="k-ev">${state}${few}${again}</div>`;
}
const asksHtml = (s, more = '') => `<div class="k-ev need"><b>${whyText(s)}</b>${more}<span class="k-acts">${btn('drop-skill', t('移除'), s.id, 'main')}${btn('keep-skill', t('保留'), s.id)}</span></div>`;
function skillPane(s) {
  const full = skillFull?.id === s.id ? skillFull : null;
  const file = full?.files.find((f) => f.path === skillFile);
  const editing = skillText !== null;
  const facts = [
    t('{n} 次', { n: usesOf(s) }), ...(s.uses.length > 1 ? s.uses.map((u) => `${placeName(u.project)} ${u.n}`) : []), s.last && t('最近 {day}', { day: dayName(s.last) }),
  ].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join('');
  const from = /^https:/.test(s.source) ? `<a href="${esc(s.source)}" target="_blank" rel="noopener">${esc(s.source.replace('https://', ''))}</a>` : esc(s.source);
  const content = !file ? none(t('正在读取…')) : editing ? `<textarea data-bind="skill-text" aria-label="SKILL.md" spellcheck="false">${esc(skillText)}</textarea>`
    : file.text === null ? none(t('无法在这里显示')) : /\.(md|markdown)$/i.test(file.path) ? `<div class="md">${md(file.text.replace(/^\ufeff?---\r?\n[\s\S]*?\r?\n---[^\n]*\n?/, ''))}</div>` : codeHtml(file.text, file.path.split('.').at(-1));
  return `<div class="k-top"><h2>${esc(s.name)}</h2><span class="k-acts">${editing ? btn('save-skill', t('保存'), s.id, 'main') + btn('edit-skill', t('取消'), '', 'quiet') : `${file?.path === 'SKILL.md' ? btn('edit-skill', t('编辑'), s.id) : ''}${s.why ? '' : btn('drop-skill', t('移除'), s.id, 'quiet')}`}</span></div>
    <p>${esc(s.description)}</p>
    <div class="k-set">${placePick('move-skill', s.project)}${pickOne('switch-skill', [['on', t('启用')], ['off', t('停用')]], s.enabled ? 'on' : 'off', t('状态'))}</div>
    <p class="k-facts">${facts}${from ? `<span>${from}</span>` : ''}</p>
    ${trialHtml(s)}
    ${full?.files.length > 1 && !editing ? pickOne('skill-file', full.files.map((f) => [f.path, `${esc(f.path)} <i>${kb(f.size)}</i>`]), skillFile, t('文件')) : ''}
    ${content}`;
}

// ---- adding one ----
function newPane() {
  const n = skillNew;
  if (n.it) return checkedPane(n, n.it);
  const found = (n.found ?? []).filter((f) => !skillSet.skills.some((s) => s.name === f.name && (s.project === null || s.project === f.project)));
  return `<div class="k-drop"><span>${t('拖入文件夹或 SKILL.md')}</span><span class="k-acts"><label class="btn">${t('选择文件夹')}<input type="file" data-pack webkitdirectory></label><label class="btn">${t('选择文件')}<input type="file" data-pack accept=".md"></label></span></div>
    <div class="s-mix">${input('skill-link', n.link, t('GitHub 链接'), t('GitHub 链接'), 'data-enter="read-link" spellcheck="false"')}${btn('read-link', t('检查'))}</div>
    ${n.busy ? `<p class="s-note" role="status">${t('正在读取…')}</p>` : n.error ? `<p role="alert">${esc(n.error)}</p>` : ''}
    ${part(t('选择一个'), (n.choose ?? []).map((c) => `<div class="s-line"><span class="t"><b>${esc(c.name)}</b></span>${btn('read-one', t('检查'), c.link)}</div>`))}
    ${n.choose ? '' : part(t('本机已有'), found.map((f) => `<div class="s-line"><span class="t"><b>${esc(f.name)}</b><small>${esc(f.place)}</small></span>${btn('read-place', t('检查'), f.place)}</div>`))}
    <div>${btn('shut-skill', t('取消'), '', 'quiet')}</div>`;
}
function checkedPane(n, it) {
  const same = skillSet.skills.filter((s) => s.name === it.name && (s.project === null || !n.project || s.project === n.project));
  const own = same.some((s) => (s.project ?? '') === n.project);
  const swap = !own && isFull(n.project);
  const names = (title, list, none) => `<dt>${title}</dt><dd>${list.length ? list.map((x) => `<code>${esc(x)}</code>`).join('') : none}</dd>`;
  return `<div class="k-top"><h2>${esc(it.name)}</h2></div><p>${esc(it.description)}</p>
    <dl class="k-check"><dt>${t('文件')}</dt><dd><ul>${it.files.map((f) => `<li><code>${esc(f.path)}</code><i>${kb(f.size)}</i></li>`).join('')}</ul></dd>
    ${names(t('可运行的文件'), it.scripts, t('无'))}${names(t('网络地址'), it.hosts, t('无'))}${it.hidden ? `<dt>${t('隐藏字符')}</dt><dd><b>${it.hidden}</b></dd>` : ''}${it.source ? `<dt>${t('来源')}</dt><dd>${esc(it.source)}</dd>` : ''}</dl>
    <h3>${t('用于')}</h3>${placePick('new-place', n.project)}
    ${same.length ? `<p class="s-note">${t('已有同名 skill（{where}），加入后替换', { where: same.map((s) => placeName(s.project)).join(COMMA) })}</p>` : ''}
    ${swap ? `<h3>${t('换下')}</h3>${pickOne('new-out', skillsIn(n.project).map((s) => [s.id, esc(s.name)]), n.out, t('换下'))}` : ''}
    <div class="k-acts"><button type="button" class="btn main" data-do="add-skill" data-v=""${swap && !n.out ? ' disabled' : ''}>${t('加入')}</button>${btn('shut-skill', t('取消'), '', 'quiet')}</div>
    <div class="md k-text">${md(it.text.replace(/^\ufeff?---\r?\n[\s\S]*?\r?\n---[^\n]*\n?/, ''))}</div>`;
}
const removedPane = () => `<div class="k-top"><h2>${t('已移除')}</h2></div><div>${skillSet.removed.map((s) => `<div class="s-line"><span class="t"><b>${esc(s.name)}</b><small>${esc(placeName(s.project))}</small></span><time>${dayName(s.at)}</time>${btn('back-skill', t('恢复'), s.id)}</div>`).join('')}</div>`;

// ---- what the command line tools bring along: all of it is on, one by one it can go for a project ----
const ownOf = (vendor) => skillSet?.own.find((o) => o.vendor === vendor);
const ownAt = (key) => ownOf(key.split('/')[0])?.skills.find((s) => s.name === key.slice(key.indexOf('/') + 1));
const recentOf = (s, project) => s.uses.find((u) => u.project === project)?.recent ?? 0;
function ownList(o) {
  const row = (s) => `<button type="button" class="k-row" data-do="own" data-v="${esc(`${o.vendor}/${s.name}`)}" aria-current="${skillSide === 'own' && ownOpen === `${o.vendor}/${s.name}`}"><b>${esc(s.name)}${tried(s) ? '<i class="mark"></i>' : ''}</b><span>${usesOf(s)}</span>${s.off.length ? `<small>${esc(t('已在“{where}”停用', { where: s.off.map(placeName).join(COMMA) }))}</small>` : ''}</button>`;
  const tried = (s) => s.unneeded.some((u) => u.why !== 'idle');
  const first = (s) => tried(s) || s.off.length || s.uses.length || ownOpen === `${o.vendor}/${s.name}`;
  const all = [...o.skills].sort((a, b) => tried(b) - tried(a) || usesOf(b) - usesOf(a));
  const seen = ownAll.has(o.vendor) ? all : all.filter(first);
  const rest = all.length - seen.length;
  const size = all.reduce((n, s) => n + (s.tokens ?? 0), 0);
  return `<section><h2>${esc(t('{cli} 自带', { cli: o.label }))}<i>${all.length}</i></h2>${size ? `<p class="k-size">${esc(t('每个会话占 {n} token', { n: thousands(size) }))}</p>` : ''}${seen.map(row).join('')}${rest || ownAll.has(o.vendor) ? `<button type="button" class="k-row k-rest" data-do="own-all" data-v="${esc(o.vendor)}" aria-expanded="${ownAll.has(o.vendor)}">${rest ? `<b>${t('未使用 {n}', { n: rest })}${o.skills.some((s) => s.unneeded.length && !first(s)) ? '<i class="mark"></i>' : ''}</b>` : t('收起')}</button>` : ''}</section>`;
}
const ORIGIN = { vendor: () => t('厂商自带'), account: () => t('随账号提供'), user: () => t('本机添加') };
function ownPane(key) {
  const vendor = key.split('/')[0];
  const s = ownAt(key);
  const mine = (p) => skillSet.skills.some((x) => x.name === s.name.split(':').at(-1) && (x.project === null || x.project === p.id)); // counts instead
  const where = (p) => setting(esc(placeName(p.id)), mine(p) ? `<span>${t('使用你添加的同名 skill')}</span>` : pickOne(`own-switch:${p.id}`, [['on', t('启用')], ['off', t('停用')]], s.off.includes(p.id) ? 'off' : 'on', placeName(p.id)), esc(t('近 30 天运行 {n} 轮，使用 {m} 次', { n: s.turns.find((x) => x.project === p.id)?.n ?? 0, m: recentOf(s, p.id) })));
  const triedIn = (project) => s.trials.find((x) => x.project === project);
  const asks = s.unneeded.map(({ project: p, why }) => `<div class="k-ev need"><b>${esc(why === 'idle' ? t('“{where}”近 30 天未使用', { where: placeName(p) }) : `${placeName(p)} · ${noBetter(why)}`)}</b>${why === 'idle' ? '' : triesHtml(triedIn(p))}<span class="k-acts">${btn(`own-switch:${p}`, t('停用'), 'off', 'main')}${btn(`own-switch:${p}`, t('保留'), 'on')}</span></div>`).join('');
  const tried = s.trials.filter((r) => (r.status === 'open' || r.status === 'done') && !s.unneeded.some((u) => u.project === r.project && u.why !== 'idle'))
    .map((r) => `<div class="k-ev"><span>${esc(placeName(r.project))}</span>${r.status === 'open' ? runningHtml(r) + btn('stop-own', t('取消'), r.project, 'quiet') : `${triesHtml(r)}<time>${[r.model, dayName(r.at)].filter(Boolean).map(esc).join(' · ')}</time>`}</div>`).join('');
  const weight = [s.tokens !== null && t('每个会话占 {n} token', { n: thousands(s.tokens) }), s.frees !== null && s.frees <= 0 && (s.frees ? t('停用后反而多占 {n} token', { n: thousands(-s.frees) }) : t('停用后不省上下文'))].filter(Boolean);
  const text = ownText?.key === key ? ownText.text : null;
  return `<div class="k-top"><h2>${esc(s.name)}</h2></div><p>${esc(s.description)}</p>
    <p class="k-facts"><span>${esc(ownOf(vendor).label)}</span><span>${ORIGIN[s.origin]()}</span>${weight.map((x) => `<span>${esc(x)}</span>`).join('')}</p>
    ${asks}${tried}<div class="k-own">${ownOf(vendor).projects.map(where).join('')}</div>
    ${text ? `<div class="md k-text">${md(text.replace(/^\ufeff?---\r?\n[\s\S]*?\r?\n---[^\n]*\n?/, ''))}</div>` : ''}`;
}
DO.own = async (key) => {
  if (!letsGo()) return;
  [skillSide, skillNew, skillText, skillNear, ownOpen] = ['own', null, null, true, key];
  const [vendor, name] = [key.split('/')[0], key.slice(key.indexOf('/') + 1)];
  const { text } = await api(`/skills/own?vendor=${encodeURIComponent(vendor)}&name=${encodeURIComponent(name)}`);
  if (ownOpen === key) ownText = { key, text };
};
DO['stop-own'] = (project) => {
  const at = ownOpen.indexOf('/');
  return changeSkill(() => api('/skills/own/stop', { vendor: ownOpen.slice(0, at), name: ownOpen.slice(at + 1), project }), t('对照已取消'));
};
DO['own-all'] = (vendor) => void (ownAll.delete(vendor) || ownAll.add(vendor));
DO['own-of'] = (vendor) => {
  ownAll.add(vendor);
  Settings.show('skills');
  $(`[data-do="own-all"][data-v="${vendor}"]`)?.closest('section').scrollIntoView({ block: 'start' });
};
// It goes at once only where it has been seen that nobody needs it; else what is known is said first.
DO['own-switch'] = async (to, project) => {
  const s = ownAt(ownOpen);
  const off = to === 'off';
  const asked = s.unneeded.some((u) => u.project === project);
  if (s.off.includes(project) === off && !asked) return;
  const [vendor, where, used] = [ownOpen.split('/')[0], placeName(project), recentOf(s, project)];
  if (off && !asked && !confirm(used ? t('近 30 天在“{where}”使用过 {n} 次，仍要停用 {name}？', { where, n: used, name: s.name }) : t('“{where}”的记录还不够，不能确定用不到 {name}，仍要停用？', { where, name: s.name }))) return;
  const set = (v) => api('/skills/own', { project, vendor, names: [s.name], off: v });
  await changeSkill(() => set(off), off ? t('{name} 已停用', s) : t('{name} 已启用', s), () => set(!off));
};

PAGES.skills = {
  title: () => 'Skill',
  count: () => (skillSet?.skills.some((s) => s.why) || skillSet?.own.some((o) => o.skills.some((s) => s.unneeded.length)) ? '<b class="mark"></b>' : ''),
  open(id) {
    if (id) [skillOpen, skillSide, skillText, skillNear] = [Number(id), '', null, true];
    else skillNear = false;
  },
  async load() {
    await loadSkills();
    Settings.draw();
    await openedSkill();
  },
  // one step back instead of out of the settings
  back() {
    if (!skillNear && !skillSide && skillText === null) return false;
    if (!letsGo()) return true;
    [skillNear, skillSide, skillNew, skillText] = [false, '', null, null];
    return true;
  },
  html() {
    if (!skillSet) return heading('Skill') + none(t('正在读取…'));
    const s = skillAt(skillOpen);
    const pane = skillSide === 'new' ? newPane() : skillSide === 'removed' ? removedPane() : skillSide === 'own' ? ownPane(ownOpen) : s ? skillPane(s) : '';
    const right = `<span class="k-acts">${skillSet.removed.length ? btn('removed-skills', `${t('已移除')} ${skillSet.removed.length}`, '', 'quiet') : ''}${btn('new-skill', t('添加'))}</span>`;
    return `${heading('Skill', right)}<div class="k${skillNear ? ' has' : ''}"><div class="k-list" data-scroll="list">${skillList()}</div><div class="k-pane" data-scroll="${esc(skillSide === 'own' ? ownOpen : `${skillSide || skillOpen}${skillFile}`)}">${btn('shut-skill', t('返回'), '', 'quiet k-back')}${pane}</div></div>`;
  },
};

// ---- what can be done ----
const showSkill = (id) => {
  [skillOpen, skillSide, skillNew, skillText, skillFile] = [Number(id), '', null, null, 'SKILL.md'];
  return openedSkill();
};
// does it, shows it, and offers the way back
async function changeSkill(what, said, back) {
  const r = await what();
  await loadSkills();
  await openedSkill();
  toast(said, back && t('撤销'), back && (() => attempt(async () => {
    await back(r);
    await loadSkills();
    await openedSkill();
    Settings.draw(true);
  })));
  return r;
}
const bringBack = async (gone) => { for (const id of gone ?? []) await api(`/skills/${id}/restore`, {}); };
DO.skill = (id) => {
  if (!letsGo()) return;
  skillNear = true;
  return showSkill(id);
};
DO['shut-skill'] = () => void PAGES.skills.back();
DO['skill-file'] = (path) => void (skillFile = path);
DO['removed-skills'] = () => {
  if (!letsGo()) return;
  skillText = null;
  [skillSide, skillNear] = skillSide === 'removed' ? ['', false] : ['removed', true];
};
DO['edit-skill'] = (id) => {
  skillText = id ? skillFull.files.find((f) => f.path === 'SKILL.md').text : null;
  if (id) setTimeout(() => $('#set-body textarea')?.focus({ preventScroll: true }));
};
BIND['skill-text'] = (v) => (skillText = v);
DO['save-skill'] = async (id) => {
  const text = skillText;
  await changeSkill(() => api(`/skills/${id}/text`, { text }), t('已保存'), ({ before }) => api(`/skills/${id}/version`, { version: before }));
  skillText = null;
};
DO['switch-skill'] = async (to) => {
  const s = skillAt(skillOpen);
  const set = (on) => api(`/skills/${s.id}/switch`, { on });
  if (s.enabled !== (to === 'on')) await changeSkill(() => set(to === 'on'), to === 'on' ? t('{name} 已启用', s) : t('{name} 已停用', s), () => set(!(to === 'on')));
};
async function moveSkillTo(s, at) {
  if ((s.project ?? '') === at) return;
  if (isFull(at) && !skillsIn(at).some((x) => x.name === s.name)) return toast(fullText(at));
  await changeSkill(() => api(`/skills/${s.id}/move`, { project: at }), t('{name} 已移到“{where}”', { name: s.name, where: placeName(at) }), async ({ gone }) => {
    await api(`/skills/${s.id}/move`, { project: s.project });
    await bringBack(gone);
  });
}
DO['move-skill'] = (at) => moveSkillTo(skillAt(skillOpen), at);
DO['drop-skill'] = async (id) => {
  const s = skillAt(id);
  skillNear = false;
  await changeSkill(() => api(`/skills/${id}/remove`, {}), t('{name} 已移除', s), () => api(`/skills/${id}/restore`, {}));
};
DO['keep-skill'] = (id) => changeSkill(() => api(`/skills/${id}/keep`, {}), t('{name} 已保留', skillAt(id)));
DO['back-skill'] = async (id) => {
  const s = skillSet.removed.find((x) => x.id === Number(id));
  if (isFull(s.project ?? '') && !skillsIn(s.project ?? '').some((x) => x.name === s.name)) return toast(fullText(s.project ?? ''));
  await changeSkill(() => api(`/skills/${id}/restore`, {}), t('{name} 已恢复', s), ({ gone }) => api(`/skills/${id}/remove`, {}).then(() => bringBack(gone)));
  if (!skillSide) await showSkill(id);
};
DO['try-skill'] = (id) => changeSkill(() => api(`/skills/${id}/trial`, {}), t('对照已排队：{n} 个已完成的任务，各做两遍', { n: skillFull.needed }));
DO['stop-trial'] = (id) => changeSkill(() => api(`/skills/${id}/trial`, { stop: true }), t('对照已取消'));

// what is to be added is looked at first; nothing of it is in use before “add”
DO['new-skill'] = (at = '') => {
  if (!letsGo()) return;
  const open = skillPlaces().map(([id]) => id).find((id) => !isFull(id)) ?? '';
  [skillSide, skillNear, skillText] = ['new', true, null];
  skillNew = { project: at || open, out: '', link: '' };
  return api('/skills/found').then(({ list }) => skillNew && (skillNew.found = list));
};
async function checkSkill(what) {
  const mine = skillNew;
  Object.assign(mine, { busy: true, error: '', choose: null });
  Settings.draw(true);
  try {
    const it = await api('/skills/check', await what());
    if (it.choose) mine.choose = it.choose;
    else mine.it = it;
  } catch (e) {
    mine.error = e.message;
  }
  mine.busy = false;
  Settings.draw(true);
}
BIND['skill-link'] = (v) => (skillNew.link = v);
DO['read-link'] = () => checkSkill(() => ({ link: skillNew.link }));
DO['read-one'] = (link) => checkSkill(() => ({ link }));
DO['read-place'] = (place) => checkSkill(() => ({ place }));
DO['new-place'] = (at) => void Object.assign(skillNew, { project: at, out: '' });
DO['new-out'] = (id) => void (skillNew.out = id);
DO['add-skill'] = async () => {
  const { it, project: at, out } = skillNew;
  const { id } = await changeSkill(() => api('/skills', { hash: it.hash, project: at, out: out || undefined }), t('{name} 已加入“{where}”', { name: it.name, where: placeName(at) }), async ({ id: added, before, gone }) => {
    await api(`/skills/${added}/${before ? 'version' : 'remove'}`, { version: before });
    await bringBack(gone);
  });
  await showSkill(id);
};

const packed = (path) => path.split('/').some((x) => x.startsWith('.') || ['node_modules', '__pycache__'].includes(x));
// `list`: [{ path, file }], as they were chosen or dropped
const checkFiles = (list) => checkSkill(async () => {
  const mine = list.filter((f) => !packed(f.path));
  if (mine.length > MAX_PACK.files || mine.reduce((n, f) => n + f.file.size, 0) > MAX_PACK.bytes) throw new Error(t('太大：最多 {n} 个文件、{m} MB', { n: MAX_PACK.files, m: MAX_PACK.bytes / 1024 / 1024 }));
  return { files: await Promise.all(mine.map(async (f) => ({ path: f.path, data: await base64(f.file) }))) };
});
async function droppedFiles(data) {
  const out = [];
  const walk = async (e, path) => {
    if (out.length > MAX_PACK.files || packed(e.name)) return;
    if (e.isFile) return void out.push({ path: path + e.name, file: await new Promise((ok, no) => e.file(ok, no)) });
    const reader = e.createReader();
    for (let some; (some = await new Promise((ok, no) => reader.readEntries(ok, no))).length; ) for (const x of some) await walk(x, `${path}${e.name}/`);
  };
  for (const e of [...data.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean)) await walk(e, '');
  return out;
}
(() => {
  const body = $('#set-body');
  let held = null; // the id of the skill that is dragged
  let over = null;
  const onPage = () => Settings.open && Settings.page === 'skills' && skillSet;
  const light = (box) => {
    over?.classList.remove('over');
    (over = box)?.classList.add('over');
  };
  body.addEventListener('change', (e) => {
    if (e.target.dataset.pack === undefined || !e.target.files.length) return;
    const list = [...e.target.files].map((file) => ({ path: file.webkitRelativePath || file.name, file }));
    attempt(() => checkFiles(list));
  });
  body.addEventListener('dragstart', (e) => {
    held = e.target.closest?.('.k-row')?.dataset.v ?? null;
    if (!held) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', held);
  });
  body.addEventListener('dragover', (e) => {
    if (!onPage() || !(held || e.dataTransfer.types.includes('Files'))) return;
    e.preventDefault();
    light(e.target.closest('.k-drop') ?? e.target.closest('.k-list [data-at]'));
  });
  body.addEventListener('dragleave', (e) => body.contains(e.relatedTarget) || light(null));
  body.addEventListener('dragend', () => {
    held = null;
    light(null);
  });
  body.addEventListener('drop', (e) => {
    if (!onPage()) return;
    e.preventDefault();
    const at = e.target.closest('.k-list section')?.dataset.at;
    const [id, files] = [held, held ? null : droppedFiles(e.dataTransfer)]; // to be read before the event is over
    held = null;
    light(null);
    attempt(async () => {
      if (id) {
        if (at !== undefined) await moveSkillTo(skillAt(id), at);
      } else {
        if (skillSide !== 'new' || skillNew.it) await DO['new-skill'](at);
        if (at !== undefined) skillNew.project = at;
        const list = await files;
        if (list.length) await checkFiles(list);
      }
      Settings.draw(true);
    });
  });
})();
attempt(() => loadSkills().then(() => Settings.draw()));
