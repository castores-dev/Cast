'use strict';

// ---- opening a project, and keeping everything on the page up to date ----
async function refresh() {
  if (!project) {
    if (!basics) return;
    await loadBasics();
    return void Settings.draw();
  }
  const asked = project;
  const [next, doing] = await Promise.all([api(inProject('/state')), api(inProject('/now'))]);
  if (asked !== project) return; // another project was opened meanwhile
  state = next;
  now = doing;
  render();
}
function render() {
  const p = here();
  if (p && state) Object.assign(p, { waiting: state.decisions.length, paused: state.project.paused, archived: state.project.archived });
  renderSide();
  renderBar();
  renderAsk();
  renderProgress();
  renderIndex();
  renderFeed(); // whether the main agent is at work shows at its end
  if (state) renderDials();
  Settings.draw();
}
async function openProject(id) {
  Preview.reset();
  if (project) stored.set(`desk-draft-${project}`, field.value);
  project = id;
  stored.set('desk-project', id);
  state = usage = memory = agentInfo = plan = reported = changes = change = tested = null;
  earlier = [];
  moreEarlier = true;
  items = [];
  entries = [];
  older = asking = null;
  first = stick = true;
  loaded = false;
  subject = null;
  now = { agents: {}, workers: {} };
  files = [];
  renderChips();
  field.value = stored.get(`desk-draft-${id}`) ?? '';
  $('#q').value = find = '';
  $('#feed').replaceChildren();
  render();
  $('#projs .on')?.scrollIntoView({ block: 'nearest' }); // among many
  await refresh();
  await Promise.all([loadFeed(), loadIndex()]);
  Settings.load();
  if (matchMedia('(hover: hover)').matches && !Settings.open) (card() ? log : field).focus({ preventScroll: true });
}

async function loadProjects() {
  projects = await api('/overview');
  if (!projects.some((p) => p.id === project)) {
    const last = projects.find((p) => p.id === stored.get('desk-project')) ?? projects.find((p) => !p.archived) ?? projects[0];
    if (last) return openProject(last.id);
  }
  renderSide();
  renderBar();
}

// What has changed comes in a burst: it is fetched once, a moment later.
const changed = new Set();
let soon = null;
const FEED = ['idea', 'decision', 'talk'];
function onChange({ projectId, type }) {
  if (type === 'system') return void refreshSystem();
  const mine = projectId === project || projectId === '*';
  if (type === 'preview') return void (mine && attempt(Preview.changed));
  changed.add(mine ? type : 'elsewhere');
  soon ??= setTimeout(() => attempt(async () => {
    soon = null;
    const what = [...changed];
    changed.clear();
    await loadProjects();
    if (!what.some((x) => x !== 'elsewhere') || !project) return;
    await refresh();
    if (what.some((x) => FEED.includes(x))) await loadFeed();
    if (what.includes('decision')) await loadIndex();
    if (Settings.open && Settings.page === 'reports' && what.includes('briefing')) await Settings.load();
    if (Settings.open && ['changes', 'tests'].includes(Settings.page) && what.some((x) => ['run', 'worker', 'agent', 'decision'].includes(x))) await Settings.load();
    if (Settings.open && Settings.page === 'members' && what.some((x) => ['run', 'message'].includes(x))) await loadAgent();
    if (what.includes('skill')) await (Settings.open && Settings.page === 'skills' ? Settings.load() : loadSkills());
    if (Settings.open && ['ctx', 'members'].includes(Settings.page) && what.some((x) => ['memory', 'settings', 'agent'].includes(x))) await Settings.load();
    Settings.draw();
  }), 300);
}

// The log of a run grows without a word: while somebody is at work, the page asks what they do.
const LOOK_MS = 3000;
let looks = 0;
setInterval(() => {
  if (document.hidden || !state || !here()?.running) return;
  if (++looks % 5 === 0 && Settings.open && ['changes', 'tests'].includes(Settings.page)) Settings.load(); // both grow without a word, too
  const asked = project;
  api(inProject('/now')).then((next) => {
    if (asked !== project) return;
    now = next;
    renderSide();
  }, () => {});
}, LOOK_MS);

async function refreshSystem() {
  clearTimeout(refreshSystem.timer);
  let next;
  try {
    next = await api('/system');
  } catch {
    $('#link').textContent = t('连接已断开，正在重新连接…');
    refreshSystem.timer = setTimeout(refreshSystem, 2000);
    return;
  }
  // a new process came up: load its version of this page too
  if (system && next.commit !== system.commit) return location.reload();
  const back = $('#link').textContent !== '';
  system = next;
  $('#link').textContent = '';
  const update = next.diskCommit && next.diskCommit !== next.commit;
  $('#update').hidden = !update && !next.draining;
  $('#update').textContent = next.draining ? t('正在重启…') : t('有新版本');
  if (next.draining) refreshSystem.timer = setTimeout(refreshSystem, 3000);
  Settings.draw();
  if (back) onChange({ projectId: '*', type: 'task' });
  // a subscription's window reset while the page was open: nothing else would tell
  else if (state?.quota.some((q) => [q.five_hour_resets_at, q.seven_day_resets_at].some((at) => at && new Date(at) <= new Date()))) refresh().catch(() => {});
}
$('#update').addEventListener('click', () => Settings.show('general'));

$('#side-open').addEventListener('click', () => $('#side-open').setAttribute('aria-expanded', $('#app').classList.toggle('aside')));

const events = new EventSource('/api/events');
events.onmessage = (e) => onChange(JSON.parse(e.data));
// the stream drops while the coordinator restarts; pick up the new process when it is back
events.onerror = () => setTimeout(refreshSystem, 2000);

(async () => {
  await attempt(async () => {
    project = null;
    await loadProjects();
    accounts = await api('/accounts').catch(() => ({}));
    if (state) render();
    // nothing there yet: the way to the first project
    if (!projects.length) Settings.show('projects');
  });
  refreshSystem();
  setInterval(refreshSystem, 60_000); // notice new code on disk
})();
