import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, parseDocument, type Document } from 'yaml';
import { z } from 'zod';
import { config } from './config.ts';
import type { Db } from './db/pool.ts';
import { ensureClone, isBranch } from './git.ts';
import { specOf } from './runtimes/catalog.ts';
import { mainOrder, mainSettings } from './main-agent.ts';
import { ensureMemory } from './memory.ts';
import { openBranch } from './org-code.ts';
import { wordsFor } from './language.ts';
import { DIRECTOR, orgProblems, superiorsOf } from './org-tree.ts';
import { canStart, type PauseLimits, type QuotaRow } from './quota.ts';
import { brokenWhy, canLead, isSignedIn, isSubscriptionId, listSubscriptions, looksLikeId, nameOf, vendorOf } from './subscriptions.ts';
import { keepLayout } from './yaml-layout.ts';
import { disableAgentsExcept, getAgentByName, requestWake, upsertAgent, upsertProject, type Agent } from './store.ts';

// A subscription's id: a vendor's runtime ('claude'), or a further account there ('claude-2', subscriptions.ts).
// One that is no longer on this machine counts as switched off; it must not keep the file from loading.
const subscriptionId = z.string().refine(looksLikeId, 'not a runtime: the id of a command line tool, or a further account like claude-2');

// How far an agent's hands reach: see `permissions` below.
// full: all that the user can do on this computer. project: everything inside the project, any command and the network
// included, and no files outside of it. listed: the files of the project, the commands in `allowed_bash`, and the network
// for members with `allow_network`. What of this can be enforced depends on the system and the tool: see the guide.
export const ACCESS = ['full', 'project', 'listed'] as const;
export type Access = (typeof ACCESS)[number];

// Which subscription runs an agent, on which model and with how much thinking.
const runSettings = {
  runtime: subscriptionId.default('claude'),
  model: z.string().optional(),
  effort: z.string().optional(),
};

// What the dashboard says about a role: a sentence for the CEO and a few words per duty. Agents do not get this text.
// `en` is what the dashboard shows instead when it is in English; duties go by position.
const roleText = (intro = '', duties: string[] = []) => ({
  intro: z.string().default(intro),
  duties: z.array(z.string()).default(duties),
  en: z.object({ title: z.string().optional(), intro: z.string().optional(), duties: z.array(z.string()).optional() }).optional(),
});

export const leadSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]*$/),
  title: z.string(),
  reports_to: z.string().default(DIRECTOR), // the superior: 'director' or another lead
  ...roleText(),
  ...runSettings,
  owns: z.array(z.string()).default([]),
  allow_network: z.boolean().default(false),
  max_workers: z.number().int().min(0).default(2), // one-shot workers this lead may run at once
  // the model for one-shot workers that run on this vendor (falls back to the lead's own); which vendor does the work
  // follows from the kind of work and the order of the subscriptions (routing.ts)
  worker: z.object({ ...runSettings }).default({ runtime: 'claude' }),
  allowed_bash: z.array(z.string()).default([]),
  notes: z.string().default(''),
});

const orgSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]+$/),
  name: z.string(),
  repo: z.string(),
  // the branch of it that the team starts from and releases to; changed with the button below the message field, which
  // also moves the agents' own branches (switch-branch.ts)
  branch: z.string().refine(isBranch, 'not the name of a branch').default('main'),
  goal: z.string().default(''),
  language: z.enum(['zh', 'en']).default('zh'), // what the agents write in
  rules: z.string().default(''),
  // extra environment variables for this project's agents and workers (e.g. TEST_DATABASE_URL); no secrets here
  agent_env: z.record(z.string(), z.string()).default({}),
  // only one checkout at a time runs a big pytest suite, the others wait for it (test-queue.ts)
  test_queue: z.boolean().default(false),
  limits: z
    .object({
      max_concurrent_runs: z.number().int().positive().default(2),
      run_timeout_minutes: z.number().positive().default(40),
      max_turns_per_run: z.number().int().positive().default(80),
      // L0: a session whose context has passed this starts over from its handoff note once it has rested; while it is in
      // use it goes on to twice as much, for its context is still in the cache and a new one would have to read everything
      rotate_context_tokens: z.number().int().min(20000).default(80000),
      // Safety net inside one long run: the runtime compacts its own context, about 33k before this.
      // Each time costs about $0.63 and a minute, more than carrying the context on.
      autocompact_tokens: z.number().int().min(100000).default(250000),
      // Stop starting runs once this share of the 5-hour window is used, to leave the rest to the CEO.
      pause_at_utilization: z.number().min(0.1).max(1).default(0.9),
      // The same for the 7-day window; 1 turns it off.
      pause_at_weekly_utilization: z.number().min(0.1).max(1).default(0.95),
      // Numbers of a subscription's own, instead of the two above (the dashboard's settings page writes them).
      by_runtime: z
        .record(subscriptionId, z.object({ pause_at_utilization: z.number().min(0.1).max(1), pause_at_weekly_utilization: z.number().min(0.1).max(1) }).partial())
        .default({}),
    })
    .default({
      max_concurrent_runs: 2,
      run_timeout_minutes: 40,
      max_turns_per_run: 80,
      pause_at_utilization: 0.9,
      pause_at_weekly_utilization: 0.95,
      rotate_context_tokens: 80000,
      autocompact_tokens: 250000,
      by_runtime: {},
    }),
  // Pushes to the CEO's phone about CEO cards left unanswered (channel: NOTIFY in .env).
  notify: z
    .object({
      remind_after_minutes: z.number().positive().default(3),
      repeat_every_hours: z.number().positive().default(2),
      max_reminders: z.number().int().min(0).default(3),
      quiet_hours: z.tuple([z.number().int().min(0).max(23), z.number().int().min(0).max(23)]).default([23, 8]),
    })
    .default({ remind_after_minutes: 3, repeat_every_hours: 2, max_reminders: 3, quiet_hours: [23, 8] }),
  // Before a deploy card reaches the CEO, an agent from another vendor reviews the diff: the subscription named
  // here if it can, else the first one that is with another vendor.
  review: z
    .object({ enabled: z.boolean().default(true), runtime: subscriptionId.optional(), model: z.string().optional(), effort: z.string().optional() })
    .default({ enabled: true }),
  // Subscriptions not to use at all for now (e.g. no subscription quota yet): no agents, no workers, no reviews.
  disabled_runtimes: z.array(subscriptionId).default([]),
  // Subscriptions kept for the review before a deploy (e.g. a plan with little quota): no workers.
  review_only_runtimes: z.array(subscriptionId).default([]),
  // How the agents' context is looked after. task_files: every task has a file that Cast keeps (task-file.ts).
  // tidy_logs: old logs are compressed and, once the CEO has said yes to it, deleted (old-logs.ts).
  context: z.object({ task_files: z.boolean().default(true), tidy_logs: z.boolean().default(true) }).default({ task_files: true, tidy_logs: true }),
  // What the agents may do, for the user to say (the dashboard's page "Permissions"). A new project keeps them to itself
  // (new-project.ts); one from before there was a choice stays as it was until its user changes it.
  permissions: z
    .object({
      access: z.enum(ACCESS).default('listed'),
      // ask: every release waits for the CEO's yes. auto: it goes out once the review finds nothing that must be fixed
      release: z.enum(['ask', 'auto']).default('ask'),
    })
    .default({ access: 'listed', release: 'ask' }),
  protected_paths: z.array(z.string()).default([]),
  denied_paths: z.array(z.string()).default(['**/.env', '**/.env.*']),
  allowed_bash: z.array(z.string()).default([]),
  director: z.object({
    title: z.string().default('总监'),
    ...roleText('唯一直接向你汇报的人，带着主任们推进项目，自己不写代码。', ['把想法变成任务', '派活和协调', '审阅成果', '整理要你决定的事', '写汇报']),
    ...runSettings,
    runtime: subscriptionId.optional(), // none: the one on top of the CEO's list (main-agent.ts)
    max_workers: z.number().int().min(0).default(4), // one-shot sub agents it may have at work at once
  }),
  // Keeps the shared memory (AGENTS.md): reviews what agents submit from their notebooks.
  archivist: z
    .object({
      title: z.string().default('档案员'),
      ...roleText('维护团队的共同记忆，不写代码，也不派活。', ['审阅大家提交的经验', '合并重复、压缩篇幅', '把你的决定整理成规则', '归档过时的内容']),
      ...runSettings,
      review_batch: z.number().int().positive().default(5), // wake once this many submissions wait
      review_after_hours: z.number().positive().default(4), // …or the oldest has waited this long
    })
    .prefault({ model: 'claude-opus-5-6' }),
  leads: z.array(leadSchema).default([]),
}).superRefine((org, ctx) => {
  for (const message of orgProblems(org)) ctx.addIssue({ code: 'custom', path: ['leads'], message });
});

