import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, type Document } from 'yaml';
import { z } from 'zod';
import { emitChange } from './bus.ts';
import { config } from './config.ts';
import type { Db } from './db/pool.ts';
import { git } from './git.ts';
import { oneAtATime, openBranch, ownWork, shelveBranch, trunkOf } from './org-code.ts';
import { areaOf, ARCHIVIST, DIRECTOR, managerOf, MAX_LEVELS, orgProblems, reportsOf, superiorsOf, titleOf } from './org-tree.ts';
import { wordsFor } from './language.ts';
import { specOf } from './runtimes/catalog.ts';
import { isSignedIn, isSubscriptionId, listSubscriptions, vendorOf } from './subscriptions.ts';
import { checkRunSettings, editOrgFile, leadSchema, loadOrg, orgRev, paths, wordsIn, type LeadConfig, type Org } from './project.ts';
import {
  closeDecision,
  disableAgent,
  getAgentByName,
  ideasWaitingOn,
  latestHandoff,
  listAgents,
  listDecisions,
  listTasks,
  logEvent,
  sendMessage,
  upsertAgent,
  type Agent,
} from './store.ts';

// Changing the organisation from the dashboard. The page sends the whole team as
// it should be; planOrg says what that means without touching anything, applyOrg does it. Only the CEO
// gets here: agents have no tool for it (D3).

const words = (max: number) => z.string().trim().max(max, `有一段文字超过了 ${max} 个字`);
const runs = { runtime: z.string(), model: z.string().trim().nullish(), effort: z.string().nullish() };
const list = (max: number) => z.array(words(max)).max(60, '一栏最多写 60 行').transform((l) => l.filter(Boolean));
const inEnglish = z.object({ title: words(60).optional(), intro: words(300).optional(), duties: list(80).optional() });
const personSchema = z.object({
  name: z.string().trim(),
  title: words(40),
  reports_to: z.string().default(DIRECTOR),
  intro: words(300).default(''),
  duties: list(80).default([]),
  owns: list(300).default([]),
  notes: words(6000).default(''),
  allow_network: z.boolean().default(false),
  max_workers: z.number().int().min(0).max(20).default(2),
  en: inEnglish.optional(),
  ...runs,
});
export type Person = z.infer<typeof personSchema>;
const headSchema = z.object({ title: words(40), ...runs });
const directorSchema = headSchema.extend({ runtime: z.string().nullish() }); // null: whichever subscription is on top
// Who takes over what somebody who leaves has not finished; null = it is dropped.
const draftSchema = z.object({
  rev: z.string(),
  director: directorSchema,
  archivist: headSchema,
  leads: z.array(personSchema).max(40, '最多 40 个人'),
  heirs: z.record(z.string(), z.string().nullable()).default({}),
});
export type Draft = z.infer<typeof draftSchema>;

// What a change means, for the page to put into words.
export type Effect =
  | { kind: 'joins'; name: string; title: string; boss: string; back: boolean }
  | { kind: 'moves'; name: string; title: string; from: string; to: string; tasks: number; commits: number; cards: number; top: boolean }
  | { kind: 'renamed'; name: string; from: string; to: string }
  | { kind: 'runs'; name: string; title: string; account: boolean }
  | { kind: 'network'; name: string; title: string; on: boolean }
  | { kind: 'role' | 'text'; name: string; title: string } // what the agent is told, or only what the dashboard says
  | { kind: 'deeper'; levels: number }
  | { kind: 'wide'; name: string; title: string; n: number }
  | { kind: 'queue'; max: number };

export type Leaving = {
  name: string;
  title: string;
  tasks: { id: number; title: string; status: string }[];
  commits: number;
  dirty: boolean;
  running: boolean;
  workers: number;
  cards: { id: number; title: string; kind: string }[];
  asks: boolean; // there is something unfinished, so the CEO has to say who takes it
  heirs: { name: string; title: string }[]; // the nearest first
};

export type Plan = { rev: string; problems: string[]; effects: Effect[]; leaving: Leaving[]; ready: boolean };

export class OrgChanged extends Error {}

// ---- what the page starts from ---------------------------------------------------------

const person = (l: LeadConfig): Person => ({
  name: l.name, title: l.title, reports_to: l.reports_to, intro: l.intro, duties: l.duties, owns: l.owns, notes: l.notes.trim(),
  allow_network: l.allow_network, max_workers: l.max_workers, runtime: l.runtime, model: l.model ?? null, effort: l.effort ?? null, ...(l.en && { en: l.en }),
});
const head = (a: Org['director'] | Org['archivist']) => ({ title: a.title, runtime: a.runtime ?? null, model: a.model ?? null, effort: a.effort ?? null });

