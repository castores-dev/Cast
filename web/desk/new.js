'use strict';

// ---- the projects, and a new one in three steps: where it is, what for, the team ----
// `setup` is { step, kind, where: { repo, folder, new }, folders, error, look, wishes, access, busy, nobody, s, team, name, kits,
// protect }; nobody: no tool that can lead is signed in. null = none being set up. It stays while other pages are looked at.
// The team itself is edited with team.js.
let setup = null;
const SOURCES = () => [['repo', t('Git 仓库')], ['folder', t('本机文件夹')], ['new', t('新建')]];
const PACES = () => [['save', t('节省用量')], ['normal', t('标准')], ['fast', t('更快')]];

PAGES.projects = {
  title: () => t('项目'),
  html() {
    if (setup) return setup.team?.member ? memberHtml(setup.team.member) : wizardHtml();
    const row = (p) => `<div class="s-line who"><button type="button" data-do="open-project" data-v="${esc(p.id)}"><span class="t"><b><code>${esc(p.name)}</code></b></span><span>${p.archived ? '' : projectLine(p)}</span><time>${p.id === project ? t('当前') : ''}</time></button>${p.archived ? btn('restore', t('恢复'), p.id, 'quiet') : btn('archive', t('归档'), p.id, 'quiet')}</div>`;
    const [on, away] = [projects.filter((p) => !p.archived), projects.filter((p) => p.archived)];
    return heading(t('项目'), btn('new-project', t('新建或导入'), '', 'main')) + (on.map(row).join('') || none(t('暂无项目'))) + part(t('已归档'), away.map(row));
  },
};
DO.archive = (id) => archive(id);
DO.restore = (id) => restore(id);
DO['open-project'] = (id) => {
  Settings.close();
  if (id !== project) return openProject(id);
};
async function newProject(kind = 'repo') {
  await loadBasics();
  setup = { step: 1, kind, naming: null, where: { repo: '', folder: '', new: '' }, wishes: { goal: '', careful: '', pace: 'normal', language: LANG }, access: 'project' };
  if (kind === 'folder') await readFolders('');
  Settings.top();
  setTimeout(() => $('[data-bind="where"]')?.focus());
}
DO['new-project'] = () => newProject();
// from outside of the settings: one that is being set up already goes on
const startProject = (kind) => attempt(async () => {
  Settings.show('projects');
  if (!setup) await newProject(kind);
  else if (kind && setup.step === 1) await DO.source(kind);
  Settings.draw(true);
});
$('#new').addEventListener('click', () => startProject());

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
const inFolder = (path) => (/[\\/]$/.test(path) ? path : `${path}${path.includes('\\') ? '\\' : '/'}`);
function whereHtml() {
  const { kind, where, error, busy, folders, naming } = setup;
  const hint = { repo: 'https://github.com/…', folder: '~/…', new: t('项目名称') }[kind];
  const list = kind !== 'folder' || !folders ? '' : `<div class="s-dirs"><div class="scroll">${folders.up ? `<button type="button" data-do="folder" data-v="${esc(folders.up)}"><code>..</code><span>${esc(folders.shown)}</span></button>` : ''}${folders.folders.map((f) => `<button type="button" data-do="${f.git ? 'take-folder' : 'folder'}" data-v="${esc(f.path)}" ${f.git || where.folder === f.path ? pressed(where.folder === f.path) : ''}><code>${esc(f.name)}</code><span>${f.git ? 'Git' : ''}</span></button>`).join('') || (folders.up ? '' : none(t('没有子文件夹')))}</div>${!folders.shown ? '' : naming === null ? `<button type="button" class="add" data-do="name-folder" data-v=""><span>${ic('plus')}</span>${t('新建文件夹')}</button>` : `<div class="s-mix"><code>${esc(inFolder(folders.shown))}</code>${input('folder-name', naming, t('文件夹名称'), t('文件夹名称'), 'maxlength="60" data-enter="add-folder" spellcheck="false"')}${btn('add-folder', t('创建'))}</div>`}</div>`;
  return `<div class="s-form">${pickOne('source', SOURCES(), kind, t('来源'))}<div class="s-mix">${kind === 'new' ? `<code>${esc(inFolder(basics.folder))}</code>` : ''}${input('where', where[kind], hint, t('位置'), 'maxlength="400" data-enter="look" autocapitalize="none" spellcheck="false"')}</div>${list}
    ${error ? `<p class="s-bad" role="alert">${esc(error)}</p>` : ''}<div class="s-end"><button type="button" class="btn main" data-do="look" data-v=""${busy ? ' disabled' : ''}>${busy ? t('正在读取…') : t('继续')}</button></div></div>`;
}
const readFolders = async (at) => void (setup.folders = await api(`/folders?at=${encodeURIComponent(at)}`));
DO.source = (kind) => {
  Object.assign(setup, { kind, error: '' });
  if (kind === 'folder' && !setup.folders) return readFolders('');
};
DO.folder = async (path) => {
  await readFolders(path);
  Object.assign(setup, { naming: null });
  setup.where.folder = setup.folders.shown; // where a new one would go, too
};
DO['name-folder'] = () => {
  setup.naming = '';
  setTimeout(() => $('[data-bind="folder-name"]')?.focus());
};
BIND['folder-name'] = (v) => (setup.naming = v);
DO['add-folder'] = async () => {
  if (!setup.naming.trim()) return toast(t('请输入文件夹名称'));
  const { path } = await api('/folders', { at: setup.folders.at, name: setup.naming });
  await readFolders(setup.folders.at);
  setup.naming = null;
  setup.where.folder = path;
  setTimeout(() => $('.s-dirs [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' }));
};
$('#set-body').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing || e.target.dataset.bind !== 'folder-name') return;
  e.stopPropagation(); // back to the list, not out of the settings
  setup.naming = null;
  Settings.draw(true);
});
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
  const { look: d, wishes: w, busy, nobody } = setup;
  const u = d.unseen ?? { files: 0, commits: 0 };
  const seen = !d.done ? [esc(d.name), t('正在读取…')]
    : d.isNew ? [esc(d.name), `<code>${esc(d.to)}</code>`]
      : [esc(d.name), [t('{n} 个文件', { n: d.seen.files }), d.seen.languages.map(esc).join(COMMA), t('近 90 天 {n} 次提交', { n: d.seen.commits })].filter(Boolean).join(' · ')];
  const hidden = !d.done ? '' : [u.files && t('{n} 个文件未提交', { n: u.files }), u.commits && t('{n} 个提交未推送', { n: u.commits })].filter(Boolean).join(COMMA);
  return `<div class="s-seen" role="status"><b>${seen[0]}</b><span>${seen[1]}</span>${hidden ? `<p><strong>${t('团队无法看到：{what}', { what: hidden })}</strong></p>` : ''}</div>
    <div class="s-form"><label>${t('目标')}${area('wish-text:goal', w.goal, 3, t('例如：增加登录页，并适配手机'), t('目标'))}</label><label>${t('不能出错的部分')}${area('wish-text:careful', w.careful, 2, t('例如：付款、用户数据'), t('不能出错的部分'))}</label></div>
    ${setting(t('速度'), pickOne('pace', PACES(), w.pace, t('速度')))}
    ${setting(t('团队使用的语言'), pickOne('speak', Object.entries(LANGUAGES), w.language, t('团队使用的语言')))}
    ${nobody && !busy ? `<p class="s-bad" role="alert">${t('还没有能带团队的 CLI，请先登录或接入一个')}</p>` : ''}
    <div class="s-end">${nobody ? btn('page', t('管理订阅'), 'subs') : ''}<button type="button" class="btn main" data-do="suggest" data-v="" title="${t('约需 10 秒，计入订阅用量')}"${busy ? ' disabled' : ''}>${busy ? t('正在分析…') : t('推荐团队')}</button></div>`;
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
    const { director: main, archivist, templates, maxLevels, subscriptions } = s;
    basics = { ...basics, subscriptions }; // by now every tool has been asked who is signed in
    mine.nobody = s.because === 'nobody';
    if (mine.nobody) return; // a team would be put on a tool that is not there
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
  const { s, look: d, name, wishes, access, kits, protect, team: all, busy } = setup;
  const why = s.by === 'model' ? s.why : s.because === 'quota' ? t('用量已到上限，未生成推荐') : t('无法生成推荐，请检查 CLI 登录和网络');
  const kit = (id) => basics.kits.find((k) => k.id === id);
  const plain = (commands) => commands.map(plainCommand).join(COMMA);
  const free = basics.kits.filter((k) => !kits.includes(k.id));
  const target = `<code>${esc(d.to)}${d.folder ? '' : ' main'}</code>`;
  return `<div class="s-form"><label>${t('项目名称')}${input('project-name', name, '', t('项目名称'), 'maxlength="60"')}</label></div>
    ${setting(t('主 agent 使用的订阅'), menu('main-runtime', mainChoices(all.director.runtime), all.director.runtime ?? '', t('主 agent 使用的订阅')))}
    <h2>${s.by === 'model' ? t('推荐的团队') : t('团队')}</h2><p class="s-note">${esc(why)}</p>${rowsHtml()}${templatesHtml()}
    ${wishes.careful.trim() ? `<h2>${t('不能出错的部分')}</h2>${protect.map((p) => setting(`<code>${esc(p)}</code>`, btn('unprotect', t('移除'), p, 'quiet'))).join('')}${protect.length ? '' : none(t('未识别到具体文件，已写入团队规则'))}` : ''}
    <h2>${t('权限')}</h2>${accessHtml('new-access', access)}${setting(t('上线'), target, t('每次确认后写入'), ' under')}
    ${access !== 'listed' ? '' : `<h2>${t('允许在本机运行的命令')}</h2>
    ${kits.map((id) => setting(esc(kit(id).label), btn('kit-out', t('移除'), id, 'quiet'), `<code>${esc(plain(kit(id).commands))}</code>`)).join('') || none(t('未识别到测试命令'))}
    ${free.length ? setting(t('添加命令'), menu('kit-in', free.map((k) => [k.id, k.label]), t('选择'), t('添加命令'))) : ''}`}
    <div class="s-end"><button type="button" class="btn main" data-do="create" data-v=""${busy ? ' disabled' : ''}>${busy ? t('正在创建…') : t('创建项目')}</button></div>`;
}
BIND['project-name'] = (v) => (setup.name = v);
// the archivist, who keeps the context, goes with the main agent
DO['main-runtime'] = (id) => {
  const { director: main, archivist } = setup.team;
  for (const [p, to] of [[main, id || null], [archivist, id || itsOwn({ runtime: null })]]) {
    const before = runtimeOf(p);
    p.runtime = to;
    if (runtimeOf(p) !== before) Object.assign(p, { model: null, effort: null });
  }
};
DO.unprotect = (p) => void (setup.protect = setup.protect.filter((x) => x !== p));
DO['new-access'] = (access) => void (setup.access = access);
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
    const made = await api(`/new-project/${mine.look.id}/create`, { ...mine.wishes, access: mine.access, name: mine.name.trim(), protect: mine.protect, kits: mine.kits, team: { director: main, archivist, leads }, like: project ?? undefined });
    setup = null;
    projects = await api('/overview');
    Settings.close();
    toast(t('项目 {name} 已创建，正在读取项目结构', { name: made.name }));
    await openProject(made.id);
  } finally {
    mine.busy = false;
  }
};
