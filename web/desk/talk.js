'use strict';

// ---- the conversation: what the CEO wrote, what became of it, the decisions, the reports, the tasks in between ----
const log = $('#log');
const field = $('#in');
let items = []; // the loaded part of the feed, the oldest first
let older = null; // where the part before it starts; null = that is all there is
let loadingOlder = false;
const unfolded = new Set(); // what has been opened by hand: 'd12', 'r4', 'w5-91'
let stick = true; // stay at the end when something is added
let quiet = 0; // until then scrolling is ours, not the user's

const toEnd = () => stick && (log.scrollTop = log.scrollHeight);
new ResizeObserver(toEnd).observe(log); // the field below grows with what is typed: the card stays in view
const feedPath = (query) => inProject(`/feed${query}`);

async function loadFeed() {
  const asked = project;
  const page = await api(feedPath(''));
  if (asked !== project) return;
  const from = page.items[0]?.at ?? '';
  const known = items.findIndex((x) => x.key === page.items[0]?.key);
  if (!items.length || (known < 0 && items.at(-1).at < from)) { // the first time, or too much has happened since to join on
    items = page.items;
    older = page.older;
  } else {
    const keys = new Set(page.items.map((x) => x.key));
    items = [...items.filter((x) => x.at <= from && !keys.has(x.key)), ...page.items];
  }
  renderFeed();
}
async function loadOlder(query = `?before=${encodeURIComponent(older)}`) {
  if (loadingOlder || !older) return;
  loadingOlder = true;
  const asked = project;
  try {
    const page = await api(feedPath(query));
    if (asked !== project) return;
    const keys = new Set(items.map((x) => x.key));
    items = [...page.items.filter((x) => !keys.has(x.key)), ...items];
    older = page.older;
    const [height, top] = [log.scrollHeight, log.scrollTop];
    renderFeed();
    log.scrollTop = top + log.scrollHeight - height; // what is being read stays where it is
  } finally {
    loadingOlder = false;
  }
}

const IDEA = {
  planned: () => t('已立项'), merged: () => t('已并入'), answered: () => '', clarify: () => t('需要确认'), rejected: () => t('建议不做'), ceo: () => t('由你处理'), closed: () => t('已处理'),
};
const SETTLED = { rework: () => t('已退回补充'), withdrawn: () => t('已撤回'), defaulted: () => t('超时，按默认执行') };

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

// a decision that has been taken: one line that opens to everything there was to choose from
function pastHtml(d, open) {
  const a = d.answer ?? {};
  const label = SETTLED[d.status]?.();
  const chosen = answerOf(d);
  const questions = d.card.questions ?? [];
  const list = questions.map((q) => {
    const got = a.answers?.[q.id] ?? {};
    return `${questions.length > 1 || q.question !== d.title ? `<h3>${inline(q.question)}</h3>` : ''}<ul>${q.options.map((o) => `<li${got.option === o.id ? ' class="on"' : ''}><b>${esc(o.label)}</b>${got.option === o.id ? `<em>${t('已选择')}</em> ` : ''}${esc(meaning(o.cost))}</li>`).join('')}${got.other ? `<li class="on"><b>${esc(got.other)}</b></li>` : ''}</ul>`;
  }).join('');
  const inside = open ? `<div class="in"><div class="md">${md(d.context)}</div>${list || `<h3>${inline(d.card.question ?? '')}</h3>`}${!questions.length && a.text ? `<p>${esc(a.text)}</p>` : ''}${a.rework !== undefined ? `<p>${t('要求补充：')}${esc(a.rework)}</p>` : ''}${filesHtml(a.files)}</div>` : '';
  return `<section class="was" data-decision="${d.id}"><button type="button" data-open="d${d.id}" aria-expanded="${open}"><span>${esc(d.title)}</span><b>${esc(label ? (chosen && d.status === 'defaulted' ? `${chosen} · ${label}` : label) : chosen)}</b></button>${inside}</section>`;
}
// what was decided, in as few words as the card has for it
function answerOf(d) {
  const a = d.answer;
  if (!a || a.rework !== undefined) return '';
  if (a.text !== undefined) return a.text;
  return (d.card.questions ?? []).map((q) => {
    const got = a.answers?.[q.id];
    return q.options.find((o) => o.id === got?.option)?.label ?? got?.other ?? '';
  }).filter(Boolean).join(' · ');
}
const meaning = (cost) => (/^[\s—–-]*$/.test(cost ?? '') ? '' : cost); // a dash says that there is no cost