export type OrgTemplate = { id: string; name: string; about: string; en: { name: string; about: string }; leads: Person[] };
export function orgTemplates(): OrgTemplate[] {
  return readdirSync(config.orgTemplatesDir)
    .filter((f) => f.endsWith('.yaml'))
    .map((f) => {
      const t = parse(readFileSync(join(config.orgTemplatesDir, f), 'utf8'));
      return { ...t, id: f.slice(0, -5), leads: t.leads.map((l: object) => person(leadSchema.parse(l))) };
    })
    .sort((a, b) => a.leads.length - b.leads.length);
}

export function orgDraft(projectId: string) {
  const org = loadOrg(projectId);
  return { rev: orgRev(projectId), director: head(org.director), archivist: head(org.archivist), leads: org.leads.map(person), templates: orgTemplates(), maxLevels: MAX_LEVELS };
}

// ---- what it would mean ------------------------------------------------------------------

// The model for a newcomer's sub agents: the everyday one of a vendor that has such a model, its own vendor first. It
// counts for the work that lands there; who gets the work is another matter (routing.ts).
export function workersFor(runtime: string): LeadConfig['worker'] {
  const others = listSubscriptions().map((s) => s.id).filter((id) => id !== runtime && isSignedIn(id, 'full') !== false);
  const its = [runtime, ...others].filter(isSubscriptionId).map(vendorOf).find((v) => specOf(v).plain);
  return its ? { runtime: its, model: specOf(its).plain } : { runtime };
}

const readDraft = (input: unknown): Draft => {
  const r = draftSchema.safeParse(input);
  if (!r.success) throw new Error(r.error.issues[0].message);
  return r.data;
};

function targetOf(now: Org, draft: Draft): Org {
  const run = <R extends string | undefined>(a: { runtime: R; model?: string | null; effort?: string | null }) => ({ runtime: a.runtime, model: a.model || undefined, effort: a.effort || undefined });
  const leads = draft.leads.map((p) => {
    const old = now.leads.find((l) => l.name === p.name);
    // a newcomer's workers run on the cheaper model unless the lead picks another
    return { ...(old ?? { allowed_bash: [], worker: workersFor(p.runtime) }), ...p, ...run(p), en: englishOf(old, p) } as LeadConfig;
  });
  return {
    ...now,
    director: { ...now.director, title: draft.director.title, ...run({ ...draft.director, runtime: draft.director.runtime ?? undefined }) },
    archivist: { ...now.archivist, title: draft.archivist.title, ...run(draft.archivist) },
    leads,
  };
}

// The English of a text that has been rewritten while its English was not is out of date.
function englishOf(old: LeadConfig | undefined, p: Person): Person['en'] {
  if (!p.en) return undefined;
  const en = { ...p.en };
  for (const k of ['title', 'intro', 'duties'] as const)
    if (old && !isDeepStrictEqual(old[k], p[k]) && isDeepStrictEqual(old.en?.[k], en[k])) delete en[k];
  return Object.values(en).some((v) => v !== undefined) ? en : undefined;
}

function problemsOf(now: Org, target: Org): string[] {
  const out: string[] = [];
  for (const a of [target.director, target.archivist, ...target.leads]) if (!a.title) out.push('每个人都要有职位名称');
  for (const l of target.leads) {
    if (now.leads.some((o) => o.name === l.name)) continue;
    // -w12 and w-12 are what workers' branches and directories are called
    if (!l.name) out.push('每个人都要有代号');
    else if (!/^[a-z][a-z0-9-]{0,23}$/.test(l.name) || /(^|-)w-?\d+$/.test(l.name)) out.push(`代号 ${l.name} 不能用：要以小写英文字母开头，只用小写字母、数字和短横线，最多 24 个`);
  }
  if (!out.length) out.push(...orgProblems(target));
  const before = (name: string) => (name === DIRECTOR ? now.director : name === ARCHIVIST ? now.archivist : now.leads.find((l) => l.name === name));
  for (const [name, a] of [[DIRECTOR, target.director], [ARCHIVIST, target.archivist], ...target.leads.map((l) => [l.name, l])] as [string, LeadConfig][]) {
    const [was, is] = [before(name), { runtime: a.runtime ?? null, model: a.model ?? null, effort: a.effort ?? null }];
    if (was && isDeepStrictEqual({ runtime: was.runtime ?? null, model: was.model ?? null, effort: was.effort ?? null }, is)) continue;
    try {
      checkRunSettings(target, a.title, is);
    } catch (e: any) {
      out.push(e.message);
    }
  }
  return [...new Set(out)];
}

