'use strict';

// ---- the projects, and a new one in three steps: where it is, what for, the team ----
// `setup` is { step, kind, where: { repo, folder, new }, folders, error, look, wishes, busy, s, team, name, kits, protect, basics };
// null = none being set up. It stays while other pages are looked at. The team itself is edited with team.js.
let setup = null;
const SOURCES = () => [['repo', t('Git 仓库')], ['folder', t('本机文件夹')], ['new', t('新建')]];
const PACES = () => [['save', t('节省用量')], ['normal', t('标准')], ['fast', t('更快')]];

PAGES.projects = {
  title: () => t('项目'),
  html() {
    if (setup) return setup.team?.member ? memberHtml(setup.team.member) : wizardHtml();
    return heading(t('项目'), btn('new-project', t('新建或导入'), '', 'main')) + (projects.map((p) => `<div class="s-line who"><button type="button" data-do="open-project" data-v="${esc(p.id)}"><span class="t"><b><code>${esc(p.name)}</code></b></span><span>${projectLine(p)}</span><time>${p.id === project ? t('当前') : ''}</time></button></div>`).join('') || none(t('暂无项目。可以导入 Git 仓库或本机文件夹，也可以新建。')));
  },
};
DO['open-project'] = (id) => {
  Settings.close();
  if (id !== project) return openProject(id);
};
DO['new-project'] = async () => {
  const basics = await api('/new-project');
  setup = { step: 1, kind: 'repo', where: { repo: '', folder: '', new: '' }, wishes: { goal: '', careful: '', pace: 'normal', language: LANG }, basics };
  Settings.top();
  setTimeout(() => $('[data-bind="where"]')?.focus());
};

function wizardHtml() {
  const names = [t('位置'), t('需求'), t('团队')];
  const { step } = setup;
  return `<button type="button" class="back" data-do="step-back" data-v="">‹ ${step > 1 ? names[step - 2] : t('项目')}</button>`
    + heading(t('新建或导入项目'), `<ol class="s-steps">${names.map((name, i) => `<li${i + 1 === step ? ' aria-current="step"' : ''}>${i + 1} ${name}</li>`).join('')}</ol>`)
    + [whereHtml, wishesHtml, teamHtmlNew][step - 1]();
}
DO['step-back'] = () => {
  if (setup.step === 1) {
    if (setup.look) api(`/new-project/${setup.look.id}/drop`, {}).catch(() => {});
    setup = null;
  } else {
    if (setup.step === 3) setup.team = null;
    setup.step--;
  }
  Settings.top();
};

// ---- step 1: where it is ----
function whereHtml() {
  const { kind, where, error, busy, basics, folders } = setup;
  const hint = { repo: 'https://github.com/…', folder: '~/…', new: t('项目名称') }[kind];
  const note = {
    repo: () => t('私有仓库需要本机的 Git 已登录。'),
    folder: () => t('批准后的改动直接写入此文件夹；有未提交的修改时不会覆盖。'),
    new: () => t('将在 {folder} 中创建文件夹并初始化 Git。', { folder: `<code>${esc(basics.folder)}</code>` }),
  }[kind]();
  const list = kind !== 'folder' || !folders ? '' : `<div class="s-dirs scroll">${folders.up ? `<button type="button" data-do="folder" data-v="${esc(folders.up)}"><code>..</code><span>${esc(folders.shown)}</span></button>` : ''}${folders.folders.map((f) => `<button type="button" data-do="${f.git ? 'take-folder' : 'folder'}" data-v="${esc(f.path)}" ${f.git ? pressed(where.folder === f.path) : ''}><code>${esc(f.name)}</code><span>${f.git ? 'Git' : ''}</span></button>`).join('') || (folders.up ? '' : none(t('没有子文件夹')))}</div>`;
  return `<div class="s-form">${pickOne('source', SOURCES(), kind, t('来源'))}${input('where', where[kind], hint, t('位置'), 'maxlength="400" data-enter="look" autocapitalize="none" spellcheck="false"')}${list}
    ${error ? `<p class="s-bad" role="alert">${esc(error)}</p>` : ''}<p>${note}</p><div class="s-end"><button type="button" class="btn main" data-do="look" data-v=""${busy ? ' disabled' : ''}>${busy ? t('正在读取…') : t('继续')}</button></div></div>`;
}
const readFolders = async (at) => void (setup.folders = await api(`/folders?at=${encodeURIComponent(at)}`));
DO.source = (kind) => {
  Object.assign(setup, { kind, error: '' });
  if (kind === 'folder' && !setup.folders) return readFolders('');
};
DO.folder = (path) => readFolders(path);
DO['take-folder'] = (path) => void (setup.where.folder = path);
BIND.where = (v) => (setup.where[setup.kind] = v);
DO.look = async () => {
  const mine = setup;
  const where = mine.where[mine.kind].trim();
  if (!where) return toast({ repo: t('请输入仓库地址'), folder: t('请选择文件夹'), new: t('请输入项目名称') }[mine.kind]);
  Object.assign(mine, { busy: true, error: '' });
  Settings.draw(true);
  try {
    if (mine.look) api(`/new-project/${mine.look.id}/drop`, {}).catch(() => {});
    mine.look = await api('/new-project', { kind: mine.kind, where });
    Object.assign(mine, { name: mine.look.name, kits: null, s: null, team: null, step: 2 });
    Settings.top();
    waitForLook(mine);
  } catch (e) {
    mine.error = e.message;
  }
  mine.busy = false;
};
// Copying a big project takes a while; the questions can be answered meanwhile.
async function waitForLook(mine) {
  const { id } = mine.look;
  while (setup === mine && mine.look?.id === id && !mine.look.done) {
    try {
      const now = await api(`/new-project/${id}`);
      if (mine.look?.id !== id) return;
      mine.look = now;
    } catch (e) {
      if (mine.look?.id !== id) return;
      Object.assign(mine, { error: e.message, step: 1, look: null, busy: false });
    }
    Settings.draw();
  }
}