// The feed as blocks, each with a key: days, single entries, and tasks that follow each other folded into one line.
function blocks() {
  const out = [];
  let day = null;
  let work = null;
  const lastReport = items.findLast((x) => x.kind === 'report')?.key;
  for (const x of items) {
    if (dayOf(x.at) !== day) {
      day = dayOf(x.at);
      work = null;
      out.push({ key: `day${day}`, html: `<p class="day">${dayName(x.at)}</p>` });
    }
    if (x.kind === 'task') {
      if (!work) out.push((work = { key: `w${x.key}`, tasks: [] }));
      work.tasks.push(x);
      continue;
    }
    work = null;
    out.push({ key: x.key, html: entryHtml(x, lastReport) });
  }
  for (const b of out) if (b.tasks) b.html = workHtml(b);
  return out;
}
function entryHtml(x, lastReport) {
  if (x.kind === 'idea') {
    const gone = x.status === 'closed' && !items.some((y) => y.kind === 'reply' && y.id === x.id);
    const after = x.status === 'new' ? `<p class="sent"><span>${t('已发送，等待处理')}</span><button type="button" class="to" data-close="${x.id}">${t('撤下')}</button></p>` : gone ? `<p class="sent">${t('已撤下')}</p>` : '';
    return `<div><div class="you"><div>${esc(x.text)}${filesHtml(x.files)}</div></div>${after}</div>`;
  }
  if (x.kind === 'reply') {
    const label = (IDEA[x.status] ?? (() => ''))();
    const task = x.task ? `<button type="button" class="to" data-task="${x.task.id}">${esc(x.task.title)}</button>` : '';
    return `<div class="me">${label || task ? `<p class="tag">${label ? `<b>${label}</b>` : ''}${task}</p>` : ''}<div class="md">${md(x.note)}</div></div>`;
  }
  if (x.kind === 'decision') return pastHtml(x.decision, unfolded.has(`d${x.decision.id}`));
  // of the reports, the last one is the one that counts
  const last = x.key === lastReport;
  const open = last !== unfolded.has(`r${x.id}`);
  const text = `<div class="md">${md(x.text, progressTable)}${x.question ? `<p><strong>${esc(x.question)}</strong></p>` : ''}</div>`;
  return last ? `<div class="me">${text}</div>` : `<div class="work"><button type="button" data-open="r${x.id}" aria-expanded="${open}">${t('进度汇报')} · ${hm(x.at)}</button>${open ? `<div class="me" style="color:var(--ink)">${text}</div>` : ''}</div>`;
}
function workHtml(b) {
  const n = (what) => b.tasks.filter((x) => x.what === what).length;
  const parts = [n('created') && t('创建 {n} 个任务', { n: n('created') }), n('done') && t('完成 {n} 个任务', { n: n('done') })].filter(Boolean);
  const open = unfolded.has(b.key);
  return `<div class="work"><button type="button" data-open="${b.key}" aria-expanded="${open}">${parts.join(COMMA)}</button>${open ? `<ul>${b.tasks.map((x) => `<li><span>${x.what === 'done' ? t('完成') : t('创建')} · <button type="button" class="to" data-task="${x.task.id}">${esc(x.task.title)}</button>${agentById(x.owner) ? ` · ${esc(titleOf(agentById(x.owner)))}` : ''}</span><time>${hm(x.at)}</time></li>`).join('')}</ul>` : ''}</div>`;
}

