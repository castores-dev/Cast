'use strict';

// ---- a new project in three steps: where it is, three questions, the team ----
// `setup` is { step, kind, where: { repo, folder, new }, folders, error, look, wishes, busy, s, team, name, kits, protect };
// null = none being set up. It stays while the CEO looks at other pages. The team itself is edited with org.js.
let setup = null;
let basics = null; // { kits, folder, runtimes, subscriptions }, the same for every new project

const KINDS = {
  repo: { icon: 'globe', title: t('在网上'), about: t('GitHub 或别的 Git 网站') },
  folder: { icon: 'folder', title: t('在这台电脑上'), about: t('选一个文件夹') },
  new: { icon: 'sprout', title: t('还没有'), about: t('从零开始') },
};
const newPanel = $('#new-panel');
const buttonsNew = (primary, act, more = '') => `<div class="row new-go"><button type="button" class="btn primary" data-new="${act}">${primary}</button>${more}</div>`;

async function showNew() {
  try {
    basics ??= await api('/new-project');
  } catch (err) {
    // an older coordinator process cannot do it yet
    return void setHtml(newPanel, `<div class="g pad empty">${state?.project?.id ? t('平滑重启后可用') : esc(err.message)}</div>`);
  }
  setup ??= { step: 1, kind: 'repo', where: { repo: '', folder: '', new: '' }, wishes: { goal: '', careful: '', pace: 'normal', language: LANG } };
  team = setup.team ?? null;
  renderNew();
}
// the org page has a team of its own
function leaveNew() {
  if (setup && team?.fresh) {
    setup.team = team;
    team = null;
  }
}

function renderNew() {
  if (!setup) return;
  const steps = [t('项目在哪'), t('三个问题'), t('团队')];
  const at = steps.map((name, i) => `<li class="${i + 1 === setup.step ? 'on' : i + 1 < setup.step ? 'done' : ''}"${i + 1 === setup.step ? ' aria-current="step"' : ''}><b>${i + 1 < setup.step ? ic('check') : i + 1}</b>${name}</li>`).join('');
  setHtml(newPanel, `<ol class="steps">${at}</ol>${[whereHtml, wishesHtml, teamStepHtml][setup.step - 1]()}`);
  if (setup.step === 2) drawSeen();
  if (setup.step === 3) {
    renderTree();
    drawKits();
  }
}
const toStep = (step) => {
  setup.step = step;
  closeOverlays();
  renderNew();
  window.scrollTo({ top: 0 });
};