// ---- step 2: what for ----
function wishesHtml() {
  const { look: d, wishes: w, busy } = setup;
  const u = d.unseen ?? { files: 0, commits: 0 };
  const seen = !d.done ? [esc(d.name), t('正在读取。大型项目需要几分钟，可以先填写下面的内容。')]
    : d.isNew ? [esc(d.name), t('将创建 {folder}', { folder: `<code>${esc(d.to)}</code>` })]
      : [esc(d.name), [t('{n} 个文件', { n: d.seen.files }), d.seen.languages.map(esc).join(COMMA), t('近 90 天 {n} 次提交', { n: d.seen.commits })].filter(Boolean).join(' · ')];
  const hidden = !d.done ? '' : [u.files && t('{n} 个文件有未提交的改动，团队无法看到。', { n: u.files }), u.commits && t('{n} 个提交尚未推送，团队无法看到。', { n: u.commits })].filter(Boolean).join(' ');
  return `<div class="s-seen" role="status"><b>${seen[0]}</b><span>${seen[1]}</span>${hidden ? `<p><strong>${hidden}</strong></p>` : ''}</div>
    <div class="s-form"><label>${t('目标')}${area('wish-text:goal', w.goal, 3, t('例如：增加登录页，并适配手机'), t('目标'))}</label><label>${t('不能出错的部分')}${area('wish-text:careful', w.careful, 2, t('例如：付款、用户数据'), t('不能出错的部分'))}</label></div>
    ${setting(t('速度'), pickOne('pace', PACES(), w.pace, t('速度')), { save: t('同时运行 1 个任务'), normal: t('同时运行最多 2 个任务'), fast: t('同时运行最多 3 个任务') }[w.pace])}
    ${setting(t('团队使用的语言'), pickOne('speak', Object.entries(LANGUAGES), w.language, t('团队使用的语言')), t('用于汇报、任务和决策'))}
    <div class="s-end">${busy ? `<p class="s-note" style="align-self:center">${t('正在分析，约需 10 秒，计入订阅用量。')}</p>` : ''}<button type="button" class="btn main" data-do="suggest" data-v=""${busy ? ' disabled' : ''}>${t('推荐团队')}</button></div>`;
}
BIND['wish-text'] = (v, key) => (setup.wishes[key] = v);
DO.pace = (v) => void (setup.wishes.pace = v);
DO.speak = (v) => void (setup.wishes.language = v);
DO.suggest = async () => {
  const mine = setup;
  if (mine.busy) return;
  mine.busy = true;
  Settings.draw(true);
  try {
    while (mine.look && !mine.look.done) await new Promise((r) => setTimeout(r, 200));
    if (!mine.look || setup !== mine || mine.step !== 2) return;
    const s = await api(`/new-project/${mine.look.id}/team`, { ...mine.wishes, like: project });
    if (setup !== mine || mine.step !== 2) return;
    const { director: main, archivist, templates, maxLevels } = s;
    const all = { fresh: true, rev: '', language: mine.wishes.language, director: main, archivist, leads: s.leads, templates, maxLevels, member: null, was: { director: main, archivist, leads: [] } };
    if (s.by === 'template') all.leads = s.leads.map((l) => ({ ...inLanguage(l, all.language), runtime: l.runtime, model: l.model }));
    Object.assign(mine, { s, team: all, step: 3, kits: mine.kits ?? mine.look.kits, protect: s.protect });
    Settings.top();
  } finally {
    mine.busy = false;
  }
};