// Each block keeps its element while its text stays the same, so nothing jumps or loses the focus.
let first = true;
function renderFeed() {
  const box = $('#feed');
  const had = new Map([...box.children].map((e) => [e.dataset.key, e]));
  const list = [...(older ? [{ key: 'older', html: `<p class="older">${t('正在读取更早的记录…')}</p>` }] : []), ...blocks()];
  if (!list.length && !state?.decisions.length) list.push({ key: 'empty', html: `<p class="gone">${t('还没有对话。在下方输入需求、想法，或添加图片和文件。')}</p>` });
  let at = box.firstElementChild;
  for (const b of list) {
    let e = had.get(b.key);
    had.delete(b.key);
    if (!e || e.shown !== b.html) {
      const fresh = el(b.html);
      fresh.dataset.key = b.key;
      fresh.shown = b.html;
      if (!e && !first && !loadingOlder) fresh.classList.add('new');
      if (e) {
        const focus = e.contains(document.activeElement) && document.activeElement.dataset.open;
        if (at === e) at = fresh;
        e.replaceWith(fresh);
        if (focus) $(`[data-open="${focus}"]`, fresh)?.focus({ preventScroll: true });
      }
      e = fresh;
    }
    if (e === at) at = at.nextElementSibling;
    else box.insertBefore(e, at);
  }
  for (const e of had.values()) e.remove();
  first = false;
  toEnd();
  box.querySelectorAll('img').forEach((i) => i.complete || (i.onload = toEnd));
  spy();
}
const fold = (key) => {
  unfolded.has(key) ? unfolded.delete(key) : unfolded.add(key);
  stick = false;
  renderFeed();
};
log.addEventListener('scroll', () => {
  if (performance.now() > quiet) stick = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  if (log.scrollTop < 240 && older && performance.now() > quiet) attempt(() => loadOlder());
  spy();
  $('#latest').hidden = log.scrollHeight - log.scrollTop - log.clientHeight < log.clientHeight * 1.5;
});
$('#latest').addEventListener('click', () => {
  held = null;
  stick = true;
  toEnd();
  field.focus({ preventScroll: true });
});
$('#feed').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const { open, task, close } = b.dataset;
  if (open) fold(open);
  else if (task) Settings.show('tasks', Number(task));
  else if (close && confirm(t('撤下这条消息？还没有处理，撤下后不再处理。'))) attempt(async () => {
    await api(inProject(`/ideas/${close}/close`), {});
    await loadFeed();
  });
});

// ---- what needs a decision: one card at a time, right above the field ----
let asking = null; // the id of the card that is shown
const answers = {}; // decision → { picked: { question: { option, other } }, text, back, files }: what has been put in so far
let compare = stored.get('desk-compare') === '1';
const draftFor = (id) => (answers[id] ??= { picked: {}, text: '', back: null, files: [] });
const waitingCards = () => [...(state?.decisions ?? [])].sort((a, b) => a.id - b.id);
const card = () => waitingCards().find((d) => d.id === asking);
const CONFIDENCE = { high: () => t('把握：高'), medium: () => t('把握：中'), low: () => t('把握：低') };