// ---- step 1: where it is ----
function whereHtml() {
  const { kind, where, error } = setup;
  const field = {
    repo: () => `<label>${t('网址')}<input data-where value="${esc(where.repo)}" placeholder="https://github.com/…" autocomplete="off" autocapitalize="none" spellcheck="false" inputmode="url"></label>
      <p class="s">${t('打开项目的网页，把地址栏里的网址贴过来就行。私有的也可以，只要这台电脑上的 git 登录过。')}</p>`,
    folder: () => `<label>${t('文件夹')}<input data-where value="${esc(where.folder)}" placeholder="~/…" autocomplete="off" autocapitalize="none" spellcheck="false"></label><div id="new-folders"></div>`,
    new: () => `<label>${t('项目名字')}<input data-where value="${esc(where.new)}" maxlength="60" placeholder="${t('比如：我的网店')}" autocomplete="off"></label>
      <p class="s">${t('会在 {folder} 里新建一个文件夹。', { folder: `<code>${esc(basics.folder)}</code>` })}</p>`,
  }[kind]();
  setTimeout(() => {
    if (kind === 'folder') drawFolders();
    if (!phone.matches) newPanel.querySelector('[data-where]')?.focus();
  });
  return `<h2>${t('项目在哪？')}</h2>
    <div class="kinds" role="group" aria-label="${t('项目在哪？')}">${Object.entries(KINDS).map(([id, k]) => `<button type="button" class="g" data-kind="${id}" aria-pressed="${id === kind}">${ic(k.icon)}<h3>${k.title}</h3><span class="s">${k.about}</span></button>`).join('')}</div>
    <form class="g pad ask" id="new-where">${field}${error ? `<p class="trouble" role="alert">${esc(error)}</p>` : ''}</form>
    ${buttonsNew(setup.busy ? t('正在看…') : t('下一步'), 'look')}`;
}
async function drawFolders(at) {
  const box = $('#new-folders');
  if (at !== undefined || !setup.folders) {
    try {
      setup.folders = await api(`/folders?at=${encodeURIComponent(at ?? setup.where.folder)}`);
    } catch (err) {
      if (at === undefined) return drawFolders('');
      return toast(err.message);
    }
  }
  const { shown, up, folders } = setup.folders;
  const row = (f) => `<button type="button" data-folder="${esc(f.path)}" ${f.git ? `data-git aria-pressed="${setup.where.folder === f.path}"` : ''}>${ic('folder')}<span>${esc(f.name)}</span>${f.git ? `<span class="tag">${t('项目')}</span>` : ic('right')}</button>`;
  if (setup.kind === 'folder' && box?.isConnected)
    setHtml(box, `<div class="folders"><div class="row"><button type="button" class="round quiet" data-folder="${esc(up ?? '')}" aria-label="${t('上一层')}" title="${t('上一层')}"${up ? '' : ' disabled'}>${ic('left')}</button><b>${esc(shown)}</b></div><div class="folder-list">${folders.map(row).join('') || `<p class="empty">${t('这里面没有别的文件夹')}</p>`}</div></div>`);
}
async function look() {
  const mine = setup;
  if (mine.busy) return;
  Object.assign(mine, { busy: true, error: '' });
  renderNew();
  try {
    if (mine.look) api(`/new-project/${mine.look.id}/drop`, {}).catch(() => {});
    mine.look = await api('/new-project', { kind: mine.kind, where: mine.where[mine.kind] });
    Object.assign(mine, { name: mine.look.name, kits: null, s: null, team: null, step: 2 });
    team = null;
    waitForLook(mine);
  } catch (err) {
    mine.error = err.message;
  }
  mine.busy = false;
  if (setup === mine && isNewOpen()) toStep(mine.step);
}
const isNewOpen = () => $('#main').dataset.view === 'new';
// Copying a big project takes a while; the questions can be answered meanwhile.
async function waitForLook(mine) {
  const { id } = mine.look;
  while (setup === mine && mine.look.id === id && !mine.look.done) {
    try {
      const now = await api(`/new-project/${id}`);
      if (mine.look.id !== id) return;
      mine.look = now;
      if (mine.step === 2) drawSeen();
    } catch (err) {
      if (mine.look.id !== id) return;
      Object.assign(mine, { error: err.message, step: 1, look: null, busy: false });
      if (setup === mine && isNewOpen()) toStep(1);
      return;
    }
  }
}

// ---- step 2: three questions ----
const PACES = [['save', t('省额度')], ['normal', t('正常')], ['fast', t('快')]];
function wishesHtml() {
  const { goal, careful, pace, language } = setup.wishes;
  return `<div class="g pad seen" id="new-seen"></div>
    <h2>${t('三个问题')} <span class="s">${t('都可以跳过')}</span></h2>
    <div class="g gl ask">
      <label><h3>${t('你想让团队做什么？')}</h3><textarea data-wish="goal" rows="3" maxlength="2000" placeholder="${t('用平常的话说就行，比如：加一个登录页，再把手机上的样子做好。')}">${esc(goal)}</textarea></label>
      <label><h3>${t('哪些部分绝对不能出错？')}</h3><textarea data-wish="careful" rows="2" maxlength="2000" placeholder="${t('比如：付款、用户的数据。')}">${esc(careful)}</textarea><span class="s">${t('这些会交给同一个人，改到时会特别提醒你。')}</span></label>
      <div class="set"><div><h3>${t('更想省额度，还是更想快？')}</h3><p class="s">${t('省：一次一个人干活。快：最多三个人同时干活。')}</p></div><div class="pickone" role="group" aria-label="${t('更想省额度，还是更想快？')}">${pickOne(PACES, pace, 'pace')}</div></div>
      <div class="set"><div><h3>${t('团队用什么语言写')}</h3><p class="s">${t('汇报、任务和决策卡都用它。')}</p></div><div class="pickone" role="group" aria-label="${t('团队用什么语言写')}">${pickOne(Object.entries(LANGUAGES), language, 'speak')}</div></div>
    </div>
    ${buttonsNew(t('推荐一个团队'), 'team', `<button type="button" class="btn" data-new="back">${t('上一步')}</button>`)}`;
}
// what the program has seen, or is doing right now
function drawSeen() {
  const { look: d, busy } = setup;
  const u = d.unseen ?? { files: 0, commits: 0 };
  const lines = busy && d.done
    ? [t('正在想怎么分工…'), t('大约 10 秒，会用一点 Claude 额度。')]
    : !d.done
      ? [t('正在拷一份 {name} 来看…', { name: d.name }), t('大的项目要几分钟。可以先回答下面的问题。')]
      : d.isNew
        ? [t('从零开始：{name}', { name: d.name }), t('会放在 {folder}', { folder: d.to })]
        : [t('看过了：{name}', { name: d.name }), [t('{n} 个文件', { n: d.seen.files }), d.seen.languages.length && t('主要是 {languages}', { languages: d.seen.languages.join(COMMA) }), t('最近 90 天改过 {n} 次', { n: d.seen.commits })].filter(Boolean).join(' · ')];
  const more = !d.done ? '' : [
    u.files && t('这个文件夹里有 {n} 个文件的改动还没提交，团队看不到。', { n: u.files }),
    u.commits && t('有 {n} 个提交还没推送，团队看不到。', { n: u.commits }),
  ].filter(Boolean).map((x) => `<p class="s warn">${x}</p>`).join('');
  setHtml($('#new-seen'), `${Figures.avatar(Figures.PRESETS[0], busy || !d.done ? 'work' : 'ready')}<div role="status"><h3>${esc(lines[0])}</h3><p class="s">${esc(lines[1])}</p>${more}</div>`);
  const go = newPanel.querySelector('[data-new="team"]');
  go.disabled = Boolean(busy);
  go.textContent = busy ? t('稍等…') : t('推荐一个团队');
}
async function suggestTeam() {
  const mine = setup;
  if (mine.busy) return;
  mine.busy = true;
  drawSeen();
  try {
    while (!mine.look.done && !mine.error) await new Promise((r) => setTimeout(r, 200));
    if (mine.error || setup !== mine) return;
    if (mine.step === 2 && isNewOpen()) drawSeen();
    const s = await api(`/new-project/${mine.look.id}/team`, { ...mine.wishes, like: project });
    const { director, archivist, templates, maxLevels } = s;
    const fresh = { fresh: true, rev: '', language: mine.wishes.language, director, archivist, leads: s.leads, templates, maxLevels, was: { director, archivist, leads: [] } };
    if (s.by === 'template') fresh.leads = s.leads.map((l) => ({ ...inLanguage(l, fresh.language), runtime: l.runtime, model: l.model }));
    Object.assign(mine, { s, team: fresh, step: 3, kits: mine.kits ?? mine.look.kits, protect: s.protect });
    if (setup === mine && isNewOpen()) {
      team = fresh;
      toStep(3);
    }
  } catch (err) {
    toast(err.message);
  } finally {
    mine.busy = false;
    if (setup === mine && isNewOpen() && mine.step === 2) drawSeen();
  }
}