export type Org = z.infer<typeof orgSchema>;
export type LeadConfig = z.infer<typeof leadSchema>;

export const parseOrg = (text: string): Org => orgSchema.parse(parse(text));
export const loadOrg = (projectId: string): Org => parseOrg(readFileSync(orgFile(projectId), 'utf8'));

// The org as agents at work see it: while the file is being edited and does not load, the last one that did.
const lastGood = new Map<string, Org>();
export function currentOrg(projectId: string): Org {
  try {
    const org = loadOrg(projectId);
    lastGood.set(projectId, org);
    return org;
  } catch (e: any) {
    const org = lastGood.get(projectId);
    if (!org) throw e;
    console.error(`[org] projects/${projectId}.yaml does not load, going on with the last version that did:`, e?.message ?? e);
    return org;
  }
}

// ---- subscriptions: what each may be used for, and how much of it ----
export type RuntimeUse = 'full' | 'review' | 'off';
export function runtimeUse(org: Pick<Org, 'disabled_runtimes' | 'review_only_runtimes'>, runtime: string): RuntimeUse {
  if (org.disabled_runtimes.includes(runtime) || !listSubscriptions().some((s) => s.id === runtime)) return 'off';
  return org.review_only_runtimes.includes(runtime) ? 'review' : 'full';
}

// Agents name a vendor, not an account: the work goes to `own` (the account of the one who asks) if it is
// with that vendor, else to the vendor's first account that is on for it. One known to be signed out comes
// last. With none on it stays as asked.
export function accountFor(org: Org, runtime: string, what: 'work' | 'review' = 'work', own?: string): string {
  const vendor = vendorOf(runtime);
  const asked = runtime === vendor ? [] : [runtime]; // a certain account, from the org file
  const all = listSubscriptions().map((s) => s.id).filter((id) => vendorOf(id) === vendor);
  const on = (id: string) => [what, 'full'].includes(runtimeUse(org, id));
  const these = [...asked, ...(own && vendorOf(own) === vendor ? [own] : []), ...all].filter(on);
  const well = (id: string) => isSignedIn(id, org.permissions.access) !== false;
  return these.find((id) => well(id) && !brokenWhy(id)) ?? these.find(well) ?? these[0] ?? runtime;
}

export function pauseLimits(org: Org, runtime: string): PauseLimits {
  return { ...org.limits, ...org.limits.by_runtime[runtime] };
}

// Whether something may start on this runtime now: the CEO's settings allow it and there is quota left.
export function mayStart(org: Org, runtime: string, quota: QuotaRow | undefined, what: 'work' | 'review' = 'work'): boolean {
  const use = runtimeUse(org, runtime);
  return (use === 'full' || use === what) && canStart(quota, pauseLimits(org, runtime));
}

// The titles of the agents that run on this runtime and rest while it is switched off. The main agent is not one of
// them: it goes on with another one.
export function agentsOn(org: Org, runtime: string): string[] {
  return [...org.leads, org.archivist].filter((a) => a.runtime === runtime).map((a) => a.title);
}