function optionHtml(q, o, n, chosen) {
  const says = [o.id === q.recommendation && `<em>${t('推荐')}</em>`, o.id === q.default_option && `<em>${t('默认')}</em>`, o.reversible === false && `<em class="no">${t('不可撤销')}</em>`].filter(Boolean).join('');
  const why = [...(o.pros ?? []).map((x) => `<span><i>+</i>${esc(x)}</span>`), ...(o.cons ?? []).map((x) => `<span><i>−</i>${esc(x)}</span>`)].join('');
  return `<button type="button" class="opt" role="radio" aria-checked="${chosen}" data-key="o-${esc(q.id)}-${esc(o.id)}" data-q="${esc(q.id)}" data-o="${esc(o.id)}"><kbd>${n + 1}</kbd><span><b>${esc(o.label)}</b>${says}<span>${esc(meaning(o.cost))}</span></span></button>${compare && why ? `<div class="pros">${why}</div>` : ''}`;
}
function askHtml(d) {
  const a = draftFor(d.id);
  const deploy = d.kind === 'deploy';
  const questions = d.card.questions ?? [];
  const area = (key, value, hint) => `<textarea rows="1" data-key="${esc(key)}" placeholder="${hint}" aria-label="${hint}">${esc(value)}</textarea>`;
  const from = [titleOf(agentById(d.raised_by)) || d.raised_by_name, when(d.created_at), d.default_deadline && t('{time} 前未确认，按默认选项执行', { time: when(d.default_deadline) })].filter(Boolean).map(esc).join(' · ');
  const rest = waitingCards().length - 1;
  const body = d.kind === 'open'
    ? `<div class="q"><h3>${inline(d.card.question)}</h3><p class="from">${esc(d.card.why_no_options)}</p><div class="words">${area('text', a.text, t('回答'))}</div></div>`
    : questions.map((q) => `<div class="q">${questions.length > 1 || q.question !== d.title ? `<h3>${inline(q.question)}${CONFIDENCE[q.confidence] ? `<small>${CONFIDENCE[q.confidence]()}</small>` : ''}</h3>` : ''}
        <div class="opts" role="radiogroup" aria-label="${esc(q.question)}">${q.options.map((o, n) => optionHtml(q, o, n, a.picked[q.id]?.option === o.id)).join('')}</div>
        ${deploy || a.back !== null ? '' : `<div class="words">${area(`other-${q.id}`, a.picked[q.id]?.other, t('其他回答或补充说明'))}</div>`}</div>`).join('');
  const back = a.back !== null
    ? `<div class="words">${area('back', a.back, t('需要补充什么？'))}</div><div class="acts"><button type="button" class="btn main" data-act="send-back">${t('退回补充')}</button><button type="button" class="btn quiet" data-act="no-back">${t('取消')}</button></div>`
    : `<div class="acts"><button type="button" class="btn main" data-act="send" data-key="send">${t('确认')}</button>
        ${questions.length > 1 ? `<button type="button" class="btn" data-act="all">${t('全部按推荐')}</button>` : ''}
        ${deploy ? '' : `<label class="btn quiet">${t('附件')}<input type="file" multiple accept="image/*,.pdf,.md,.markdown,.txt" data-files aria-label="${t('添加附件')}"></label>`}
        <span></span>${questions.length ? `<button type="button" class="btn quiet" data-act="compare" data-key="compare" aria-expanded="${compare}">${t('对比')}</button>` : ''}
        ${d.kind === 'choice' ? `<button type="button" class="btn quiet" data-act="back">${t('要求补充')}</button>` : ''}</div>`;
  const keys = questions.length === 1 && a.back === null ? `<p class="hint" style="margin-top:10px"><kbd style="margin-left:0">1–${questions[0].options.length}</kbd>${t('选择')}<kbd>Enter</kbd>${t('确认')}</p>` : '';
  return `<section class="ask" aria-label="${t('待确认')}"><h2>${esc(d.title)}</h2><p class="from">${from}${rest ? ` · ${t('另有 {n} 项待确认', { n: rest })}` : ''}</p>
    <div class="why md${d.context.length > 420 ? ' long scroll' : ''}">${md(d.context)}</div>${d.card.adr_path ? `<p class="from"><code>${esc(d.card.adr_path)}</code></p>` : ''}
    ${body}${a.files.length ? `<div class="chips">${chipsOf(a.files)}</div>` : ''}${back}${keys}</section>`;
}
function renderAsk({ typed = false } = {}) {
  const box = $('#ask');
  const list = waitingCards();
  if (!list.some((d) => d.id === asking)) asking = list[0]?.id ?? null;
  const d = card();
  const active = box.contains(document.activeElement) ? document.activeElement : null;
  // somebody is writing in it: what comes in meanwhile waits
  if (!typed && active?.matches('textarea') && Number(box.dataset.id) === asking) return;
  const [key, from, to] = [active?.dataset.key, active?.selectionStart, active?.selectionEnd];
  const other = Number(box.dataset.id) !== asking;
  box.dataset.id = asking ?? '';
  if (!setHtml(box, d ? askHtml(d) : '')) return;
  const again = key && $(`[data-key="${CSS.escape(key)}"]`, box);
  if (again) {
    again.focus({ preventScroll: true });
    if (again.matches('textarea')) again.setSelectionRange(from, to);
  }
  if (other) toEnd();
}
function choose(qid, option) {
  const got = (draftFor(asking).picked[qid] ??= {});
  got.option = got.option === option ? undefined : option;
  renderAsk({ typed: true });
}
async function answer(body) {
  const d = card();
  const a = draftFor(d.id);
  if (answer.busy) return;
  answer.busy = true;
  $('#ask').querySelectorAll('button').forEach((b) => (b.disabled = true));
  try {
    const r = await api(`/decisions/${d.id}/answer`, a.files.length ? { ...body, files: toSend(a.files) } : body);
    delete answers[d.id];
    state.decisions = state.decisions.filter((x) => x.id !== d.id);
    stick = true;
    toast(r.error ? t('已记录，但：{error}', { error: serverText(r.error, word) }) : r.deployed ? t('已批准发布 {commit}', { commit: r.deployed.slice(0, 8) }) : body.rework ? t('已退回补充') : t('已确认'));
    log.focus({ preventScroll: true });
  } catch (e) {
    toast(e.message);
  } finally {
    answer.busy = false;
    $('#ask').shown = null;
  }
  renderAsk({ typed: true });
  await refresh();
}
function confirmCard() {
  const d = card();
  if (!d) return;
  const a = draftFor(d.id);
  if (d.kind === 'open') return a.text.trim() || a.files.length ? answer({ text: a.text }) : toast(t('请先填写回答'));
  const body = {};
  for (const q of d.card.questions) {
    const { option, other } = a.picked[q.id] ?? {};
    if (!option && !other?.trim()) return toast(d.card.questions.length > 1 ? t('还没有选择：{question}', { question: q.question }) : t('请先选择一项'));
    body[q.id] = { option, other: other?.trim() || undefined };
  }
  return answer({ answers: body });
}
$('#ask').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const a = draftFor(asking);
  if (b.dataset.unfile) a.files.splice(b.dataset.unfile, 1);
  else if (b.dataset.o) return choose(b.dataset.q, b.dataset.o);
  switch (b.dataset.act) {
    case 'send': return void confirmCard();
    case 'send-back': return void (a.back.trim() ? answer({ rework: a.back.trim() }) : toast(t('请写明需要补充什么')));
    case 'all':
      for (const q of card().card.questions) (a.picked[q.id] ??= {}).option = q.recommendation;
      break;
    case 'compare':
      compare = !compare;
      stored.set('desk-compare', compare ? '1' : '');
      break;
    case 'back': a.back = ''; break;
    case 'no-back': a.back = null; break;
    default:
  }
  renderAsk({ typed: true });
  if (b.dataset.act === 'back') $('[data-key="back"]').focus();
  if (['compare', 'back'].includes(b.dataset.act)) toEnd();
});
$('#ask').addEventListener('input', (e) => {
  const { key } = e.target.dataset;
  const a = draftFor(asking);
  if (key === 'text' || key === 'back') a[key] = e.target.value;
  else if (key?.startsWith('other-')) (a.picked[key.slice(6)] ??= {}).other = e.target.value;
});
$('#ask').addEventListener('change', async (e) => {
  if (!e.target.matches('[data-files]')) return;
  const id = asking;
  await addFiles(draftFor(id).files, [...e.target.files]);
  if (id === asking) renderAsk({ typed: true });
});
$('#ask').addEventListener('focusout', () => setTimeout(() => $('#ask').contains(document.activeElement) || renderAsk()));
$('#ask').addEventListener('keydown', (e) => {
  if (e.target.matches('textarea') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('#ask [data-act="send"], #ask [data-act="send-back"]')?.click();
  }
});
const optionButton = (q, id) => $(`#ask [data-key="o-${CSS.escape(q)}-${CSS.escape(id)}"]`);
// Numbers and arrows choose, Enter confirms: only while nobody is typing, and never on anything but the card in view.
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || Settings.open || !card()) return;
  if (e.target.matches('input, textarea') || draftFor(asking).back !== null) return;
  const { questions } = card().card;
  if (!questions) return;
  const picked = draftFor(asking).picked;
  const q = questions.find((x) => x.id === e.target.dataset?.q) ?? questions.find((x) => !picked[x.id]?.option) ?? questions.at(-1);
  const at = q.options.findIndex((o) => o.id === picked[q.id]?.option);
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (/^[1-9]$/.test(e.key) && q.options[e.key - 1]) {
    const { id } = q.options[e.key - 1];
    if (id !== picked[q.id]?.option) choose(q.id, id);
    // the focus leaves whatever button it was on, so that Enter confirms; with a question still open the next number is for that one
    const open = questions.some((x) => !draftFor(asking).picked[x.id]?.option);
    (open ? log : optionButton(q.id, id))?.focus({ preventScroll: true });
  } else if (step && (e.target === document.body || e.target === log || e.target.closest('.opts'))) {
    const next = q.options[at < 0 ? (step > 0 ? 0 : q.options.length - 1) : (at + step + q.options.length) % q.options.length];
    if (next.id !== picked[q.id]?.option) choose(q.id, next.id);
    optionButton(q.id, next.id)?.focus({ preventScroll: true });
  } else if (e.key === 'Enter' && (e.target === document.body || e.target === log || (e.target.matches('.opt') && e.target.getAttribute('aria-checked') === 'true'))) confirmCard();
  else return;
  e.preventDefault();
});