// ---- step 3: the team, and what comes with it ----
function teamStepHtml() {
  const { s, look: d, name, wishes } = setup;
  const why = s.by === 'model' ? s.why
    : s.because === 'quota' ? t('Claude 的额度现在留给你自己用，所以没有请模型来想，先给你最省的一人团队。可以直接用，也可以自己改。')
      : t('没能请模型来想（可能还没登录 Claude，或者没有网络），先给你最省的一人团队。可以直接用，也可以自己改。');
  const release = d.folder
    ? [t('放进 {folder}', { folder: `<code>${esc(d.to)}</code>` }), d.isNew ? t('这是一个普通的文件夹，你随时可以打开看。') : t('里面有你没提交的改动时不会覆盖，会停下来告诉你。')]
    : [t('推送到 {repo} 的 main 分支', { repo: `<code>${esc(d.to)}</code>` }), t('如果你的网站会从 main 自动发布，那一刻它就上线了。')];
  return `<label class="new-name"><span class="s">${t('项目名字')}</span><input data-name maxlength="60" value="${esc(name)}" autocomplete="off"></label>
    <h2>${s.by === 'model' ? t('推荐这个团队') : t('先用这个团队')}</h2>
    <div class="g pad seen">${Figures.avatar(Figures.PRESETS[0])}<div><p>${esc(why)}</p>${s.grow ? `<p class="s">${esc(s.grow)}</p>` : ''}</div></div>
    <p class="s hint">${t('点一个人就能改；点加号，在他下面加人。以后也随时可以调整。')}</p>
    <div id="new-team" class="team-editor"></div>
    ${wishes.careful.trim() ? `<h2>${t('绝对不能出错的部分')}</h2><div class="g gl" id="new-protect"></div>` : ''}
    <h2>${t('可以自己运行的命令')}</h2>
    <p class="s hint">${t('团队靠它们检查自己改得对不对。它们用你的身份在这台电脑上运行，别的命令一律不行。')}</p>
    <div class="g gl" id="new-kits"></div>
    <h2>${t('你批准以后，代码去哪')}</h2>
    <div class="g pad"><p>${release[0]}</p><p class="s">${release[1]}${LANG === 'en' ? ' ' : ''}${t('每次都要先问你。')}</p></div>
    <div class="org-save g"><span>${t('确认后，总监先读一遍项目，写第一份汇报')}</span><button type="button" class="btn" data-new="back">${t('上一步')}</button><button type="button" class="btn primary" data-new="create">${t('就用这个团队')}</button></div>`;
}
function drawKits() {
  const plain = (commands) => commands.map((c) => c.replace(/:\*$/, '')).join(COMMA);
  const take = (attrs, label) => `<button type="button" class="round quiet" ${attrs} aria-label="${label}" title="${label}">${ic('close')}</button>`;
  const mine = basics.kits.filter((k) => setup.kits.includes(k.id));
  setHtml($('#new-kits'), `${mine.map((k) => `<div class="set"><div><h3>${esc(k.label)}</h3><p class="s"><code>${esc(plain(k.commands))}</code></p></div>${take(`data-kit="${k.id}"`, t('去掉'))}</div>`).join('') || `<p class="s warn">${setup.look.isNew ? t('还没有代码，所以不知道会用哪一种。做网站一般选 npm；拿不准就先不选，以后也能在项目的设置文件里加。') : t('没有认出测试命令。没有它们，团队没法自己检查改动。')}</p>`}
    <div class="menu boxed" id="add-kit"></div>`);
  menu($('#add-kit'), {
    label: t('再加一种'),
    items: basics.kits.filter((k) => !setup.kits.includes(k.id)).map((k) => ({ value: k.id, label: k.label })),
    value: null,
    pick: (id) => {
      setup.kits = [...setup.kits, id];
      drawKits();
    },
  });
  if ($('#new-protect')) setHtml($('#new-protect'), setup.protect.map((p) => `<div class="set"><p><code>${esc(p)}</code></p>${take(`data-protect="${esc(p)}"`, t('去掉'))}</div>`).join('') + `<p class="s">${setup.protect.length ? t('改到这些文件，请你批准上线的卡片上会标出来。你写的那句话，每个人也都会看到。') : t('没认出是哪些文件。你写的那句话会放进规则里，每个人都会看到。')}</p>`);
}
async function createProject(button) {
  const mine = setup;
  if (!setup.name.trim()) {
    newPanel.querySelector('[data-name]').focus();
    return toast(t('先给项目起个名字'));
  }
  button.disabled = true;
  button.textContent = t('正在准备…');
  try {
    const { director, archivist, leads } = team;
    const made = await api(`/new-project/${mine.look.id}/create`, { ...mine.wishes, name: mine.name, protect: mine.protect, kits: mine.kits, team: { director, archivist, leads }, like: project });
    setup = team = null;
    setHtml(newPanel, '');
    toast(t('{name} 准备好了，总监开始读项目', { name: made.name }));
    localStorageSet('project', made.id);
    localStorageSet(viewKey(), 'today');
    if (document.body.classList.contains('first')) return location.reload();
    await openProject(made.id);
  } catch (err) {
    toast(err.message);
    button.disabled = false;
    button.textContent = t('就用这个团队');
  }
}