// What an agent is told of its limits: only where the commands are listed and the settings are what holds it. The others
// have a sandbox, which says itself what it lets through.
export const limitsFor = <P>(org: Org, runtime: string, permissions: P): P | null => (org.permissions.access === 'listed' && specOf(vendorOf(runtime)).bySettings ? permissions : null);

export type SubscriptionSettings = { use?: RuntimeUse; five_hour?: number; seven_day?: number };

export function saveSubscription(projectId: string, runtime: string, s: SubscriptionSettings): void {
  if (!isSubscriptionId(runtime)) throw new Error(`unknown runtime ${runtime}`);
  const org = loadOrg(projectId);
  editOrgFile(projectId, (doc) => {
    if (s.use !== undefined) {
      if (!['full', 'review', 'off'].includes(s.use)) throw new Error('用法只能是 full、review 或 off');
      const team = agentsOn(org, runtime);
      if (s.use === 'review' && team.length) throw new Error(`${team.join('、')} 在用 ${nameOf(runtime)}，它不能只做审查`);
      for (const [key, list, use] of [['disabled_runtimes', org.disabled_runtimes, 'off'], ['review_only_runtimes', org.review_only_runtimes, 'review']] as const) {
        const next = [...list.filter((r) => r !== runtime), ...(s.use === use ? [runtime] : [])];
        if (next.join() !== list.join()) doc.setIn([key], doc.createNode(next, { flow: true }));
      }
    }
    for (const [key, value] of [['pause_at_utilization', s.five_hour], ['pause_at_weekly_utilization', s.seven_day]] as const) {
      if (value === undefined) continue;
      if (typeof value !== 'number' || !(value >= 0.1 && value <= 1)) throw new Error('额度上限要在 10% 到 100% 之间');
      doc.setIn(['limits', 'by_runtime', runtime, key], value);
    }
  });
}

export type PermissionSettings = { access?: Access; release?: Org['permissions']['release']; commands?: string[] };

export function savePermissions(projectId: string, { access, release, commands }: PermissionSettings): void {
  const org = loadOrg(projectId);
  if (access !== undefined && !ACCESS.includes(access)) throw new Error('权限只能是 full、project 或 listed');
  if (release !== undefined && !['ask', 'auto'].includes(release)) throw new Error('上线只能是 ask 或 auto');
  // a command as it is typed: the rule for it lets through whatever follows
  const rules = commands?.map((c) => String(c).trim()).filter(Boolean).map((c) => (/[:*]/.test(c) ? c : `${c}:*`));
  if (rules?.some((c) => c.length > 200 || /[()\n]/.test(c))) throw new Error('命令不合法');
  editOrgFile(projectId, (doc) => {
    for (const [key, value] of Object.entries({ access, release })) if (value !== undefined) doc.setIn(['permissions', key], value);
    if (rules && rules.join('\n') !== org.allowed_bash.join('\n')) doc.setIn(['allowed_bash'], doc.createNode([...new Set(rules)]));
  });
}

// Whom an agent answers to; null = the CEO. A superior who is not set up yet is passed over.
export async function superiorOf(db: Db, agent: Agent): Promise<Agent | null> {
  for (const name of superiorsOf(currentOrg(agent.project_id), agent.name)) {
    const a = await getAgentByName(db, agent.project_id, name);
    if (a) return a;
  }
  return null;
}

// What each role is for, for the dashboard; a lead without duties of its own shows the paths it owns.
export function roles(org: Org): Record<string, { intro: string; duties: string[] }> {
  const of = ({ intro, duties }: { intro: string; duties: string[] }, owns: string[] = []) => ({ intro, duties: duties.length ? duties : owns });
  return { director: of(org.director), archivist: of(org.archivist), ...Object.fromEntries(org.leads.map((l) => [l.name, of(l, l.owns)])) };
}