// The team of a project that is only being set up; `now` is that project with any team.
export function firstTeam(now: Org, input: object): Org {
  const nobody = { ...now, leads: [] };
  const target = targetOf(nobody, readDraft({ ...input, rev: '' }));
  const problems = problemsOf(nobody, target);
  if (problems.length) throw new Error(problems[0]);
  return target;
}

type Facts = { agents: Agent[]; tasks: Awaited<ReturnType<typeof listTasks>>; cards: Awaited<ReturnType<typeof listDecisions>>; workers: Map<number, number> };
async function factsOf(db: Db, projectId: string): Promise<Facts> {
  const [agents, tasks, cards, { rows }] = await Promise.all([
    listAgents(db, projectId),
    listTasks(db, projectId),
    listDecisions(db, projectId, { status: 'open' }),
    db.query(`SELECT lead_id, count(*) AS n FROM workers WHERE project_id = $1 AND status IN ('queued', 'running') GROUP BY lead_id`, [projectId]),
  ]);
  return { agents, tasks: tasks.filter((t) => !['done', 'cancelled'].includes(t.status)), cards, workers: new Map(rows.map((r) => [r.lead_id, Number(r.n)])) };
}

const levelsOf = (org: Org) => 1 + Math.max(0, ...org.leads.map((l) => superiorsOf(org, l.name).length));
const WIDE = 6; // one person can hardly look after more than this many reports

export async function planOrg(db: Db, projectId: string, input: unknown): Promise<Plan> {
  return (await prepare(db, projectId, readDraft(input))).plan;
}

async function prepare(db: Db, projectId: string, draft: Draft) {
  const rev = orgRev(projectId);
  if (draft.rev !== rev) throw new OrgChanged('组织刚刚在别处改过，请重新打开再改');
  const now = loadOrg(projectId);
  const target = targetOf(now, draft);
  const problems = problemsOf(now, target);
  const facts = await factsOf(db, projectId);
  if (problems.length) return { now, target, facts, plan: { rev, problems, effects: [], leaving: [], ready: false } as Plan };

  const tasksOf = (name: string) => facts.tasks.filter((t) => t.owner_name === name);
  const own = (name: string) => ownWork(projectId, name).catch(() => null);
  const effects: Effect[] = [];
  const gone = now.leads.filter((l) => !target.leads.some((t) => t.name === l.name));
  const formerly = new Set((await db.query(`SELECT name FROM agents WHERE project_id = $1 AND status = 'disabled'`, [projectId])).rows.map((r) => r.name));

  const leaving = await Promise.all(
    gone.map(async (l): Promise<Leaving> => {
      const [agent, work, tasks] = [facts.agents.find((a) => a.name === l.name), await own(l.name), tasksOf(l.name)];
      const boss = superiorsOf(now, l.name).find((n) => n === DIRECTOR || target.leads.some((t) => t.name === n))!;
      const near = (t: LeadConfig) => (t.reports_to === boss ? 0 : t.name === boss ? 1 : 2);
      const [commits, dirty] = [work?.commits.length ?? 0, Boolean(work?.dirty.length)];
      return {
        name: l.name,
        title: l.title,
        tasks: tasks.map(({ id, title, status }) => ({ id, title, status })),
        commits,
        dirty,
        running: agent?.status === 'running',
        workers: facts.workers.get(agent?.id ?? 0) ?? 0,
        cards: facts.cards.filter((c) => c.raised_by_name === l.name).map(({ id, title, kind }) => ({ id, title, kind })),
        asks: tasks.length > 0 || commits > 0 || dirty,
        heirs: [...target.leads].sort((a, b) => near(a) - near(b)).map(({ name, title }) => ({ name, title })),
      };
    }),
  );
  for (const l of target.leads) {
    const old = now.leads.find((o) => o.name === l.name);
    if (!old) {
      effects.push({ kind: 'joins', name: l.name, title: l.title, boss: titleOf(target, l.reports_to), back: formerly.has(l.name) });
      if (l.allow_network) effects.push({ kind: 'network', name: l.name, title: l.title, on: true });
      continue;
    }
    if (old.title !== l.title) effects.push({ kind: 'renamed', name: l.name, from: old.title, to: l.title });
    if (old.reports_to !== l.reports_to)
      effects.push({
        kind: 'moves', name: l.name, title: l.title, from: titleOf(now, old.reports_to), to: titleOf(target, l.reports_to),
        tasks: tasksOf(l.name).length, commits: (await own(l.name))?.commits.length ?? 0, top: l.reports_to === DIRECTOR,
        cards: misplaced(target, facts.cards).filter((c) => c.raised_by_name === l.name).length,
      });
    if (runChanged(old, l)) effects.push({ kind: 'runs', name: l.name, title: l.title, account: old.runtime !== l.runtime });
    if (old.allow_network !== l.allow_network) effects.push({ kind: 'network', name: l.name, title: l.title, on: l.allow_network });
    if (roleText(old) !== roleText(l)) effects.push({ kind: 'role', name: l.name, title: l.title });
    else if (!isDeepStrictEqual([old.intro, old.duties, old.en], [l.intro, l.duties, l.en]) && old.title === l.title) effects.push({ kind: 'text', name: l.name, title: l.title });
  }
  for (const [name, a, b] of [[DIRECTOR, now.director, target.director], [ARCHIVIST, now.archivist, target.archivist]] as const) {
    if (a.title !== b.title) effects.push({ kind: 'renamed', name, from: a.title, to: b.title });
    if (runChanged(a, b)) effects.push({ kind: 'runs', name, title: b.title, account: a.runtime !== b.runtime });
  }
  if (levelsOf(target) > Math.max(2, levelsOf(now))) effects.push({ kind: 'deeper', levels: levelsOf(target) });
  for (const name of [DIRECTOR, ...target.leads.map((l) => l.name)]) {
    const n = reportsOf(target, name).length;
    if (n > WIDE && n > reportsOf(now, name).length) effects.push({ kind: 'wide', name, title: titleOf(target, name), n });
  }
  const max = target.limits.max_concurrent_runs;
  if (target.leads.length > now.leads.length && target.leads.length > max) effects.push({ kind: 'queue', max });

  const ready = leaving.every((l) => !l.asks || (l.name in draft.heirs && (draft.heirs[l.name] === null || l.heirs.some((h) => h.name === draft.heirs[l.name]))));
  return { now, target, facts, plan: { rev, problems, effects, leaving, ready } };
}