// ---- the index of decisions ----
let entries = [];
let moreEntries = false;
let find = '';
async function loadIndex(more = false) {
  const asked = project;
  const q = find;
  const before = more ? `&before=${entries.at(-1).id}` : '';
  const r = await api(inProject(`/decisions?q=${encodeURIComponent(q)}${before}`));
  if (asked !== project || q !== find) return;
  // whoever has gone further back keeps that part
  const kept = more ? [...entries, ...r.entries] : q || entries.length <= r.entries.length ? r.entries : [...r.entries, ...entries.filter((x) => x.at < r.entries.at(-1)?.at)];
  entries = kept.filter((x, i) => kept.findIndex((y) => y.id === x.id) === i);
  if (more || entries.length === r.entries.length) moreEntries = r.more;
  renderIndex();
}
function renderIndex() {
  const waits = find ? [] : waitingCards();
  const days = Map.groupBy(entries, (x) => dayOf(x.at));
  const line = (x) => `<button type="button" class="ix" data-go="${x.id}"><b>${esc(SETTLED[x.status] && x.status !== 'defaulted' ? SETTLED[x.status]() : x.answer || x.title)}</b><span>${esc(x.title)}</span></button>`;
  setHtml($('#list'), (waits.length ? `<section><h3>${t('待确认')}</h3>${waits.map((d) => `<button type="button" class="ix wait" data-now="${d.id}" aria-current="${d.id === asking}"><b>${esc(d.title)}</b></button>`).join('')}</section>` : '')
    + ([...days].map(([, list]) => `<section><h3>${dayName(list[0].at)}</h3>${list.map(line).join('')}</section>`).join('') || (waits.length ? '' : `<p class="none">${find ? t('没有匹配的决策') : t('暂无决策')}</p>`))
    + (moreEntries ? `<button type="button" class="ix more" data-more>${t('显示更早的决策')}</button>` : ''));
  spy();
}
// marks the decision that the conversation is at
let held = null; // the one jumped to stays marked until the user scrolls: near either end it cannot reach the line below
for (const type of ['wheel', 'touchmove', 'keydown']) log.addEventListener(type, () => (held = null), { passive: true });
function spy() {
  let at = null;
  const line = log.scrollTop + log.clientHeight * 0.36;
  for (const e of $('#feed').querySelectorAll('[data-decision]')) if (e.offsetTop <= line) at = e.offsetTop + e.offsetHeight > log.scrollTop ? e.dataset.decision : null;
  for (const x of $('#list').querySelectorAll('[data-go]')) x.classList.toggle('at', x.dataset.go === (held ?? at));
}
let jumped = null;
async function jumpTo(id) {
  if (!items.some((x) => x.kind === 'decision' && x.decision.id === id)) await loadOlder(`?decision=${id}`);
  const target = `d${id}`;
  if (jumped && jumped !== target) unfolded.delete(jumped);
  unfolded.add((jumped = target));
  stick = false;
  renderFeed();
  const e = $(`[data-decision="${id}"]`);
  if (!e) return;
  held = String(id);
  spy();
  quiet = performance.now() + 900;
  const top = e.offsetTop - log.clientHeight / 3;
  const far = Math.abs(top - log.scrollTop) > log.clientHeight * 2; // rolling through weeks would only take time
  log.scrollTo({ top, behavior: calm || far ? 'auto' : 'smooth' });
  e.classList.add('hit');
  setTimeout(() => $(`[data-decision="${id}"]`)?.classList.remove('hit'), 1800);
}
function showCard(id) {
  held = null;
  asking = id;
  stick = true;
  renderAsk({ typed: true });
  renderIndex();
  toEnd();
  ($('#ask .opt') ?? $('#ask textarea'))?.focus({ preventScroll: true });
}
const narrow = matchMedia('(max-width: 1099px)');
const phone = matchMedia('(max-width: 760px)');
$('#list').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if ('more' in b.dataset) return void attempt(() => loadIndex(true));
  if (narrow.matches) showIndex(false);
  if (b.dataset.now) showCard(Number(b.dataset.now));
  else attempt(() => jumpTo(Number(b.dataset.go)));
});
$('#q').addEventListener('input', (e) => {
  clearTimeout(loadIndex.timer);
  loadIndex.timer = setTimeout(() => {
    find = e.target.value.trim();
    entries = [];
    attempt(() => loadIndex());
  }, 180);
});
function showIndex(yes) {
  $('#app').classList.toggle('wide', !yes);
  $('#fold').textContent = yes ? t('收起决策') : t('展开决策');
  $('#fold').setAttribute('aria-expanded', yes);
}
$('#fold').addEventListener('click', () => {
  const yes = $('#app').classList.contains('wide');
  showIndex(yes);
  if (!narrow.matches) stored.set('desk-index', yes ? '' : 'closed');
});
const fitIndex = () => showIndex(!narrow.matches && stored.get('desk-index') !== 'closed');
narrow.addEventListener('change', fitIndex);
fitIndex();