// What Cast itself writes in a project: into its tasks and between its agents. People read that, too.
export const wordsIn = (projectId: string) => wordsFor(currentOrg(projectId).language);

// The project's own titles and role texts in the dashboard's other languages: { en: { 研究主任: 'Research Lead' } }.
export function roleWords(org: Org): { en: Record<string, string> } {
  const en: [string, string | undefined][] = [];
  for (const a of [org.director, ...org.leads, org.archivist]) {
    en.push([a.title, a.en?.title], [a.intro, a.en?.intro]);
    // a list of another length no longer matches the duties: better the original than the wrong ones
    if (a.en?.duties?.length === a.duties.length) a.duties.forEach((d, i) => en.push([d, a.en!.duties![i]]));
  }
  return { en: Object.fromEntries(en.filter((e): e is [string, string] => Boolean(e[0] && e[1]))) };
}

// `runtime` null, for the main agent only: whichever subscription is on top.
export type AgentSettings = { runtime: string | null; model: string | null; effort: string | null };

export function agentSettings(org: Org, name: string): AgentSettings {
  const a = name === 'director' ? org.director : name === 'archivist' ? org.archivist : org.leads.find((l) => l.name === name);
  if (!a) throw new Error(`${org.id} has no agent named ${name}`);
  return { runtime: a.runtime ?? null, model: a.model ?? null, effort: a.effort ?? null };
}

// Throws what is wrong with these run settings for the standing agent `name`.
export function checkRunSettings(org: Org, name: string, s: AgentSettings): void {
  if (s.runtime !== null) {
    if (!isSubscriptionId(s.runtime)) throw new Error('没有这个订阅');
    const rt = specOf(vendorOf(s.runtime));
    if (!canLead(s.runtime)) throw new Error(`${rt.label} 只能做一次性任务和审查，不能担任 ${name}`);
    if (runtimeUse(org, s.runtime) === 'review') throw new Error(`${nameOf(s.runtime)} 现在只做审查，先在设置里改成正常使用`);
    if (s.effort && !rt.efforts.includes(s.effort)) throw new Error(`${rt.label} 不支持思考强度 ${s.effort}`);
  }
  if (s.model !== null && !/^[\w.:/-]{1,80}$/.test(s.model)) throw new Error('模型名不合法');
}

// Writes one agent's run settings back into the org file.
export function saveAgentSettings(projectId: string, name: string, s: AgentSettings): void {
  if (s.runtime === null && name !== DIRECTOR) throw new Error('请选一个订阅');
  checkRunSettings(loadOrg(projectId), name, s);
  let path: (string | number)[];
  if (name === 'director' || name === 'archivist') path = [name];
  else {
    const i = loadOrg(projectId).leads.findIndex((l) => l.name === name);
    if (i < 0) throw new Error(`没有名为 ${name} 的主任`);
    path = ['leads', i];
  }
  editOrgFile(projectId, (doc) => {
    for (const [key, value] of Object.entries(s)) {
      if (value === null) doc.deleteIn([...path, key]);
      else doc.setIn([...path, key], value);
    }
  });
}

const orgFile = (projectId: string) => join(config.projectsDir, `${projectId}.yaml`);

// Changes with every change of the org file, so that nobody saves over what somebody else has just done.
export const orgRev = (projectId: string) => createHash('sha1').update(readFileSync(orgFile(projectId))).digest('hex').slice(0, 12);

// Changes the org file in place, keeping its comments and layout.
export function editOrgFile(projectId: string, edit: (doc: Document) => void): void {
  const file = orgFile(projectId);
  const before = readFileSync(file, 'utf8');
  const doc = parseDocument(before);
  edit(doc);
  const text = keepLayout(before, doc.toString({ lineWidth: 0 }));
  parseOrg(text); // never write a file that would not load
  writeFileSync(file, text, 'utf8');
}

export function listOrgIds(): string[] {
  return readdirSync(config.projectsDir)
    .filter((f) => f.endsWith('.yaml'))
    .map((f) => f.slice(0, -5));
}