const runChanged = (a: Partial<LeadConfig>, b: Partial<LeadConfig>) => a.runtime !== b.runtime || (a.model ?? null) !== (b.model ?? null) || (a.effort ?? null) !== (b.effort ?? null);
const roleText = (l: LeadConfig) => JSON.stringify([areaOf(l), l.notes.trim(), l.max_workers]);
// Cards that wait on somebody who is not above the one who raised them (any more).
const misplaced = (org: Org, cards: Facts['cards']) =>
  cards.filter((c) => c.level === 'director' && c.raised_by_name !== DIRECTOR && !superiorsOf(org, c.raised_by_name).includes(c.waiting_on_name ?? DIRECTOR));

// ---- doing it ------------------------------------------------------------------------------

// A lead as it stands in the org file: what is as usual is left out.
export const entryOf = (l: LeadConfig): object =>
  Object.fromEntries(
    Object.entries({
      name: l.name, title: l.title, ...(l.reports_to !== DIRECTOR && { reports_to: l.reports_to }), intro: l.intro, duties: l.duties, en: l.en,
      runtime: l.runtime, model: l.model, effort: l.effort, allow_network: l.allow_network || undefined, max_workers: l.max_workers === 2 ? undefined : l.max_workers,
      worker: l.worker, owns: l.owns, notes: l.notes,
    }).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)),
  );