// ---- the field: a message to the main agent, with pictures and files ----
let files = [];
function renderChips() {
  $('#chips').hidden = !files.length;
  $('#chips').innerHTML = chipsOf(files);
  toEnd();
}
async function attach(list) {
  await addFiles(files, [...list]);
  renderChips();
  field.focus();
}
async function send() {
  const text = field.value.trim();
  if ((!text && !files.length) || send.busy) return field.focus();
  send.busy = $('#send').disabled = true;
  try {
    await api(inProject('/ideas'), { text, files: toSend(files) });
    field.value = '';
    stored.set(`desk-draft-${project}`, '');
    files = [];
    renderChips();
    stick = true;
    await loadFeed();
  } catch (e) {
    toast(e.message);
  } finally {
    send.busy = $('#send').disabled = false;
    field.focus();
  }
}
$('#say').addEventListener('submit', (e) => {
  e.preventDefault();
  send();
});
field.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  send();
});
field.addEventListener('input', () => stored.set(`desk-draft-${project}`, field.value));
field.addEventListener('paste', (e) => {
  if (!e.clipboardData.files.length) return;
  e.preventDefault();
  attach(e.clipboardData.files);
});
$('#file').addEventListener('change', (e) => {
  attach(e.target.files).then(() => (e.target.value = ''));
});
$('#chips').addEventListener('click', (e) => {
  const at = e.target.closest('[data-unfile]')?.dataset.unfile;
  if (at === undefined) return;
  files.splice(at, 1);
  renderChips();
  field.focus();
});
const over = (yes) => $('#box').classList.toggle('over', yes);
$('#talk').addEventListener('dragover', (e) => {
  e.preventDefault();
  over(true);
});
$('#talk').addEventListener('dragleave', (e) => $('#talk').contains(e.relatedTarget) || over(false));
$('#talk').addEventListener('drop', (e) => {
  e.preventDefault();
  over(false);
  if (e.dataTransfer.files.length) attach(e.dataTransfer.files);
});