export function paths(projectId: string) {
  const base = join(config.workspacesDir, projectId);
  return {
    base,
    repo: join(base, 'repo'),
    worktree: (lead: string) => join(base, 'worktrees', lead),
    memory: (agent: string) => join(base, 'memory', `${agent}.md`),
    runs: join(base, 'runs'),
    mcpConfigs: join(base, 'mcp'),
    testQueue: join(base, 'test-queue'),
    cache: join(base, 'cache'), // what package managers fetch in a run that is kept to the project
  };
}

// The workspaces lie in Cast's own folder, and Node, npm and the TypeScript tools look for their settings further and
// further up. Without this, a project that has none of its own would be taken for an ES module, as Cast is, and a package
// that it installs would land in Cast. It has to be in a folder that a run may read: Node gives up at a file it may not.
export function keepApart(around: string): void {
  mkdirSync(around, { recursive: true });
  const files = { 'package.json': { private: true }, 'tsconfig.json': { files: [] } };
  for (const [name, content] of Object.entries(files)) if (!existsSync(join(around, name))) writeFileSync(join(around, name), JSON.stringify(content) + '\n');
}

// Creates or refreshes everything a project needs: the DB rows, the clone and one worktree per lead.
export async function initProject(db: Db, org: Org): Promise<void> {
  const p = paths(org.id);
  for (const dir of [p.base, p.runs, p.mcpConfigs, join(p.base, 'memory'), join(p.base, 'attachments')]) mkdirSync(dir, { recursive: true });
  keepApart(p.worktree(''));

  await upsertProject(db, { id: org.id, name: org.name, repoUrl: org.repo, goal: org.goal });
  await ensureClone(org.repo, p.repo);

  // the main agent may be on another subscription than the first one for now; changing that is a handover (scheduler.ts)
  const runtime = (await getAgentByName(db, org.id, DIRECTOR))?.runtime ?? mainOrder(org)[0] ?? listSubscriptions()[0].id;
  await upsertAgent(db, { projectId: org.id, role: 'director', name: DIRECTOR, title: org.director.title, runtime, model: mainSettings(org, runtime).model });
  await openBranch(org.id, org, DIRECTOR);
  // superiors first: a branch starts from the one above it
  const depth = (name: string) => superiorsOf(org, name).length;
  for (const lead of [...org.leads].sort((a, b) => depth(a.name) - depth(b.name))) {
    await openBranch(org.id, org, lead.name);
    await upsertAgent(db, {
      projectId: org.id,
      role: 'lead',
      name: lead.name,
      title: lead.title,
      runtime: lead.runtime,
      model: lead.model ?? null,
    });
  }
  await upsertAgent(db, {
    projectId: org.id,
    role: 'archivist',
    name: 'archivist',
    title: org.archivist.title,
    runtime: org.archivist.runtime,
    model: org.archivist.model ?? null,
  });
  if (await ensureMemory(org)) {
    const archivist = await getAgentByName(db, org.id, 'archivist');
    if (archivist)
      await requestWake(
        db,
        archivist.id,
        wordsFor(org.language)(
          'The shared memory has just been split into several files (see your role). Tidy it up once: ① move the details of AGENTS.md that only matter for a certain kind of work into topics/; ② merge the word for word copies in CEO.md into the rules that still hold, and list what was for once or has been replaced under 「不再适用」 with the reason; ③ publish_memory; the rules go to the director first.',
          '共同记忆刚拆成几个文件（见你的角色说明）。请整理一次：① 把 AGENTS.md 里只有做某类事才用得上的细节移进 topics/；② 把 CEO.md 里逐条照搬的原文合并成仍然有效的规则，一次性的、已被取代的列进「不再适用」并写明原因；③ publish_memory，规则会先交总监核对。',
        ),
      );
  }
  await disableAgentsExcept(db, org.id, ['director', 'archivist', ...org.leads.map((l) => l.name)]);
}
