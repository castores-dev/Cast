'use strict';
// The page without a server: what it asks for is answered here, from what the real one has said about a sample project
// (record.ts), and the agents of that project go on with their work. Nothing is sent anywhere and no model is called;
// loading the page again starts over.
(() => {
  const zh = LANG === 'zh';
  const w = (en, chinese) => (zh ? chinese : en);
  const NOTES = 'notes-app';
  const real = window.fetch.bind(window);

  // ---- what there is ----
  const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;
  let it = null; // the recording, with its times moved up to now
  const ready = (async () => {
    const text = await (await real(`data/${LANG}.json`)).text();
    const since = Date.now() - Date.parse(JSON.parse(text).at);
    it = JSON.parse(text, (_, v) => (typeof v === 'string' && MOMENT.test(v) ? new Date(Date.parse(v) + since).toISOString() : v));
    begin();
  })();
  const at = (id, what) => it.said[`/projects/${id}/${what}`];
  const stateOf = (id) => at(id, 'state');
  const notes = () => stateOf(NOTES);
  const taskOf = (name) => notes().tasks.find((x) => x.id === it.ids.tasks[name]);
  const agentOf = (id) => Object.values(it.said).flatMap((x) => x?.agents ?? []).find((a) => a.id === id && 'wake_reasons' in a);
  const projectOf = (id) => it.said['/overview'].find((p) => p.id === id);
  const iso = () => new Date().toISOString();
  let last = 1000;
  const next = () => ++last;

  // ---- telling the page ----
  let hears = null;
  window.EventSource = class {
    constructor() {
      hears = this;
    }
    close() {}
  };
  const emit = (type, projectId = NOTES) => hears?.onmessage?.({ data: JSON.stringify({ projectId, type }) });

  // ---- time: everything goes by this clock, so that pausing stops all of it ----
  const jobs = []; // { project, agent | worker, seconds, done, steps, each, end }
  const soon = []; // { project, in: seconds, what, tag }
  const LONGEST = 1.5; // seconds that one tick counts for: a page in the background does not rush ahead
  const TELL = 2; // seconds between two looks at the progress
  let before = performance.now();
  let told = 0;
  const later = (seconds, what, tag = '') => soon.push({ project: NOTES, in: seconds, what, tag });
  const halted = (id) => stateOf(id).project.paused || stateOf(id).project.archived;
  function tick() {
    const now = performance.now();
    const dt = Math.min(LONGEST, (now - before) / 1000);
    before = now;
    for (const x of [...soon]) {
      if (halted(x.project) || (x.in -= dt) > 0) continue;
      soon.splice(soon.indexOf(x), 1);
      x.what();
    }
    const over = [];
    for (const j of jobs) {
      if (halted(j.project)) continue;
      j.done = Math.min(1, j.done + dt / j.seconds);
      j.each?.(j.done);
      showStep(j);
      if (j.done >= 1) over.push(j);
    }
    for (const j of over) {
      if (!jobs.includes(j)) continue;
      end(j);
      j.end?.();
    }
    if (over.length || (jobs.length && now - told > TELL * 1000)) {
      told = now;
      emit('task');
    }
  }
  const doing = (id) => at(id, 'now');
  function showStep(j) {
    const [kind, what] = j.steps[Math.min(j.steps.length - 1, Math.floor(j.done * j.steps.length))];
    const box = doing(j.project)[j.agent ? 'agents' : 'workers'];
    box[j.agent ?? j.worker] = { step: { kind, what }, plan: j.parts ? { done: Math.floor(j.done * j.parts), total: j.parts } : null, since: j.since };
  }
  const count = (id) => {
    const s = stateOf(id);
    projectOf(id).running = s.agents.filter((a) => a.status === 'running').length + s.workers.filter((x) => x.status === 'running').length;
    projectOf(id).waiting = s.decisions.length;
  };
  // an agent at work until `seconds` are over
  function work(agent, seconds, steps, { from = 0, each, end: then, project = NOTES } = {}) {
    agentOf(agent).status = 'running';
    jobs.push({ project, agent, seconds, done: from, steps, each, end: then, since: iso() });
    count(project);
  }
  function send(lead, title, short, runtime, kind, seconds, parts, steps, { done = 0, id = next(), end: then } = {}) {
    const s = notes();
    if (!s.workers.some((x) => x.id === id)) {
      const route = { kind, asked: false, waits: false, skipped: [] };
      s.workers.unshift({ id, lead_id: lead, lead: null, purpose: 'task', runtime, model: null, title, short, status: 'running', branch: null, created_at: iso(), started_at: iso(), finished_at: null, cost_usd: null, result_status: null, kind, route });
    }
    it.said[`/workers/${id}/log`] ??= { lines: [] };
    jobs.push({ project: NOTES, worker: id, seconds, done, parts, steps, end: then, since: iso() });
    count(NOTES);
  }
  function end(j) {
    jobs.splice(jobs.indexOf(j), 1);
    delete doing(j.project)[j.agent ? 'agents' : 'workers'][j.agent ?? j.worker];
    if (j.agent) agentOf(j.agent).status = 'idle';
    else Object.assign(stateOf(j.project).workers.find((x) => x.id === j.worker), { status: 'done', finished_at: iso() });
    count(j.project);
  }

  // ---- what happens in the conversation ----
  const feed = () => at(NOTES, 'feed').items;
  const line = (x) => feed().push({ key: `4-${x.id}`, at: iso(), kind: 'talk', files: [], task: null, happened: null, waits: false, text: '', ...x });
  function says(text) {
    line({ id: next(), who: 'agent', text });
    emit('talk');
  }
  // the main agent at work for a moment, and then its answer
  function answers(text, then, seconds = 2.4) {
    const main = agentOf(it.ids.agents.main);
    later(0.5, () => {
      main.status = 'running';
      for (const x of feed()) x.waits = false;
      count(NOTES);
      emit('talk');
    }, 'main');
    later(0.5 + seconds, () => {
      main.status = 'idle';
      count(NOTES);
      says(text);
      then?.();
    }, 'main');
  }
  function raise(card) {
    notes().decisions.push({ ...card, created_at: iso(), status: 'open', answer: null, answered_at: null });
    count(NOTES);
    emit('decision');
  }
  function reports(text) {
    const r = { id: next(), at: iso(), text, question: null };
    at(NOTES, 'reports').list.unshift(r);
    notes().briefing = { id: r.id, project_id: NOTES, progress_md: text, open_question: null, created_at: r.at };
    emit('briefing');
  }
  function tests(agent, passed) {
    const key = `run-${next()}-0`;
    const run = { program: 'npm test', what: [], at: iso(), ok: true, counts: { passed, failed: 0, skipped: 0 }, n: 0 };
    at(NOTES, 'tests').list.unshift({ key, agent, worker: null, program: 'npm test', what: [], at: run.at, runs: [run] });
    it.said[`/projects/${NOTES}/tests/${key}`] = { command: 'npm test', output: `ℹ tests ${passed}\nℹ pass ${passed}\nℹ fail 0` };
  }
  const set = (name, more) => Object.assign(taskOf(name), more, { updated_at: iso() });
  const grows = (name, from) => (share) => {
    const t = taskOf(name);
    if (t.status === 'doing') set(name, { progress_pct: Math.round(from + (100 - from) * share) });
  };
  // a branch as it is once the work on it is done
  function finished(x) {
    const { open } = at(NOTES, 'changes');
    const i = open.findIndex((y) => y.key === x.key);
    if (i >= 0) open[i] = { ...x, at: iso() };
    const path = `/projects/${NOTES}/changes/${x.key}`;
    it.said[path] = (way && it.ways[way].said[path]) ?? it.then[path];
  }

  // ---- the story ----
  // what was recorded for later; a branch that is at work gets there only when the work is done (finished)
  const know = (more) => {
    for (const [path, x] of Object.entries(more)) if (!/changes\/a\d+$/.test(path)) it.said[path] = x;
  };
  let way = null; // how conflicts are settled: A, B or C
  const isLive = new Set(); // 'fix', 'widget', 'server'
  const T = (name) => it.ids.tasks[name];
  const A = (name) => it.ids.agents[name];
  const REVIEW = [['read', 'git diff'], ['execute', 'npm test'], ['write', '']];
  function begin() {
    know(it.then);
    agentOf(A('core')).status = 'running';
    jobs.push({ project: 'photo-cli', agent: A('core'), seconds: 900, done: 0.1, since: iso(), steps: Array.from({ length: 90 }, (_, i) => [['read', 'heic.ts'], ['edit', 'write.ts'], ['execute', 'npm test']][i % 3]) });
    work(A('app'), 55, [['read', 'store.ts'], ['edit', 'refresh.ts'], ['execute', 'npm test'], ['edit', 'refresh.ts'], ['edit', 'widget.test.ts'], ['execute', 'npm test'], ['write', '']], {
      each: grows('widget', 62),
      end: () => {
        set('widget', { status: 'review', progress_pct: 100, last_note: w('Codex reviews it.', 'Codex 正在审查。') });
        finished(it.open.app);
        tests(A('app'), 219);
        send(null, w('Review of coord/app', '审查 coord/app'), w('Review', '审查'), 'codex', 'review', 7, 0, REVIEW, { end: widgetReviewed });
      },
    });
    work(A('api'), 65, [['execute', 'npm test'], ['edit', 'markdown.ts'], ['read', 'note.ts'], ['edit', 'markdown.ts'], ['edit', 'export.test.ts'], ['execute', 'npm test'], ['write', '']], {
      each: grows('export', 35),
      end: () => {
        set('export', { status: 'queuing', progress_pct: 100, last_note: w('Goes live together with sync.', '和同步一起上线。') });
        finished(it.open.api);
        tests(A('api'), 212);
        release();
      },
    });
    const icons = notes().workers.find((x) => x.status === 'running');
    send(null, '', '', '', '', 45, 5, [['read', 'icons.ts'], ['edit', 'icons.ts'], ['execute', 'npm test'], ['edit', 'icons.ts'], ['write', '']], { id: icons.id, done: 0.42 });
    for (const j of jobs) showStep(j);
    setInterval(tick, 500);
  }
  // one release of a branch at a time
  let widgetWaits = false;
  function widgetReviewed() {
    widgetWaits = !isLive.has('fix');
    if (widgetWaits) return;
    set('widget', { last_note: w('Waits for the release.', '等待批准上线。') });
    raise(it.cards.widget);
  }
  function release() {
    if (['merge', 'export'].some((name) => taskOf(name).status !== 'queuing')) return;
    work(A('api'), 9, [['execute', 'git merge coord/sync'], ['execute', 'npm test'], ['team', '']], {
      end: () => {
        tests(A('api'), 226);
        send(null, w('Review of coord/api', '审查 coord/api'), w('Review', '审查'), 'claude', 'review', 7, 0, REVIEW, { end: () => raise(it.ways[way].card) });
      },
    });
  }
  function settle(option, own) {
    way = ['A', 'B', 'C'].includes(option) ? option : 'A';
    know(it.ways[way].said);
    const says = own ? w('No model is connected to this sample, so nobody reads your own words: it goes on with “Keep both copies”.', '这个示例没有连接模型，自己写的回答不会有人读，接下来按“保留两份”继续。') : {
      A: w('Both copies stay. Sync has started on it, and it goes live together with the export.', '按“保留两份”做。同步已开始，完成后和导出一起上线。'),
      B: w('Edits are merged by paragraph. Sync has started on it, and it goes live together with the export.', '按段落合并。同步已开始，完成后和导出一起上线。'),
      C: w('The last edit wins. Sync has started on it, and it goes live together with the export.', '以最后一次编辑为准。同步已开始，完成后和导出一起上线。'),
    }[way];
    answers(says, () => {
      if (taskOf('merge').status === 'cancelled') return;
      set('merge', { status: 'doing', last_note: '' });
      const id = next();
      send(A('sync'), w('Try it on a phone and a laptop', '在手机和电脑上试一遍'), w('Try two devices', '两台设备实测'), 'codex', 'code', 24, 4, [['read', 'merge.ts'], ['execute', 'npm run two-devices'], ['execute', 'npm run two-devices'], ['write', '']], { id });
      work(A('sync'), 34, [['read', 'merge.ts'], ['edit', 'merge.ts'], ['edit', 'merge.test.ts'], ['execute', 'npm test'], ['edit', 'merge.ts'], ['execute', 'npm test'], ['team', '']], {
        each: grows('merge', 20),
        end: () => {
          set('merge', { status: 'queuing', progress_pct: 100, last_note: w('Handed to Server.', '已交给服务。') });
          finished(it.ways[way].open);
          tests(A('sync'), 208);
          release();
        },
      });
    });
  }
  const LIVE = {
    fix: { tasks: ['list'], says: () => w('The fix for the list is live.', '列表的修复已上线。') },
    widget: { tasks: ['widget'], says: () => w('The widget is live.', '桌面小组件已上线。') },
    server: { tasks: ['export', 'merge'], says: () => w('Export and sync are live.', '导出和同步已上线。') },
  };
  function wentLive(name, d) {
    isLive.add(name);
    const entry = { ...(name === 'server' ? it.ways[way].live : it.live[name]), at: iso() };
    const changes = at(NOTES, 'changes');
    changes.live.unshift(entry);
    const files = it.said[`/projects/${NOTES}/changes/${entry.key}`].files.map((f) => f.path);
    // what of the branches has gone live with it is no longer waiting
    changes.open = changes.open.filter((x) => {
      const path = `/projects/${NOTES}/changes/${x.key}`;
      const c = it.said[path] = { ...it.said[path], files: it.said[path].files.filter((f) => !files.includes(f.path)) };
      Object.assign(x, { files: c.files.length, plus: c.files.reduce((n, f) => n + f.plus, 0), minus: c.files.reduce((n, f) => n + f.minus, 0), decision: x.decision === d.id ? null : x.decision });
      return x.files > 0;
    });
    for (const t of LIVE[name].tasks) if (taskOf(t).status !== 'cancelled') set(t, { status: 'done', progress_pct: 100, last_note: w('Live.', '已上线。') });
    if (isLive.size < 3) answers(LIVE[name].says(), name === 'fix' && widgetWaits ? widgetReviewed : undefined, 1.6);
    else answers(w('Everything for 1.2 is live. Release writes the notes and sets the tag.', '1.2 的内容已全部上线。发布开始写说明、打标签。'), last12, 1.6);
  }
  function last12() {
    if (taskOf('release').status === 'cancelled') return;
    set('release', { status: 'doing' });
    work(A('release'), 16, [['read', 'CHANGELOG.md'], ['edit', 'CHANGELOG.md'], ['edit', 'package.json'], ['execute', 'git tag v1.2.0']], {
      each: grows('release', 0),
      end: () => {
        set('release', { status: 'done', progress_pct: 100, last_note: 'v1.2.0' });
        reports(w('Version 1.2 is out: widget, export to Markdown and sync between two devices.', '1.2 已发布：桌面小组件、导出 Markdown、两台设备同步。'));
        answers(w(`Version 1.2 is out.\n\n- Pinned notes as a widget, in three sizes\n- Export to Markdown\n- Edits on two devices are merged\n\nYou took ${taken} decisions; the agents did the rest.`, `1.2 已发布。\n\n- 置顶笔记的桌面小组件，三种尺寸\n- 导出 Markdown\n- 合并两台设备上的改动\n\n你做了 ${taken} 个决策，其余由 agent 完成。`), undefined, 1.6);
      },
    });
  }

  // ---- what the user does ----
  const NOT_HERE = { en: 'Not available in this sample', error: '示例中不可用' };
  class No extends Error {
    constructor(says = NOT_HERE, status = 501) {
      super(says.en);
      Object.assign(this, { says, status });
    }
  }
  const noFiles = (files) => {
    if (files?.length) throw new No({ en: 'This sample takes no files', error: '示例不接收文件' });
  };
  let taken = 0; // decisions
  function decide(id, body) {
    const s = notes();
    const d = s.decisions.find((x) => x.id === id);
    if (!d) throw new No({ en: 'This decision has been taken already', error: '这项决策已经定了' }, 404);
    noFiles(body.files);
    const option = Object.values(body.answers ?? {})[0]?.option;
    const own = Object.values(body.answers ?? {})[0]?.other;
    s.decisions = s.decisions.filter((x) => x !== d);
    const past = { ...d, status: body.rework === undefined ? 'answered' : 'rework', answer: body, answered_at: iso() };
    feed().push({ key: `3-${d.id}-${next()}`, at: iso(), kind: 'decision', decision: past });
    const index = at(NOTES, 'decisions?q=').entries;
    const q = d.card.questions[0];
    index.unshift({ id: d.id, title: d.title, kind: d.kind, status: past.status, at: iso(), question: q.question, answer: body.rework ?? q.options.find((o) => o.id === option)?.label ?? own ?? '' });
    count(NOTES);
    if (body.rework === undefined) taken += 1;
    emit('decision');
    if (body.rework !== undefined) {
      answers(w('No model is connected to this sample, so nobody reads the question. The same card comes back.', '这个示例没有连接模型，问题不会有人读。同一张决策卡会重新出现。'), () => later(1, () => {
        index.splice(index.findIndex((x) => x.id === d.id), 1);
        const i = feed().findIndex((x) => x.decision === past);
        if (i >= 0) feed().splice(i, 1);
        raise(d);
      }));
      return { ok: true };
    }
    if (d.kind !== 'deploy') {
      settle(option, !option);
      return { ok: true };
    }
    const name = d.id === it.ids.cards.fix ? 'fix' : d.id === it.cards.widget.id ? 'widget' : 'server';
    if (option !== 'go') {
      answers(w(`It stays on ${d.action.branch}. This sample asks again in a minute.`, `先不上线，改动留在 ${d.action.branch}。示例会在 1 分钟后再问一次。`), () => later(60, () => raise(d)), 1.6);
      return { ok: true };
    }
    wentLive(name, d);
    return { ok: true, deployed: d.action.sha };
  }
  // the first words, as many as the sidebar has room for
  function shortly(text) {
    let room = 18;
    let out = '';
    for (const c of text.split('\n')[0]) {
      room -= /[\u2e80-\uffff]/.test(c) ? 2 : 1;
      if (room < 0) return `${out.trim()}…`;
      out += c;
    }
    return out.trim();
  }
  function told2(body, project) {
    if (project !== NOTES) throw new No();
    noFiles(body.files);
    const task = notes().tasks.find((x) => x.id === body.task_id);
    line({ id: next(), who: 'ceo', text: body.text, waits: true, task: task ? { id: task.id, title: task.title, short: task.short } : null });
    emit('talk');
    answers(w('No model is connected to this sample, so nobody reads your message. In your own Cast it becomes work for an agent, like the one that has just started.', '这个示例没有连接模型，消息不会有人读。在你自己的 Cast 里，它会变成 agent 的任务，就像刚启动的这一个。'), () => {
      send(A('main'), body.text, shortly(body.text), 'codex', 'code', 28, 4, [['search', 'src'], ['read', 'list.ts'], ['edit', 'list.ts'], ['execute', 'npm test']]);
      emit('worker');
    });
    return { id: last };
  }
  function pause(id, yes, what = 'paused') {
    const s = stateOf(id);
    s.project[what] = projectOf(id)[what] = yes;
    for (const a of s.agents) a.status = !halted(id) && jobs.some((j) => j.agent === a.id) ? 'running' : 'idle';
    for (const x of s.workers) if (jobs.some((j) => j.worker === x.id)) x.status = halted(id) ? 'queued' : 'running';
    count(id);
    emit('settings', id);
    return { ok: true };
  }
  function stop(j) {
    if (!j) return;
    end(j);
  }
  const everywhere = (change) => Object.values(it.said).filter((x) => x?.subscriptions).forEach((s) => change(s.subscriptions, s));

  const POSTS = [
    [/^\/decisions\/(\d+)\/answer$/, (body, id) => decide(Number(id), body)],
    [/^\/projects\/([^/]+)\/talk$/, (body, id) => told2(body, id)],
    [/^\/projects\/([^/]+)\/talk\/stop$/, () => {
      for (const x of [...soon]) if (x.tag === 'main') soon.splice(soon.indexOf(x), 1);
      agentOf(A('main')).status = 'idle';
      count(NOTES);
      line({ id: next(), who: 'system', happened: { what: 'stopped' } });
      emit('talk');
      return { stopped: true };
    }],
    [/^\/projects\/([^/]+)\/(pause|resume)$/, (_, id, what) => pause(id, what === 'pause')],
    [/^\/projects\/([^/]+)\/(archive|restore)$/, (_, id, what) => pause(id, what === 'archive', 'archived')],
    [/^\/projects\/([^/]+)\/later$/, (body, id) => {
      noFiles(body.files);
      stateOf(id).later.push({ id: next(), text: body.text, created_at: iso(), files: [] });
      emit('idea', id);
      return { id: last };
    }],
    [/^\/projects\/([^/]+)\/later\/(\d+)\/(start|drop)$/, (_, id, n, what) => {
      const s = stateOf(id);
      const x = s.later.find((y) => y.id === Number(n));
      s.later = s.later.filter((y) => y !== x);
      emit('idea', id);
      return what === 'start' && x ? told2({ text: x.text }, id) : { ok: true };
    }],
    [/^\/workers\/(\d+)\/stop$/, (_, id) => {
      stop(jobs.find((j) => j.worker === Number(id)));
      const x = notes().workers.find((y) => y.id === Number(id));
      if (x) x.status = 'killed';
      emit('worker');
      return { ok: true };
    }],
    [/^\/tasks\/(\d+)\/stop$/, (_, id) => {
      const t = Object.values(it.said).flatMap((x) => x?.tasks ?? []).find((x) => x.id === Number(id));
      stop(jobs.find((j) => j.agent === t.owner_agent_id));
      Object.assign(t, { status: 'cancelled', updated_at: iso() });
      emit('task', t.project_id);
      return { ok: true };
    }],
    [/^\/subscriptions\/order$/, ({ ids }) => {
      everywhere((list) => list.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)));
      emit('settings', '*');
      return { ok: true };
    }],
    [/^\/subscriptions\/([^/]+)\/name$/, ({ name }, id) => {
      everywhere((list, s) => {
        const x = list.find((y) => y.id === id);
        Object.assign(x, { name: name.trim() || s.runtimes[x.vendor].label, named: Boolean(name.trim()) });
      });
      emit('settings', '*');
      return { ok: true };
    }],
    [/^\/projects\/([^/]+)\/subscriptions\/([^/]+)$/, ({ use, five_hour, seven_day }, id, sub) => {
      const x = stateOf(id).subscriptions.find((y) => y.id === sub);
      if (use) x.use = use;
      if (five_hour) x.pauseAt.five_hour = five_hour;
      if (seven_day) x.pauseAt.seven_day = seven_day;
      emit('settings', id);
      return { ok: true };
    }],
    [/^\/projects\/([^/]+)\/permissions$/, (body, id) => {
      Object.assign(stateOf(id).permissions, body);
      emit('settings', id);
      return { ok: true };
    }],
    [/^\/projects\/([^/]+)\/agents\/([^/]+)\/settings$/, ({ runtime, model, effort }, id, name) => {
      Object.assign(stateOf(id).settings[name], { runtime, model, effort });
      emit('settings', id);
      return { ok: true };
    }],
    [/^\/agents\/(\d+)\/avatar$/, ({ spec }, id) => {
      if (spec && spec.kind !== 'face') throw new No();
      const s = Object.values(it.said).find((x) => x?.avatars && x.agents.some((a) => a.id === Number(id)));
      if (spec) s.avatars[id] = { spec, v: next() };
      else delete s.avatars[id];
      emit('agent', s.project.id);
      return { ok: true };
    }],
    [/^\/projects\/([^/]+)\/preview$/, ({ key, command }, id) => {
      if (id !== NOTES) throw new No();
      const shows = { [`a${A('app')}`]: 'widget', [`a${A('api')}`]: 'export', [`a${A('sync')}`]: 'sync' }[key] ?? (isLive.has('fix') ? [...isLive].join('-') : 'main');
      run = { key, command, dir: '', status: 'starting', why: null, code: null, lines: ['> vite', ''], port: 5173, path: `?v=${shows}&lang=${LANG}`, at: Date.now() };
      setTimeout(() => {
        run.status = 'ready';
        emit('preview');
      }, 900);
      return run;
    }],
    [/^\/projects\/([^/]+)\/preview\/stop$/, () => {
      run = null;
      emit('preview');
      return { ok: true };
    }],
  ];
  let run = null; // the preview that is running
  const GETS = [
    [/^\/projects\/([^/]+)\/preview(?:\?key=(.*))?$/, (id, key) => {
      const got = at(id, 'preview');
      const { open } = at(id, 'changes');
      const versions = [...open.map(({ key: k, at: when, agent, worker, title, decision }) => ({ key: k, at: when, agent, worker, title, decision })), got.versions.at(-1)].filter(Boolean);
      const wanted = [key && decodeURIComponent(key), run?.key, versions[0]?.key].find((k) => versions.some((v) => v.key === k)) ?? null;
      return { versions: id === NOTES ? versions : [], key: wanted, way: { command: 'npm run dev', dir: '', approved: true }, run: id === NOTES ? run : null, pictures: false };
    }],
    [/^\/projects\/([^/]+)\/preview\/run/, (id) => ({ run: id === NOTES ? run : null })],
    [/^\/projects\/([^/]+)\/decisions\?q=(.*?)(?:&before=\d+)?$/, (id, q) => {
      const { entries, more } = at(id, 'decisions?q=');
      const words = decodeURIComponent(q).toLowerCase();
      return { entries: entries.filter((x) => `${x.title} ${x.question} ${x.answer}`.toLowerCase().includes(words)), more };
    }],
    [/^\/projects\/([^/]+)\/feed/, (id) => at(id, 'feed')],
    [/^\/projects\/([^/]+)\/past-tasks/, (id) => ({ list: stateOf(id).tasks.filter((x) => ['done', 'cancelled'].includes(x.status)).sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)), more: false })],
    [/^\/projects\/([^/]+)\/(reports|changes|tests)\?before/, () => ({ list: [], open: [], live: [], more: false, older: null })],
    [/^\/agents\/\d+\/avatar\/portrait/, () => ({ state: 'none' })],
  ];
  function reply(path, body) {
    for (const [re, what] of body ? POSTS : GETS) {
      const m = re.exec(path);
      if (m) return body ? what(body, ...m.slice(1)) : what(...m.slice(1));
    }
    if (!body && path in it.said) return it.said[path];
    throw new No();
  }

  // ---- the strip on top ----
  document.title = w('Cast · Demo', 'Cast · 示例');
  const strip = document.createElement('header');
  strip.id = 'strip';
  strip.innerHTML = `<b>Cast</b><span>${w('Sample, no model connected', '示例项目，未连接模型')}</span><button type="button" lang="${w('zh-CN', 'en')}">${w('中文', 'English')}</button><a href="https://github.com/castores-dev/Cast${w('#install', '/blob/main/README.zh-CN.md#安装')}" target="_blank" rel="noopener">${w('Install', '安装')}</a>`;
  document.body.prepend(strip);
  strip.querySelector('button').addEventListener('click', () => {
    try {
      localStorage.setItem('lang', w('zh', 'en'));
    } catch {}
    location.reload();
  });

  window.fetch = async (to, opts) => {
    const path = /^\/api(\/.*)$/.exec(String(to))?.[1];
    if (!path) return real(to, opts);
    await ready;
    const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
    try {
      return json(reply(path, opts?.body ? JSON.parse(opts.body) : null));
    } catch (e) {
      if (!(e instanceof No)) console.error(e);
      return json(e.says ?? NOT_HERE, e.status ?? 500);
    }
  };
})();
