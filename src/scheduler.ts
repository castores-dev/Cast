import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bus, emitChange, type Change } from './bus.ts';
import { config } from './config.ts';
import type { Db } from './db/pool.ts';
import { answerDecision, defaultAnswer } from './decisions.ts';
import { git } from './git.ts';
import { reviewUnderWay, wordsFor } from './language.ts';
import { settleBranch } from './org-code.ts';
import { attachmentsDir } from './attachments.ts';
import { loadMemory, memoryRepo, sessionMemory, viewFor } from './memory.ts';
import { tendFullCompression } from './full-compression.ts';
import { occupancy, occupancyLine, openReview, wholeReviewDue } from './memory-budget.ts';
import { quizFor } from './memory-quiz.ts';
import { push, remindOverdueDecisions, sentRecently, type Notifier } from './notify.ts';
import { accountFor, currentOrg, loadOrg, mayStart, paths, runtimeUse, type Org } from './project.ts';
import { commitPicture } from './pictures.ts';
import { renderRole, renderSearcherRole, renderSystem, renderWake, renderWorkerRole } from './prompts.ts';
import { dueProbes, getQuota, markLimited, recordProbe, recordRateLimit, wakeWaitingAgents, type QuotaRow } from './quota.ts';
import { KIND, reviewSettings, route, runSettings, whyNot, type Why } from './routing.ts';
import { specOf } from './runtimes/catalog.ts';
import type { Account, Ask, Runtime } from './runtimes/types.ts';
import { learn, listSubscriptions, nameOf, noteAccount, noteSignedOut, vendorOf } from './subscriptions.ts';
import { projectEnv } from './test-queue.ts';
import {
  addDetachedWorktree,
  addWorkerWorktree,
  branchChanges,
  claimWorker,
  kindOf,
  NO_TOOL,
  parseWorkerResult,
  queuedWorkers,
  resultMessage,
  updateWorker,
  WORKER_RESULT_JSON_SCHEMA,
  workerDir,
  type Worker,
  type WorkerResult,
} from './workers.ts';
import {
  appendDecisionContext,
  claimAgentForRun,
  consecutiveErrors,
  finishRun,
  getAgent,
  getDirector,
  openTasksOf,
  setRotation,
  latestHandoff,
  lastRunEnd,
  setAgentRevisions,
  setMemoryBase,
  submissionStats,
  listProjects,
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

const MCP_TIMEOUT_MS = 10 * 60_000;

const GIT_READ = ['status', 'diff', 'log', 'show', 'fetch', 'branch', 'rev-parse', 'ls-files', 'grep', 'blame'];
const GIT_WRITE = ['add', 'commit', 'rebase', 'cherry-pick', 'restore', 'stash', 'mv', 'rm'];

// The sign-ins of the further accounts, as the CLIs store them; two slashes begin a path from the root of the disk.
const signIns = () => ['.credentials.json', 'auth.json'].map((f) => `Read(/${config.accountsDir.replaceAll('\\', '/').replace(/^(?!\/)/, '/')}/**/${f})`);

// Claude Code permission rules for one agent. Anything not allowed is denied in headless mode.
export function permissionsFor(agent: Agent, org: Org): { allow: string[]; deny: string[] } {
  const deniedFiles = org.denied_paths.flatMap((p) => [`Read(${p})`, `Edit(${p})`, `Write(${p})`]);
  const gitRules = (cmds: string[]) => cmds.map((c) => `Bash(git ${c}:*)`);
  const common = ['mcp__coord', 'Read', 'Glob', 'Grep', 'TodoWrite', ...gitRules(GIT_READ)];
  const deny = [...deniedFiles, ...signIns(), 'Bash(git push:*)', 'Bash(git checkout:*)', 'Bash(git switch:*)', 'Bash(git reset:*)'];

  if (agent.role === 'director') {
    return {
      allow: common,
      deny: [...deny, 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch'],
    };
  }
  if (agent.role === 'archivist') {
    // works in the memory repo only; publish_memory commits, so no git writes and no shell
    return { allow: [...common, 'Edit', 'Write', 'MultiEdit'], deny: [...deny, 'Bash(git commit:*)', 'WebFetch', 'WebSearch', 'Task', 'Agent'] };
  }
  const lead = org.leads.find((l) => l.name === agent.name);
  const allow = [
    ...common,
    'Edit',
    'Write',
    'MultiEdit',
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
  // reads pages that anybody may have written: nothing else is within its reach
  if (kindOf(w) === 'search') return { allow: ['WebSearch', 'WebFetch'], deny: ['Read', 'Glob', 'Grep', 'Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent'] };
  const leadCfg = lead ? org.leads.find((l) => l.name === lead.name) : undefined;
  const deniedFiles = org.denied_paths.flatMap((p) => [`Read(${p})`, `Edit(${p})`, `Write(${p})`]);
  const gitRules = (cmds: string[]) => cmds.map((c) => `Bash(git ${c}:*)`);
  const bash = [...org.allowed_bash, ...(leadCfg?.allowed_bash ?? [])].map((c) => `Bash(${c})`);
  const allow = ['Read', 'Glob', 'Grep', 'TodoWrite', ...gitRules(GIT_READ), ...bash];
  if (w.spec.write && w.purpose === 'task') allow.push('Edit', 'Write', 'MultiEdit', ...gitRules(['add', 'commit', 'restore', 'mv', 'rm']));
  const deny = [...deniedFiles, ...signIns(), 'Bash(git push:*)', 'Bash(git checkout:*)', 'Bash(git switch:*)', 'Bash(git reset:*)', 'Task', 'Agent'];
  if (leadCfg?.allow_network) allow.push('WebFetch', 'WebSearch');
  else deny.push('WebFetch', 'WebSearch');
  return { allow, deny };
}

type Options = { tickMs?: number; checkMs?: number; mcpUrl: string; notifier?: Notifier | null };

const REMINDER_CHECK_MS = 60_000;
const ACCOUNTS_FOR_MS = 5000;
const ACCOUNTS_AGAIN_MS = 10 * 60_000;
// The API keeps a cached system prompt for an hour after its last use; some of that goes by before the first call.
const CACHE_MINUTES = 55;
const ALERT_AFTER_ERRORS = 3;
// Put before the task of a worker whose worktree is not as it was handed out: the run before was interrupted.
const BEGUN = '（注意：这个任务已经有人做过一部分，中途停了，可能不是同一家的 agent。先用 git log、git status 和 git diff 看清工作区里已有的提交和改动，在它的基础上接着做，不要从头重来。）';
const ALERT_EVERY_HOURS = 6;

// Runtime, model and effort for an agent: the org file wins over the DB so edits apply on the next run.
// After a run: keep the session, give it one last turn (to write a full handoff), or start over.
export function nextRotation(agent: Agent, resumed: boolean, contextTokens: number | undefined, org: Org): 'last' | 'now' | null {
  const limit = org.limits.rotate_context_tokens;
  if (resumed && agent.rotation === 'last') return 'now';
  if (!contextTokens) return null;
  if (contextTokens >= limit) return 'now';
  if (contextTokens >= limit * 0.75) return 'last';
  return null;
}

export function runSettingsOf(agent: Agent, org: Org): { model: string | null; effort: string | null } {
  const a = agent.role === 'director' ? org.director : agent.role === 'archivist' ? org.archivist : org.leads.find((l) => l.name === agent.name);
  return { model: a?.model ?? agent.model, effort: a?.effort ?? null };
}

export class Scheduler {
  private readonly db: Db;
  private readonly runtimes: (runtimeId: string) => Runtime;
  private readonly probing = new Set<string>();
  private lastReminderCheck = 0;
  private readonly opts: Options;
  private readonly running = new Map<number, { projectId: string; abort: AbortController; done: Promise<void> }>();
  private readonly workerRuns = new Map<number, { projectId: string; leadId: number | null; abort: AbortController; done: Promise<void> }>();
  private timer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> | undefined;
  private stopped = false;
  private readonly requeueOnAbort = new Set<number>(); // workers interrupted by a pause or restart
  private draining = false;
  private asked: { at: number; answer: Promise<Record<string, Account | null>> } | undefined; // by accounts()
  private readonly onChange = (c: Change) => {
    if (c.type === 'wake') void this.tick();
  };

  constructor(db: Db, runtimes: (runtimeId: string) => Runtime, opts: Options) {
    this.db = db;
    this.runtimes = runtimes;
    this.opts = opts;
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
    await this.ticking; // it may be about to start somebody
    const interrupted = [...this.running.keys()];
    for (const id of this.workerRuns.keys()) this.requeueOnAbort.add(id);
    for (const r of [...this.running.values(), ...this.workerRuns.values()]) r.abort.abort();
    await Promise.all([...this.running.values(), ...this.workerRuns.values()].map((r) => r.done));
    // Their state is in the DB; queue them so the next start picks up where they stopped.
    for (const agentId of interrupted) await requestWake(this.db, agentId, 'Coordinator 重启：继续被打断的工作');
  }

  // Kills the project's running agents; their state stays in the DB and they are woken again on resume.
  async pauseProject(projectId: string): Promise<void> {
    const runs = [...this.running.entries()].filter(([, r]) => r.projectId === projectId);
    const workers = [...this.workerRuns.entries()].filter(([, r]) => r.projectId === projectId);
    for (const [id] of workers) this.requeueOnAbort.add(id);
    for (const [, r] of [...runs, ...workers]) r.abort.abort();
    await Promise.all([...runs, ...workers].map(([, r]) => r.done));
    for (const [agentId] of runs) await requestWake(this.db, agentId, '暂停后恢复：继续被打断的工作');
  }

  // Somebody leaves the team (already disabled): their turn and their workers stop for good.
  async dismiss(agentId: number): Promise<void> {
    const theirs = [this.running.get(agentId), ...[...this.workerRuns.values()].filter((r) => r.leadId === agentId)].filter((r) => r !== undefined);
    for (const r of theirs) r.abort.abort();
    await Promise.all(theirs.map((r) => r.done));
  }

  // Graceful restart: start nothing new and resolve once every running turn has finished.
  async drain(): Promise<void> {
    this.draining = true;
    emitChange({ projectId: '*', type: 'system' });
    while (this.running.size || this.workerRuns.size)
      await Promise.all([...this.running.values(), ...this.workerRuns.values()].map((r) => r.done));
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
        await answerDecision(this.db, d, defaultAnswer(d), 'ceo', true);
      }
      for (const runtime of await dueProbes(this.db)) if (await this.switchedOn(runtime)) void this.probe(runtime);
      if (Date.now() - this.lastReminderCheck > (this.opts.checkMs ?? REMINDER_CHECK_MS)) {
        this.lastReminderCheck = Date.now();
        await this.remind();
        await this.wakeArchivists();
        // somebody may have signed in or out, or changed the plan: that decides who gets the work
        if (this.asked && Date.now() - this.asked.at > ACCOUNTS_AGAIN_MS) void this.accounts();
      }
      const quota = new Map<string, QuotaRow | undefined>();
      for (const agent of this.draining ? [] : await wokenAgents(this.db)) {
        if (this.running.has(agent.id)) continue;
        const org = loadOrg(agent.project_id);
        const active = [...this.running.values()].filter((r) => r.projectId === agent.project_id).length;
        if (active >= org.limits.max_concurrent_runs) continue;
        if (!quota.has(agent.runtime)) quota.set(agent.runtime, await getQuota(this.db, agent.runtime));
        // Switched off, out of quota, or above the share kept for the CEO: the agent stays queued.
        if (!mayStart(org, agent.runtime, quota.get(agent.runtime))) continue;
        if (this.stopped) return;
        const claimed = await claimAgentForRun(this.db, agent.id);
        if (!claimed) continue;
        const abort = new AbortController();
        const done = this.runAgent(claimed.agent, claimed.reasons, org, abort).finally(() => {
          this.running.delete(agent.id);
          void this.tick();
        });
        this.running.set(agent.id, { projectId: agent.project_id, abort, done });
      }
      if (!this.draining && !this.stopped) await this.startWorkers();
    } catch (e) {
      console.error('[scheduler] tick failed:', e);
    } finally {
      this.ticking = undefined;
    }
  }

  // The archivist reviews in batches: once enough submissions wait, or the oldest has waited long
  // enough, and only if something was submitted since its last run.
  private async wakeArchivists(): Promise<void> {
    for (const p of await listProjects(this.db)) {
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
      const why = size && (await wholeReviewDue(this.db, p.id, size));
      if (size && why) {
        const rev = (await loadMemory(p.id))?.rev;
        await logEvent(this.db, p.id, a.id, 'memory.consolidation', { level: 'T2', rev, why, share: size.share, tokens: size.tokens, budget: size.budget });
        await requestWake(this.db, a.id, `全局整理共同记忆（T2）：${why}。${occupancyLine(size)}。按你的角色说明里「T2 全局整理」一节做`);
        continue;
      }
      if (a.last_run_at && stats.newest && a.last_run_at > stats.newest) continue;
      const old = stats.oldest && Date.now() - new Date(stats.oldest).getTime() > org.archivist.review_after_hours * 3600_000;
      if (stats.count && (stats.count >= org.archivist.review_batch || old)) {
        await requestWake(this.db, a.id, `有 ${stats.count} 条小本子提交等你审阅`);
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
        return [id, account];
      };
      this.asked = { at: Date.now(), answer: Promise.all(listSubscriptions().map((s) => ask(s.id))).then(Object.fromEntries) };
    }
    return this.asked.answer;
  }

  // After a run that failed: a missing sign-in reads differently with every vendor, so ask.
  private async isSignedOut(id: string): Promise<boolean> {
    const account = await this.runtimes(id).account?.().catch(() => null);
    return Boolean(account && !(account.installed && account.loggedIn));
  }

  forgetAccounts(): void {
    this.asked = undefined;
  }

  // Plain questions go to Claude, the only runtime that takes them: on the account of the agent they are
  // for if that is a Claude one, else on the first that is on.
  askFor(agent: Agent): { ask: Ask | undefined; runtime: string } {
    const runtime = accountFor(currentOrg(agent.project_id), 'claude', 'work', agent.runtime);
    return { ask: this.askOn(runtime), runtime };
  }
  askOn(runtime: string): Ask | undefined {
    const it = this.runtimes(runtime);
    return it.ask && ((req) => it.ask!(req));
  }

  // The questions for a whole review are written while the archivist works, so that publishing need not wait.
  private async prepareQuiz(archivist: Agent): Promise<void> {
    const projectId = archivist.project_id;
    try {
      const review = await openReview(this.db, projectId);
      const before = review?.rev && (await loadMemory(projectId, review.rev));
      const { ask } = this.askFor(archivist);
      if (before && ask) await quizFor(projectId, before, ask);
    } catch (e: any) {
      console.error(`[memory] no quiz for ${projectId} yet:`, e?.message ?? e); // publishing tries again
    }
  }

  // Cards the CEO has not answered for a while get a push to the phone.
  private async remind(): Promise<void> {
    if (!this.opts.notifier) return;
    for (const p of await listProjects(this.db)) {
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
    return (await listProjects(this.db)).some((p) => runtimeUse(currentOrg(p.id), runtime) !== 'off');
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

  private async runAgent(agent: Agent, reasons: string[], org: Org, abort: AbortController): Promise<void> {
    const p = paths(agent.project_id);
    const cwd = agent.role === 'director' ? p.repo : agent.role === 'archivist' ? memoryRepo(agent.project_id) : p.worktree(agent.name);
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
        mcpServers: { coord: { type: 'http', url: this.opts.mcpUrl, headers: { Authorization: `Bearer ${agent.token}` }, timeout: MCP_TIMEOUT_MS } },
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
    const rotating = agent.rotation === 'now' && Boolean(agent.session_id);
    const sessionId = roleChanged || rotating || agent.role_hash === null ? null : agent.session_id;
    if (roleChanged) reasons = [...reasons, '你的角色说明更新了，这是新会话：按新的说明工作'];
    if (rotating) reasons = [...reasons, '上个会话的上下文太大了，这是新会话：按交接记录和下面的任务状态接着做'];
    if (agent.rotation === 'last' && sessionId)
      reasons = [
        ...reasons,
        '本会话的上下文快满了：这是它的最后一轮。结束前写一条完整的 handoff（当前任务、做到哪、关键决定及原因、下一步、注意事项），下一轮会换新会话，只靠它接上。',
      ];
    if (rotating) await logEvent(this.db, agent.project_id, agent.id, 'session.rotated', {});
    const [seen, seenRecent] = sessionId ? (agent.memory_rev ?? '').split('.') : [];
    const lastEnd = await lastRunEnd(this.db, agent.id);
    const cached = agent.role_hash === roleHash && lastEnd !== null && Date.now() - lastEnd.getTime() < CACHE_MINUTES * 60_000;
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
    const tasks = sessionId ? [] : await openTasksOf(this.db, agent.id);

    const limit = org.limits.run_timeout_minutes;
    let timedOut = false; // as opposed to a pause or restart, which queue the agent again themselves
    const timeout = setTimeout(() => {
      timedOut = !abort.signal.aborted;
      abort.abort();
    }, limit * 60_000);
    try {
      // The director reads main; keep its checkout current (it never has local changes).
      if (agent.role === 'director') await git(p.repo, 'pull', '--ff-only', '--quiet').catch(() => undefined);
      const moved = agent.role === 'lead' ? await settleBranch(agent.project_id, org, agent.name).catch((e) => void console.error(`[org] could not move ${agent.name}'s branch to main:`, e)) : null;
      if (moved) reasons = [...reasons, moved];

      const outcome = await this.runtimes(agent.runtime).run({
        name: agent.name,
        token: agent.token,
        cwd,
        env: projectEnv(org),
        prompt: renderWake(agent, reasons, { freshSession: !sessionId, handoff, memory, tasks }, org),
        roleFile,
        sessionId,
        mcpConfigPath,
        settingsPath,
        permissionMode: agent.role === 'director' ? 'dontAsk' : 'acceptEdits',
        ...runSettingsOf(agent, org),
        maxTurns: org.limits.max_turns_per_run,
        autocompactTokens: org.limits.autocompact_tokens,
        addDirs: [attachmentsDir(agent.project_id)],
        logPath: join(p.runs, `${runId}-${agent.name}.jsonl`),
        signal: abort.signal,
        onRateLimit: (info) => void recordRateLimit(this.db, agent.runtime, info).catch(() => undefined),
      });
      if (timedOut && outcome.isError) outcome.error = `timed out after ${limit} minutes`;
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
      if (!outcome.isError) await setRotation(this.db, agent.id, nextRotation(agent, Boolean(sessionId), outcome.contextTokens, org));
      // A session that failed on its first turn holds nothing worth resuming.
      await releaseAgent(this.db, agent.id, outcome.isError && !sessionId ? null : outcome.sessionId);
      if (!outcome.isError) await setAgentRevisions(this.db, agent.id, roleHash, view ? `${published.rev}.${view.recentRev}` : null);
      else if (!sessionId) await resetSession(this.db, agent.id);
      if (outcome.sessionLost) {
        await resetSession(this.db, agent.id);
        await requestWake(this.db, agent.id, '会话丢失，已开新会话：按交接记录继续');
      } else if (outcome.limited) {
        // The subscription is out of quota: hold every agent on it and probe until it is back.
        await markLimited(this.db, agent.runtime, outcome.quotaResetAt ?? null);
        await requeueAfterError(this.db, agent.id, reasons, 0);
        await logEvent(this.db, agent.project_id, agent.id, 'run.quota', { resetAt: outcome.quotaResetAt });
      } else if (outcome.hitTurnLimit) {
        await requestWake(this.db, agent.id, '上一轮用完了轮数上限，工作还没做完：接着做');
      } else if (outcome.isError && (timedOut || !abort.signal.aborted)) {
        const note = `上一轮超过 ${limit} 分钟的时限被中止（电脑睡眠的时间也算）：先看看做到哪了，再接着做`;
        await this.retryLater(agent, timedOut ? [...reasons.filter((r) => r !== note), note] : reasons);
        await this.alertIfStuck(agent, outcome.error);
      }
      await logEvent(this.db, agent.project_id, agent.id, 'run.end', { runId, error: outcome.error });
    } catch (e: any) {
      await finishRun(this.db, runId, { status: 'error', error: String(e?.message ?? e) });
      await releaseAgent(this.db, agent.id, null);
      await this.retryLater(agent, reasons);
      await this.alertIfStuck(agent, String(e?.message ?? e));
      console.error(`[scheduler] run ${runId} (${agent.name}) failed:`, e);
    } finally {
      clearTimeout(timeout);
      emitChange({ projectId: agent.project_id, type: 'run', agentId: agent.id });
    }
  }

  // ---- one-shot workers ---------------------------------------------------------

  private async startWorkers(): Promise<void> {
    const runningFor = (leadId: number | null, projectId: string) =>
      [...this.workerRuns.values()].filter((r) => r.leadId === leadId && r.projectId === projectId).length;
    for (const w of await queuedWorkers(this.db)) {
      if (this.workerRuns.has(w.id)) continue;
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
      const cap = lead ? (org.leads.find((l) => l.name === lead.name)?.max_workers ?? 2) : 2;
      if (runningFor(w.lead_id, w.project_id) >= cap) continue;
      if (!mayStart(org, w.runtime, await getQuota(this.db, w.runtime), what)) continue;
      if (!(await claimWorker(this.db, w.id))) continue;
      const abort = new AbortController();
      const done = this.runWorker(w, lead, org, abort).finally(() => {
        this.workerRuns.delete(w.id);
        void this.tick();
      });
      this.workerRuns.set(w.id, { projectId: w.project_id, leadId: w.lead_id, abort, done });
    }
  }

  // Gives a queued worker to the next subscription that can do it. False: there is none that could start now.
  // With `why` the one it has been given to has turned out not to be able to.
  private async moveOn(w: Worker, org: Org, lead: Agent | null, why?: Why): Promise<boolean> {
    if (!w.spec.route || w.spec.route.asked && w.purpose === 'task') return false; // the CEO wanted this one
    const kind = kindOf(w);
    const tried = [...(w.spec.tried ?? []), ...(why ? [{ id: w.runtime, why }] : [])];
    const way = await route(this.db, org, kind, { author: w.spec.author, onlyOthers: w.purpose === 'review', not: tried });
    if (!way.runtime || way.waits || way.runtime === w.runtime) return false;
    const from = w.runtime;
    const settings = w.purpose === 'review' ? reviewSettings(org, way.runtime) : runSettings(way.runtime, w.spec, org.leads.find((l) => l.name === lead?.name));
    Object.assign(w, { runtime: way.runtime, ...settings, spec: { ...w.spec, route: way, tried } });
    await updateWorker(this.db, w.id, { runtime: w.runtime, model: w.model, effort: w.effort, spec: w.spec, status: 'queued' });
    await logEvent(this.db, w.project_id, w.lead_id, 'worker.moved', { worker: w.id, from, to: w.runtime, why: way.skipped.find((s) => s.id === from)?.why ?? null });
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
      // the others have a sandbox, which says itself what it lets through
      writeFileSync(roleFile, kind === 'search' ? renderSearcherRole(org) : renderWorkerRole(org, specOf(vendorOf(w.runtime)).bySettings ? permissions : null));
      writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: {} }));
      const outputSchemaPath = join(dir, 'result.schema.json');
      writeFileSync(outputSchemaPath, JSON.stringify(WORKER_RESULT_JSON_SCHEMA));
      writeFileSync(settingsPath, JSON.stringify({ permissions, autoMemoryEnabled: false }, null, 2));

      const outcome = await this.runtimes(w.runtime).run({
        name,
        kind,
        cwd,
        env: kind === 'search' ? {} : projectEnv(org),
        prompt,
        outputSchemaPath,
        roleFile,
        sessionId: null,
        mcpConfigPath,
        settingsPath,
        deniedPaths: org.denied_paths,
        permissionMode: w.spec.write ? 'acceptEdits' : 'dontAsk',
        model: w.model,
        effort: w.effort,
        maxTurns: org.limits.max_turns_per_run,
        logPath,
        signal: abort.signal,
        onRateLimit: (info) => void recordRateLimit(this.db, w.runtime, info).catch(() => undefined),
      });
      const costs = {
        cost_usd: outcome.costUsd ?? null,
        input_tokens: outcome.inputTokens ?? null,
        output_tokens: outcome.outputTokens ?? null,
      };
      if (outcome.resultText) writeFileSync(finalPath, outcome.resultText, 'utf8');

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
      if (signedOut || none) {
        if (signedOut) noteSignedOut(w.runtime);
        else learn(w.runtime, kind, false);
        const why = signedOut ? 'signed-out' : 'cannot';
        if (await this.moveOn(w, org, lead, why)) return void (await updateWorker(this.db, w.id, costs));
        const tried = [...(w.spec.tried ?? []), { id: w.runtime, why } as const];
        const error = wordsFor(org.language)(`no subscription could do this: ${whyNot(tried, 'en')}`, `没有订阅能做「${KIND[kind]}」：${whyNot(tried)}`);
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
      clearTimeout(timeout);
    }
  }

  // Hands the result on: to the lead's inbox, or onto the deploy card it reviewed.
  private async workerFinished(w: Worker, result: WorkerResult | null, error: string | null): Promise<void> {
    if (w.purpose === 'review' && w.decision_id) {
      const words = wordsFor(currentOrg(w.project_id).language);
      const issues = result?.issues.length ? `\n${result.issues.map((i) => `- ${i}`).join('\n')}` : '';
      const text = result
        ? `\n\n${words(`**Review by ${nameOf(w.runtime)}:** `, `**交叉审查（${nameOf(w.runtime)}）**：`)}${result.summary}${issues}`
        : `\n\n${words(`**The review was not finished** (${nameOf(w.runtime)}): `, `**交叉审查没有完成**（${nameOf(w.runtime)}）：`)}${(error ?? '').slice(0, 300)}`;
      await appendDecisionContext(this.db, w.decision_id, text, reviewUnderWay(words, nameOf(w.runtime)));
      const director = await getDirector(this.db, w.project_id);
      await sendMessage(this.db, {
        projectId: w.project_id,
        from: null,
        to: director.id,
        kind: 'system',
        body: `部署卡 #${w.decision_id} 的交叉审查${result ? '已完成，结论已附在卡片上' : '没有完成'}。`,
      });
      return;
    }
    if (!w.lead_id) return;
    const body = result ? resultMessage(w, result) : `Worker #${w.id}「${w.title}」失败了：${(error ?? '').slice(0, 500)}`;
    await sendMessage(this.db, { projectId: w.project_id, from: null, to: w.lead_id, kind: 'report', taskId: w.task_id, body });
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
