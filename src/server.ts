import { join } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { type Request, type Response } from 'express';
import { applyCeoAnswer } from './actions.ts';
import { MAX_PHOTO_BYTES } from './portrait.ts';
import { pictureType } from './pictures.ts';
import { avatarImage, drawAvatar, listAvatars, MAX_WISH, saveAvatar } from './avatars.ts';
import { attachmentsOf, checkUploads, getAttachment, saveAttachments, type Upload } from './attachments.ts';
import { bus, emitChange, type Change } from './bus.ts';
import { config, ROOT, VERSION, versionNow } from './config.ts';
import type { Db } from './db/pool.ts';
import { answerSchema, checkAnswer, formatIssues, type Answer } from './decisions.ts';
import { applyOrg, orgDraft, orgTemplates, OrgChanged, planOrg, type Plan } from './org-edit.ts';
import { DIRECTOR, MAX_LEVELS } from './org-tree.ts';
import { liveRef } from './git.ts';
import { mainNow, mainOrder, someoneLeads } from './main-agent.ts';
import { shaOf } from './org-code.ts';
import { agentSettings, agentsOn, currentOrg, initProject, listOrgIds, loadOrg, paths, pauseLimits, roles, roleWords, runtimeUse, saveAgentSettings, savePermissions, saveSubscription, wordsIn, type Org } from './project.ts';
import { notifierFromEnv, push } from './notify.ts';
import { onlyOwnPages } from './origin.ts';
import { occupancy } from './memory-budget.ts';
import { loadMemory } from './memory.ts';
import { heldBy, listQuota, sinceReset } from './quota.ts';
import { skillRoutes } from './skill-api.ts';
import { usageReport } from './usage.ts';
import { runningNow } from './progress.ts';
import { logGone, logSize } from './log-store.ts';
import { condenseLog } from './runlog.ts';
import { Previews } from './preview/index.ts';
import { changeAt, diffOf, live, notLive, pictureOf } from './changes.ts';
import { testRun, testRuns } from './test-runs.ts';
import { getWorker, listWorkers, updateWorker } from './workers.ts';
import { isOpen, stopTask } from './change-task.ts';
import { ceoSays, dropLater, keepForLater, laterIdeas, startLater } from './talk.ts';
import { decisionIndex, feed, overview, pastTasks, reports } from './history.ts';
import { addFolder, create, draftForPage, draftOf, dropDraft, foldersIn, headsFor, languages, lookAt, orgLike, placeOf, shortPath, type Kind } from './new-project.ts';
import { Trouble } from './language.ts';
import { branchesOf, changeBranch } from './switch-branch.ts';
import { undoRelease } from './undo.ts';
import { KITS } from './scan.ts';
import { MAX_ANSWER, readyMade, suggest, type Pace } from './suggest.ts';
import { KINDS } from './kinds.ts';
import { underReview } from './reviews.ts';
import { usualFor, usualReview } from './routing.ts';
import { addRuntime, runtimes, specOf } from './runtimes/catalog.ts';
import { which } from './runtimes/program.ts';
import { abilitiesOf, addSubscription, brokenWhy, canLead, isSignedIn, listSubscriptions, loginCommand, modelsOf, nameOf, orderSubscriptions, removeSubscription, renameSubscription, vendorOf } from './subscriptions.ts';
import type { Scheduler } from './scheduler.ts';
import {
  activeProjects,
  addIdea,
  closeIdea,
  getAgent,
  getAgentByToken,
  getDecision,
  getTask,
  lastEvent,
  logEvent,
  latestBriefing,
  leadsEver,
  listAgents,
  listDecisions,
  listIdeas,
  listProjects,
  listTasks,
  recentMessages,
  recentRuns,
  requestWake,
  getAgentByName,
  pendingSubmissions,
  recentReviews,
  sendMessage,
  setAgentRuntime,
  setArchived,
  setPaused,
  usageToday,
} from './store.ts';
import { buildMcpServer } from './tools.ts';

export type SystemControl = {
  startedAt: Date;
  commit: string; // code version this process runs
  diskCommit: () => Promise<string>; // code version on disk now
  restart: (force: boolean) => void;
};

const LOOK_FOR_MS = 20_000;

// Every command line tool that can be connected, and whether it is on this machine. The two with an adapter of
// their own can be moved by a setting, so for them this is not looked up here: /accounts knows.
const toolsHere = () => Object.fromEntries(Object.entries(runtimes()).map(([id, { acp, env, ...r }]) => [id, { ...r, ...(acp && { command: acp.join(' '), here: isHere(acp[0]), offered: true }) }]));
// Every page asks, again and again, and there are two dozen of them to look for in every directory of the PATH.
const looked = new Map<string, { at: number; here: boolean }>();
function isHere(bin: string): boolean {
  const last = looked.get(bin);
  if (last && Date.now() - last.at < 5_000) return last.here;
  const here = which(bin) !== null;
  looked.set(bin, { at: Date.now(), here });
  return here;
}

// Agents that may run any command reach this server, too. What is the CEO's alone is taken from the dashboard only: a browser says
// which page sent a request, a command does not. That stops an agent that tries what is at hand, not one set on lying.
const fromPage = (req: Request, org: Org): boolean => org.permissions.access === 'listed' || req.headers.origin !== undefined;
const ONLY_THERE = '只有用户能在看板上做这件事';