// Writes the team into the org file, touching only what is different.
function writeTeam(doc: Document, now: Org, target: Org): void {
  const put = (path: (string | number)[], key: string, was: unknown, is: unknown, empty: unknown) => {
    if (isDeepStrictEqual(was ?? empty, is ?? empty)) return;
    if (is === undefined || is === null || isDeepStrictEqual(is, empty)) doc.deleteIn([...path, key]);
    else doc.setIn([...path, key], Array.isArray(is) ? doc.createNode(is, { flow: key === 'duties' }) : is);
  };
  const run = (path: (string | number)[], a: Partial<LeadConfig>, b: Partial<LeadConfig>) => {
    put(path, 'runtime', a.runtime, b.runtime, undefined);
    put(path, 'model', a.model, b.model, undefined);
    put(path, 'effort', a.effort, b.effort, undefined);
  };
  for (const [key, a, b] of [['director', now.director, target.director], ['archivist', now.archivist, target.archivist]] as const) {
    if (a.title !== b.title) {
      doc.setIn([key, 'title'], b.title);
      if (a.en?.title) doc.deleteIn([key, 'en', 'title']);
    }
    run([key], a, b);
  }
  now.leads.forEach((old, i) => {
    const l = target.leads.find((t) => t.name === old.name);
    if (!l) return;
    const at = ['leads', i];
    if (old.title !== l.title) doc.setIn([...at, 'title'], l.title);
    put(at, 'reports_to', old.reports_to, l.reports_to, DIRECTOR);
    put(at, 'intro', old.intro, l.intro, '');
    put(at, 'duties', old.duties, l.duties, []);
    put(at, 'owns', old.owns, l.owns, []);
    if (old.notes.trim() !== l.notes) put(at, 'notes', old.notes, l.notes, '');
    put(at, 'allow_network', old.allow_network, l.allow_network, false);
    put(at, 'max_workers', old.max_workers, l.max_workers, 2);
    for (const k of ['title', 'intro', 'duties'] as const) if (old.en || l.en) put([...at, 'en'], k, old.en?.[k], l.en?.[k], undefined);
    if (old.en && !l.en) doc.deleteIn([...at, 'en']);
    run(at, old, l);
  });
  for (let i = now.leads.length - 1; i >= 0; i--) if (!target.leads.some((t) => t.name === now.leads[i].name)) doc.deleteIn(['leads', i]);
  for (const l of target.leads) {
    if (now.leads.some((o) => o.name === l.name)) continue;
    const node: any = doc.createNode(entryOf(l));
    for (const key of ['duties', 'worker']) if (node.get(key, true)) node.get(key, true).flow = true;
    if (node.getIn(['en', 'duties'], true)) node.getIn(['en', 'duties'], true).flow = true;
    node.spaceBefore = true;
    (doc.get('leads') as any).items.push(node);
  }
}

// `dismiss` stops the turn and the workers of somebody who leaves (the scheduler's; tests have none).
export function applyOrg(db: Db, projectId: string, input: unknown, dismiss: (agentId: number) => Promise<void> = async () => {}): Promise<Plan> {
  const draft = readDraft(input);
  return oneAtATime(`org:${projectId}`, async () => {
    const { now, target, facts, plan } = await prepare(db, projectId, draft);
    if (plan.problems.length) throw new Error(plan.problems[0]);
    if (!plan.ready) throw new Error('先选好离开的人没做完的事交给谁');

    // First what can fail, while nothing has changed yet: the newcomers' branches, superiors first.
    const depth = (l: LeadConfig) => superiorsOf(target, l.name).length;
    const joined = target.leads.filter((l) => !now.leads.some((o) => o.name === l.name)).sort((a, b) => depth(a) - depth(b));
    for (const l of joined) await openBranch(projectId, target, l.name);
    editOrgFile(projectId, (doc) => writeTeam(doc, now, target));

    for (const l of target.leads) {
      const old = now.leads.find((o) => o.name === l.name);
      if (!old || old.title !== l.title || runChanged(old, l))
        await upsertAgent(db, { projectId, role: 'lead', name: l.name, title: l.title, runtime: l.runtime, model: l.model ?? null });
    }
    const { archivist: keeper, director: main } = target;
    if (now.archivist.title !== keeper.title || runChanged(now.archivist, keeper))
      await upsertAgent(db, { projectId, role: ARCHIVIST, name: ARCHIVIST, title: keeper.title, runtime: keeper.runtime, model: keeper.model ?? null });
    // on which subscription it goes on is settled, with a handover, when it is woken next
    if (now.director.title !== main.title) await db.query('UPDATE agents SET title = $3 WHERE project_id = $1 AND name = $2', [projectId, DIRECTOR, main.title]);

    const news = new News(db, projectId);
    const words = wordsFor(target.language);
    for (const l of joined) news.tell(l.reports_to, words(`${l.title} (${l.name}) has joined and reports to you.${areaOf(l).length ? ` Responsible for: ${areaOf(l).join(', ')}.` : ''} Hand over what suits them`, `${l.title}（${l.name}）加入，归你管。${areaOf(l).length ? `负责：${areaOf(l).join('、')}。` : ''}适合他的活可以派过去`));
    for (const l of plan.leaving) await farewell(db, projectId, now, target, facts, l, draft.heirs[l.name] ?? null, news, dismiss);
    for (const l of target.leads) {
      const old = now.leads.find((o) => o.name === l.name);
      if (old && old.reports_to !== l.reports_to) await move(db, projectId, now, target, facts, old, l, news);
    }
    for (const c of misplaced(target, facts.cards)) {
      if (plan.leaving.some((l) => l.name === c.raised_by_name)) continue; // withdrawn
      const boss = superiorsOf(target, c.raised_by_name)[0];
      const to = await getAgentByName(db, projectId, boss);
      await db.query(`UPDATE decisions SET waiting_on = $2 WHERE id = $1 AND status = 'open'`, [c.id, boss === DIRECTOR ? null : to!.id]);
      news.tell(boss, words(`Decision card #${c.id} “${c.title}” (raised by ${c.raised_by_name}) now waits for you: answer it with resolve_decision or pass it on with escalate_decision`, `决策卡 #${c.id}「${c.title}」（${c.raised_by_name} 提的）现在等你答复：用 resolve_decision 回答，或用 escalate_decision 上报`), true);
    }
    await news.send();
    await logEvent(db, projectId, null, 'org.changed', { id: randomUUID(), effects: plan.effects, left: plan.leaving.map((l) => ({ name: l.name, to: draft.heirs[l.name] ?? null })) });
    emitChange({ projectId, type: 'agent' });
    return plan;
  });
}