// ---- the line on top, and what keeps the team from working ----
function noticeLines() {
  const lines = [];
  for (const s of state.subscriptions ?? []) {
    const q = state.quota.find((x) => x.runtime === s.id);
    const who = usersOf(s);
    if (s.use === 'off') {
      if (who) lines.push(t('{name} 已停用，{who}暂停运行。可在“设置 · 订阅”中启用。', { name: s.name, who }));
    } else if (q?.limited) lines.push(t('{name} 用量已用完，{time} 重新检查。', { name: s.name, time: when(q.next_probe_at) }));
    else if (q?.held) {
      const w = windowsOf(s).find((x) => x.kind === q.held);
      if (w) lines.push(t('{name} 已到你设置的上限（{window} {at}），{time} 重置后继续。', { name: s.name, window: w.name, at: pct(w.at), time: when(w.reset) }));
    }
  }
  return lines;
}
function renderBar() {
  const p = here();
  $('#name').textContent = p?.name ?? '';
  document.title = `${p?.waiting ? `(${p.waiting}) ` : ''}${p?.name ?? 'Castores'}`;
  field.placeholder = phone.matches ? t('发送需求或想法') : t('给 {name} 发送需求、想法、图片或文件', { name: p?.name ?? '' });
  field.setAttribute('aria-label', field.placeholder);
  $('#all').hidden = !state;
  $('#all').textContent = state?.project.paused ? t('全部继续') : t('全部暂停');
  const lines = state ? noticeLines() : [];
  $('#notice').hidden = !lines.length;
  setHtml($('#notice'), lines.map(esc).join('<br>'));
}
$('#all').addEventListener('click', () => attempt(async () => {
  const paused = state.project.paused;
  if (!paused && !confirm(t('暂停全部任务？正在运行的步骤会立即中断，进度保留，继续后接着做。'))) return;
  await api(inProject(paused ? '/resume' : '/pause'), {});
  toast(paused ? t('已继续') : t('已暂停'));
  await refresh();
}));
