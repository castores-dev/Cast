import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { bus, emitChange, type Change } from './bus.ts';
import { config } from './config.ts';
import type { Db } from './db/pool.ts';
import { answerDecision, defaultAnswer } from './decisions.ts';
import { git, liveRef, noPushTo } from './git.ts';
import { reviewUnderWay, Trouble, wordsFor } from './language.ts';
import { mainNow, mainSettings, whyHandedOver } from './main-agent.ts';
import { settleBranch, syncBranch } from './org-code.ts';
import { DIRECTOR } from './org-tree.ts';
import { attachmentsDir } from './attachments.ts';
import { loadMemory, memoryRepo, sessionMemory, viewFor } from './memory.ts';
import { tendFullCompression } from './full-compression.ts';
import { occupancy, occupancyLine, openReview, wholeReviewDue } from './memory-budget.ts';
import { quizFor } from './memory-quiz.ts';
import { push, remindOverdueDecisions, sentRecently, type Notifier } from './notify.ts';
import { tidyLogs } from './old-logs.ts';
import { askAboutOwn, catchUpOnTurns, noteOwn } from './own-skills.ts';
import { limitsFor, currentOrg, loadOrg, mayStart, paths, runtimeUse, wordsIn, type Org } from './project.ts';
import { commitPicture } from './pictures.ts';
import { portraitAfter, Portraits } from './portrait.ts';
import { renderRole, renderSearcherRole, renderSystem, renderWake, renderWorkerRole } from './prompts.ts';
import { dueProbes, getQuota, listQuota, markLimited, recordProbe, recordRateLimit, wakeWaitingAgents, type QuotaRow } from './quota.ts';
import { releaseReviewed } from './reviews.ts';
import { KIND, reviewSettings, route, runSettings, whyNot, type Why } from './routing.ts';
import { TOOL_CALL_MS } from './runtimes/env.ts';
import { specOf } from './runtimes/catalog.ts';
import type { Account, Ask, RunOutcome, RunRequest, Runtime } from './runtimes/types.ts';
import { brokenWhy, isSignedIn, learn, listSubscriptions, nameOf, noteAccount, noteModels, noteSignedOut, noteStart, vendorOf } from './subscriptions.ts';
import { giveBack, inWords, recentTalk, say, settleTalk, TALK, takeTalk } from './talk.ts';
import { nameless, nameShortly } from './short-names.ts';
import { askAboutSkills } from './skill-care.ts';
import { lookForTrials, trialStep, type Means } from './skill-trials.ts';
import { weighStep } from './skill-weight.ts';
import { clearFolders, kitFor, newsOf, noteUses, skillsHome, withoutFor, type Ran } from './skills.ts';
import { changeBranch, mayChange } from './switch-branch.ts';
import { keepFacts } from './task-file.ts';
import { projectEnv } from './test-queue.ts';
import {
  addDetachedWorktree,
  addWorkerWorktree,
  branchChanges,
  claimWorker,
  kindOf,
  NO_TOOL,
  parseWorkerResult,
  REVIEW_RESULT_JSON_SCHEMA,
  queuedWorkers,
  resultMessage,
  updateWorker,
  WORKER_RESULT_JSON_SCHEMA,
  workerDir,
  type Worker,
  type WorkerResult,
} from './workers.ts';
import {
  activeProjects,
  appendDecisionContext,
  claimAgentForRun,
  consecutiveErrors,
  finishRun,
  getAgent,
  getDirector,
  noteReason,
  RESTARTED,
  openTasksOf,
  openWorkOf,
  setRotation,
  latestHandoff,
  leftNoHandoff,
  lastContext,
  lastRunEnd,
  setAgentRevisions,
  setAgentRuntime,
  setMemoryBase,
  submissionStats,
  logEvent,
  overdueDefaultDecisions,
  releaseAgent,
  requestWake,
  requeueAfterError,
  sendMessage,
  resetSession,
  startRun,
  wokenAgents,
  type Agent,
} from './store.ts';

const GIT_READ = ['status', 'diff', 'log', 'show', 'fetch', 'branch', 'rev-parse', 'ls-files', 'grep', 'blame'];
const GIT_WRITE = ['add', 'commit', 'rebase', 'cherry-pick', 'restore', 'stash', 'mv', 'rm'];