type Words = ReturnType<typeof wordsFor>;
const taskLine = (words: Words) => (t: { id: number; title: string; status: string }) => words(`#${t.id} “${t.title}” (${t.status})`, `#${t.id}「${t.title}」（${t.status}）`);
const handOver = (db: Db, id: number, set: { owner?: number; parent: number | null; by: number; status?: string; note?: string }) =>
  db.query(
    `UPDATE tasks SET owner_agent_id = COALESCE($2, owner_agent_id), parent_task_id = $3, created_by = $4, status = COALESCE($5, status), last_note = COALESCE($6, last_note), updated_at = now() WHERE id = $1`,
    [id, set.owner ?? null, set.parent, set.by, set.status ?? null, set.note ?? null],
  );

// A task that hangs under another one is part of what its owner's superior does. Who has a new superior
// keeps the task, but no longer as part of the old one's.
async function parentFor(db: Db, taskId: number, bossId: number, ownerId: number): Promise<number | null> {
  const { rows } = await db.query('SELECT p.id, p.owner_agent_id AS owner FROM tasks t JOIN tasks p ON p.id = t.parent_task_id WHERE t.id = $1', [taskId]);
  return rows[0] && [bossId, ownerId].includes(rows[0].owner) ? rows[0].id : null;
}

async function move(db: Db, projectId: string, now: Org, target: Org, facts: Facts, old: LeadConfig, l: LeadConfig, news: News): Promise<void> {
  const [me, boss] = [(await getAgentByName(db, projectId, l.name))!, (await getAgentByName(db, projectId, l.reports_to))!];
  const tasks = facts.tasks.filter((t) => t.owner_name === l.name);
  for (const t of tasks) await handOver(db, t.id, { parent: await parentFor(db, t.id, boss.id, me.id), by: boss.id });
  const words = wordsFor(target.language);
  const theirs = tasks.length ? words(`In hand: ${tasks.map(taskLine(words)).join(', ')}`, `手上的任务：${tasks.map(taskLine(words)).join('、')}`) : '';
  const [from, to] = [titleOf(now, old.reports_to), titleOf(target, l.reports_to)];
  news.tell(l.reports_to, words(
    `${l.title} (${l.name}) now reports to you (before: ${from})${theirs && `. ${theirs}; from now on you review it`}`,
    `${l.title}（${l.name}）改为归你管（原来归${from}）${theirs && `。${theirs}，以后由你审阅`}`,
  ));
  if (target.leads.some((t) => t.name === old.reports_to) || old.reports_to === DIRECTOR)
    news.tell(old.reports_to, words(
      `${l.title} (${l.name}) now reports to ${to}${tasks.length ? '. Their tasks go along and no longer hang under yours' : ''}`,
      `${l.title}（${l.name}）改为归${to}管${tasks.length ? '，任务跟着他走，不再挂在你的任务下面' : ''}`,
    ));
  const code = l.reports_to === DIRECTOR
    ? words(`Your branch now stands on ${target.branch} directly; the coordinator moves it before your next turn`, `你的分支以后直接接在 ${target.branch} 后面，协调器会在你下一轮开始前搬好`)
    : words('Commit what you have, then call sync_branch once to put your branch on that of your new superior', '先提交手上的改动，再调用一次 sync_branch，把分支接到新上级后面');
  news.tell(l.name, words(
    `You now report to ${to} (${l.reports_to}), who hands you work, reviews it and answers your decision cards. Your tasks stay as they are. ${code}`,
    `你改为归${to}（${l.reports_to}）管，以后由对方派活、审阅和答复决策卡。手上的任务照旧。${code}`,
  ));
}

