'use strict';

// ---- the conversation: what the CEO says, on the right, what the main agent answers, and the decisions. The work goes on beside it (progress.js). ----
const log = $('#log');
const field = $('#in');
let items = []; // the loaded part of the feed, the oldest first
let older = null; // where the part before it starts; null = that is all there is
let loadingOlder = false;
let loaded = false; // the feed of the open project is there
const unfolded = new Set(); // what has been opened by hand: 'd12' a decision, '4-7' a long answer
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
  loaded = true;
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

const SETTLED = { rework: () => t('已退回补充'), withdrawn: () => t('已撤回'), defaulted: () => t('超时，按默认执行') };

// a decision that has been taken, with everything there was to choose from
function pastHtml(d) {
  const a = d.answer ?? {};
  const label = SETTLED[d.status]?.();
  const chosen = answerOf(d);
  const questions = d.card.questions ?? [];
  const list = questions.map((q) => {
    const got = a.answers?.[q.id] ?? {};
    return `${questions.length > 1 || q.question !== d.title ? `<h3>${inline(q.question)}</h3>` : ''}<ul${pictured(q) ? ' class="pics"' : ''}>${q.options.map((o) => `<li${got.option === o.id ? ' class="on"' : ''}>${hasPicture(o) ? `<button type="button" ${optionView(o)}><img src="${shotOf(o)}" alt=""></button>` : ''}<b>${esc(o.label)}</b>${got.option === o.id ? `<em>${t('已选择')}</em> ` : ''}${esc(meaning(o.cost))}</li>`).join('')}${got.other ? `<li class="on"><b>${esc(got.other)}</b></li>` : ''}</ul>`;
  }).join('');
  const inside = `<div class="in"><div class="md">${md(d.context)}</div>${d.kind === 'deploy' ? `<p><button type="button" class="to" data-changes="d${d.id}">${t('查看改动')}</button></p>` : ''}${list || `<h3>${inline(d.card.question ?? '')}</h3>`}${a.text && (!questions.length || d.status === 'withdrawn') ? `<p>${esc(a.text)}</p>` : ''}${a.rework !== undefined ? `<p>${t('要求补充：')}${esc(a.rework)}</p>` : ''}${filesHtml(a.files)}</div>`;
  return `<section class="was" data-decision="${d.id}"><button type="button" data-open="d${d.id}" aria-expanded="true"><span>${esc(d.title)}</span><b>${esc(label ? (chosen && d.status === 'defaulted' ? `${chosen} · ${label}` : label) : chosen)}</b></button>${inside}</section>`;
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
// An option may be shown rather than told; a question with pictures has its options side by side.
const hasPicture = (o) => Number.isInteger(o?.picture);
const pictured = (q) => q.options.some(hasPicture);
const shotOf = (o) => fileUrl(o.picture);
const optionView = (o) => `data-out="view" data-kind="image" data-id="${o.picture}" data-name="${esc(o.label)}" aria-label="${t('放大')} ${esc(o.label)}"`;
const meaning = (cost) => (/^[\s—–-]*$/.test(cost ?? '') ? '' : cost); // a dash says that there is no cost

// ---- what is said ----
// The first sentence of an answer carries it, so it stands out from the rest.
function answerHtml(text) {
  const s = text.trim();
  if (/^(?:[#>|]|```|[-*] |\d+[.)] )/.test(s)) return md(s);
  const line = s.split('\n')[0];
  const first = /^.*?(?:[\u3002\uff01\uff1f]|[.!?](?=\s|$))/.exec(line)?.[0] ?? line;
  const whole = first.split('**').length % 2 && first.split('`').length % 2; // it does not end inside of something
  if (!whole || first.length > (/[\u4e00-\u9fff]/.test(first) ? 90 : 180)) return md(s);
  const rest = s.slice(first.length).trim();
  return `<p class="lead">${inline(first)}</p>${rest ? md(rest) : ''}`;
}
const LONG = 260; // characters; beyond that an answer is cut short until it is opened, unless it is the latest
const about = (task) => `<button type="button" class="to" data-task="${task.id}" title="${esc(task.title)}">${esc(briefly(task))}</button>`;
function saidHtml(x, text, latest) {
  const long = text.length > LONG && !latest;
  const open = unfolded.has(x.key);
  const under = [long && `<button type="button" class="to" data-open="${x.key}" aria-expanded="${open}">${open ? t('收起') : t('展开全文')}</button>`, x.task && about(x.task)].filter(Boolean).join('');
  return `<div class="me"><div class="md${long && !open ? ' clip' : ''}">${answerHtml(text)}</div>${filesHtml(x.files)}<p class="under${under ? '' : ' bare'}">${under}${outTool('said', 'copy', t('复制全文'), `data-v="${x.key}"`)}</p></div>`;
}
OUT.said = (b) => copying(b, () => {
  const x = items.find((y) => y.key === b.dataset.v);
  return copyText((x.note ?? x.text).trim());
});
const youHtml = (bubble, over = '', under = '') => `${over ? `<p class="over">${over}</p>` : ''}${bubble}${under ? `<p class="sent">${under}</p>` : ''}`;
const bubble = (x) => `<div class="you">${typedHtml(x.text)}${filesHtml(x.files)}</div>`;

// what the conversation tells by itself, in one line
const LEFT = { limit: () => t('{name} 已到上限'), off: () => t('{name} 已停用'), 'signed-out': () => t('{name} 未登录'), broken: () => t('{name} 无法启动') };
const HAPPENED = {
  handover: (h) => esc([t('主 agent 改用 {name}', { name: subName(h.to) }), LEFT[h.why]?.().replace('{name}', subName(h.from))].filter(Boolean).join(' · ')),
  moved: (h) => `${esc([LEFT[h.why]().replace('{name}', subName(h.from)), t('任务改由 {name} 完成', { name: subName(h.to) })].join(' · '))}<button type="button" class="to" data-subs>${t('管理订阅')}</button>`,
  nobody: (h) => `${esc(t('没有可用于“{kind}”的订阅', { kind: KINDS[h.kind]?.() ?? h.kind }))}<button type="button" class="to" data-subs>${t('管理订阅')}</button>`,
  branch: (h) => esc(h.error ? t('没有换到 {to}：{why}', { to: h.to, why: h.error[LANG] ?? h.error.en }) : t('分支已从 {from} 换到 {to}', h)),
  stopped: () => t('已停止'),
};
function chosenPictures(d) {
  const taken = (d.card.questions ?? []).map((q) => q.options.find((o) => o.id === d.answer?.answers?.[q.id]?.option)).filter(hasPicture);
  return taken.length ? `<span class="shots">${taken.map((o) => `<img src="${shotOf(o)}" alt="">`).join('')}</span>` : '';
}
// A decision of the CEO is something they said, too: what was asked stands over it. What was settled without them is only a line.
function decisionHtml(d) {
  if (unfolded.has(`d${d.id}`)) return pastHtml(d);
  const chosen = answerOf(d);
  const open = `data-open="d${d.id}" aria-expanded="false"`;
  if (['withdrawn', 'defaulted'].includes(d.status)) return `<section class="note" data-decision="${d.id}"><button type="button" ${open}>${[d.title, chosen, SETTLED[d.status]()].filter(Boolean).map(esc).join(' · ')}</button></section>`;
  const text = esc(d.answer?.rework ?? chosen);
  return `<section data-decision="${d.id}">${youHtml(`<button type="button" class="you set" ${open}>${text}${chosenPictures(d)}${filesHtml(d.answer?.files, true)}</button>`, [d.title, d.status === 'rework' && SETTLED.rework()].filter(Boolean).map(esc).join(' · '))}</section>`;
}
function entryHtml(x, latest) {
  if (x.kind === 'decision') return decisionHtml(x.decision);
  if (x.kind === 'reply') return saidHtml(x, x.note, latest);
  if (x.kind === 'idea') {
    const gone = x.status === 'closed' && !items.some((y) => y.kind === 'reply' && y.id === x.id);
    return `<div>${youHtml(bubble(x), '', x.status === 'new' ? `<span>${t('等待处理')}</span><button type="button" class="to" data-close="${x.id}">${t('撤下')}</button>` : gone ? t('已撤下') : '')}</div>`;
  }
  if (x.who === 'system') return `<p class="note">${HAPPENED[x.happened?.what]?.(x.happened) ?? esc(x.text)}</p>`;
  return x.who === 'ceo' ? `<div>${youHtml(bubble(x), x.task ? about(x.task) : '', x.waits ? t('等待处理') : '')}</div>` : saidHtml(x, x.text, latest);
}
// The feed as blocks, each with a key; a line where a day begins.
function blocks() {
  const out = [];
  let day = null;
  const last = items.findLast((x) => x.kind === 'reply' || (x.kind === 'talk' && x.who === 'agent'))?.key;
  for (const x of items) {
    if (dayOf(x.at) !== day) out.push({ key: `day${(day = dayOf(x.at))}`, html: `<p class="day">${dayName(x.at)}</p>` });
    out.push({ key: x.key, html: entryHtml(x, x.key === last) });
  }
  if (director()?.status === 'running') out.push({ key: 'busy', html: `<p class="busy" role="status"><i></i>${t('正在处理')}<button type="button" class="to" data-stop>${t('停止')}</button></p>` });
  return out;
}

// Each block keeps its element while its text stays the same, so nothing jumps or loses the focus.
let first = true;
function renderFeed() {
  if (!loaded) return;
  const box = $('#feed');
  const had = new Map([...box.children].map((e) => [e.dataset.key, e]));
  const list = [...(older ? [{ key: 'older', html: `<p class="older">${t('正在读取更早的记录…')}</p>` }] : []), ...blocks()];
  if (!list.length && !state?.decisions.length && !state?.project.archived) list.push({ key: 'empty', html: `<p class="gone">${t('还没有对话。在下方输入需求、想法，或添加图片和文件。')}</p>` });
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
  const { open, task, close, changes: of } = b.dataset;
  if (e.target.closest('a')) return; // a file inside of the answer
  if (open) fold(open);
  else if (of) Settings.show('changes', of);
  else if (task) Settings.show('tasks', Number(task));
  else if ('subs' in b.dataset) Settings.show('subs');
  else if ('stop' in b.dataset) attempt(async () => {
    await api(inProject('/talk/stop'), {});
    await refresh();
  });
  else if (close && confirm(t('撤下这条消息？还没有处理，撤下后不再处理。'))) attempt(async () => {
    await api(inProject(`/ideas/${close}/close`), {});
    await loadFeed();
  });
});

// ---- what needs a decision: one card at a time, right above the field ----
let asking = null; // the id of the card that is shown
let shownAt = 0; // when it came up
const answers = {}; // decision → { picked: { question: { option, other } }, text, back, files }: what has been put in so far
let compare = stored.get('desk-compare') === '1';
const draftFor = (id) => (answers[id] ??= { picked: {}, text: '', back: null, files: [] });
const waitingCards = () => [...((!state?.project.archived && state?.decisions) || [])].sort((a, b) => a.id - b.id);
const card = () => waitingCards().find((d) => d.id === asking);
const CONFIDENCE = { high: () => t('把握：高'), medium: () => t('把握：中'), low: () => t('把握：低') };

function optionHtml(q, o, n, chosen) {
  const says = [o.id === q.recommendation && `<em>${t('推荐')}</em>`, o.id === q.default_option && `<em>${t('默认')}</em>`, o.reversible === false && `<em class="no">${t('不可撤销')}</em>`].filter(Boolean).join('');
  const why = [...(o.pros ?? []).map((x) => `<span><i>+</i>${esc(x)}</span>`), ...(o.cons ?? []).map((x) => `<span><i>−</i>${esc(x)}</span>`)].join('');
  const button = `<button type="button" class="opt${o.id === q.recommendation ? ' rec' : ''}" role="radio" aria-checked="${chosen}" data-key="o-${esc(q.id)}-${esc(o.id)}" data-q="${esc(q.id)}" data-o="${esc(o.id)}">${hasPicture(o) ? `<img src="${shotOf(o)}" alt="" decoding="sync">` : ''}<kbd>${n + 1}</kbd><span><b>${esc(o.label)}</b>${says}<span>${esc(meaning(o.cost))}</span></span></button>`;
  const more = compare && why ? `<div class="pros">${why}</div>` : '';
  return !pictured(q) ? button + more : `<div class="${hasPicture(o) ? 'pic' : 'plain'}" role="none">${button}${hasPicture(o) ? `<button type="button" class="full" ${optionView(o)} title="${t('放大')}">${ic('full')}</button>` : ''}${more}</div>`;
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
    : questions.map((q) => `<div class="q">${questions.length > 1 || q.question !== d.title ? `<h3><span>${inline(q.question)}</span>${CONFIDENCE[q.confidence] ? `<small>${CONFIDENCE[q.confidence]()}</small>` : ''}</h3>` : ''}
        <div class="opts${pictured(q) ? ' pics' : ''}" role="radiogroup" aria-label="${esc(q.question)}">${q.options.map((o, n) => optionHtml(q, o, n, a.picked[q.id]?.option === o.id)).join('')}</div>
        ${deploy || a.back !== null ? '' : `<div class="words">${area(`other-${q.id}`, a.picked[q.id]?.other, t('其他回答或补充说明'))}</div>`}</div>`).join('');
  const back = a.back !== null
    ? `<div class="words">${area('back', a.back, t('需要补充什么？'))}</div><div class="acts"><button type="button" class="btn main" data-act="send-back">${t('退回补充')}</button><button type="button" class="btn quiet" data-act="no-back">${t('取消')}</button></div>`
    : `<div class="acts"><button type="button" class="btn main" data-act="send" data-key="send">${t('确认')}</button>
        ${deploy ? `<button type="button" class="btn" data-act="changes" data-key="changes">${t('查看改动')}</button><button type="button" class="btn" data-act="preview" data-key="preview">${t('预览')}</button>` : `<label class="btn quiet">${t('附件')}<input type="file" multiple accept="image/*,.pdf,.md,.markdown,.txt" data-files aria-label="${t('添加附件')}"></label>`}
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
  if (other) shownAt = Date.now();
  if (!setHtml(box, d ? askHtml(d) : '')) return;
  box.querySelectorAll('img').forEach((i) => i.complete || (i.onload = toEnd));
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
    const go = (more) => api(`/decisions/${d.id}/answer`, { ...body, ...(a.files.length && { files: toSend(a.files) }), ...more });
    const r = await go().catch((e) => {
      if (!e.data?.review) throw e;
      return confirm(t('交叉审查还没有完成，仍要批准？')) ? go({ unreviewed: true }) : null;
    });
    if (r) {
      delete answers[d.id];
      state.decisions = state.decisions.filter((x) => x.id !== d.id);
      stick = true;
      toast(r.error ? t('已记录，但：{error}', { error: serverText(r.error, word) }) : r.deployed ? t('已批准发布 {commit}', { commit: r.deployed.slice(0, 8) }) : body.rework ? t('已退回补充') : t('已确认'));
      log.focus({ preventScroll: true });
    }
  } catch (e) {
    toast(e.message);
  } finally {
    answer.busy = false;
    $('#ask').shown = null;
  }
  renderAsk({ typed: true });
  await refresh();
}
const isOpen = (q, picked) => !picked[q.id]?.option && !picked[q.id]?.other?.trim();
// what is sent: where nothing was chosen or written, the recommended option
function answersTo(questions, picked) {
  return Object.fromEntries(questions.map((q) => [q.id, { option: isOpen(q, picked) ? q.recommendation : picked[q.id].option, other: picked[q.id]?.other?.trim() || undefined }]));
}
function confirmCard() {
  const d = card();
  if (!d || Date.now() - shownAt < 600) return; // the second click of a double click is not for the card that has just come up
  const a = draftFor(d.id);
  if (d.kind === 'open') return a.text.trim() || a.files.length ? answer({ text: a.text }) : toast(t('请先填写回答'));
  return answer({ answers: answersTo(d.card.questions, a.picked) });
}
// Enter may be meant for something else: it marks the recommended option first, and confirms when pressed again
function enterCard() {
  const { picked } = draftFor(asking);
  const open = (card().card.questions ?? []).filter((q) => isOpen(q, picked));
  if (!open.length) return confirmCard();
  for (const q of open) (picked[q.id] ??= {}).option = q.recommendation;
  renderAsk({ typed: true });
}
$('#ask').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const a = draftFor(asking);
  if (b.dataset.unfile) a.files.splice(b.dataset.unfile, 1);
  else if (b.dataset.o) return choose(b.dataset.q, b.dataset.o);
  switch (b.dataset.act) {
    case 'send': return void confirmCard();
    case 'changes': return void Settings.show('changes', `d${asking}`);
    case 'preview': return void Preview.open(`a${card().raised_by}`);
    case 'send-back': return void (a.back.trim() ? answer({ rework: a.back.trim() }) : toast(t('请写明需要补充什么')));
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
    if (e.repeat) return;
    if (draftFor(asking).back === null) enterCard();
    else $('#ask [data-act="send-back"]').click();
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
  const step = { ArrowDown: 1, ArrowUp: -1, ...(pictured(q) && { ArrowRight: 1, ArrowLeft: -1 }) }[e.key];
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
  } else if (e.key === 'Enter' && (e.target === document.body || e.target === log || (e.target.matches('.opt') && e.target.getAttribute('aria-checked') === 'true'))) e.repeat || enterCard();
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
  const days = Map.groupBy(entries, (x) => dayOf(x.at));
  const line = (x) => `<button type="button" class="ix" data-go="${x.id}"><b>${esc(SETTLED[x.status] && x.status !== 'defaulted' ? SETTLED[x.status]() : x.answer || x.title)}</b><span>${esc(x.title)}</span></button>`;
  setHtml($('#list'), ([...days].map(([, list]) => `<section><h3>${dayName(list[0].at)}</h3>${list.map(line).join('')}</section>`).join('') || `<p class="none">${find ? t('没有匹配的决策') : t('暂无决策')}</p>`)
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
  renderProgress();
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
  attempt(() => jumpTo(Number(b.dataset.go)));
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
  const seen = yes && !$('#app').classList.contains('viewing');
  $('#fold').textContent = phone.matches ? t('进展') : seen ? t('收起进展') : t('展开进展');
  $('#fold').setAttribute('aria-expanded', seen);
}
$('#fold').addEventListener('click', () => {
  const yes = $('#app').classList.contains('wide') || $('#app').classList.contains('viewing');
  Preview.close(); // both have the same place
  showIndex(yes);
  if (!narrow.matches) stored.set('desk-index', yes ? '' : 'closed');
});
const fitIndex = () => showIndex(!narrow.matches && stored.get('desk-index') !== 'closed');
narrow.addEventListener('change', fitIndex);
phone.addEventListener('change', fitIndex);
fitIndex();

// ---- the field: a message to the main agent, with pictures and files ----
let files = [];
let subject = null; // the task that the message is about
function renderChips() {
  $('#chips').hidden = !files.length && !subject;
  $('#chips').innerHTML = (subject ? `<button type="button" class="about" data-unabout title="${esc(subject.title)}" aria-label="${t('移除')} ${esc(briefly(subject))}">${esc(briefly(subject))}<i>×</i></button>` : '') + chipsOf(files);
  $('#box').classList.toggle('about', Boolean(subject));
  toEnd();
}
async function attach(list) {
  await addFiles(files, [...list]);
  renderChips();
  field.focus();
}
function writeAbout(task) {
  subject = task;
  renderChips();
  field.focus();
}
// to the main agent now, or on the list for another time
async function send(later = false) {
  const text = field.value.trim();
  if ((!text && !files.length) || send.busy) return field.focus();
  const buttons = [$('#send'), $('#later')];
  send.busy = true;
  buttons.forEach((b) => (b.disabled = true));
  try {
    await api(inProject(later ? '/later' : '/talk'), { text, files: toSend(files), ...(!later && subject && { task_id: subject.id }) });
    field.value = '';
    stored.set(`desk-draft-${project}`, '');
    files = [];
    subject = null;
    renderChips();
    if (later) toast(t('已加入“以后再做”'));
    else stick = true;
    await Promise.all([refresh(), loadFeed()]);
  } catch (e) {
    toast(e.message);
  } finally {
    send.busy = false;
    buttons.forEach((b) => (b.disabled = false));
    field.focus();
  }
}
$('#later').addEventListener('click', () => send(true));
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
  const { unfile, unabout } = e.target.closest('button')?.dataset ?? {};
  if (unabout !== undefined) subject = null;
  else if (unfile !== undefined) files.splice(unfile, 1);
  else return;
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

// ---- below the field: this computer, the folder of the project and, where its repository is on a server, the branch that
// the team starts from and releases to, with the way to GitHub ----
// What there is to choose from opens below, so that it covers nothing.
let choosing = null; // 'folder' or 'branch'
let branches = null; // those of the project, once they are known
function renderPlace() {
  const box = $('#place');
  const at = here()?.place;
  box.hidden = !at;
  if (!at) return;
  if (choosing === 'branch' && !at.branch) choosing = null;
  const opener = (what, name, title) => `<button type="button" data-choose="${what}" aria-expanded="${choosing === what}" title="${esc(title)}">${ic(what)}<span>${esc(name)}</span></button>`;
  const hub = t('在 GitHub 打开 {repo}', { repo: at.shown });
  const row = (p) => `<li><button type="button" data-place="${esc(p.id)}"${p.id === project ? ' aria-current="true"' : ''}><b>${esc(p.place.name)}</b><small>${esc(p.place.shown)}</small></button></li>`;
  const lists = {
    folder: () => `${projects.filter((p) => p.place && (!p.archived || p.id === project)).map(row).join('')}<li><button type="button" data-elsewhere>${ic('plus')}${t('选择其他文件夹')}</button></li>`,
    branch: () => `<li><p>${t('团队从这个分支开始工作，也上线到这个分支')}</p></li>${(branches ?? [at.branch]).map((b) => `<li><button type="button" data-branch="${esc(b)}"${b === at.branch ? ' aria-current="true"' : ''}><b>${esc(b)}</b></button></li>`).join('')}${branches?.length > 1 ? '' : `<li><p>${branches ? t('没有其他分支') : t('正在读取…')}</p></li>`}`,
  };
  setHtml(box, `<div><span lang="en">${ic('computer')}Local</span>${opener('folder', at.name, at.shown)}${at.branch ? opener('branch', at.branch, t('换分支')) : ''}${at.url ? `<a href="${esc(at.url)}" target="_blank" rel="noreferrer" title="${esc(hub)}" aria-label="${esc(hub)}">${ic('github')}</a>` : ''}</div>${
    at.moving ? `<p role="status"><span>${esc(at.moving.waits ? t('等待 {n} 个 agent 完成当前步骤，然后换到 {branch}', { n: at.moving.waits, branch: at.moving.to }) : t('正在换到 {branch}', { branch: at.moving.to }))}</span><button type="button" class="to" data-branch="${esc(at.branch ?? '')}">${t('取消')}</button></p>` : ''
  }${choosing ? `<ul>${lists[choosing]()}</ul>` : ''}`);
}
async function openPlaces(what) {
  if (what === choosing || (choosing && !what && !(await slide($('#place ul'), false)))) return;
  choosing = what;
  branches = null;
  renderPlace();
  if (!what) return;
  slide($('#place ul'), true);
  if (what !== 'branch') return;
  const of = project;
  const { list } = await api(inProject('/branches'));
  if (of !== project || choosing !== 'branch') return;
  branches = list;
  renderPlace();
}
async function changeBranch(to) {
  await openPlaces(null);
  const at = here()?.place;
  if (to === at?.branch && !at.moving) return;
  await api(inProject('/branch'), { to });
  await loadProjects();
}
$('#place').addEventListener('click', (e) => {
  const { place, choose: what, elsewhere, branch } = e.target.closest('button')?.dataset ?? {};
  if (what !== undefined) attempt(() => openPlaces(what === choosing ? null : what));
  else if (branch !== undefined) attempt(() => changeBranch(branch));
  else if (place || elsewhere !== undefined) {
    choosing = null;
    renderPlace();
    if (!place) startProject('folder');
    else if (place !== project) attempt(() => openProject(place));
  }
});
document.addEventListener('click', (e) => $('#place').contains(e.target) || !e.target.isConnected || openPlaces(null));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !choosing || e.isComposing) return;
  const from = choosing;
  openPlaces(null);
  $(`#place [data-choose="${from}"]`).focus();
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
  document.title = `${p?.waiting && !p.archived ? `(${p.waiting}) ` : ''}${p?.name ?? 'Cast'}`;
  field.placeholder = phone.matches ? t('发送需求或想法') : t('给 {name} 发送需求、想法、图片或文件', { name: p?.name ?? '' });
  field.setAttribute('aria-label', field.placeholder);
  renderPlace();
  $('#view-open').hidden = !state;
  $('#all').hidden = !state || state.project.archived;
  $('#shelved').hidden = !($('#box').hidden = !!p?.archived);
  const all = state?.project.paused ? t('全部继续') : t('全部暂停');
  setHtml($('#all'), `${ic(state?.project.paused ? 'play' : 'pause')}<span>${all}</span>`); // a phone has room for one of the two
  $('#all').title = phone.matches ? all : '';
  $('#all').setAttribute('aria-label', all);
  const lines = state && !state.project.archived ? noticeLines() : [];
  $('#notice').hidden = !lines.length;
  setHtml($('#notice'), lines.map(esc).join('<br>'));
}
$('#shelved button').addEventListener('click', () => attempt(() => restore(project)));
$('#all').addEventListener('click', () => attempt(async () => {
  const paused = state.project.paused;
  if (!paused && !confirm(t('暂停全部任务？正在运行的步骤会立即中断，进度保留，继续后接着做。'))) return;
  await api(inProject(paused ? '/resume' : '/pause'), {});
  toast(paused ? t('已继续') : t('已暂停'));
  await refresh();
}));