// The subscriptions of this machine, and what this project may use of each.
const subscriptionsFor = (org: Org) =>
  listSubscriptions().map(({ id, vendor, name, named, home }) => {
    const limits = pauseLimits(org, id);
    return { id, vendor, name, named, broken: brokenWhy(id), extra: home !== null, login: loginCommand(id), can: abilitiesOf(id, KINDS, org.permissions.access), models: modelsOf(id), leads: canLead(id), ready: isSignedIn(id, org.permissions.access) !== false && !brokenWhy(id), use: runtimeUse(org, id), agents: agentsOn(org, id), pauseAt: { five_hour: limits.pause_at_utilization, seven_day: limits.pause_at_weekly_utilization } };
  });

// The agents' tools (stateless: one server per request, identity from the bearer token).
function mcpEndpoint(app: express.Express, db: Db, scheduler: Scheduler | null, previews: Previews): void {
  app.post('/mcp', async (req: Request, res: Response) => {
    const token = req.header('authorization')?.replace(/^Bearer\s+/i, '');
    const agent = token ? await getAgentByToken(db, token) : undefined;
    if (!agent) {
      res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'unknown agent token' }, id: null });
      return;
    }
    const server = buildMcpServer(db, agent, scheduler?.askAs(agent), scheduler, previews);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_req, res) => {
    res.status(405).set('Allow', 'POST').end();
  });
}

// The agents' tools and nothing else, for a port of their own: a command line tool that is held in may reach this
// port, but not the one where the dashboard answers for the CEO.
export function createToolsDoor(db: Db, scheduler: Scheduler | null, previews: Previews = new Previews(db)): express.Express {
  const app = express();
  app.use(onlyOwnPages);
  app.use(express.json({ limit: '20mb' }));
  mcpEndpoint(app, db, scheduler, previews);
  return app;
}