// The sign-ins of the further accounts, as the CLIs store them; two slashes begin a path from the root of the disk.
// On Windows C:\Users is /c/Users there.
export const ruleFor = (dir: string) => `/${dir.replaceAll('\\', '/').replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`).replace(/^(?!\/)/, '/')}`;
// a key for the models of another vendor stands in the settings of Claude Code
const signIns = () => [...['.credentials.json', 'auth.json', 'settings.json'].map((f) => `Read(${ruleFor(config.accountsDir)}/**/${f})`), ...['.credentials.json', 'settings.json'].map((f) => `Read(${ruleFor(join(homedir(), '.claude'))}/${f})`)];
// the user's skills are for reading only
const untouched = () => ['Edit', 'Write'].map((tool) => `${tool}(${ruleFor(skillsHome())}/**)`);

// A project without limits: nothing is refused. The list is for where Claude Code still goes by one (claude.ts).
const TOOLS = ['mcp__coord', 'Bash', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'Skill', 'TodoWrite'];
const EVERYTHING = { allow: [...TOOLS, 'Read', 'Glob', 'Grep', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'], deny: [] };

// Where the tools for files reach besides the worktree, which needs no rule, and the folders that go along with a run:
// the worktrees of the others to read, and the folders for temporary files.
const TEMP = [...new Set([tmpdir(), realpathSync.native(tmpdir()), ...(process.platform === 'win32' ? [] : ['/tmp', '/private/tmp'])])].map(ruleFor);
const worktreesOf = (org: Org) => ruleFor(paths(org.id).worktree(''));
// a rule without a folder in front counts in the worktree alone
const deniedIn = (org: Org) => ['', ...[worktreesOf(org), ...TEMP].map((d) => `${d}/`)].flatMap((d) => org.denied_paths.flatMap((p) => ['Read', 'Edit', 'Write'].map((tool) => `${tool}(${d}${p})`)));
const filesOf = (org: Org, write: boolean) => [`Read(${worktreesOf(org)}/**)`, ...TEMP.flatMap((d) => [`Read(${d}/**)`, ...(write ? [`Edit(${d}/**)`, `Write(${d}/**)`] : [])])];

// A project that keeps its agents to itself and lets them do anything there. The tools for files go by these rules, the
// commands by the sandbox, where there is one (claude.ts).
const inside = (org: Org) => ({ allow: [...TOOLS, ...filesOf(org, true)], deny: [...deniedIn(org), ...signIns(), ...untouched()] });

// Claude Code permission rules for one agent. Anything not allowed is denied in headless mode.
export function permissionsFor(agent: Agent, org: Org): { allow: string[]; deny: string[] } {
  if (org.permissions.access === 'full') return EVERYTHING;
  if (org.permissions.access === 'project') return inside(org);
  const deniedFiles = deniedIn(org);
  const gitRules = (cmds: string[]) => cmds.map((c) => `Bash(git ${c}:*)`);
  const common = ['mcp__coord', ...filesOf(org, agent.role !== 'director'), 'TodoWrite', ...gitRules(GIT_READ)];
  const deny = [...deniedFiles, ...signIns(), ...untouched(), 'Bash(git push:*)', 'Bash(git checkout:*)', 'Bash(git switch:*)', 'Bash(git reset:*)'];

  if (agent.role === 'director') {
    return {
      allow: common,
      deny: [...deny, 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch'],
    };
  }
  if (agent.role === 'archivist') {
    // works in the memory repo only; publish_memory commits, so no git writes and no shell
    return { allow: common, deny: [...deny, 'Bash(git commit:*)', 'WebFetch', 'WebSearch', 'Task', 'Agent'] };
  }
  const lead = org.leads.find((l) => l.name === agent.name);
  const allow = [
    ...common,
    'Task',
    'Agent',
    ...gitRules(GIT_WRITE),
    ...org.allowed_bash.map((c) => `Bash(${c})`),
    ...(lead?.allowed_bash ?? []).map((c) => `Bash(${c})`),
  ];
  if (lead?.allow_network) allow.push('WebFetch', 'WebSearch');
  else deny.push('WebFetch', 'WebSearch');
  return { allow, deny };
}

// Permissions for a one-shot worker: like its lead's when it writes (minus subagents and
// coordinator tools), read-only tools otherwise. Reviewers read only.
export function workerPermissions(w: Worker, lead: Agent | null, org: Org): { allow: string[]; deny: string[] } {
  if (org.permissions.access === 'full') return EVERYTHING;
  // reads pages that anybody may have written: nothing else is within its reach
  if (kindOf(w) === 'search') return { allow: ['WebSearch', 'WebFetch'], deny: ['Read', 'Glob', 'Grep', 'Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent'] };
  if (org.permissions.access === 'project') return inside(org);
  const leadCfg = lead ? org.leads.find((l) => l.name === lead.name) : undefined;
  const deniedFiles = deniedIn(org);
  const gitRules = (cmds: string[]) => cmds.map((c) => `Bash(git ${c}:*)`);
  const bash = [...org.allowed_bash, ...(leadCfg?.allowed_bash ?? [])].map((c) => `Bash(${c})`);
  const writes = Boolean(w.spec.write) && w.purpose === 'task';
  const allow = [...filesOf(org, writes), 'TodoWrite', ...gitRules(GIT_READ), ...bash];
  if (writes) allow.push(...gitRules(['add', 'commit', 'restore', 'mv', 'rm']));
  const deny = [...deniedFiles, ...signIns(), ...untouched(), 'Bash(git push:*)', 'Bash(git checkout:*)', 'Bash(git switch:*)', 'Bash(git reset:*)', 'Task', 'Agent'];
  if (leadCfg?.allow_network) allow.push('WebFetch', 'WebSearch');
  else deny.push('WebFetch', 'WebSearch');
  return { allow, deny };
}

// Where a one-shot agent puts what it throws away: a folder of its own among the temporary files, which goes with it. To
// delete something themselves is refused to many. Where the system's own folder for them has a long path, as on macOS,
// Claude Code would not use one in there.
//
// On Windows the emptied folder itself stays for a week: Git Bash takes the temporary folder of the first program that
// starts it as its /tmp, for every other one as well, and keeps it until the last of them has ended.
const EMPTY_DAYS = 7;
export function tempFor(id: number, windows = process.platform === 'win32'): { env: Record<string, string>; clear: () => void } {
  const base = process.platform !== 'win32' && existsSync('/tmp') ? '/tmp' : tmpdir();
  const all = realpathSync.native(base);
  const dir = mkdtempSync(join(all, `cast-w${id}-`));
  const named = dir.replaceAll('\\', '/'); // a backslash is no part of a path in Bash, which runs the commands on Windows, too
  return {
    env: { TMPDIR: named, ...(windows && { TEMP: dir, TMP: dir }) },
    clear: () => {
      const attempt = (what: () => void) => {
        try {
          what();
        } catch {
          // Windows keeps what a program still has open
        }
      };
      if (!windows) return attempt(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
      const inside = existsSync(dir) ? readdirSync(dir) : [];
      for (const f of inside) attempt(() => rmSync(join(dir, f), { recursive: true, force: true, maxRetries: 3 }));
      for (const old of readdirSync(all).filter((n) => /^cast-w\d+-/.test(n)).map((n) => join(all, n)))
        attempt(() => Date.now() - statSync(old).mtimeMs > EMPTY_DAYS * 86_400_000 && rmdirSync(old)); // only if it is empty
    },
  };
}

// As long as the CEO approves the releases, nothing that an agent starts can push to the project's repository.
const releasesOnlyHere = async (org: Org): Promise<Record<string, string>> => (org.permissions.release === 'ask' ? noPushTo(paths(org.id).repo) : {});

type Options = { tickMs?: number; checkMs?: number; mcpUrl: string; notifier?: Notifier | null };

const REMINDER_CHECK_MS = 60_000;
const TIDY_EVERY_MS = 24 * 3600_000;
const LOOK_FOR_MS = 23 * 3600_000; // so that the daily look finds it due
const ACCOUNTS_FOR_MS = 5000;
const ACCOUNTS_AGAIN_MS = 10 * 60_000;
// The API keeps a cached system prompt for an hour after its last use; some of that goes by before the first call.
const CACHE_MINUTES = 55;
const ALERT_AFTER_ERRORS = 3;
// Put before the task of a worker whose worktree is not as it was handed out: the run before was interrupted.
const BEGUN = '（注意：这个任务已经有人做过一部分，中途停了，可能不是同一家的 agent。先用 git log、git status 和 git diff 看清工作区里已有的提交和改动，在它的基础上接着做，不要从头重来。）';
const ALERT_EVERY_HOURS = 6;
const TALK_TO_GO_ON = 20; // so much of the conversation a new session of the main agent gets to read

// Runtime, model and effort for an agent: the org file wins over the DB so edits apply on the next run.
// After a run: keep the session, give it one last turn (to write a full handoff), or start over. That is for one that is
// in use: as long as the tool has room for it, it may grow to twice the size at which one that has rested starts over.
export function nextRotation(agent: Agent, resumed: boolean, run: Pick<RunOutcome, 'contextTokens' | 'contextWindow'>, org: Org): 'last' | 'now' | null {
  const limit = org.limits.rotate_context_tokens;
  const most = run.contextWindow ? Math.max(limit, Math.min(limit * 2, run.contextWindow * 0.7)) : limit;
  if (resumed && agent.rotation === 'last') return 'now';
  if (!run.contextTokens) return null;
  if (run.contextTokens >= most) return 'now';
  if (run.contextTokens >= most * 0.75) return 'last';
  return null;
}
// Before a run: a big session that has rested so long that its context is no longer in the cache costs as much as a new
// one, with every step. Where its last run left no note of where things stand, it gets that one turn for it.
export function restedRotation(contextTokens: number | null, noted: boolean, org: Org): 'last' | 'now' | null {
  if (!contextTokens || contextTokens < org.limits.rotate_context_tokens) return null;
  return noted ? 'now' : 'last';
}

export function runSettingsOf(agent: Agent, org: Org): { model: string | null; effort: string | null } {
  if (agent.role === 'director') return mainSettings(org, agent.runtime);
  const a = agent.role === 'archivist' ? org.archivist : org.leads.find((l) => l.name === agent.name);
  return { model: a?.model ?? agent.model, effort: a?.effort ?? null };
}

export class Scheduler {
  private readonly db: Db;
  private readonly runtimes: (runtimeId: string) => Runtime;
  toolsUrl: string; // the same tools as mcpUrl on a port that serves nothing else, for the command line tools that are held in
  private readonly probing = new Set<string>();
  private lastReminderCheck = 0;
  private naming = false;
  private lastTidy = 0;
  private tidying: Promise<void> | undefined;
  private readonly opts: Options;
  private readonly running = new Map<number, { projectId: string; main: boolean; abort: AbortController; done: Promise<void> }>();
  private readonly workerRuns = new Map<number, { projectId: string; leadId: number | null; reads: string | null; abort: AbortController; done: Promise<void> }>(); // reads: in whose worktree, if not its own
  private timer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> | undefined;
  private stopped = false;
  private readonly requeueOnAbort = new Set<number>(); // workers interrupted by a pause or restart
  private readonly ended = new Set<number>(); // workers that are to stop for good
  private readonly silenced = new Set<number>(); // agents whose turn the CEO has stopped
  private draining = false;
  private readonly moving = new Map<string, string>(); // projects that go on to another branch: nobody starts there until they have
  beforeMove: (projectId: string) => Promise<void> = async () => {}; // what else holds on to the files of a project
  readonly portraits = new Portraits();
  private trial: { id: number; abort: AbortController; done: Promise<void> } | null = null; // a step of a comparison (skill-trials.ts)
  private readonly looked = new Map<string, number>(); // when each subscription was looked at
  private asked: { at: number; answer: Promise<Record<string, Account | null>> } | undefined; // by accounts()
  private readonly onChange = (c: Change) => {
    if (c.type === 'wake') void this.tick();
  };

  constructor(db: Db, runtimes: (runtimeId: string) => Runtime, opts: Options) {
    this.db = db;
    this.runtimes = runtimes;
    this.opts = opts;
    this.toolsUrl = opts.mcpUrl;
  }

  start(): void {
    bus.on('change', this.onChange);
    this.timer = setInterval(() => void this.tick(), this.opts.tickMs ?? 5000);
    void this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    bus.off('change', this.onChange);
    clearInterval(this.timer);
    this.portraits.dropAll();
    await this.endTrial();
    await this.ticking; // it may be about to start somebody
    await this.tidying;
    const interrupted = [...this.running.keys()];
    for (const id of this.workerRuns.keys()) this.requeueOnAbort.add(id);
    for (const r of [...this.running.values(), ...this.workerRuns.values()]) r.abort.abort();
    await Promise.all([...this.running.values(), ...this.workerRuns.values()].map((r) => r.done));
    // Their state is in the DB; queue them so the next start picks up where they stopped.
    for (const agentId of interrupted) await requestWake(this.db, agentId, RESTARTED);
  }

  // Kills the project's running agents; their state stays in the DB and they are woken again on resume.
  async pauseProject(projectId: string): Promise<void> {
    await this.endTrial(); // the next look says whose turn it is
    const runs = [...this.running.entries()].filter(([, r]) => r.projectId === projectId);
    const workers = [...this.workerRuns.entries()].filter(([, r]) => r.projectId === projectId);
    for (const [id] of workers) this.requeueOnAbort.add(id);
    for (const [, r] of [...runs, ...workers]) r.abort.abort();
    await Promise.all([...runs, ...workers].map(([, r]) => r.done));
    for (const [agentId] of runs) await requestWake(this.db, agentId, wordsIn(projectId)('Goes on after a pause: take up the work that was interrupted', '暂停后恢复：继续被打断的工作'));
  }

  // Somebody leaves the team (already disabled): their turn and their workers stop for good.
  async dismiss(agentId: number): Promise<void> {
    const theirs = [this.running.get(agentId), ...[...this.workerRuns.values()].filter((r) => r.leadId === agentId)].filter((r) => r !== undefined);
    for (const r of theirs) r.abort.abort();
    await Promise.all(theirs.map((r) => r.done));
  }

  // The CEO stops what the main agent is doing just now. It keeps what it was told and waits for the next word.
  async stopTurn(agentId: number): Promise<boolean> {
    const r = this.running.get(agentId);
    if (!r) return false;
    this.silenced.add(agentId);
    r.abort.abort();
    await r.done;
    return true;
  }

  // Ends an agent's turn because what it works on has changed; whoever calls this has sent it a message, which wakes it.
  async interrupt(agentId: number): Promise<void> {
    const r = this.running.get(agentId);
    r?.abort.abort();
    await r?.done;
  }

  // Ends a one-shot agent for good. Its branch stays until it is discarded.
  async endWorker(id: number): Promise<void> {
    const r = this.workerRuns.get(id);
    if (r) {
      this.ended.add(id);
      r.abort.abort();
      await r.done;
      this.ended.delete(id);
    }
    await this.db.query(`UPDATE workers SET status = 'killed', finished_at = now() WHERE id = $1 AND status IN ('queued', 'running')`, [id]);
  }

  // Stops the step of a comparison that is under way, or only if it is of this one; what was done before stays.
  async endTrial(trial?: number): Promise<void> {
    if (!this.trial || (trial !== undefined && this.trial.id !== trial)) return;
    this.trial.abort.abort();
    await this.trial.done;
  }

  // Skills are compared while nobody is at work.
  private goOnWithTrial(): void {
    if (this.trial || this.stopped || this.draining || this.running.size || this.workerRuns.size) return;
    const abort = new AbortController();
    const mine = { id: 0, abort, done: Promise.resolve() };
    this.trial = mine;
    const means: Means = { run: (runtime, req) => this.runOn(runtime, req), permissions: (org) => workerPermissions({ purpose: 'task', spec: { kind: 'code', write: true } } as Worker, null, org), signal: abort.signal };
    mine.done = trialStep(this.db, means, (trial) => void (mine.id = trial))
      .then(async (did) => {
        if (!did && (await weighStep(this.db, means))) await askAboutOwn(this.db);
      })
      .catch((e) => console.error('[skills] comparison:', e?.message ?? e))
      .finally(() => void (this.trial = null));
  }

  // Graceful restart: start nothing new and resolve once every running turn has finished.
  async drain(): Promise<void> {
    this.draining = true;
    await this.endTrial(); // it goes on after the restart
    emitChange({ projectId: '*', type: 'system' });
    while (this.running.size || this.workerRuns.size)
      await Promise.all([...this.running.values(), ...this.workerRuns.values()].map((r) => r.done));
  }

  // The user changes the branch of a project (switch-branch.ts). Whoever is at work finishes their turn first; naming the
  // branch that it is on takes the change back.
  async moveTo(projectId: string, to: string): Promise<void> {
    if (to === currentOrg(projectId).branch) this.moving.delete(projectId);
    else {
      await mayChange(this.db, projectId, to);
      this.moving.set(projectId, to);
    }
    emitChange({ projectId, type: 'project' });
    await this.ticking;
    await this.tick();
  }
  movingTo(projectId: string): { to: string; waits: number } | null {
    const to = this.moving.get(projectId);
    return to === undefined ? null : { to, waits: this.busyIn(projectId) };
  }
  private busyIn(projectId: string): number {
    return [...this.running.values(), ...this.workerRuns.values()].filter((r) => r.projectId === projectId).length;
  }
  private async move(): Promise<void> {
    for (const [projectId, to] of this.moving) {
      if (this.busyIn(projectId)) continue;
      const from = currentOrg(projectId).branch;
      try {
        await this.beforeMove(projectId);
        await changeBranch(this.db, projectId, to);
      } catch (e: any) {
        console.error(`[branch] ${projectId} stays on ${from}:`, e?.message ?? e);
        const why = String(e?.stderr?.trim() || e?.message || e).slice(0, 300);
        await say(this.db, projectId, { who: 'system', payload: { what: 'branch', from, to, error: { en: e instanceof Trouble ? e.en : why, zh: why } } });
      }
      if (this.moving.get(projectId) === to) this.moving.delete(projectId); // else they have chosen again meanwhile
      emitChange({ projectId, type: 'project' });
    }
  }

  status(): { draining: boolean; running: number } {
    return { draining: this.draining, running: this.running.size + this.workerRuns.size };
  }

  isRunning(agentId: number): boolean {
    return this.running.has(agentId);
  }

  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = this.lookRound();
    await this.ticking;
  }

  private async lookRound(): Promise<void> {
    try {
      for (const d of await overdueDefaultDecisions(this.db)) {
        await answerDecision(this.db, d, defaultAnswer(d), 'ceo', 'late');
      }
      for (const runtime of await dueProbes(this.db)) if (await this.switchedOn(runtime)) void this.probe(runtime);
      if (Date.now() - this.lastReminderCheck > (this.opts.checkMs ?? REMINDER_CHECK_MS)) {
        this.lastReminderCheck = Date.now();
        await this.remind();
        await this.wakeArchivists();
        void this.nameWork();
        this.goOnWithTrial();
        if (Date.now() - this.lastTidy > TIDY_EVERY_MS) {
          this.lastTidy = Date.now();
          this.tidying = this.tidy();
        }
        // somebody may have signed in or out, or changed the plan: that decides who gets the work
        if (this.asked && Date.now() - this.asked.at > ACCOUNTS_AGAIN_MS) void this.accounts();
      }
      if (!this.draining) await this.move();
      const quota = new Map((await listQuota(this.db)).map((q) => [q.runtime, q]));
      for (const woken of this.draining ? [] : await wokenAgents(this.db)) {
        if (this.running.has(woken.id) || this.moving.has(woken.project_id)) continue;
        const org = loadOrg(woken.project_id);
        const main = woken.role === 'director';
        // the CEO talks to the main agent: it never waits for the others to finish
        const active = [...this.running.values()].filter((r) => r.projectId === woken.project_id && !r.main).length;
        if (!main && active >= org.limits.max_concurrent_runs) continue;
        const { agent, leaving } = main ? await this.settleMain(woken, org, quota) : { agent: woken, leaving: undefined };
        // Switched off, out of quota, or above the share kept for the CEO: the agent stays queued.
        if (!mayStart(org, agent.runtime, quota.get(agent.runtime))) continue;
        if (this.stopped) return;
        const claimed = await claimAgentForRun(this.db, agent.id);
        if (!claimed) continue;
        const abort = new AbortController();
        const done = this.runAgent(claimed.agent, claimed.reasons, org, abort, leaving).finally(() => {
          this.running.delete(agent.id);
          void this.tick();
        });
        this.running.set(agent.id, { projectId: agent.project_id, main, abort, done });
      }
      if (!this.draining && !this.stopped) await this.startWorkers();
    } catch (e) {
      console.error('[scheduler] tick failed:', e);
    } finally {
      this.ticking = undefined;
    }
  }

  // The main agent may have to go on with another subscription than last time (main-agent.ts). Whoever still can
  // finishes with a note of where things stand first (`leaving`: for whom); the next one starts from that, from the
  // conversation and from what is under way. The sub agents do not notice.
  private async settleMain(agent: Agent, org: Org, quota: Map<string, QuotaRow>): Promise<{ agent: Agent; leaving?: string }> {
    const to = mainNow(org, quota);
    if (!to || to === agent.runtime) return { agent };
    const why = whyHandedOver(org, agent.runtime, quota);
    if (why === 'choice' && agent.session_id && agent.rotation !== 'now' && (await leftNoHandoff(this.db, agent.id))) return { agent, leaving: to };
    const ranBefore = (await lastRunEnd(this.db, agent.id)) !== null;
    await setAgentRuntime(this.db, agent.project_id, agent.name, to, mainSettings(org, to).model);
    await logEvent(this.db, agent.project_id, agent.id, 'main.handover', { from: agent.runtime, to, why });
    if (ranBefore) await say(this.db, agent.project_id, { who: 'system', payload: { what: 'handover', from: agent.runtime, to, why } });
    return { agent: (await getAgent(this.db, agent.id))! };
  }

  // The archivist reviews in batches: once enough submissions wait, or the oldest has waited long
  // enough, and only if something was submitted since its last run.
  // Work under way whose title is too long for the sidebar gets a short one.
  private async nameWork(): Promise<void> {
    if (this.naming || this.draining || this.stopped) return;
    this.naming = true;
    try {
      const quota = new Map((await listQuota(this.db)).map((q) => [q.runtime, q]));
      for (const [id, list] of await nameless(this.db)) {
        const org = currentOrg(id);
        const asker = await this.askerFor(org, (await getDirector(this.db, id)).runtime, quota);
        if (asker) await nameShortly(this.db, id, list, asker.ask);
      }
    } catch (e: any) {
      console.error('[scheduler] no short names yet:', e?.message ?? e); // the page shows the beginning of the title
    } finally {
      this.naming = false;
    }
  }

  // Old logs are compressed and, if the CEO has agreed, deleted.
  private async tidy(): Promise<void> {
    try {
      this.forgetAccounts();
      await this.accounts(); // whoever is signed in is looked at along the way
      await catchUpOnTurns(this.db);
      await askAboutSkills(this.db);
      await askAboutOwn(this.db);
      await lookForTrials(this.db);
      if (!this.running.size && !this.workerRuns.size && !this.trial) await clearFolders(this.db);
    } catch (e) {
      console.error('[skills] could not look after them:', e);
    }
    for (const p of await activeProjects(this.db).catch(() => [])) {
      try {
        const org = currentOrg(p.id);
        if (org.context.tidy_logs) await tidyLogs(this.db, org, () => this.stopped || this.draining);
      } catch (e) {
        console.error(`[logs] could not tidy the logs of ${p.id}:`, e);
      }
    }
  }

  private async wakeArchivists(): Promise<void> {
    for (const p of await activeProjects(this.db)) {
      const org = loadOrg(p.id);
      const stats = await submissionStats(this.db, p.id);
      const { rows } = await this.db.query(
        `SELECT id, last_run_at, wake_requested_at FROM agents WHERE project_id = $1 AND role = 'archivist' AND status = 'idle'`,
        [p.id],
      );
      const a = rows[0];
      if (!a || a.wake_requested_at) continue;
      const size = await occupancy(this.db, org);
      if (size && (await tendFullCompression(this.db, org, a, size))) continue;
      const words = wordsFor(org.language);
      const why = size && (await wholeReviewDue(this.db, p.id, size, words));
      if (size && why) {
        const rev = (await loadMemory(p.id))?.rev;
        await logEvent(this.db, p.id, a.id, 'memory.consolidation', { level: 'T2', rev, why, share: size.share, tokens: size.tokens, budget: size.budget });
        await requestWake(this.db, a.id, words(`Go through the whole shared memory (T2): ${why}. ${occupancyLine(size, words)}. Do it by the section 「T2 全局整理」 of your role`, `全局整理共同记忆（T2）：${why}。${occupancyLine(size)}。按你的角色说明里「T2 全局整理」一节做`));
        continue;
      }
      if (a.last_run_at && stats.newest && a.last_run_at > stats.newest) continue;
      const old = stats.oldest && Date.now() - new Date(stats.oldest).getTime() > org.archivist.review_after_hours * 3600_000;
      if (stats.count && (stats.count >= org.archivist.review_batch || old)) {
        await requestWake(this.db, a.id, words(`Notebook entries waiting for your review: ${stats.count}`, `有 ${stats.count} 条小本子提交等你审阅`));
      }
    }
  }

  // How each subscription is connected on this machine; usage numbers that come along are kept.
  // Asking takes a second or two, so an answer serves for a few seconds.
  accounts(): Promise<Record<string, Account | null>> {
    if (!this.asked || Date.now() - this.asked.at > ACCOUNTS_FOR_MS) {
      const ask = async (id: string): Promise<[string, Account | null]> => {
        const account = (await this.runtimes(id).account?.().catch(() => null)) ?? null;
        noteAccount(id, account);
        if (account?.info) await recordRateLimit(this.db, id, account.info);
        if (account?.installed && account.loggedIn) void this.lookAt(id);
        else this.looked.delete(id); // whoever signs in next may have other ones
        return [id, account];
      };
      this.asked = { at: Date.now(), answer: Promise.all(listSubscriptions().map((s) => ask(s.id))).then(Object.fromEntries) };
    }
    return this.asked.answer;
  }

  // Which models a tool offers and which skills it brings along: asked as soon as it is connected, then once a day.
  async lookAt(id: string): Promise<void> {
    if (Date.now() - (this.looked.get(id) ?? 0) < LOOK_FOR_MS) return;
    this.looked.set(id, Date.now());
    const runtime = this.runtimes(id);
    const [models, skills] = await Promise.allSettled([
      Promise.resolve(runtime.models?.()).then((list) => list && noteModels(id, list)),
      Promise.resolve(runtime.skills?.()).then((list) => list && noteOwn(this.db, id, list)),
    ]);
    if ([models, skills].some((r) => r.status === 'rejected')) this.looked.set(id, Date.now() - LOOK_FOR_MS + 3600_000); // in an hour again
  }

  // After a run that failed: a missing sign-in reads differently with every vendor, so ask.
  private async isSignedOut(id: string): Promise<boolean> {
    const account = await this.runtimes(id).account?.().catch(() => null);
    return Boolean(account && !(account.installed && account.loggedIn));
  }

  forgetAccounts(): void {
    this.asked = undefined;
  }

  // Who a plain question goes to: `own` (the subscription of the agent that it is for), else the first from the top that
  // can take work now. Every tool answers one (ask.ts).
  async askerFor(org: Org, own: string, quota?: Map<string, QuotaRow>): Promise<{ ask: Ask; runtime: string } | null> {
    const used = quota ?? new Map((await listQuota(this.db)).map((q) => [q.runtime, q]));
    for (const id of new Set([own, ...listSubscriptions().map((s) => s.id)])) {
      if (!mayStart(org, id, used.get(id)) || isSignedIn(id, org.permissions.access) === false || brokenWhy(id)) continue;
      const it = this.runtimes(id);
      if (it.ask) return { ask: (req) => it.ask!(req), runtime: id };
    }
    return null;
  }
  // The same for a question that belongs to a run of this agent: like the run, it may go on past the limit.
  askAs(agent: Agent): Ask {
    return async (req) => {
      const asker = await this.askerFor(currentOrg(agent.project_id), agent.runtime);
      return (await (asker ? asker.ask(req) : this.runtimes(agent.runtime).ask?.(req))) ?? { data: null, error: '没有可用的模型', costUsd: 0 };
    };
  }

  // A portrait of this agent after a photo; it shows up in `portraits`. False: another one is being made.
  startPortrait(agent: Agent, photo: Buffer): boolean {
    const org = currentOrg(agent.project_id);
    return this.portraits.start(agent.id, photo, async (it, signal) => {
      const end = await portraitAfter(this.db, org, (runtime, req) => this.runOn(runtime, req), it, signal);
      await logEvent(this.db, agent.project_id, agent.id, 'avatar.portrait', 'error' in end ? { error: end.detail ?? end.error } : { by: end.by });
      return end;
    });
  }

  // The questions for a whole review are written while the archivist works, so that publishing need not wait.
  private async prepareQuiz(archivist: Agent): Promise<void> {
    const projectId = archivist.project_id;
    try {
      const review = await openReview(this.db, projectId);
      const before = review?.rev && (await loadMemory(projectId, review.rev));
      if (before) await quizFor(projectId, before, this.askAs(archivist));
    } catch (e: any) {
      console.error(`[memory] no quiz for ${projectId} yet:`, e?.message ?? e); // publishing tries again
    }
  }

  // Cards the CEO has not answered for a while get a push to the phone.
  private async remind(): Promise<void> {
    if (!this.opts.notifier) return;
    for (const p of await activeProjects(this.db)) {
      try {
        const { notify, language } = loadOrg(p.id);
        await remindOverdueDecisions(this.db, this.opts.notifier, p.id, notify, new Date(), language);
      } catch (e) {
        console.error(`[scheduler] reminders for ${p.id} failed:`, e);
      }
    }
  }

  // An agent that keeps failing (not for quota) needs a human: e.g. the CLI's login expired.
  private async alertIfStuck(agent: Agent, error: string | undefined): Promise<void> {
    const errors = await consecutiveErrors(this.db, agent.id);
    const key = `agent-error:${agent.id}`;
    if (errors < ALERT_AFTER_ERRORS || (await sentRecently(this.db, key, ALERT_EVERY_HOURS))) return;
    await push(this.db, this.opts.notifier ?? null, {
      kind: 'alert',
      key,
      title:
        currentOrg(agent.project_id).language === 'en'
          ? `⚠️ ${agent.project_id}: ${agent.title || agent.name} has failed ${errors} times in a row`
          : `⚠️ ${agent.project_id} 的 ${agent.title || agent.name} 连续 ${errors} 次运行失败`,
      body: (error ?? '—').slice(0, 300),
    });
  }

  // Whether any project uses this runtime at all; one that is off everywhere is not even probed.
  private async switchedOn(runtime: string): Promise<boolean> {
    return (await activeProjects(this.db)).some((p) => runtimeUse(currentOrg(p.id), runtime) !== 'off');
  }

  // While a runtime is limited, a cheap probe finds out when it accepts work again.
  private async probe(runtime: string): Promise<void> {
    if (this.probing.has(runtime)) return;
    this.probing.add(runtime);
    try {
      const r = await this.runtimes(runtime).probe();
      if (r.info) await recordRateLimit(this.db, runtime, r.info);
      await recordProbe(this.db, runtime, r.ok, r.error ?? null, r.resetAt ?? null);
      if (r.ok) {
        await wakeWaitingAgents(this.db, runtime);
        void this.tick();
      }
    } catch (e) {
      console.error(`[scheduler] probe of ${runtime} failed:`, e);
    } finally {
      this.probing.delete(runtime);
    }
  }

  // Whoever is stopped while the run is being prepared does not start at all.
  private async runOn(runtime: string, req: RunRequest): Promise<RunOutcome> {
    if (req.signal.aborted) return { sessionId: req.sessionId, resultText: null, isError: true, error: 'stopped before it began' };
    const outcome = await this.runtimes(runtime).run(req);
    if (!existsSync(req.cwd)) outcome.unstarted = false; // that is not the tool's fault
    if (!req.signal.aborted) noteStart(runtime, outcome.unstarted ? (outcome.error ?? 'error') : null);
    return outcome;
  }

  private async runAgent(agent: Agent, reasons: string[], org: Org, abort: AbortController, leaving?: string): Promise<void> {
    const p = paths(agent.project_id);
    const isMain = agent.role === 'director';
    const cwd = agent.role === 'archivist' ? memoryRepo(agent.project_id) : p.worktree(agent.name);
    const runId = await startRun(this.db, agent.id, reasons);
    emitChange({ projectId: agent.project_id, type: 'run', agentId: agent.id });
    await logEvent(this.db, agent.project_id, agent.id, 'run.start', { runId, reasons });

    const dir = join(p.base, 'agents', agent.name);
    mkdirSync(dir, { recursive: true });
    const mcpConfigPath = join(dir, 'mcp.json');
    const settingsPath = join(dir, 'settings.json');
    const roleFile = join(dir, 'role.md');
    writeFileSync(
      mcpConfigPath,
      JSON.stringify({
        // without `timeout` a call over HTTP is given up after a minute; publishing a whole review takes longer
        mcpServers: { coord: { type: 'http', url: this.opts.mcpUrl, headers: { Authorization: `Bearer ${agent.token}` }, timeout: TOOL_CALL_MS } },
      }),
    );
    writeFileSync(settingsPath, JSON.stringify({ permissions: permissionsFor(agent, org), autoMemoryEnabled: false }, null, 2));
    if (agent.role === 'archivist') void this.prepareQuiz(agent);
    const published = agent.role === 'archivist' ? null : await loadMemory(agent.project_id);
    const view = published && viewFor(agent, published);
    const role = renderRole(agent, org);

    // A session keeps the system prompt of its first turn: a changed role needs a new session, changed
    // memory reaches a resumed one in the wake prompt.
    const roleHash = createHash('sha1').update(role).digest('hex').slice(0, 12);
    const roleChanged = Boolean(agent.session_id) && agent.role_hash !== null && agent.role_hash !== roleHash;
    // L0: a session that grew past the threshold starts over from its handoff note.
    const lastEnd = await lastRunEnd(this.db, agent.id);
    const warm = lastEnd !== null && Date.now() - lastEnd.getTime() < CACHE_MINUTES * 60_000;
    if (agent.session_id && !agent.rotation && !warm)
      agent = { ...agent, rotation: restedRotation(await lastContext(this.db, agent.id), !(await leftNoHandoff(this.db, agent.id)), org) };
    const rotating = agent.rotation === 'now' && Boolean(agent.session_id);
    const sessionId = roleChanged || rotating || agent.role_hash === null ? null : agent.session_id;
    if (roleChanged) reasons = [...reasons, '你的角色说明更新了，这是新会话：按新的说明工作'];
    if (rotating) reasons = [...reasons, '上个会话的上下文太大了，这是新会话：按交接记录和下面的任务状态接着做'];
    if (agent.rotation === 'last' && sessionId)
      reasons = [
        ...reasons,
        '本会话的上下文快满了：这是它的最后一轮。结束前写一条完整的 handoff（当前任务、做到哪、关键决定及原因、下一步、注意事项），下一轮会换新会话，只靠它接上。',
      ];
    if (leaving) reasons = [...reasons, `这是你在 ${nameOf(agent.runtime)} 上的最后一轮，之后由 ${nameOf(leaving)} 接着做：做完眼前这一步，写一条完整的 handoff（在做的事、已定的决定及原因、下一步、注意事项）`];
    if (rotating) await logEvent(this.db, agent.project_id, agent.id, 'session.rotated', {});
    const [seen, seenRecent] = sessionId ? (agent.memory_rev ?? '').split('.') : [];
    const cached = agent.role_hash === roleHash && warm;
    const m = published && (await sessionMemory(agent, published, { resumed: Boolean(sessionId), seen: seen || null, base: cached ? agent.memory_base : null }));
    writeFileSync(roleFile, renderSystem(role, m?.system || null));
    if (m) {
      if (!sessionId) await setMemoryBase(this.db, agent.id, m.base);
      await logEvent(this.db, agent.project_id, agent.id, 'memory.sent', {
        runId,
        system: sessionId ? 'session' : cached && m.base === agent.memory_base ? 'kept' : 'new',
        chars: (m.update ?? m.whole ?? '').length,
      });
    }
    const memory = {
      core: m?.whole ?? null,
      update: m?.update ?? null,
      // The CEO's newest answers always travel there, so that recording one does not spoil the cache.
      recent: view && seenRecent !== view.recentRev && (sessionId || view.recent) ? view.recent : null,
    };
    const handoff = sessionId ? null : await latestHandoff(this.db, agent.id);
    const tasks = sessionId ? [] : isMain ? await openWorkOf(this.db, agent) : await openTasksOf(this.db, agent.id);
    const kit = agent.role === 'archivist' ? null : await kitFor(this.db, agent.project_id);
    const before = isMain && !sessionId ? inWords(await recentTalk(this.db, agent.project_id, TALK_TO_GO_ON)) : '';

    const words = wordsFor(org.language);
    const limit = org.limits.run_timeout_minutes;
    let timedOut = false; // as opposed to a pause or restart, which queue the agent again themselves
    const timeout = setTimeout(() => {
      timedOut = !abort.signal.aborted;
      abort.abort();
    }, limit * 60_000);
    try {
      // The main agent keeps its branch on top of main; whatever it has there came in as a finished merge.
      if (isMain) await git(p.repo, 'pull', '--ff-only', '--quiet').catch(() => undefined);
      const moved =
        agent.role === 'lead' ? await settleBranch(agent.project_id, org, agent.name).catch((e) => void console.error(`[org] could not move ${agent.name}'s branch to main:`, e))
        : isMain ? await this.followMain(agent.project_id, org)
        : null;
      if (moved) reasons = [...reasons, moved];

      const said = isMain ? await takeTalk(this.db, agent.project_id, runId) : [];
      const outcome = await this.runOn(agent.runtime, {
        name: agent.name,
        token: agent.token,
        toolsUrl: this.toolsUrl,
        images: said.flatMap((s) => s.files).filter((f) => f.mime.startsWith('image/')).map((f) => f.path),
        cwd,
        env: { ...projectEnv(org), ...(await releasesOnlyHere(org)) },
        access: org.permissions.access,
        room: { cache: paths(org.id).cache, read: [paths(org.id).worktree('')] },
        prompt: renderWake(agent, reasons.filter((r) => r !== TALK), { freshSession: !sessionId, handoff, memory, tasks, skills: kit && newsOf(kit, sessionId ? agent.skills_rev : null), talk: { before, now: inWords(said) } }, org),
        roleFile,
        sessionId,
        mcpConfigPath,
        settingsPath,
        permissionMode: agent.role === 'director' && org.permissions.access === 'listed' ? 'dontAsk' : 'acceptEdits',
        ...runSettingsOf(agent, org),
        maxTurns: org.limits.max_turns_per_run,
        autocompactTokens: org.limits.autocompact_tokens,
        addDirs: [attachmentsDir(agent.project_id), ...(kit?.dirs ?? [])],
        skillsOff: await withoutFor(this.db, agent.project_id, agent.runtime),
        deniedPaths: org.denied_paths,
        logPath: join(p.runs, `${runId}-${agent.name}.jsonl`),
        signal: abort.signal,
        onRateLimit: (info) => void recordRateLimit(this.db, agent.runtime, info).catch(() => undefined),
      });
      if (timedOut && outcome.isError) outcome.error = `timed out after ${limit} minutes`;
      const silenced = this.silenced.delete(agent.id) && outcome.isError;
      await finishRun(this.db, runId, {
        status: abort.signal.aborted ? 'killed' : outcome.isError ? 'error' : 'ok',
        sessionId: outcome.sessionId,
        resultText: outcome.resultText,
        error: outcome.error,
        inputTokens: outcome.inputTokens,
        outputTokens: outcome.outputTokens,
        costUsd: outcome.costUsd,
        logPath: join(p.runs, `${runId}-${agent.name}.jsonl`),
        contextTokens: outcome.contextTokens,
        freshSession: !sessionId,
      });
      this.keep(org, { kind: 'run', id: runId, projectId: agent.project_id, agent: agent.name, runtime: agent.runtime, model: outcome.model ?? agent.model });
      let owes = false;
      if (isMain && !silenced) {
        if (outcome.isError) await giveBack(this.db, runId);
        else owes = await settleTalk(this.db, agent.project_id, runId, said.map((s) => s.id), outcome.resultText?.trim() ?? '');
      }
      if (silenced) {
        await say(this.db, agent.project_id, { who: 'system', payload: { what: 'stopped' }, runId });
        await noteReason(this.db, agent.id, words('The CEO stopped your last turn: what they say next is what counts, do not go on with what was unfinished', 'CEO 停下了你的上一轮：以他接下来说的为准，没做完的先不要接着做'));
      }
      if (!outcome.isError) await setRotation(this.db, agent.id, leaving ? 'now' : nextRotation(agent, Boolean(sessionId), outcome, org));
      // A session that failed on its first turn holds nothing worth resuming.
      await releaseAgent(this.db, agent.id, outcome.isError && !sessionId ? null : outcome.sessionId);
      if (!outcome.isError) await setAgentRevisions(this.db, agent.id, roleHash, view ? `${published.rev}.${view.recentRev}` : null, kit?.rev ?? null);
      else if (!sessionId) await resetSession(this.db, agent.id);
      if (outcome.sessionLost) {
        await resetSession(this.db, agent.id);
        await requestWake(this.db, agent.id, words('The session was lost, this is a new one: go on by the handoff', '会话丢失，已开新会话：按交接记录继续'));
      } else if (outcome.limited) {
        // The subscription is out of quota: hold every agent on it and probe until it is back.
        await markLimited(this.db, agent.runtime, outcome.quotaResetAt ?? null);
        await requeueAfterError(this.db, agent.id, reasons, 0);
        await logEvent(this.db, agent.project_id, agent.id, 'run.quota', { resetAt: outcome.quotaResetAt });
      } else if (outcome.hitTurnLimit) {
        await requestWake(this.db, agent.id, words('The last turn came to its limit before the work was done: go on', '上一轮用完了轮数上限，工作还没做完：接着做'));
      } else if (outcome.isError && (timedOut || !abort.signal.aborted)) {
        const note = words(`The last turn was ended after its limit of ${limit} minutes (sleep of the computer counts): see how far it got, then go on`, `上一轮超过 ${limit} 分钟的时限被中止（电脑睡眠的时间也算）：先看看做到哪了，再接着做`);
        // another subscription can take over from a tool that does not start: no reason to wait
        const others = isMain && outcome.unstarted ? mainNow(org, new Map((await listQuota(this.db)).map((q) => [q.runtime, q]))) : null;
        if (others && others !== agent.runtime) await requeueAfterError(this.db, agent.id, reasons, 0);
        else await this.retryLater(agent, timedOut ? [...reasons.filter((r) => r !== note), note] : reasons);
        await this.alertIfStuck(agent, outcome.error);
      }
      if (owes) await requestWake(this.db, agent.id, TALK);
      await logEvent(this.db, agent.project_id, agent.id, 'run.end', { runId, error: outcome.error });
    } catch (e: any) {
      await finishRun(this.db, runId, { status: 'error', error: String(e?.message ?? e) });
      this.keep(org, { kind: 'run', id: runId, projectId: agent.project_id, agent: agent.name, runtime: agent.runtime, model: agent.model });
      if (isMain) await giveBack(this.db, runId);
      await releaseAgent(this.db, agent.id, null);
      await this.retryLater(agent, reasons);
      await this.alertIfStuck(agent, String(e?.message ?? e));
      console.error(`[scheduler] run ${runId} (${agent.name}) failed:`, e);
    } finally {
      clearTimeout(timeout);
      this.silenced.delete(agent.id);
      emitChange({ projectId: agent.project_id, type: 'run', agentId: agent.id });
    }
  }

  // Works out what a turn has done, for the files of its tasks, and which skills it has used. Nobody waits for it: what
  // is missing there is worked out when somebody asks.
  private keep(org: Org, ran: Ran): void {
    if (org.context.task_files) void keepFacts(this.db, ran.kind, ran.id).catch((e) => console.error(`[task-file] ${ran.kind} ${ran.id}:`, e?.message ?? e));
    void noteUses(this.db, ran).catch((e) => console.error(`[skills] ${ran.kind} ${ran.id}:`, e?.message ?? e));
  }

  // Puts the main agent's branch onto what is live now. Returns what it has to know about it, null = nothing.
  private async followMain(projectId: string, org: Org): Promise<string | null> {
    // a sub agent that reads or tests there must not have the files changed under it
    if ([...this.workerRuns.values()].some((r) => r.projectId === projectId && r.reads === DIRECTOR)) return null;
    const r = await syncBranch(projectId, org, DIRECTOR).catch((e) => void console.error(`[org] could not move the main agent's branch to ${org.branch}:`, e));
    if (!r) return null;
    if ('conflict' in r) return `你的分支接不到最新的 ${org.branch} 上，有冲突，分支没有动：${r.conflict.join('、')}。派一个子 agent（kind: code，base: ${liveRef(org)}）把你分支上的改动搬到最新的 ${org.branch} 上并解决冲突`;
    return r.moved && r.own ? `${org.branch} 有了新提交，你的分支已经接到它后面，带着你还没上线的 ${r.own} 个提交：申请上线前要重新跑一遍测试` : null;
  }

  // ---- one-shot workers ---------------------------------------------------------

  private async startWorkers(): Promise<void> {
    const runningFor = (leadId: number | null, projectId: string) =>
      [...this.workerRuns.values()].filter((r) => r.leadId === leadId && r.projectId === projectId).length;
    for (const w of await queuedWorkers(this.db)) {
      if (this.workerRuns.has(w.id) || this.moving.has(w.project_id)) continue;
      const org = loadOrg(w.project_id);
      const lead = w.lead_id ? ((await getAgent(this.db, w.lead_id)) ?? null) : null;
      const what = kindOf(w) === 'review' ? 'review' : 'work';
      // the one it was meant for has been switched off or has run into its limit since: is there another?
      if (!mayStart(org, w.runtime, await getQuota(this.db, w.runtime), what)) await this.moveOn(w, org, lead);
      if (w.purpose === 'review' && runtimeUse(org, w.runtime) === 'off') {
        // its card is waiting for the CEO: do not leave it at "under review" until the runtime is back on
        const error = wordsFor(org.language)(`${nameOf(w.runtime)} was switched off`, `${nameOf(w.runtime)} 停用了`);
        await updateWorker(this.db, w.id, { status: 'failed', error, finished_at: new Date() });
        await this.workerFinished(w, null, error);
        continue;
      }
      const cap = lead?.role === 'director' ? org.director.max_workers : (org.leads.find((l) => l.name === lead?.name)?.max_workers ?? 2);
      if (runningFor(w.lead_id, w.project_id) >= cap) continue;
      if (!mayStart(org, w.runtime, await getQuota(this.db, w.runtime), what)) continue;
      if (!(await claimWorker(this.db, w.id))) continue;
      const abort = new AbortController();
      const done = this.runWorker(w, lead, org, abort).finally(() => {
        this.workerRuns.delete(w.id);
        void this.tick();
      });
      this.workerRuns.set(w.id, { projectId: w.project_id, leadId: w.lead_id, reads: w.purpose === 'task' && !w.branch && kindOf(w) !== 'search' ? (lead?.name ?? null) : null, abort, done });
    }
  }

  // Gives a queued worker to the next subscription that can do it. False: there is none that could start now.
  // With `why` the one it has been given to has turned out not to be able to.
  private async moveOn(w: Worker, org: Org, lead: Agent | null, why?: Why): Promise<boolean> {
    if (!w.spec.route || (w.spec.route.asked && w.purpose === 'task' && why !== 'broken')) return false; // the CEO wanted this one
    const kind = kindOf(w);
    const tried = [...(w.spec.tried ?? []), ...(why ? [{ id: w.runtime, why }] : [])];
    const way = await route(this.db, org, kind, { author: w.spec.author, onlyOthers: w.purpose === 'review', not: tried, sees: Boolean(w.spec.pictures?.length) });
    if (!way.runtime || way.waits || way.runtime === w.runtime) return false;
    const from = w.runtime;
    const settings = w.purpose === 'review' ? reviewSettings(org, way.runtime) : runSettings(way.runtime, w.spec, org.leads.find((l) => l.name === lead?.name));
    Object.assign(w, { runtime: way.runtime, ...settings, spec: { ...w.spec, route: way, tried } });
    await updateWorker(this.db, w.id, { runtime: w.runtime, model: w.model, effort: w.effort, spec: w.spec, status: 'queued' });
    await logEvent(this.db, w.project_id, w.lead_id, 'worker.moved', { worker: w.id, from, to: w.runtime, why: way.skipped.find((s) => s.id === from)?.why ?? null });
    if (why === 'broken' || why === 'signed-out') {
      // one sentence for the CEO, not one for each task that it happens to
      const { rows } = await this.db.query(`SELECT 1 FROM talk WHERE project_id = $1 AND payload->>'what' = 'moved' AND payload->>'from' = $2 AND created_at > now() - interval '12 hours'`, [w.project_id, from]);
      if (!rows.length) await say(this.db, w.project_id, { who: 'system', payload: { what: 'moved', from, to: w.runtime, why } });
    }
    if (w.purpose === 'review' && w.decision_id) {
      const words = wordsFor(org.language);
      await appendDecisionContext(this.db, w.decision_id, reviewUnderWay(words, nameOf(w.runtime)), reviewUnderWay(words, nameOf(from)));
    }
    return true;
  }

  private async runWorker(w: Worker, lead: Agent | null, org: Org, abort: AbortController): Promise<void> {
    const p = paths(w.project_id);
    const name = w.purpose === 'review' ? 'reviewer' : 'worker';
    const logPath = join(p.runs, `w-${w.id}.jsonl`);
    const finalPath = join(p.runs, `w-${w.id}.final.txt`);
    const timeout = setTimeout(() => abort.abort(), org.limits.run_timeout_minutes * 60_000);
    const kind = kindOf(w);
    const scratch = tempFor(w.id);
    try {
      const dir = join(p.base, 'workers', `w-${w.id}`);
      mkdirSync(dir, { recursive: true });
      // where it works: its own branch (writes, draws), the exact commit under review, an empty directory (goes
      // online), or the lead's worktree (reads)
      let cwd: string;
      let prompt = w.spec.prompt!;
      if (w.purpose === 'review') {
        cwd = workerDir(p.base, w.id);
        if (!existsSync(cwd)) await addDetachedWorktree(p.repo, cwd, w.spec.base_sha!);
      } else if (w.branch) {
        cwd = workerDir(p.base, w.id);
        if (!existsSync(cwd)) await addWorkerWorktree(p.repo, cwd, w.branch, w.spec.base_branch!);
        else if (kind === 'code') {
          const { commits, uncommitted } = await branchChanges(p.repo, cwd, w.spec.base_branch!, w.branch);
          if (commits.length || uncommitted.length) prompt = `${BEGUN}\n\n${prompt}`;
        }
      } else if (kind === 'search') {
        cwd = join(dir, 'empty');
        mkdirSync(cwd, { recursive: true });
      } else {
        cwd = p.worktree(lead!.name);
      }
      await updateWorker(this.db, w.id, { worktree: cwd, log_path: logPath });

      const roleFile = join(dir, 'role.md');
      const settingsPath = join(dir, 'settings.json');
      const mcpConfigPath = join(dir, 'mcp.json');
      const permissions = workerPermissions(w, lead, org);
      writeFileSync(roleFile, kind === 'search' ? renderSearcherRole(org) : renderWorkerRole(org, limitsFor(org, w.runtime, permissions)));
      writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: {} }));
      const outputSchemaPath = join(dir, 'result.schema.json');
      writeFileSync(outputSchemaPath, JSON.stringify(kind === 'review' ? REVIEW_RESULT_JSON_SCHEMA : WORKER_RESULT_JSON_SCHEMA));
      writeFileSync(settingsPath, JSON.stringify({ permissions, autoMemoryEnabled: false }, null, 2));
      // whoever goes online or draws has nothing of the project, or no use for it
      const kit = ['search', 'image'].includes(kind) ? null : await kitFor(this.db, w.project_id);
      if (kit?.note) prompt = `${kit.note}\n\n${prompt}`;
      const addDirs = [...(w.spec.pictures?.length ? [attachmentsDir(w.project_id)] : []), ...(kit?.dirs ?? [])];

      const outcome = await this.runOn(w.runtime, {
        name,
        kind,
        cwd,
        env: kind === 'search' ? {} : { ...projectEnv(org), ...(await releasesOnlyHere(org)), ...scratch.env },
        access: org.permissions.access,
        room: { cache: paths(org.id).cache, read: [paths(org.id).worktree('')] },
        prompt,
        outputSchemaPath,
        roleFile,
        sessionId: null,
        mcpConfigPath,
        settingsPath,
        deniedPaths: org.denied_paths,
        images: w.spec.pictures,
        ...(addDirs.length && { addDirs }),
        skillsOff: await withoutFor(this.db, w.project_id, w.runtime),
        // tests leave files behind, too, and may be run by whoever only reads
        permissionMode: w.spec.write || (org.permissions.access === 'project' && kind !== 'search') ? 'acceptEdits' : 'dontAsk',
        model: w.model,
        effort: w.effort,
        maxTurns: org.limits.max_turns_per_run,
        logPath,
        signal: abort.signal,
        onRateLimit: (info) => void recordRateLimit(this.db, w.runtime, info).catch(() => undefined),
      });
      w.ranOn = outcome.model;
      const costs = {
        cost_usd: outcome.costUsd ?? null,
        input_tokens: outcome.inputTokens ?? null,
        output_tokens: outcome.outputTokens ?? null,
      };
      if (outcome.resultText) writeFileSync(finalPath, outcome.resultText, 'utf8');

      if (this.ended.has(w.id)) {
        await updateWorker(this.db, w.id, { status: 'killed', finished_at: new Date(), ...costs });
        return;
      }
      if (outcome.limited) {
        // out of quota: on to the next subscription, else back in the queue until this one is available again;
        // either goes on in the same worktree
        await markLimited(this.db, w.runtime, outcome.quotaResetAt ?? null);
        if (await this.moveOn(w, org, lead)) return void (await updateWorker(this.db, w.id, costs));
        if (w.purpose === 'review') {
          // the CEO has the card in front of them: say so now rather than review it when it is long decided
          const error = wordsFor(currentOrg(w.project_id).language)(`the quota of ${nameOf(w.runtime)} is used up`, `${nameOf(w.runtime)} 的额度用完了`);
          await updateWorker(this.db, w.id, { status: 'failed', error, finished_at: new Date(), ...costs });
          await this.workerFinished(w, null, error);
          return;
        }
        await updateWorker(this.db, w.id, { status: 'queued', ...costs });
        return;
      }
      if (abort.signal.aborted && this.requeueOnAbort.delete(w.id)) {
        await updateWorker(this.db, w.id, { status: 'queued' }); // interrupted by a pause or restart: run again
        return;
      }
      // it says so, or nothing came of trying
      const nothing = kind === 'image' ? !outcome.pictures?.length : outcome.cannot;
      const none = !outcome.isError && ((['image', 'search'].includes(kind) && !outcome.pictures?.length && outcome.resultText?.includes(NO_TOOL)) || (nothing && w.spec.route?.trial));
      const signedOut = outcome.signedOut || (outcome.isError && !abort.signal.aborted && (await this.isSignedOut(w.runtime)));
      if (signedOut || outcome.unstarted || none) {
        if (signedOut) noteSignedOut(w.runtime);
        else if (none) learn(w.runtime, kind, false);
        const why = signedOut ? 'signed-out' : outcome.unstarted ? 'broken' : 'cannot';
        if (await this.moveOn(w, org, lead, why)) return void (await updateWorker(this.db, w.id, costs));
        const tried = [...(w.spec.tried ?? []), { id: w.runtime, why } as const];
        const said = why === 'broken' && outcome.error ? ` (${outcome.error.slice(0, 400)})` : '';
        const error = wordsFor(org.language)(`no subscription could do this: ${whyNot(tried, 'en')}${said}`, `没有订阅能做「${KIND[kind]}」：${whyNot(tried)}${said}`);
        await updateWorker(this.db, w.id, { status: 'failed', error, finished_at: new Date(), ...costs });
        await this.workerFinished(w, null, error);
        return;
      }
      if (outcome.isError && !outcome.hitTurnLimit) {
        await updateWorker(this.db, w.id, { status: 'failed', error: outcome.error ?? 'error', finished_at: new Date(), ...costs });
        await this.workerFinished(w, null, outcome.error ?? 'error');
        return;
      }
      if (w.spec.route?.trial) learn(w.runtime, kind, true);
      const result = parseWorkerResult(outcome.resultText, w.spec);
      if (kind === 'image') {
        const picture = outcome.pictures?.at(-1);
        if (!picture) throw new Error(`没有画出图片：${result.summary}`);
        const at = await commitPicture(cwd, picture, w.spec.save_as!, w.title);
        Object.assign(result, { status: 'done', summary: `图片在 ${at}。${result.unparsed ? '' : result.summary}`, unparsed: undefined });
      }
      if (w.branch) {
        const c = await branchChanges(p.repo, cwd, w.spec.base_branch!, w.branch);
        Object.assign(result, { changed_files: c.files, commits: c.commits, uncommitted: c.uncommitted });
      }
      await updateWorker(this.db, w.id, { status: 'done', result, finished_at: new Date(), ...costs });
      await this.workerFinished({ ...w, status: 'done', worktree: cwd }, result, null);
    } catch (e: any) {
      await updateWorker(this.db, w.id, { status: 'failed', error: String(e?.message ?? e), finished_at: new Date() });
      await this.workerFinished(w, null, String(e?.message ?? e)).catch(() => undefined);
      console.error(`[scheduler] worker ${w.id} failed:`, e);
    } finally {
      scratch.clear();
      clearTimeout(timeout);
    }
  }

  // Hands the result on: to the lead's inbox, or onto the deploy card it reviewed.
  private async workerFinished(w: Worker, result: WorkerResult | null, error: string | null): Promise<void> {
    if (w.purpose === 'review' && w.decision_id) {
      await releaseReviewed(this.db, w, result, error);
      return;
    }
    this.keep(currentOrg(w.project_id), { kind: 'worker', id: w.id, projectId: w.project_id, agent: null, runtime: w.runtime, model: w.ranOn ?? w.model });
    if (!w.lead_id) return;
    const words = wordsIn(w.project_id);
    const body = result ? resultMessage(w, result, words) : `${words(`Worker #${w.id} “${w.title}” failed: `, `Worker #${w.id}「${w.title}」失败了：`)}${(error ?? '').slice(0, 500)}`;
    const main = (await getAgent(this.db, w.lead_id))?.role === 'director'; // the CEO may be waiting for this
    await sendMessage(this.db, { projectId: w.project_id, from: null, to: w.lead_id, kind: 'report', taskId: w.task_id, body, ...(main && { priority: 'urgent' }) });
  }

  // Failed runs keep their wake reasons and are retried with backoff (1, 2, 4 … 60 minutes),
  // so a missing login or a quota limit does not turn into a hot loop.
  private async retryLater(agent: Agent, reasons: string[]): Promise<void> {
    const errors = await consecutiveErrors(this.db, agent.id);
    const delay = Math.min(60, 2 ** Math.max(0, errors - 1));
    await requeueAfterError(this.db, agent.id, reasons, delay);
    await logEvent(this.db, agent.project_id, agent.id, 'run.retry', { inMinutes: delay, errors });
  }
}

export function mcpUrl(): string {
  return `http://${config.host}:${config.port}/mcp`;
}
