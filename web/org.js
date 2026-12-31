'use strict';

// ---- changing the organisation: a draft of the whole team, and what it would mean, before anything happens ----
// `team` is { rev, director, archivist, leads, was: the same as it is now, templates, maxLevels }; null = not being edited.
// With `fresh` it is the team of a project that is only being set up (new-project.js), and `language` is what it will speak.
let team = null;

const headOf = (name) => ({ director: team.director, archivist: team.archivist })[name];
const memberOf = (name) => headOf(name) ?? team.leads.find((l) => l.name === name);
const beforeOf = (name) => team.was[name] ?? team.was.leads.find((l) => l.name === name);
const reportsTo = (name, leads = team.leads) => leads.filter((l) => l.reports_to === name);
const levelOf = (name) => (name === 'director' ? 1 : 1 + levelOf(memberOf(name).reports_to));
const height = (name) => Math.max(0, ...reportsTo(name).map((l) => 1 + height(l.name)));
const below = (name) => reportsTo(name).flatMap((l) => [l.name, ...below(l.name)]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const goneOf = () => team.was.leads.filter((l) => !memberOf(l.name));
const changedOf = () => [
  ...['director', 'archivist'].filter((n) => !same(team[n], team.was[n])),
  ...team.leads.filter((l) => !same(l, beforeOf(l.name))).map((l) => l.name),
  ...goneOf().map((l) => l.name),
];
const orgPath = (rest = '') => `/projects/${encodeURIComponent(project)}/org${rest}`;
const proposal = (heirs = {}) => ({ rev: team.rev, director: team.director, archivist: team.archivist, leads: team.leads, heirs });
// people who are not in the team yet have no picture of their own
const portrait = (name) => {
  const agent = !team.fresh && state.agents.find((a) => a.name === name);
  if (agent) return face(agent, 'ready');
  const all = [...new Set([...(team.fresh ? [] : state.leadsEver), ...team.leads.map((l) => l.name)])];
  return Figures.avatar(Figures.defaultFor({ role: headOf(name) ? name : 'lead' }, all.indexOf(name)), 'ready');
};

function showOrg() {
  if (team?.fresh) return;
  $('#org-edit').hidden = Boolean(team) || !state?.bosses; // an older coordinator process cannot do it yet
  for (const id of ['#office', '#org', '#usage-box']) $(id).hidden = Boolean(team);
  $('.org-head > p').textContent = team ? t('点一个人就能改；点加号，在他下面加人。最后一步之前，什么都不会变。') : t('点一下就能看详情、改设置、换形象。');
  $('#org-editor').hidden = !team;
  if (team) renderTree();
}

function renderTree() {
  if (team.fresh) return void setHtml($('#new-team'), teamHtml());
  const n = changedOf().length;
  setHtml($('#org-editor'), `${teamHtml()}
    <div class="org-save g"><span>${n ? t('改了 {n} 个人', { n }) : t('还没有改动')}</span><button type="button" class="btn" data-org="drop">${n ? t('放弃') : t('退出')}</button><button type="button" class="btn primary" data-org="plan"${n ? '' : ' disabled'}>${t('看看会发生什么')}</button></div>`);
}
function teamHtml() {
  const row = (name, depth, up = '') => {
    const [p, was] = [memberOf(name), beforeOf(name)];
    const tag = team.fresh ? '' : !was ? `<span class="tag">${t('新来的')}</span>` : same(p, was) ? '' : `<span class="tag">${t('改过')}</span>`;
    const more = name !== 'archivist' && depth + 1 < team.maxLevels;
    const what = name === 'director' ? t('把你的话变成任务，向你汇报') : name === 'archivist' ? t('管共同记忆，服务所有人') : (p.intro ? word(p.intro) : (p.duties.length ? p.duties : p.owns).map(word).join(COMMA));
    return `<div class="node" style="--depth:${depth}${up}"><button type="button" class="node-main" data-member="${esc(name)}">${portrait(name)}<span><b>${esc(word(p.title))}</b>${tag}<span class="s">${esc(what)}</span></span></button>
      ${more ? `<button type="button" class="round quiet" data-add="${esc(name)}" title="${t('在{who}下面加一个人', { who: esc(word(p.title)) })}" aria-label="${t('在{who}下面加一个人', { who: esc(word(p.title)) })}">${ic('plus')}</button>` : ''}</div>`;
  };
  // the line to a person starts at the one above who has the same superior, or at the superior: `up` rows higher
  let rows = 0;
  const walk = (name, depth, up) => {
    let from = rows++;
    const own = row(name, depth, up);
    return own + reportsTo(name).map((l, i) => {
      const at = `;--up:${rows - from - 1};--start:${i ? -10 : 19}px`;
      from = rows;
      return walk(l.name, depth + 1, at);
    }).join('');
  };
  const gone = goneOf().map((l) => `<div class="node gone" style="--depth:0">${`<span class="node-main">${portrait(l.name)}<span><b>${esc(word(l.title))}</b></span></span>`}<button type="button" class="btn small" data-back="${esc(l.name)}">${t('不撤了')}</button></div>`).join('');
  return `
    <div class="g gl tree">${walk('director', 0)}</div>
    <div class="g gl tree">${row('archivist', 0)}</div>
    ${gone ? `<h2>${t('要撤掉的')}</h2><div class="g gl tree">${gone}</div>` : ''}
    <details class="history g"><summary>${t('换成现成的团队')}</summary>
      <div class="gl">${team.templates.map((x) => `<div class="set"><div><h3>${esc(LANG === 'en' ? x.en.name : x.name)}</h3><p class="s">${esc(LANG === 'en' ? x.en.about : x.about)}</p></div><button type="button" class="btn small" data-template="${esc(x.id)}">${t('用这个')}</button></div>`).join('')}</div>
    </details>`;
}

$('#org-edit').addEventListener('click', async () => {
  try {
    const { templates, maxLevels, ...now } = await api(orgPath());
    team = { ...structuredClone(now), was: now, templates, maxLevels };
    showOrg();
  } catch (err) {
    toast(err.message);
  }
});
$('#org-editor').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) pressedInTeam(b);
});
function pressedInTeam(b) {
  const { member, add, back, template, org } = b.dataset;
  if (member) editMember(member);
  else if (add) editMember(null, add);
  else if (back) bringBack(back);
  else if (template) takeTemplate(team.templates.find((x) => x.id === template));
  else if (org === 'plan') showPlan();
  else if (org === 'drop' && (!changedOf().length || confirm(t('放弃这些改动？')))) leaveEditor();
}
function leaveEditor() {
  team = null;
  closeOverlays();
  showOrg();
}
window.addEventListener('beforeunload', (e) => team && changedOf().length && e.preventDefault());