// ---- what is pressed and typed ----
newPanel.addEventListener('submit', (e) => {
  e.preventDefault();
  look();
});
newPanel.addEventListener('input', (e) => {
  const { value, dataset } = e.target;
  if ('where' in dataset) setup.where[setup.kind] = value;
  else if (dataset.wish) setup.wishes[dataset.wish] = value;
  else if ('name' in dataset) setup.name = value;
});
newPanel.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.closest('.menu')) return;
  const { kind, folder, pace, speak, kit, protect } = b.dataset;
  if (kind) {
    Object.assign(setup, { kind, error: '' });
    renderNew();
    newPanel.querySelector(`[data-kind="${kind}"]`).focus({ preventScroll: true });
  } else if (folder) {
    setup.where.folder = newPanel.querySelector('[data-where]').value = folder;
    drawFolders('git' in b.dataset ? undefined : folder);
  } else if (pace || speak) {
    setup.wishes[pace ? 'pace' : 'language'] = pace ?? speak;
    for (const x of b.parentElement.children) x.setAttribute('aria-pressed', x === b);
  } else if (kit) {
    setup.kits = setup.kits.filter((k) => k !== kit);
    drawKits();
  } else if (protect) {
    setup.protect = setup.protect.filter((p) => p !== protect);
    drawKits();
  } else if (b.dataset.new === 'look') look();
  else if (b.dataset.new === 'team') suggestTeam();
  else if (b.dataset.new === 'create') createProject(b);
  else if (b.dataset.new === 'back') {
    if (setup.step === 3) setup.team = team = null;
    toStep(setup.step - 1);
  } else pressedInTeam(b);
});