// `remote`: the instance other devices reach (Tailscale). It serves the dashboard only;
// the agents' MCP endpoint stays on 127.0.0.1.
export function createApp(
  db: Db,
  scheduler: Scheduler | null,
  system?: SystemControl,
  opts: { remote?: boolean; previews?: Previews } = {},
): express.Express {
  const previews = opts.previews ?? new Previews(db);
  const app = express();
  app.use(onlyOwnPages);
  if (opts.remote) {
    app.use('/mcp', (_req, res) => {
      res.status(403).json({ error: 'the agent endpoint is only available on this machine' });
    });
  }
  app.use(express.json({ limit: '200mb' })); // idea attachments arrive base64-encoded

  mcpEndpoint(app, db, scheduler, previews);

  // ---- dashboard API ----
  const api = express.Router();

  api.get('/system', async (_req, res) => {
    res.json({
      startedAt: system?.startedAt,
      version: VERSION,
      commit: system?.commit,
      diskCommit: await system?.diskCommit().catch(() => null),
      diskVersion: versionNow(),
      supervised: process.env.COORD_SUPERVISED === '1',
      ...(scheduler?.status() ?? { draining: false, running: 0 }),
    });
  });

  // Graceful restart (wait for running turns) or forced (kill them; they are requeued).
  api.post('/system/restart', (req, res) => {
    if (!system) {
      res.status(501).json({ error: 'not available' });
      return;
    }
    if (process.env.COORD_SUPERVISED !== '1') {
      res.status(409).json({ error: '当前是用 node src/main.ts 直接启动的，没有守护进程可以把它拉起来。请用 npm start 启动。' });
      return;
    }
    system.restart(Boolean(req.body?.force));
    res.json({ ok: true });
  });

  api.post('/notify/test', async (_req, res) => {
    const notifier = notifierFromEnv();
    const r = await push(db, notifier, {
      kind: 'test',
      title: 'Cast: test · 测试推送',
      body: `${notifier?.channel ?? ''} works. 推送已经配好了。`,
    });
    res.status(r.ok ? 200 : 400).json(r.ok ? { ok: true } : { error: r.error });
  });

  api.get('/projects', async (_req, res) => {
    res.json(await activeProjects(db));
  });

  api.get('/projects/:id/state', async (req, res) => {
    const id = req.params.id;
    const [projects, briefing, open, recent, ideas, agents, tasks, usage, avatars, leads, later] = await Promise.all([
      listProjects(db),
      latestBriefing(db, id),
      listDecisions(db, id, { level: 'ceo', status: 'open' }),
      listDecisions(db, id, { level: 'ceo' }),
      listIdeas(db, id),
      listAgents(db, id),
      listTasks(db, id),
      usageToday(db, id),
      listAvatars(db, id),
      leadsEver(db, id),
      laterIdeas(db, id),
    ]);
    const project = projects.find((p) => p.id === id);
    if (!project) {
      res.status(404).json({ error: 'no such project' });
      return;
    }
    const org = loadOrg(id);
    const accounts = listSubscriptions();
    const used = await listQuota(db);
    const files = await attachmentsOf(db, 'idea', ideas.map((i) => i.id));
    for (const i of ideas) i.attachments = (files.get(i.id) ?? []).map(({ path: _p, ...a }) => a);
    res.json({
      project,
      quota: used.filter((q) => accounts.some((s) => s.id === q.runtime)).map((q) => ({ ...sinceReset(q), held: heldBy(q, pauseLimits(org, q.runtime)), long_days: Math.round((q.raw?.longMinutes ?? 7 * 1440) / 1440) })),
      workers: await listWorkers(db, id, 30),
      runtimes: toolsHere(),
      subscriptions: subscriptionsFor(org),
      permissions: { ...org.permissions, commands: org.allowed_bash },
      system: process.platform,
      roles: roles(org),
      bosses: Object.fromEntries(org.leads.map((l) => [l.name, l.reports_to])),
      words: roleWords(org),
      settings: Object.fromEntries(agents.map((a) => [a.name, agentSettings(org, a.name)])),
      briefing,
      decisions: open,
      answered: recent.filter((d) => d.status !== 'open').slice(0, 10),
      ideas,
      later,
      // the main agent's subscription: as the CEO has chosen it (null: whichever is on top), the one that follows from
      // it, and the one it can run on now (null: none)
      main: { chosen: org.director.runtime ?? null, first: mainOrder(org)[0] ?? null, now: mainNow(org, new Map(used.map((q) => [q.runtime, q]))) },
      agents: agents.map(({ token: _t, ...a }) => a),
      tasks,
      usage,
      avatars,
      leadsEver: leads,
    });
  });

  // ---- for the page at /desk/: all projects, the conversation, every decision there was, and who does what right now ----
  api.get('/overview', async (_req, res) => {
    res.json(await Promise.all((await overview(db)).map(async (p) => ({ ...p, place: await placeFor(p.id).catch(() => null) })))); // null: its file does not load
  });
  // The branch is named only where the repository on the server is known to have it.
  const seenThere = new Set<string>();
  async function placeFor(id: string) {
    const org = currentOrg(id);
    const place = placeOf(org);
    const key = [id, org.repo, org.branch].join(' ');
    if (place.branch && !seenThere.has(key)) {
      if (await shaOf(paths(id).repo, `refs/remotes/${liveRef(org)}`)) seenThere.add(key);
      else Object.assign(place, { branch: null, url: null });
    }
    return { ...place, moving: scheduler?.movingTo(id) ?? null };
  }
  api.get('/projects/:id/feed', async (req, res) => {
    res.json(await feed(db, req.params.id, { before: String(req.query.before ?? ''), decision: Number(req.query.decision) || undefined }));
  });
  api.get('/projects/:id/reports', async (req, res) => {
    res.json(await reports(db, req.params.id, Number(req.query.before) || undefined));
  });
  api.get('/projects/:id/past-tasks', async (req, res) => {
    res.json(await pastTasks(db, req.params.id, { before: Number(req.query.before) || undefined, until: Number(req.query.until) || undefined }));
  });
  api.get('/projects/:id/decisions', async (req, res) => {
    res.json(await decisionIndex(db, req.params.id, { q: String(req.query.q ?? ''), before: Number(req.query.before) || undefined }));
  });
  // The changes of the agents and the tests they have run. What a page asks for by name has to be part of the change.
  const orNone = (res: Response, found: object | null) => (found ? res.json(found) : res.status(404).json({ error: '已经没有这处改动了，请刷新' }));
  api.get('/projects/:id/changes', async (req, res) => {
    const before = Number(req.query.before) || undefined;
    const [open, past] = await Promise.all([before ? [] : notLive(db, req.params.id), live(db, req.params.id, before)]);
    res.json({ open, live: past.list, more: past.more });
  });
  api.get('/projects/:id/changes/:key', async (req, res) => {
    orNone(res, await changeAt(db, req.params.id, req.params.key));
  });
  api.get('/projects/:id/changes/:key/diff', async (req, res) => {
    orNone(res, await diffOf(db, req.params.id, req.params.key, String(req.query.sha), String(req.query.path)));
  });
  api.get('/projects/:id/changes/:key/picture', async (req, res) => {
    const found = await pictureOf(db, req.params.id, req.params.key, String(req.query.sha), String(req.query.path), 'before' in req.query);
    if (!found) return void res.status(404).end();
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600' }).type(found.mime).send(found.data);
  });
  api.post('/projects/:id/changes/:key/undo', async (req, res) => {
    const card = Number(/^d(\d{1,15})$/.exec(req.params.key)?.[1]);
    if (!card || !listOrgIds().includes(req.params.id)) return void res.status(404).json({ error: '已经没有这处改动了，请刷新' });
    if (!fromPage(req, currentOrg(req.params.id))) return void res.status(403).json({ error: ONLY_THERE });
    try {
      res.json(await undoRelease(db, req.params.id, card));
    } catch (e: any) {
      res.status(400).json({ error: String(e?.stderr?.trim() || e?.message || e), ...(e instanceof Trouble && { en: e.en }) });
    }
  });
  api.get('/projects/:id/tests', async (req, res) => {
    res.json(await testRuns(db, req.params.id, String(req.query.before ?? '')));
  });
  api.get('/projects/:id/tests/:key', async (req, res) => {
    const found = await testRun(db, req.params.id, req.params.key);
    if (found) res.json(found);
    else res.status(404).json({ error: '这次运行的日志已经不在了' });
  });
  api.get('/projects/:id/now', async (req, res) => {
    res.json(await runningNow(db, req.params.id));
  });

  api.get('/projects/:id/usage', async (req, res) => {
    res.json(await usageReport(db, req.params.id, Number(req.query.days ?? 7)));
  });

  api.get('/projects/:id/memory', async (req, res) => {
    const id = req.params.id;
    const [m, pending, recent, review] = await Promise.all([loadMemory(id), pendingSubmissions(db, id), recentReviews(db, id), lastEvent(db, id, 'memory.published', { whole: true })]);
    const files = m
      ? [
          { name: 'core', label: '核心', text: m.core },
          { name: 'ceo', label: 'CEO 的决定', text: m.ceo },
          ...m.topics.map((t) => ({ name: `topic:${t.name}`, label: t.title, text: t.text })),
          { name: 'decisions', label: 'CEO 决定原文', text: m.decisions },
          { name: 'archive', label: '存档', text: m.archive },
        ].filter((f) => f.text)
      : [];
    const lastReview = review && { at: review.ts, level: review.payload.level ?? 'T2', asked: review.payload.quiz?.asked ?? null };
    res.json({ rev: m?.rev ?? null, lastReview, size: await occupancy(db, loadOrg(id), m), files, pending, recent });
  });

  // The CEO's instruction to the archivist, e.g. "删掉踩过的坑第 3 条".
  api.post('/projects/:id/memory/instruct', async (req, res) => {
    const text = String(req.body?.text ?? '').trim();
    const archivist = await getAgentByName(db, req.params.id, 'archivist');
    if (!text || !archivist) {
      res.status(400).json({ error: text ? '这个项目还没有档案员' : '指示不能为空' });
      return;
    }
    await sendMessage(db, { projectId: req.params.id, from: null, to: archivist.id, kind: 'note', body: `${wordsIn(req.params.id)('From the CEO: ', 'CEO 的指示：')}${text}`, priority: 'urgent' });
    res.json({ ok: true });
  });

  api.post('/projects/:id/ideas', async (req, res) => {
    const text = String(req.body?.text ?? '').trim();
    const files: Upload[] = Array.isArray(req.body?.files) ? req.body.files : [];
    if (!text && !files.length) {
      res.status(400).json({ error: '想法不能为空' });
      return;
    }
    const bad = checkUploads(files);
    if (bad) {
      res.status(400).json({ error: bad });
      return;
    }
    const body = text || `（见附件：${files.map((f) => f.name).join('、')}）`;
    const id = await addIdea(db, req.params.id, body, async (ideaId) => void (await saveAttachments(db, req.params.id, { idea: ideaId }, files)));
    res.json({ id });
  });

  // ---- the conversation with the main agent ----
  // What the CEO writes, with its files: null once the answer has been given that something is wrong with it.
  const written = (req: Request, res: Response): { text: string; files: Upload[] } | null => {
    const text = String(req.body?.text ?? '').trim();
    const files: Upload[] = Array.isArray(req.body?.files) ? req.body.files : [];
    const bad = !text && !files.length ? '还没有写内容' : checkUploads(files);
    if (!bad) return { text, files };
    res.status(400).json({ error: bad });
    return null;
  };
  api.post('/projects/:id/talk', async (req, res) => {
    const m = written(req, res);
    if (!m) return;
    const task = req.body?.task_id ? await getTask(db, Number(req.body.task_id)) : null;
    if (req.body?.task_id && task?.project_id !== req.params.id) return void res.status(404).json({ error: '没有这个任务' });
    res.json({ id: await ceoSays(db, req.params.id, { ...m, taskId: task?.id }) });
  });
  api.post('/projects/:id/talk/stop', async (req, res) => {
    const main = await getAgentByName(db, req.params.id, DIRECTOR);
    res.json({ stopped: Boolean(main && (await scheduler?.stopTurn(main.id))) });
  });
  api.post('/projects/:id/later', async (req, res) => {
    const m = written(req, res);
    if (m) res.json({ id: await keepForLater(db, req.params.id, m.text, m.files) });
  });
  for (const [how, act] of [['start', startLater], ['drop', dropLater]] as const)
    api.post(`/projects/:id/later/:idea/${how}`, async (req, res) => {
      if (await act(db, String(req.params.id), Number(req.params.idea) || 0)) res.json({ ok: true });
      else res.status(404).json({ error: '清单里已经没有这一条' });
    });
  api.post('/tasks/:id/stop', async (req, res) => {
    const t = await getTask(db, Number(req.params.id) || 0);
    if (!t || !isOpen(t)) return void res.status(404).json({ error: '这个任务已经结束了' });
    res.json(await stopTask(db, scheduler, t, null, wordsIn(t.project_id)('Stopped by the CEO', 'CEO 停止了它')));
  });
  // A sub agent the main agent sent out; it hears of it, so that it does not wait for the result.
  api.post('/workers/:id/stop', async (req, res) => {
    const w = await getWorker(db, Number(req.params.id) || 0);
    if (!w || !['queued', 'running'].includes(w.status) || w.purpose === 'review') return void res.status(404).json({ error: '它已经结束了' });
    await (scheduler?.endWorker(w.id) ?? updateWorker(db, w.id, { status: 'killed', finished_at: new Date() }));
    emitChange({ projectId: w.project_id, type: 'worker' });
    if (w.lead_id) await sendMessage(db, { projectId: w.project_id, from: null, to: w.lead_id, kind: 'system', priority: 'normal', taskId: w.task_id, body: wordsIn(w.project_id)(`The CEO stopped Worker #${w.id} “${w.title}”. Do not send out the same again unless the CEO asks for it.`, `CEO 停止了 Worker #${w.id}「${w.title}」。不要重新派同样的，除非 CEO 要求。`) });
    res.json({ ok: true });
  });

  api.post('/projects/:id/ideas/:idea/close', async (req, res) => {
    if (await closeIdea(db, req.params.id, Number(req.params.idea) || 0)) res.json({ ok: true });
    else res.status(404).json({ error: '没有这条想法' });
  });

  api.get('/attachments/:id', async (req, res) => {
    const a = await getAttachment(db, Number(req.params.id));
    if (!a) {
      res.status(404).end();
      return;
    }
    // A page or a drawing could run scripts in the dashboard's name, which answers cards: it is shown as a stranger's.
    const stranger = /^(text\/html|image\/svg)/.test(a.mime) && { 'Content-Security-Policy': "sandbox allow-scripts allow-popups; connect-src 'none'; form-action 'none'; frame-ancestors 'self'" };
    const how = req.query.download === undefined ? 'inline' : 'attachment';
    res.type(a.mime).sendFile(a.path, { immutable: true, maxAge: '30d', headers: { 'X-Content-Type-Options': 'nosniff', ...stranger, 'Content-Disposition': `${how}; filename*=UTF-8''${encodeURIComponent(a.filename)}` } });
  });

  api.post('/projects/:id/pause', async (req, res) => {
    await setPaused(db, req.params.id, true);
    await scheduler?.pauseProject(req.params.id);
    res.json({ ok: true });
  });

  api.post('/projects/:id/resume', async (req, res) => {
    await setPaused(db, req.params.id, false);
    void scheduler?.tick();
    res.json({ ok: true });
  });

  // Put away: nobody works on it until it is restored. Nothing of it is deleted.
  api.post('/projects/:id/archive', async (req, res) => {
    await setArchived(db, req.params.id, true);
    await Promise.all([scheduler?.pauseProject(req.params.id), previews.stop(req.params.id)]);
    res.json({ ok: true });
  });
  api.post('/projects/:id/restore', async (req, res) => {
    const { id } = req.params;
    // what the start of the coordinator does for the others
    await initProject(db, loadOrg(id)).catch((e) => console.error(`[restore] could not refresh project ${id}:`, e?.message ?? e));
    await setArchived(db, id, false);
    void scheduler?.tick();
    res.json({ ok: true });
  });

  // Whether each vendor's CLI is there and signed in, and on which plan.
  api.get('/accounts', async (_req, res) => {
    const accounts = (await scheduler?.accounts()) ?? {};
    res.json(Object.fromEntries(Object.entries(accounts).map(([id, a]) => [id, a && { installed: a.installed, loggedIn: a.loggedIn, plan: a.plan, at: a.at, trouble: a.trouble, held: a.held && { trouble: a.held.trouble, fix: a.held.fix, listed: a.held.listed } }])));
  });

  // The subscriptions of this machine: a further account at a vendor, a name of the CEO's own, one that goes.
  // `command` instead of a vendor: a tool that is not on the list, by what starts it as an ACP agent.
  api.post('/subscriptions', (req, res) => change(res, () => addSubscription(req.body?.command ? addRuntime(req.body.command, req.body.name) : String(req.body?.vendor), req.body?.command ? '' : req.body?.name)));
  // The order they are used in, the first one first.
  api.post('/subscriptions/order', (req, res) => change(res, () => orderSubscriptions(req.body?.ids)));
  api.post('/subscriptions/:id/name', (req, res) => change(res, () => renameSubscription(req.params.id, req.body?.name)));
  api.post('/subscriptions/:id/remove', (req, res) =>
    change(res, () => {
      for (const project of listOrgIds()) {
        const team = agentsOn(loadOrg(project), req.params.id);
        if (team.length) throw new Error(`${team.join('、')} 还在用 ${nameOf(req.params.id)}，先在“组织”里给他们换一个订阅`);
      }
      removeSubscription(req.params.id);
    }),
  );
  function change(res: Response, what: () => string | void): void {
    try {
      const id = what();
      scheduler?.forgetAccounts();
      emitChange({ projectId: '*', type: 'settings' });
      res.json({ ok: true, ...(id ? { id } : {}) });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message ?? e) });
    }
  }

  // What a subscription may be used for and how much of it; runs that are going on are left to finish.
  api.post('/projects/:id/subscriptions/:runtime', async (req, res) => {
    const { use, five_hour, seven_day } = req.body ?? {};
    try {
      saveSubscription(req.params.id, req.params.runtime, { use, five_hour, seven_day });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message ?? e) });
      return;
    }
    await logEvent(db, req.params.id, null, 'subscription.changed', { runtime: req.params.runtime, use, five_hour, seven_day });
    emitChange({ projectId: req.params.id, type: 'settings' });
    void scheduler?.tick();
    res.json({ ok: true });
  });

  // What the agents may do, and whether a release waits for the CEO.
  api.post('/projects/:id/permissions', async (req, res) => {
    const id = String(req.params.id);
    const { access, release, commands } = req.body ?? {};
    try {
      if (!fromPage(req, loadOrg(id))) throw new Error(ONLY_THERE);
      savePermissions(id, { access, release, ...(Array.isArray(commands) && { commands }) });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message ?? e) });
      return;
    }
    await logEvent(db, id, null, 'permissions.changed', { access, release, commands });
    emitChange({ projectId: id, type: 'settings' });
    void scheduler?.tick();
    res.json({ ok: true });
  });

  // ---- the organisation: the team as it is, what a change of it would mean, and the change itself ----
  api.get('/projects/:id/org', async (req, res) => {
    const org = loadOrg(req.params.id);
    const jobs = await Promise.all([undefined, ...org.leads].map(async (l) => [l?.name ?? DIRECTOR, await usualFor(db, org, l)]));
    res.json({ ...orgDraft(req.params.id), jobs: Object.fromEntries(jobs), review: org.review.enabled ? await usualReview(db, org) : null });
  });
  const orgChange = (change: (project: string, draft: unknown) => Promise<Plan>) => async (req: Request, res: Response) => {
    try {
      res.json(await change(String(req.params.id), req.body));
    } catch (e: any) {
      res.status(e instanceof OrgChanged ? 409 : 400).json({ error: String(e?.message ?? e) });
    }
  };
  api.post('/projects/:id/org/plan', orgChange((project, draft) => planOrg(db, project, draft)));
  api.post('/projects/:id/org', orgChange((project, draft) => applyOrg(db, project, draft, (agent) => scheduler?.dismiss(agent) ?? Promise.resolve())));

  // ---- a new project, step by step (new-project.ts): where it is, a look at it, a team, and off ----
  // `like`: the project the CEO is coming from, whose rules for the subscriptions the new one starts with.
  const step = (what: (req: Request) => Promise<object | void> | object | void) => async (req: Request, res: Response) => {
    try {
      res.json((await what(req)) ?? { ok: true });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.stderr?.trim() || e?.message || e), ...(e instanceof Trouble && { en: e.en }) });
    }
  };
  // `quota` and `permissions`: what the page with the subscriptions needs when there is no project yet
  api.get('/new-project', step(async () => ({ quota: (await listQuota(db)).map((q) => sinceReset(q)), permissions: orgLike(undefined).permissions, kits: KITS.map(({ id, label, commands }) => ({ id, label, commands })), folder: shortPath(config.newProjectsDir), system: process.platform, runtimes: toolsHere(), subscriptions: subscriptionsFor(orgLike(undefined)) })));
  api.get('/folders', step((req) => foldersIn(String(req.query.at ?? ''))));
  api.post('/folders', step((req) => addFolder(String(req.body?.at ?? ''), String(req.body?.name ?? ''))));
  api.post('/new-project', step(async (req) => draftForPage(await lookAt((['repo', 'new'].includes(req.body?.kind) ? req.body.kind : 'folder') as Kind, String(req.body?.where ?? '')))));
  // Copying a big project takes minutes; the page asks again until it is done.
  api.get('/new-project/:id', step(async (req) => {
    const d = draftOf(String(req.params.id));
    await Promise.race([d.ready, new Promise((r) => setTimeout(r, LOOK_FOR_MS).unref())]);
    if (d.trouble) throw d.trouble;
    return draftForPage(d);
  }));
  api.post('/new-project/:id/drop', step((req) => dropDraft(String(req.params.id))));
  api.post('/new-project/:id/team', step(async (req) => {
    const d = draftOf(String(req.params.id));
    await d.ready;
    if (d.trouble) throw d.trouble;
    const { goal, careful, pace, like } = req.body ?? {};
    const language = languages.find((l) => l === req.body?.language) ?? 'en';
    await scheduler?.accounts(); // who is signed in
    const { runtime, ...heads } = headsFor(language, like);
    const wishes = { goal: String(goal ?? '').slice(0, MAX_ANSWER), careful: String(careful ?? '').slice(0, MAX_ANSWER), pace: (['save', 'fast'].includes(pace) ? pace : 'normal') as Pace, language };
    const asker = await scheduler?.askerFor(orgLike(like), runtime);
    d.asked ??= Promise.resolve();
    // one at a time, so that impatient clicks do not cost a question each
    const answer = d.asked.then(() => (!someoneLeads() ? readyMade('nobody') : asker ? suggest(asker.ask, d.scan, wishes) : readyMade('quota')));
    d.asked = answer.then(() => undefined, () => undefined);
    const s = await answer;
    await logEvent(db, null, null, 'team.suggested', { by: s.by, because: s.because, costUsd: s.costUsd, people: s.leads.length });
    return { ...s, ...heads, leads: s.leads.map((l) => ({ ...l, runtime, model: (wishes.pace === 'save' && specOf(vendorOf(runtime)).plain) || null })), templates: orgTemplates(), maxLevels: MAX_LEVELS, subscriptions: subscriptionsFor(orgLike(like)) };
  }));
  api.post('/new-project/:id/create', step(async (req) => {
    const org = await create(db, String(req.params.id), req.body ?? {}, req.body?.like);
    void scheduler?.tick();
    return { id: org.id, name: org.name };
  }));

  skillRoutes(api, step, db, scheduler);

  // The pages of the project, running (preview/index.ts).
  // The branch that the team starts from and releases to (switch-branch.ts).
  api.get('/projects/:id/branches', step((req) => branchesOf(String(req.params.id))));
  api.post('/projects/:id/branch', step(async (req) => {
    const [id, to] = [String(req.params.id), req.body?.to];
    if (!fromPage(req, currentOrg(id))) throw new Error(ONLY_THERE);
    await (scheduler ? scheduler.moveTo(id, to) : changeBranch(db, id, to));
    return { current: currentOrg(id).branch, moving: scheduler?.movingTo(id) ?? null };
  }));
  api.get('/projects/:id/preview', step((req) => previews.look(String(req.params.id), req.query.key ? String(req.query.key) : undefined)));
  api.get('/projects/:id/preview/run', step((req) => ({ run: previews.run(String(req.params.id), 'looking' in req.query) })));
  api.post('/projects/:id/preview', step((req) => {
    const { key, command, dir } = req.body ?? {};
    return previews.start(String(req.params.id), String(key), { command: command === null ? null : String(command ?? ''), dir: String(dir ?? '') });
  }));
  api.post('/projects/:id/preview/stop', step((req) => previews.stop(String(req.params.id))));
  api.post('/projects/:id/preview/picture', step(async (req) => {
    const { path, x, y, local, session, width, height } = req.body ?? {};
    // the page has the same name as this one, so the browser sends its cookies here, too
    const moment = { path: String(path ?? '/'), x, y, local: { ...local }, session: { ...session }, cookie: req.headers.cookie ?? '', width, height };
    return { png: (await previews.picture(String(req.params.id), moment)).toString('base64') };
  }));

  // Changes an agent's runtime / model / effort in the org file; the next run uses it.
  api.post('/projects/:id/agents/:name/settings', async (req, res) => {
    const { runtime, model, effort } = req.body ?? {};
    const settings = {
      runtime: runtime ? String(runtime) : null, // the main agent's: whichever is on top
      model: model ? String(model).trim() : null,
      effort: effort ? String(effort) : null,
    };
    try {
      saveAgentSettings(req.params.id, req.params.name, settings);
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message ?? e) });
      return;
    }
    // the main agent goes on with another subscription when it is woken next, and hands over then (scheduler.ts)
    if (settings.runtime && req.params.name !== DIRECTOR) await setAgentRuntime(db, req.params.id, req.params.name, settings.runtime, settings.model);
    void scheduler?.tick();
    res.json({ ok: true });
  });

  api.post('/decisions/:id/answer', async (req, res) => {
    const d = await getDecision(db, Number(req.params.id));
    if (!d || d.level !== 'ceo' || d.status !== 'open') {
      res.status(404).json({ error: '没有这张待你决定的卡' });
      return;
    }
    if (!fromPage(req, currentOrg(d.project_id))) {
      res.status(403).json({ error: ONLY_THERE });
      return;
    }
    const parsed = answerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatIssues(parsed.error) });
      return;
    }
    // Files (text, markdown, PDF, photos) can come with any answer except a deploy go/no-go.
    const files: Upload[] = Array.isArray(req.body?.files) ? req.body.files : [];
    const bad = files.length && d.kind === 'deploy' ? '部署卡不能带附件' : checkUploads(files);
    if (bad) {
      res.status(400).json({ error: bad });
      return;
    }
    const answer: Answer = parsed.data;
    if (files.length && d.kind === 'open' && answer.rework === undefined && !answer.text?.trim())
      answer.text = `（见附件：${files.map((f) => f.name).join('、')}）`;
    const err = checkAnswer(d, answer);
    if (!err && d.kind === 'deploy' && answer.answers?.deploy?.option === 'go' && req.body.unreviewed !== true && (await underReview(db, d.id))) {
      res.status(409).json({ error: '交叉审查还没有完成', review: true }); // the page asks once more
      return;
    }
    if (err) {
      res.status(400).json({ error: err });
      return;
    }
    if (files.length) answer.files = await saveAttachments(db, d.project_id, { decision: d.id }, files);
    res.json(await applyCeoAnswer(db, d, answer));
  });

  api.post('/agents/:id/wake', async (req, res) => {
    const reason = String(req.body?.reason ?? '').trim() || 'CEO 手动唤醒';
    await requestWake(db, Number(req.params.id), reason);
    res.json({ ok: true });
  });

  api.get('/agents/:id', async (req, res) => {
    const agent = await getAgent(db, Number(req.params.id));
    if (!agent) {
      res.status(404).json({ error: 'no such agent' });
      return;
    }
    const { token: _t, ...safe } = agent;
    const [runs, messages] = await Promise.all([recentRuns(db, agent.id), recentMessages(db, agent.id)]);
    res.json({ agent: safe, runs, messages });
  });

  // The agent's look: { spec: null } goes back to the default figure; a picture comes as base64.
  api.post('/agents/:id/avatar', async (req, res) => {
    const agent = await getAgent(db, Number(req.params.id));
    if (!agent) {
      res.status(404).json({ error: 'no such agent' });
      return;
    }
    const err = await saveAvatar(db, agent, req.body?.spec, req.body?.image);
    if (err) return void res.status(400).json({ error: err });
    scheduler?.portraits.drop(agent.id); // the choice is made
    res.json({ ok: true });
  });

  // A model draws what the CEO describes. Nothing is saved: the page shows the drawing, and saves it with the
  // route above if the CEO likes it. One at a time, so that impatient clicks do not cost a run each.
  let drawing = false;
  api.post('/agents/:id/avatar/draw', async (req, res) => {
    const fail = (status: number, error: string) => void res.status(status).json({ error });
    const agent = await getAgent(db, Number(req.params.id));
    if (!agent) return fail(404, 'no such agent');
    const wish = String(req.body?.wish ?? '').trim();
    if (!wish) return fail(400, '写一句想要什么样子');
    if (wish.length > MAX_WISH) return fail(400, `描述最多 ${MAX_WISH} 个字`);
    const painter = await scheduler?.askerFor(loadOrg(agent.project_id), agent.runtime);
    if (!painter) return fail(429, '没有可用的订阅：未登录、已停用，或者额度不够了');
    if (drawing) return fail(409, '上一张还没画完，稍等一下');
    drawing = true;
    try {
      const { drawing: done, error, costUsd } = await drawAvatar(painter.ask, wish);
      await logEvent(db, agent.project_id, agent.id, 'avatar.drawn', { costUsd, error });
      if (done) res.json(done);
      else fail(502, error ?? '没画成');
    } finally {
      drawing = false;
    }
  });

  // A portrait in the manner of the page's own ones, after a photo. It takes about a minute, so the page asks for it
  // again and again, and finds it here when it has been closed meanwhile. As above, nothing is saved.
  api.post('/agents/:id/avatar/portrait', async (req, res) => {
    const fail = (status: number, error: string) => void res.status(status).json({ error });
    const agent = await getAgent(db, Number(req.params.id));
    if (!agent) return fail(404, 'no such agent');
    if (req.body?.drop) {
      scheduler?.portraits.drop(agent.id);
      return void res.json({ ok: true });
    }
    const photo = Buffer.from(String(req.body?.photo ?? ''), 'base64');
    if (pictureType(photo) !== '.jpg') return fail(400, '图片格式不对');
    if (photo.length > MAX_PHOTO_BYTES) return fail(400, '图片太大');
    if (!scheduler) return fail(501, '没有可用来生成图片的订阅');
    if (!scheduler.startPortrait(agent, photo)) return fail(409, '另一个头像正在生成，请稍后再试');
    res.status(202).json({ ok: true });
  });
  api.get('/agents/:id/avatar/portrait', (req, res) => {
    const job = scheduler?.portraits.look(Number(req.params.id));
    if (!job) return void res.json({ state: 'none' });
    const photo = 'photo' in req.query ? { photo: job.photo.toString('base64') } : {};
    if (!job.end) return void res.json({ state: 'busy', ...photo });
    if ('error' in job.end) return void res.json({ state: 'failed', error: job.end.error, ...photo });
    res.json({ state: 'done', picture: job.end.picture.toString('base64'), ...photo });
  });

  // The page asks with ?v=<version>, so a picture can stay in the browser's cache.
  api.get('/agents/:id/avatar', async (req, res) => {
    const image = await avatarImage(db, Number(req.params.id));
    if (!image) {
      res.status(404).end();
      return;
    }
    res.set({ 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).type(image.type).send(image.bytes);
  });

  // Condensed view of a run log: the assistant's text and tool calls, without the raw JSON noise.
  const shownLog = async (t: { log_path: string | null; project_id: string; finished_at: Date | null } | undefined): Promise<string[]> => {
    if (t?.log_path && t.finished_at && (await logSize(t.log_path)) === null) return [logGone(t.project_id)];
    return condenseLog(t?.log_path).slice(-300);
  };
  api.get('/runs/:id/log', async (req, res) => {
    const { rows } = await db.query('SELECT r.log_path, a.project_id, r.finished_at FROM runs r JOIN agents a ON a.id = r.agent_id WHERE r.id = $1', [Number(req.params.id)]);
    res.json({ lines: await shownLog(rows[0]) });
  });

  api.get('/workers/:id/log', async (req, res) => {
    const { rows } = await db.query('SELECT log_path, project_id, finished_at FROM workers WHERE id = $1', [Number(req.params.id)]);
    res.json({ lines: await shownLog(rows[0]) });
  });

  api.get('/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const send = (c: Change) => res.write(`data: ${JSON.stringify(c)}\n\n`);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    bus.on('change', send);
    req.on('close', () => {
      clearInterval(ping);
      bus.off('change', send);
    });
  });

  app.use('/api', api);
  app.use(express.static(join(ROOT, 'web')));
  return app;
}
