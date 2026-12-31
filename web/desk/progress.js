'use strict';

// ---- beside the conversation: what is under way, what is stuck, what only waits, and the last report ----
const isOver = (x) => ['done', 'cancelled'].includes(x.status);

// The one sentence of a report that says it all: the first that is neither a heading nor a table.
function gist(text) {
  const first = String(text ?? '').split('\n').map((l) => l.trim()).find((l) => l && !/^([|#]|```|-{3,}|\*\*[^*]+\*\*[:\uff1a]?$)/.test(l)) ?? '';
  const plain = first.replace(/^([-*]|\d+[.)])\s+/, '').replace(/\*\*|`/g, '');
  return /^.*?(?:[\u3002\uff01\uff1f]|[.!?](?=\s|$))/.exec(plain)?.[0] ?? plain;
}
// The table of tasks in a report (whose columns are named by its author): the per cent first, then the task, then the rest.
function progressTable(head, rows) {
  const col = (re, not) => head.findIndex((h, i) => i !== not && re.test(h));
  const [done, task] = [col(/\u8fdb\u5ea6|progress/i), col(/\u4efb\u52a1|task/i)];
  if (task < 0 || done < 0) return null;
  const mark = col(/\u72b6\u6001|status/i, done);
  return `<ul class="pcs">${rows.map((r) => {
    const rest = r.filter((c, i) => c && ![done, task, mark].includes(i)).map(inline).join(' · ');
    return `<li><code>${inline(r[done] ?? '')}</code><div>${inline(r[task] ?? '')}</div><span>${mark < 0 ? '' : inline(r[mark] ?? '')}</span>${rest ? `<small>${rest}</small>` : ''}</li>`;
  }).join('')}</ul>`;
}
const reportHtml = (r) => `<div class="md">${md(r.text, progressTable)}${r.question ? `<p><strong>${esc(r.question)}</strong></p>` : ''}</div>`;

const SEEN = 5; // of what is under way, before the rest is asked for
const spread = new Set(); // the lines that have been opened
function renderProgress() {
  const box = $('#prog');
  if (!state) return void setHtml(box, '');
  const at = (...status) => state.tasks.filter((x) => status.includes(x.status));
  const row = (x) => `<li><button type="button" data-task="${x.id}" title="${esc(x.title)}"><b>${esc(briefly(x))}</b><code>${x.progress_pct}%</code><small>${esc(titleOf(agentById(x.owner_agent_id)) || t('未分配'))}${x.status === 'review' ? ' · <span lang="en">review</span>' : ''}</small>${bar(x.progress_pct / 100)}</button></li>`;
  const group = (name, list) => {
    const all = list.length <= SEEN + 1 || spread.has(name);
    return !list.length ? '' : `<h3>${name}</h3><ul>${(all ? list : list.slice(0, SEEN)).map(row).join('')}</ul>${all ? '' : `<button type="button" class="rest" data-spread="${name}">${t('另有 {n} 个', { n: list.length - SEEN })}</button>`}`;
  };
  // what only waits its turn is a number until somebody asks
  const line = (key, name, list, act = 'task') => (list.length ? `<div class="few"><button type="button" data-spread="${key}" aria-expanded="${spread.has(key)}">${name}<code>${list.length}</code></button>${spread.has(key) ? `<ul>${list.map((x) => `<li><button type="button" data-${act}="${x.id}" title="${esc(x.title ?? x.text)}">${esc(x.title ? briefly(x) : x.text)}</button></li>`).join('')}</ul>` : ''}</div>` : '');
  const last = state.briefing;
  const waits = waitingCards(); // what needs the user comes first
  setHtml(box, (waits.length ? `<h3>${t('待确认')}</h3>${waits.map((d) => `<button type="button" class="wait" data-card="${d.id}" aria-current="${d.id === asking}"><b>${esc(d.title)}</b></button>`).join('')}` : '')
    + group(t('进行中'), at('doing', 'review')) + group(t('受阻'), at('blocked'))
    + (last ? `<h3>${t('最近汇报')}<time>${when(last.created_at)}</time></h3><button type="button" class="last" data-report="${last.id}"><span>${esc(gist(last.progress_md))}</span>${last.open_question ? `<strong>${esc(last.open_question)}</strong>` : ''}</button>` : '')
    + line('queuing', t('等待上线'), at('queuing')) + line('todo', t('未开始'), at('todo')) + line('done', t('最近完成'), at('done').sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))) + line('later', t('以后再做'), state.later, 'later'));
}
$('#prog').addEventListener('click', (e) => {
  const { task, report, later, card: id, spread: key } = e.target.closest('button')?.dataset ?? {};
  if (key) {
    spread.has(key) ? spread.delete(key) : spread.add(key);
    renderProgress();
    $(`#prog [data-spread="${key}"]`)?.focus({ preventScroll: true });
  } else if (id) {
    if (narrow.matches) showIndex(false);
    showCard(Number(id));
  } else if (task) Settings.show('tasks', Number(task));
  else if (report) Settings.show('reports', Number(report));
  else if (later) Settings.show('tasks', 'later');
});