// Whoever had this superior before gets it back, if it is still possible.
function bringBack(name) {
  const p = structuredClone(beforeOf(name));
  if (!memberOf(p.reports_to)) p.reports_to = 'director';
  const at = team.was.leads.findIndex((l) => l.name === name);
  team.leads.splice(team.leads.findIndex((l) => team.was.leads.findIndex((w) => w.name === l.name) > at) >>> 0, 0, p);
  renderTree();
}
function takeOut(name) {
  const { reports_to } = memberOf(name);
  for (const l of reportsTo(name)) l.reports_to = reports_to;
  team.leads = team.leads.filter((l) => l.name !== name);
}
// An English team gets its English texts for good; for a team that exists, the dashboard's language decides.
const inLanguage = ({ en, ...p }, language) => (language === 'en' ? { ...p, ...en } : { ...p, en });
function takeTemplate(x) {
  const free = accountChoices().find((c) => (c.vendor ?? 'claude') === 'claude' && (c.use ?? 'work') === 'work')?.id ?? 'claude';
  team.leads = x.leads.map((l) => beforeOf(l.name) ? { ...structuredClone(beforeOf(l.name)), reports_to: l.reports_to } : { ...inLanguage(structuredClone(l), team.language ?? LANG), runtime: team.fresh ? team.archivist.runtime : free });
  renderTree();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---- one person: everything about them in the drawer ----
function openSheet(title, html) {
  drawerAgent = draft = null;
  $('#look').hidden = true;
  setHtml($('#drawer-title'), title);
  $('#drawer-body').innerHTML = html;
  $('#drawer').hidden = $('#scrim').hidden = false;
  $('#drawer').scrollTop = 0;
}
// what a form shows of a text, and the text again: only what was really rewritten replaces the original
const shown = (v) => (Array.isArray(v) ? v.map(word).join('\n') : word(v));
function rewritten(v, input) {
  const text = input.value.replace(/\r/g, '').trim();
  if (text === shown(v).trim()) return v;
  return Array.isArray(v) ? text.split('\n').map((x) => x.trim()).filter(Boolean) : text;
}
function freeName() {
  const taken = [...team.leads, ...team.was.leads].map((l) => l.name);
  for (let n = team.leads.length + 1; ; n++) if (!taken.includes(`lead-${n}`)) return `lead-${n}`;
}

function editMember(name, boss) {
  const isNew = name === null;
  const lead = isNew || !headOf(name);
  const like = isNew && (reportsTo(boss)[0] ?? (boss === 'director' ? team.leads[0] : memberOf(boss)) ?? team.archivist);
  const p = isNew
    ? { name: freeName(), title: '', reports_to: boss, intro: '', duties: [], owns: [], notes: '', allow_network: false, max_workers: 2, runtime: like.runtime ?? team.archivist.runtime, model: like.model, effort: like.effort }
    : memberOf(name);
  const fresh = isNew || (lead && !beforeOf(name)); // the internal name is only fixed once the team is saved
  const area = (key, label, rows, hint) => `<label class="wide">${label}<textarea name="${key}" rows="${rows}">${esc(shown(p[key]))}</textarea>${hint ? `<span class="s">${hint}</span>` : ''}</label>`;
  openSheet(isNew ? t('加一个人') : `${esc(word(p.title))} <span class="s">${esc(name)}</span>`, `<form id="member" class="settings member">
    <label class="wide">${t('职位')}<input name="title" maxlength="40" required autocomplete="off" placeholder="${t('比如：测试主任')}" value="${esc(shown(p.title))}"></label>
    ${lead ? `
      ${fresh ? `<label>${t('代号')}<input name="name" maxlength="24" required autocomplete="off" autocapitalize="none" spellcheck="false" pattern="[a-z][a-z0-9\\-]*" value="${esc(p.name)}"></label>` : ''}
      ${menuField('reports_to', t('归谁管'))}
      ${fresh ? `<p class="s wide">${t('代号会用在分支名里，保存以后不能再改：小写英文字母开头，只用字母、数字和短横线。')}</p>` : ''}
      ${area('intro', t('一句话介绍'), 2)}
      ${area('duties', t('职责，一行一条'), 4)}
      ${area('owns', t('负责哪些文件，一行一条'), 4, t('比如 src/web/**。不填就按上面的职责来。'))}
      ${area('notes', t('特别要交代他的话'), 4)}` : ''}
    <div class="wide settings runs">${runFields()}</div>
    ${lead ? menuField('allow_network', t('上网查资料')) + menuField('max_workers', t('同时最多用几个 Worker')) : ''}
    <div class="row"><button class="btn primary" type="submit">${isNew ? t('加进来') : t('改好了')}</button>${lead && !isNew ? `<button class="btn danger" type="button" id="take-out">${t('撤掉这个人')}</button>` : ''}</div>
  </form>`);
  const form = $('#member');
  fillRunFields(form, p, name === 'director');
  if (lead) {
    const mine = isNew ? [] : [name, ...below(name)];
    const deep = isNew ? 1 : 1 + height(name);
    const bosses = ['director', ...team.leads.map((l) => l.name)].filter((n) => !mine.includes(n) && levelOf(n) + deep <= team.maxLevels);
    fillField(form, 'reports_to', { items: bosses.map((n) => ({ value: n, label: word(memberOf(n).title) })), value: p.reports_to });
    fillField(form, 'allow_network', { items: [{ value: '', label: t('不可以') }, { value: 'yes', label: t('可以') }], value: p.allow_network ? 'yes' : '' });
    fillField(form, 'max_workers', { items: [0, 1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: n ? String(n) : t('不用 Worker') })), value: String(p.max_workers) });
  }
  if (isNew) form.elements.title.focus();
  // a title in Latin letters makes a good internal name, until somebody writes their own
  if (isNew) form.elements.title.addEventListener('input', () => {
    const slug = form.elements.title.value.toLowerCase().replace(/\b(lead|group)\b/g, ' ').trim().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 24);
    if (!form.dataset.named && !/[^\x20-\x7e]/.test(form.elements.title.value)) form.elements.name.value = slug || p.name;
  });
  form.elements.name?.addEventListener?.('input', () => (form.dataset.named = 'yes'));
  $('#take-out')?.addEventListener('click', () => {
    takeOut(name);
    closeOverlays();
    renderTree();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = form.elements;
    if (!f.title.value.trim()) return toast(t('先写职位'));
    const next = { ...p, title: rewritten(p.title, f.title), runtime: f.runtime.value || null, model: f.model.value.trim() || null, effort: f.effort.value || null };
    if (lead) {
      Object.assign(next, { reports_to: f.reports_to.value, allow_network: Boolean(f.allow_network.value), max_workers: Number(f.max_workers.value) });
      for (const key of ['intro', 'duties', 'owns', 'notes']) next[key] = rewritten(p[key], f[key]);
      if (fresh) next.name = f.name.value.trim();
      if (fresh && next.name !== p.name && (memberOf(next.name) || beforeOf(next.name))) return toast(t('代号 {name} 已经有人用了', { name: next.name }));
    }
    if (isNew) team.leads.push(next);
    else if (lead) {
      if (next.name !== name) for (const l of reportsTo(name)) l.reports_to = next.name;
      team.leads[team.leads.indexOf(p)] = next;
    } else team[name] = next;
    closeOverlays();
    renderTree();
  });
}