async function farewell(
  db: Db, projectId: string, now: Org, target: Org, facts: Facts, l: Leaving, heirName: string | null, news: News, dismiss: (id: number) => Promise<void>,
): Promise<void> {
  const me = facts.agents.find((a) => a.name === l.name);
  if (!me) return;
  await disableAgent(db, me.id);
  await db.query(`UPDATE workers SET status = 'killed', finished_at = now() WHERE lead_id = $1 AND status = 'queued'`, [me.id]);
  await dismiss(me.id);
  // what somebody was doing until this moment is part of it
  const tasks = (await listTasks(db, projectId)).filter((t) => t.owner_agent_id === me.id && !['done', 'cancelled'].includes(t.status));
  const code = await shelveBranch(projectId, now, l.name);
  const boss = superiorsOf(now, l.name).find((n) => n === DIRECTOR || target.leads.some((t) => t.name === n))!;
  const words = wordsFor(target.language);
  const line = taskLine(words);
  const who = words(`${l.title} (${l.name})`, `${l.title}（${l.name}）`);

  const ideas: number[] = [];
  const cards = facts.cards.filter((c) => c.raised_by === me.id);
  for (const c of cards) {
    if (await closeDecision(db, c.id, 'withdrawn', null, 'ceo')) ideas.push(...(await ideasWaitingOn(db, c.id)));
  }
  // what he had not read yet; nothing of it is waiting if he ever comes back
  const { rows: unread } = await db.query(`UPDATE messages SET read_at = now() WHERE to_agent = $1 AND read_at IS NULL RETURNING *`, [me.id]);
  const heir = heirName === null ? undefined : await getAgentByName(db, projectId, heirName);
  if (heir) {
    const over = (await getAgentByName(db, projectId, managerOf(target, heir.name)!))!;
    for (const t of tasks) {
      const back = ['review', 'queuing'].includes(t.status); // the code is not on the heir's branch yet
      await handOver(db, t.id, { owner: heir.id, parent: await parentFor(db, t.id, over.id, heir.id), by: over.id, ...(back && { status: 'doing' }), note: `${words(`Taken over from ${l.title}. `, `从${l.title}接手。`)}${t.last_note}`.trim().slice(0, 1000) });
    }
    const { rows: branches } = await db.query(`SELECT id, title, branch FROM workers WHERE lead_id = $1 AND branch IS NOT NULL AND status = 'done' AND NOT COALESCE((result->>'merged')::boolean, false) ORDER BY id DESC LIMIT 10`, [me.id]);
    const kept = [];
    for (const b of branches) if (await git(paths(projectId).repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${b.branch}`).then(() => true, () => false)) kept.push(b);
    const [handoff, trunk] = [await latestHandoff(db, me.id), trunkOf(target, heir.name)];
    const commits = code?.commits ?? [];
    await sendMessage(db, {
      projectId,
      from: null,
      to: heir.id,
      kind: 'assign',
      body: [
        words(`${who} has left the team. The CEO asks you to take over what was unfinished.`, `${who}离开了团队，CEO 让你接手他没做完的事。`),
        tasks.length
          ? `${words('These tasks are yours now:', '任务已经转到你名下：')}\n${tasks.map((t) => `- ${line(t)}${t.last_note ? words(`: ${t.last_note.slice(0, 200)}`, `：${t.last_note.slice(0, 200)}`) : ''}`).join('\n')}`
          : words('There was no unfinished task.', '他手上没有未完成的任务。'),
        commits.length
          ? `${words(`The code is on the local branch \`${code!.branch}\`; commits that are not merged yet: ${commits.length}`, `代码在本地分支 \`${code!.branch}\`，有 ${commits.length} 个提交还没合并：`)}\n${commits.slice(0, 20).map((c) => `- ${c}`).join('\n')}${commits.length > 20 ? '\n- …' : ''}\n` +
            words(
              `Look at git log ${trunk}..${code!.branch} first. Bring what you need to your branch with git cherry-pick, the oldest first, and run the tests before you hand it in. What had been reviewed or was waiting for its release has to be handed in again.`,
              `先看 git log ${trunk}..${code!.branch}，要用的按从旧到新的顺序用 git cherry-pick 搬到你的分支，跑过测试再交审。原来审过或排队上线的，搬过来以后要重新交审。`,
            ) + (code!.unfinished ? words(' The latest commit, wip, is unfinished work: look at it before you take it.', '最新的那个 wip 提交是他没提交的半成品，搬之前先看清楚。') : '')
          : words('There is no code left that is not merged.', '他没有留下还没合并的代码。'),
        kept.length ? `${words('Branches of their sub agents that are done and not merged: ', '他的 Worker 做完、还没合并的分支：')}${kept.map((b) => words(`\`${b.branch}\` (${b.title})`, `\`${b.branch}\`（${b.title}）`)).join(words(', ', '、'))}` : '',
        cards.length ? words(`Their decision cards are withdrawn; raise again what is still needed: ${cards.map((c) => `#${c.id} “${c.title}”`).join(', ')}`, `他提的决策卡已撤回，还需要的话由你重新提：${cards.map((c) => `#${c.id}「${c.title}」`).join('、')}`) : '',
        handoff ? `${words('The last handoff:', '他最后的交接记录：')}\n${handoff.slice(0, 2500)}` : '',
      ].filter(Boolean).join('\n\n'),
    });
    for (const m of unread.sort((a, b) => a.id - b.id)) await sendMessage(db, { projectId, from: m.from_agent, to: heir.id, kind: 'note', taskId: m.task_id, body: `${words(`(Sent to ${l.title}, who did not get to read it) `, `（原来发给${l.title}，他没来得及看）`)}${m.body}` });
  } else for (const t of tasks) await db.query(`UPDATE tasks SET status = 'cancelled', last_note = $2, updated_at = now() WHERE id = $1`, [t.id, `${words(`${l.title} has left the team; this task is dropped. `, `${l.title}离开了团队，这个任务作罢。`)}${t.last_note}`.trim().slice(0, 1000)]);

  const list = tasks.map(line).join(words(', ', '、'));
  const what = !tasks.length ? '' : heir
    ? words(`unfinished tasks go to ${titleOf(target, heir.name)}: ${list}`, `没做完的任务交给${titleOf(target, heir.name)}：${list}`)
    : words(`unfinished tasks are dropped: ${list}`, `没做完的任务已作罢：${list}`);
  const rest = [
    what,
    code?.commits.length ? words(`the code stays on the local branch ${code.branch}`, `代码留在本地分支 ${code.branch}`) : '',
    !heir && cards.length ? words(`their decision cards are withdrawn: ${cards.map((c) => `#${c.id}`).join(', ')}`, `他提的决策卡已撤回：${cards.map((c) => `#${c.id}`).join('、')}`) : '',
  ].filter(Boolean);
  news.tell(boss, [words(`${who} has left the team`, `${who}离开了团队`), ...rest].join(words('; ', '。')));
  if (ideas.length) news.tell(DIRECTOR, words(
    `The decision cards that these ideas waited for are withdrawn: ${ideas.map((i) => `#${i}`).join(', ')}. Look at them again and update them with triage_idea`,
    `想法 ${ideas.map((i) => `#${i}`).join('、')} 等的决策卡撤回了：重新看一下，用 triage_idea 更新它们的状态`,
  ));
}

// One message per person about everything that has changed for them.
class News {
  private readonly lines = new Map<string, { text: string[]; urgent: boolean }>();
  private readonly db: Db;
  private readonly projectId: string;
  constructor(db: Db, projectId: string) {
    this.db = db;
    this.projectId = projectId;
  }
  tell(name: string, line: string, urgent = false): void {
    const n = this.lines.get(name) ?? { text: [], urgent: false };
    this.lines.set(name, { text: [...n.text, line], urgent: n.urgent || urgent });
  }
  async send(): Promise<void> {
    const words = wordsIn(this.projectId);
    for (const [name, { text, urgent }] of this.lines) {
      const to = await getAgentByName(this.db, this.projectId, name);
      if (to) await sendMessage(this.db, { projectId: this.projectId, from: null, to: to.id, kind: 'system', priority: urgent ? 'urgent' : 'normal', body: `${words('The CEO has just changed the team:', 'CEO 刚调整了组织：')}\n${text.map((l) => `- ${l}${words('.', '。')}`).join('\n')}` });
    }
  }
}