// ---- step 3: the team, and what comes with it ----
function teamHtmlNew() {
  const { s, look: d, name, wishes, kits, basics, protect, team: all, busy } = setup;
  const why = s.by === 'model' ? s.why : s.because === 'quota' ? t('用量已到上限，未生成推荐，已选择用量最低的团队。可直接使用或修改。') : t('无法生成推荐，请检查 CLI 登录和网络。已选择用量最低的团队，可直接使用或修改。');
  const kit = (id) => basics.kits.find((k) => k.id === id);
  const plain = (commands) => commands.map((c) => c.replace(/:\*$/, '')).join(COMMA);
  const free = basics.kits.filter((k) => !kits.includes(k.id));
  const target = `<code>${esc(d.to)}</code>`;
  return `<div class="s-form"><label>${t('项目名称')}${input('project-name', name, '', t('项目名称'), 'maxlength="60"')}</label></div>
    <h2>${t('主 agent')}</h2>${setting(t('使用的订阅'), menu('main-runtime', standing(all.director.runtime).map((x) => [x.id, x.name]), all.director.runtime, t('主 agent 使用的订阅')), t('创建和调用 agent，管理上下文。可随时更换。'))}
    <h2>${s.by === 'model' ? t('推荐的团队') : t('团队')}</h2><p class="s-note">${esc(why)}${s.grow ? ` ${esc(s.grow)}` : ''}</p>${rowsHtml()}${templatesHtml()}
    ${wishes.careful.trim() ? `<h2>${t('不能出错的部分')}</h2>${protect.map((p) => setting(`<code>${esc(p)}</code>`, btn('unprotect', t('移除'), p, 'quiet'))).join('')}<p class="s-note" style="padding-top:6px">${protect.length ? t('改动这些文件时，发布确认中会标出。') : t('未识别到具体文件。填写的内容会写入团队规则。')}</p>` : ''}
    <h2>${t('允许运行的命令')}</h2><p class="s-note">${t('用于检查改动，在本机以你的身份运行。其他命令不允许。')}</p>
    ${kits.map((id) => setting(esc(kit(id).label), btn('kit-out', t('移除'), id, 'quiet'), `<code>${esc(plain(kit(id).commands))}</code>`)).join('') || none(t('未识别到测试命令。没有命令时，团队无法自行检查改动。'))}
    ${free.length ? setting(t('添加命令'), menu('kit-in', free.map((k) => [k.id, k.label]), t('选择'), t('添加命令'))) : ''}
    <h2>${t('发布')}</h2><p class="s-note">${d.folder ? t('写入 {folder}，每次都需要确认。', { folder: target }) : t('推送到 {repo} 的 main 分支，每次都需要确认。', { repo: target })}</p>
    <div class="s-end"><button type="button" class="btn main" data-do="create" data-v=""${busy ? ' disabled' : ''}>${busy ? t('正在创建…') : t('创建项目')}</button></div>`;
}
BIND['project-name'] = (v) => (setup.name = v);
// the archivist, who keeps the context, goes with the main agent
DO['main-runtime'] = (id) => {
  for (const p of [setup.team.director, setup.team.archivist]) {
    const before = runtimeOf(p);
    p.runtime = id;
    if (runtimeOf(p) !== before) Object.assign(p, { model: null, effort: null });
  }
};
DO.unprotect = (p) => void (setup.protect = setup.protect.filter((x) => x !== p));
DO['kit-in'] = (id) => void (setup.kits = [...setup.kits, id]);
DO['kit-out'] = (id) => void (setup.kits = setup.kits.filter((k) => k !== id));
DO.create = async () => {
  const mine = setup;
  if (!mine.name.trim()) return toast(t('请输入项目名称'));
  if (mine.team.leads.some((l) => !l.title.trim())) return toast(t('请填写成员名称'));
  if (mine.busy) return;
  mine.busy = true;
  Settings.draw(true);
  try {
    const { director: main, archivist, leads } = mine.team;
    const made = await api(`/new-project/${mine.look.id}/create`, { ...mine.wishes, name: mine.name.trim(), protect: mine.protect, kits: mine.kits, team: { director: main, archivist, leads }, like: project ?? undefined });
    setup = null;
    projects = await api('/overview');
    Settings.close();
    toast(t('项目 {name} 已创建，正在读取项目结构', { name: made.name }));
    await openProject(made.id);
  } finally {
    mine.busy = false;
  }
};