// ---- what would happen ----
const EFFECTS = {
  joins: (e) => [t('{who}加入，归{boss}管。派给他活才开始花额度。', { who: word(e.title), boss: word(e.boss) }), e.back ? t('这个代号以前有人用过：他的笔记本还在，会接着用；代码从新的分支开始。') : ''],
  moves: (e) => [
    t('{who}改归{to}管（原来归{from}）。', { who: word(e.title), to: word(e.to), from: word(e.from) }),
    e.tasks ? t('手上的 {n} 个任务跟着他走，由新上级审阅。', { n: e.tasks }) : '',
    e.cards ? t('{n} 张等原上级答复的卡，改由新上级答复。', { n: e.cards }) : '',
    e.commits ? (e.top ? t('他自己的 {n} 个提交会接到 main 上；原上级还没上线的代码不会跟着他上线。', { n: e.commits }) : t('他自己的 {n} 个提交会接到新上级的分支上。', { n: e.commits })) : '',
  ],
  renamed: (e) => [t('{from}改叫{to}。', { from: word(e.from), to: word(e.to) })],
  runs: (e) => [t('{who}下一轮起用新的运行设置。', { who: word(e.title) }), e.account ? t('换到另一个订阅会开一个新会话，靠交接记录接着做。') : ''],
  network: (e) => [e.on ? t('{who}可以上网查资料了。网页里可能藏着骗人的指令，只开给真的需要的人。', { who: word(e.title) }) : t('{who}不能再上网查资料。', { who: word(e.title) })],
  role: (e) => [t('{who}的职责改了：下一轮开一个新会话，按新的来。', { who: word(e.title) })],
  text: (e) => [t('{who}在看板上的介绍改了，他的工作不变。', { who: word(e.title) })],
  deeper: (e) => [t('团队变成 {n} 层。多一层，每个任务大约多花 $3 到 $7，慢 10 分钟左右；一个人记得住的项目，两层就够。', { n: e.levels })],
  wide: (e) => [t('{who}直接管 {n} 个人，会顾不过来。最好不超过 6 个。', { who: word(e.title), n: e.n })],
  queue: (e) => [t('同时最多 {n} 个人工作，其他人排队等。', { n: e.max })],
};
const WARN = (e) => ['deeper', 'wide'].includes(e.kind) || (e.kind === 'network' && e.on);
const DROP = ' drop'; // no internal name starts with a space

async function showPlan() {
  let plan;
  try {
    plan = await api(orgPath('/plan'), proposal());
  } catch (err) {
    return toast(err.message);
  }
  const li = (lines, warn) => `<li${warn ? ' class="warn"' : ''}>${lines.filter(Boolean).map((x, i) => (i ? `<span class="s">${esc(x)}</span>` : esc(x))).join('')}</li>`;
  const leaving = plan.leaving.map((l) => {
    const facts = [
      l.running ? t('他正在跑的这一轮会停下。') : '',
      l.workers ? t('他的 {n} 个 Worker 会停下。', { n: l.workers }) : '',
      l.dirty ? t('没提交的改动会先存成一个提交。') : '',
      l.commits ? t('{n} 个还没合并的提交留在本地分支上。', { n: l.commits }) : '',
      l.cards.length ? t('他提的 {n} 张决策卡会撤回：{cards}', { n: l.cards.length, cards: l.cards.map((c) => `#${c.id} ${c.title}`).join(COMMA) }) : '',
      l.tasks.length ? t('没做完的任务：{tasks}', { tasks: l.tasks.map((x) => `#${x.id} ${x.title}`).join(COMMA) }) : '',
      t('笔记本和记录都留着，以后用同一个代号可以请回来。'),
    ];
    return `<li class="leaves">${esc(t('{who}离开。', { who: word(l.title) }))}${facts.filter(Boolean).map((x) => `<span class="s">${esc(x)}</span>`).join('')}${l.asks ? `<div class="settings">${menuField(`heir-${l.name}`, t('没做完的事交给谁'))}</div>` : ''}</li>`;
  });
  const bad = plan.problems.length > 0;
  openSheet(bad ? t('还不能保存') : t('会发生什么'), `<form id="org-plan">
    <ul class="g gl effects">${bad ? plan.problems.map((p) => li([serverText(p, word)], true)).join('') : leaving.join('') + plan.effects.map((e) => li(EFFECTS[e.kind]?.(e) ?? [e.kind], WARN(e))).join('')}</ul>
    <p class="s">${bad ? '' : t('确认以后马上生效，不用重启。其他人手上的事不受影响。')}</p>
    <div class="row">${bad ? '' : `<button class="btn primary" type="submit">${t('就这样改')}</button>`}<button class="btn" type="button" id="plan-back">${t('再改改')}</button></div></form>`);
  const form = $('#org-plan');
  const heirs = {};
  const send = form.querySelector('[type="submit"]');
  const check = () => send && (send.disabled = plan.leaving.some((l) => l.asks && heirs[l.name] === undefined));
  for (const l of plan.leaving.filter((x) => x.asks))
    fillField(form, `heir-${l.name}`, {
      items: [{ value: '', label: t('请选择') }, ...l.heirs.map((h) => ({ value: h.name, label: word(h.title) })), { value: DROP, label: t('不用接：任务作罢，代码留着') }],
      value: '',
      pick: (to) => {
        heirs[l.name] = to === '' ? undefined : to === DROP ? null : to;
        check();
      },
    });
  check();
  $('#plan-back').addEventListener('click', closeOverlays);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    send.disabled = true;
    send.textContent = t('正在改…');
    try {
      await api(orgPath(), proposal(heirs));
      leaveEditor();
      toast(t('组织已经调整好'));
      await refresh();
    } catch (err) {
      toast(err.message);
      send.textContent = t('就这样改');
      check();
    }
  });
}
