import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { ROOT } from '../config.ts';
import { clear } from '../files.ts';
import type { RateLimitInfo } from '../quota.ts';
import { ASK_TIMEOUT_MS, inWords, modelFor, objectIn } from './ask.ts';
import { specOf } from './catalog.ts';
import { elevatedEnv, ownTemp, PROXIES, setupIn, showParents, signIns, type Fence } from './codex-windows.ts';
import { agentEnv, runCli, TOOL_CALL_MS } from './env.ts';
import { commitPaths, historyOf } from './history.ts';
import { skillsIn, type OwnSkill } from './own-skills.ts';
import { cacheEnv, settingsAround, toolsInHome } from './room.ts';
import { onWindows, start, stop } from './start.ts';
import type { Account, AskOutcome, AskRequest, Model, ProbeResult, RunOutcome, RunRequest, Runtime } from './types.ts';

// Drives the OpenAI Codex CLI headless (`codex exec --json`) on the user's ChatGPT login: one-shot workers and
// reviewers, and the agents of the team, whose session goes on over many runs (`codex exec resume`).
// Flags and event shapes checked against codex-cli 0.180.0 (thread.started / turn.started /
// item.completed / turn.completed / error / turn.failed). Older versions: see takenBy(). The events carry no usage windows:
// those come from its app server (readCodexLimits).

const LIMIT_TEXT = /usage limit|rate limit|too many requests|quota|429/i;
const SESSION_ID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
const TOKEN_VAR = 'CASTORES_TOKEN'; // carries the agent's token: a command line can be read by everybody on the machine

// The answer to `account/rateLimits/read`. How many windows there are and how long they run depends
// on the plan (Free, 2026-12-29: a single one of 30 days), so the length decides where a window goes:
// up to a day is the short one, anything longer the long one.
export function parseCodexRateLimits(answer: any): RateLimitInfo | null {
  const rl = answer?.rateLimits;
  const windows = [rl?.primary, rl?.secondary].filter((w) => typeof w?.usedPercent === 'number');
  if (!windows.length) return null;
  const pick = (long: boolean) => {
    const w = windows.find((x) => (x.windowDurationMins ?? 0) > 24 * 60 === long);
    return w && { utilization: w.usedPercent / 100, resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000) : undefined, minutes: w.windowDurationMins };
  };
  const fiveHour = pick(false);
  const sevenDay = pick(true);
  const full = [sevenDay, fiveHour].filter((w) => (w?.utilization ?? 0) >= 1);
  const rejected = full.length > 0 || answer.ordinaryUsageAllowed === false;
  return { status: rejected ? 'rejected' : 'allowed', resetsAt: (full[0] ?? fiveHour ?? sevenDay)?.resetsAt, fiveHour, sevenDay, raw: { plan: rl.planType, primary: rl.primary, secondary: rl.secondary, longMinutes: sevenDay?.minutes } };
}

const LIMITS = 'account/rateLimits/read'; // the account's usage windows
const PLUGINS = 'plugin/installed';
const MODELS = 'model/list';
const CAPABILITIES = 'modelProvider/capabilities/read'; // whether it offers web search and pictures

// Asks codex's own server; the answers come in the order of `methods`, undefined for one it does not know.
// No model is called, so this costs nothing.
function askCodex(bin: string, signIn: Record<string, string>, methods: string[]): Promise<any[]> {
  return new Promise((resolve) => {
    const child = start(bin, ['app-server'], { env: agentEnv(signIn), stdio: ['pipe', 'pipe', 'ignore'] });
    const answers: any[] = methods.map(() => undefined);
    const waiting = new Set(methods.keys());
    const finish = () => {
      clearTimeout(timer);
      stop(child);
      resolve(answers);
    };
    const timer = setTimeout(finish, 15_000);
    const send = (msg: object) => child.stdin!.write(JSON.stringify(msg) + '\n');
    child.on('error', finish);
    child.on('close', finish);
    child.stdin!.on('error', () => undefined);
    createInterface({ input: child.stdout! }).on('line', (line) => {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.id === 1) {
        send({ method: 'initialized' });
        methods.forEach((method, i) => send({ id: i + 2, method, params: {} }));
      }
      if (!waiting.delete(msg.id - 2)) return;
      answers[msg.id - 2] = msg.result;
      if (!waiting.size) finish();
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'castores', version: '0' } } });
  });
}
export const readCodexLimits = async (bin: string, signIn: Record<string, string> = {}): Promise<RateLimitInfo | null> =>
  parseCodexRateLimits((await askCodex(bin, signIn, [LIMITS]))[0]);

// A flag that the installed version does not know ends the run at once: --no-subagents came with 0.179.0, --web-search and
// --effort with 0.180.0. The setting behind it does the same in all of them, but the newer ones advise against it, as if
// it were to go. So each version gets what its own help lists.
const helps = new Map<string, Promise<string>>();
function takenBy(bin: string, signIn: Record<string, string>): Promise<string> {
  const asked = helps.get(bin) ?? runCli(bin, ['exec', '--help'], signIn).then(({ ok, out }) => (ok || helps.delete(bin), out));
  helps.set(bin, asked);
  return asked;
}
const listed = (help: string, flag: string) => new RegExp(`^\\s+(-\\w, )?${flag}\\b`, 'm').test(help);

// For a project without limits, and where its sandbox would keep a run from committing: no sandbox.
const UNLIMITED = ['--sandbox', 'danger-full-access'];

// What a run may touch where a project holds its agents in. Codex's own read-only sandbox stops writing but lets a run
// read the whole disk, our .env and its own login included (tried 2026-12-29). So: nothing but the system's files, the
// installed tools, the worktree and the git data behind it; no network.
const DENIED = ['**/.env', '**/.env.*'];
// Single files of the clone can be opened for a commit in the macOS sandbox. On Windows git then cannot move the branch,
// on Linux it is untried, and work that cannot be committed is lost: held in, codex reviews and answers there, and leaves
// the code to others.
const COMMITS = process.platform === 'darwin';
const NETWORK = ['-c', 'permissions.coordinator.network={enabled=true}'];
const TOOLS = onWindows ? [dirname(realpathSync.native(process.execPath))] : ['/opt/homebrew', '/usr/local', '/home/linuxbrew/.linuxbrew', '/Library/Developer/CommandLineTools'];

export const codexHome = (signIn: Record<string, string> = {}): string => signIn[specOf('codex').homeVar] ?? process.env.CODEX_HOME ?? join(homedir(), '.codex');
// Which of its sandboxes holds on this Windows, by the directory of the account: remembered, asking takes a moment.
const fences = new Map<string, Fence | null>();
const ONE_ACCOUNT = 'Before Windows 11 24H2, Codex works with one account only';
const NO_FENCE = 'Nothing on this Windows keeps Codex to the project yet';
const SETUP = `npm --prefix "${ROOT}" run codex:sandbox`; // works in any folder
const ELEVATED = 'windows.sandbox="elevated"';

// `fence`: on Windows, see codex-windows.ts.
export function codexPermissions(write: boolean, denied: string[], readable: string[], writable: string[] = [], kept: string[] = [], fence: Fence | null = null, shut: string[] = []): string[] {
  const toml = (o: Record<string, string>) => `{${Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}=${v.startsWith('{') ? v : JSON.stringify(v)}`).join(',')}}`;
  const inside = Object.fromEntries([['.', write ? 'write' : 'read'], ...denied.map((p) => [p, 'deny'])]);
  const filesystem = { [fence === 'elevated' ? ':root' : ':minimal']: 'read', ...Object.fromEntries([...shut.map((p) => [p, 'deny']), ...readable.map((p) => [p, 'read']), ...writable.map((p) => [p, 'write']), ...kept.map((p) => [p, 'read'])]), ':workspace_roots': toml(inside) };
  return ['-c', 'default_permissions="coordinator"', '-c', `permissions.coordinator.filesystem=${toml(filesystem)}`, ...(fence ? ['-c', `windows.sandbox="${fence}"`] : [])];
}

// Its events do not say when they happened; the log does (test-runs.ts).
const timed = (line: string): string => (/^\{"/.test(line) ? `{"at":"${new Date().toISOString()}",${line.slice(1)}` : line);

// Reads one JSONL event; returns what it tells us.
export function readCodexEvent(ev: any): {
  threadId?: string;
  message?: string;
  usage?: { input?: number; output?: number };
  error?: string;
} {
  const out: ReturnType<typeof readCodexEvent> = {};
  if (ev.thread_id) out.threadId = ev.thread_id;
  const item = ev.item ?? ev.msg;
  if (ev.type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string') out.message = item.text;
  if (ev.type === 'turn.completed' && ev.usage) {
    out.usage = { input: ev.usage.input_tokens, output: ev.usage.output_tokens }; // cached ones are part of input_tokens
  }
  if (ev.type === 'turn.failed') out.error = ev.error?.message ?? 'turn failed';
  if (ev.type === 'error') out.error = ev.message ?? 'error';
  return out;
}

export class CodexRuntime implements Runtime {
  private readonly bin: string;
  private readonly signIn: Record<string, string>; // which account: see accountEnv()

  constructor(bin: string, signIn: Record<string, string> = {}) {
    this.bin = bin;
    this.signIn = signIn;
  }

  // Isolated: none of the user's own config, MCP servers or connected apps (login still comes from CODEX_HOME), no
  // nested subagents; the final message can be held to a JSON schema. Only an agent of the team, which has a token,
  // gets a saved session and the coordinator's tools.
  private args(req: Pick<RunRequest, 'cwd' | 'model' | 'effort'> & Partial<RunRequest>, permissions: string[], help: string): string[] {
    const { model, effort, sessionId } = req;
    const free = permissions === UNLIMITED;
    const online = free || req.access === 'project' || req.kind === 'search';
    const args = ['exec'];
    const say = (flag: string, value: string, setting: string) => args.push(...(listed(help, flag) ? [flag, value] : ['-c', `${setting}=${JSON.stringify(value)}`]));
    if (req.images?.length) args.push('-i', ...req.images); // takes all that follows up to the next flag, so never last
    args.push('--json');
    if (!req.token) args.push('--ephemeral');
    args.push('--ignore-user-config');
    if (!listed(help, '--no-subagents')) args.push('-c', 'agents.enabled=false');
    else if (!sessionId) args.push('--no-subagents'); // a session keeps it, and codex refuses to be told again
    args.push('--skip-git-repo-check', '-C', req.cwd);
    for (const f of ['apps', 'browser_use', 'computer_use']) args.push('--disable', f);
    say('--web-search', online ? 'live' : 'disabled', 'web_search'); // done by the vendor: this says nothing of the commands of a run
    if (req.kind === 'search' && req.access !== 'full') args.push('--disable', 'shell_tool'); // whoever is there to read web pages runs nothing
    if (req.skillsOff?.length && req.kind !== 'image') args.push('-c', `skills.config=[${req.skillsOff.map((s) => `{name=${JSON.stringify(s)},enabled=false}`).join(',')}]`); // how to draw is in one of them
    args.push('-c', 'project_doc_fallback_filenames=["CLAUDE.md"]'); // the project's rules, which Claude Code loads by itself
    args.push(...permissions); // not together with --sandbox, which would win over them
    args.push('-c', 'approval_policy="never"'); // nobody is there to approve: never ask
    if (req.token) {
      const coord = `url=${JSON.stringify(req.toolsUrl)},bearer_token_env_var="${TOKEN_VAR}",default_tools_approval_mode="approve",tool_timeout_sec=${TOOL_CALL_MS / 1000},required=true`;
      args.push('-c', `mcp_servers.coord={${coord}}`);
    }
    const without = [...(req.token ? [TOKEN_VAR] : []), ...(permissions.includes(ELEVATED) ? PROXIES : [])]; // what the commands of a run do without
    if (without.length) args.push('-c', `shell_environment_policy.filters={${without.map((k) => `"${k}"="exclude"`).join(',')}}`);
    if (req.token && req.autocompactTokens) args.push('-c', `model_auto_compact_token_limit=${req.autocompactTokens}`);
    if (model) args.push('-m', model);
    if (effort) say('--effort', effort, 'model_reasoning_effort');
    if (req.outputSchemaPath) args.push('--output-schema', req.outputSchemaPath);
    if (sessionId) args.push('resume', sessionId); // takes the flags before it, too
    args.push('-'); // prompt from stdin
    return args;
  }

  async run(req: RunRequest): Promise<RunOutcome> {
    // An id of another shape is another vendor's. Codex would take it for a name and begin a session without the role.
    if (req.sessionId && !SESSION_ID.test(req.sessionId)) return { sessionId: null, resultText: null, isError: true, error: `not a codex session: ${req.sessionId}`, sessionLost: true };
    // Codex has no "append to system prompt": role instructions lead the prompt. In a session they lead the first one
    // only and stay in its history; a changed role starts a new session (scheduler). Compacting keeps the latest
    // prompts, about 20,000 tokens of them, and a summary of the rest, so in a long session the role can get lost.
    // That is why contextTokens is the largest context of the run, not the last: one that was compacted counts as
    // full, and the scheduler starts a new session after it.
    const prompt = req.sessionId ? req.prompt : `${readFileSync(req.roleFile, 'utf8')}\n\n---\n\n${req.prompt}`;
    const inside = req.access === 'project' && req.kind !== 'search';
    const open = req.access === 'full' || (inside && !COMMITS);
    const fence = open ? null : await this.fence();
    const free = open || (onWindows && !fence && req.access === 'project'); // a search: it has nothing that runs a command
    if (onWindows && !free && !fence) return { sessionId: req.sessionId, resultText: null, isError: true, error: NO_FENCE };
    const temp = fence === 'elevated' ? ownTemp() : undefined;
    if (temp) for (const d of [req.cwd, temp]) showParents(d);
    const write = req.permissionMode === 'acceptEdits';
    const history = await historyOf(req.cwd);
    const readable = [...TOOLS.filter((d) => existsSync(d)), ...(history ? [history.common] : []), ...settingsAround(req.cwd), ...(req.addDirs ?? [])];
    // what is in its list of skills has to be readable, too
    if (req.kind !== 'search') readable.push(...[this.home('skills'), this.home('plugins', 'cache')].filter((d) => existsSync(d)));
    if (req.token && !write) readable.push(':slash_tmp'); // ':minimal' lets a run write there
    const commits = write && COMMITS && history ? commitPaths(history) : { write: [], keep: [] };
    const scratch = temp ?? (onWindows ? req.env?.TEMP : req.env?.TMPDIR); // a folder of its own among the temporary files
    if (scratch) commits.write.push(scratch);
    const room = inside && !free ? req.room : undefined;
    if (room) {
      mkdirSync(room.cache, { recursive: true });
      readable.push(...room.read, ...toolsInHome());
      commits.write.push(room.cache);
    }
    const permissions = free ? UNLIMITED : [...this.permissions(fence, write, req.deniedPaths ?? DENIED, readable, commits), ...(inside ? NETWORK : [])];
    const args = this.args(req, permissions, await takenBy(this.bin, this.signIn));
    const log = createWriteStream(req.logPath, { flags: 'a' });
    const child = start(this.bin, args, {
      cwd: req.cwd,
      // git gives up on a config it may not read
      env: { ...agentEnv({ ...(room && cacheEnv(room.cache)), ...req.env, ...this.signIn, ...(req.token && { [TOKEN_VAR]: req.token }), ...this.env(fence, temp) }), ...(!free && { GIT_CONFIG_GLOBAL: '/dev/null' }) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin!.end(prompt);
    const kill = () => stop(child);
    req.signal.addEventListener('abort', kill, { once: true });
    if (req.signal.aborted) kill(); // while it was being prepared

    const out: RunOutcome = { sessionId: req.sessionId, resultText: null, isError: false };
    let stderr = '';
    let completed = false;
    let begun = false; // it has said something
    child.stderr!.on('data', (d) => {
      stderr += d;
      log.write(JSON.stringify({ type: 'stderr', text: String(d) }) + '\n');
    });
    createInterface({ input: child.stdout! }).on('line', (line) => {
      log.write(`${timed(line)}\n`);
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      begun = true;
      const r = readCodexEvent(ev);
      if (r.threadId) out.sessionId = r.threadId;
      if (r.message) out.resultText = r.message;
      if (r.usage) {
        out.inputTokens = (out.inputTokens ?? 0) + (r.usage.input ?? 0);
        out.outputTokens = (out.outputTokens ?? 0) + (r.usage.output ?? 0);
        completed = true;
        // A broken connection counts as an error until codex has it back; an agent that finished must not do it all again.
        if (req.token) Object.assign(out, { isError: false, error: undefined });
      }
      if (r.error) {
        out.isError = true;
        out.error = r.error;
      }
    });

    const ended = new Promise<RunOutcome>((resolve) => {
      let settled = false;
      const finish = (o: RunOutcome) => {
        if (settled) return;
        settled = true;
        req.signal.removeEventListener('abort', kill);
        log.end();
        if (temp) try { clear(temp); } catch { /* still held by something: it stays among the temporary files */ }
        resolve(o);
      };
      child.on('error', (e) => finish({ ...out, isError: true, unstarted: true, error: `cannot start ${this.bin}: ${e.message}` }));
      child.on('close', (code) => {
        if (req.signal.aborted) Object.assign(out, { isError: true, error: 'killed (timeout or pause)' });
        else if (code !== 0 && !out.isError) Object.assign(out, { isError: true, error: `exit ${code}: ${stderr.slice(-1500)}` });
        if (out.isError && req.sessionId && /no rollout found/i.test(stderr)) out.sessionLost = true;
        else if (out.isError) out.limited = LIMIT_TEXT.test(`${out.error ?? ''}\n${stderr}`);
        if (out.isError && !begun && !out.limited && !out.sessionLost && !req.signal.aborted) {
          out.unstarted = true;
          helps.delete(this.bin); // it may be another version by now
        }
        finish(out);
      });
    });
    await ended;
    if (req.kind === 'image' && out.sessionId) out.pictures = this.pictures(out.sessionId);
    if (req.token && completed && out.sessionId) Object.assign(out, this.usage(out.sessionId, Boolean(req.sessionId)));
    const limits = await readCodexLimits(this.bin, this.signIn);
    if (limits) req.onRateLimit?.(limits);
    if (out.isError && limits?.status === 'rejected') out.limited = true;
    if (out.limited && limits?.resetsAt) out.quotaResetAt = limits.resetsAt;
    return out;
  }

  private home(...path: string[]): string {
    return join(codexHome(this.signIn), ...path);
  }

  // What the run used, from codex's own record of the session: the events count from the start of the session, and
  // say nothing of the size of the context. Without a record a resumed run has no numbers, rather than wrong ones.
  private usage(session: string, resumed: boolean): Pick<RunOutcome, 'inputTokens' | 'outputTokens' | 'contextTokens' | 'contextWindow'> {
    const none = resumed ? { inputTokens: undefined, outputTokens: undefined } : {};
    try {
      const dir = this.home('sessions');
      const file = readdirSync(dir, { recursive: true, encoding: 'utf8' }).find((f) => f.endsWith(`-${session}.jsonl`));
      const record = file ? readFileSync(join(dir, file), 'utf8') : '';
      const room = Number(record.match(/.*"model_context_window":(\d+)/s)?.[1]) || undefined; // the last one
      const lines = record.split('\n').filter((l) => l.includes('"token_usage_record"'));
      const calls = lines.map((l) => JSON.parse(l)).filter((r) => r.type === 'token_usage_record').map((r) => r.payload);
      const turn = calls.at(-1)?.turn_token_usage;
      if (!turn) return none;
      const sizes = calls.filter((c) => c.turn_id === calls.at(-1).turn_id).map((c) => c.usage.total_tokens);
      return { inputTokens: turn.input_tokens, outputTokens: turn.output_tokens, contextTokens: Math.max(...sizes), ...(room && { contextWindow: room }) };
    } catch {
      return none; // no record, or one of another shape
    }
  }

  // What the run has drawn. Codex keeps it in its own directory, by the id of the run, out of the run's reach.
  private pictures(thread: string): string[] {
    const dir = this.home('generated_images', thread);
    if (!/^[\w-]+$/.test(thread) || !existsSync(dir)) return [];
    const at = (f: string) => statSync(f).mtimeMs;
    return readdirSync(dir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).map((f) => join(dir, f)).sort((a, b) => at(a) - at(b));
  }

  private permissions(fence: Fence | null, write: boolean, denied: string[], readable: string[], commits: { write: string[]; keep: string[] } = { write: [], keep: [] }): string[] {
    return codexPermissions(write, denied, readable, commits.write, commits.keep, fence, fence === 'elevated' ? signIns(this.home()) : []);
  }

  private env(fence: Fence | null, temp?: string): Record<string, string> {
    return fence === 'elevated' ? elevatedEnv(this.home(), temp) : {};
  }

  // What holds the commands of a run on this Windows; null where nothing does, and elsewhere, where codex knows itself.
  private async fence(again = false): Promise<Fence | null> {
    if (!onWindows) return null;
    const home = this.home();
    const known = fences.get(home);
    if (known !== undefined && !(again && known !== 'mxc')) return known;
    const holds = async (fence: Fence) =>
      (await runCli(this.bin, ['sandbox', ...this.permissions(fence, false, [], []), '-P', 'coordinator', '--', 'cmd.exe', '/d', '/c', 'exit 0'], { ...this.signIn, ...this.env(fence) })).ok;
    // the second is not even tried before it has been set up: it would ask for an administrator, and wait
    const fence = (await holds('mxc')) ? 'mxc' : setupIn(home) && (await holds('elevated')) ? 'elevated' : null;
    fences.set(home, fence);
    return fence;
  }

  async account(): Promise<Account> {
    const [login, [limits, offers], fence] = await Promise.all([runCli(this.bin, ['login', 'status'], this.signIn), askCodex(this.bin, this.signIn, [LIMITS, CAPABILITIES]), this.fence(true)]);
    const info = parseCodexRateLimits(limits);
    const can = { code: true, review: true, research: true, search: offers?.webSearch, image: offers?.imageGeneration };
    // a second setup would take the first one's away
    const held: Account['held'] = { listed: true, ...(!onWindows || fence ? { can: { code: COMMITS } } : this.home() === codexHome() ? { trouble: NO_FENCE, fix: SETUP } : { trouble: ONE_ACCOUNT }) };
    return { installed: login.installed, loggedIn: login.ok, plan: (info?.raw as any)?.plan ?? null, info: info ?? undefined, can, standing: true, sees: true, held };
  }

  async models(): Promise<Model[]> {
    const [offered] = await askCodex(this.bin, this.signIn, [MODELS]);
    if (!offered?.data) throw new Error('it does not say which models it has');
    return offered.data.filter((m: any) => !m.hidden).map((m: any) => ({ id: String(m.id), is: String(m.model ?? m.id), label: String(m.displayName ?? m.id), effort: m.defaultReasoningEffort ?? null, usual: Boolean(m.isDefault) }));
  }

  // A run leaves the user's config aside, and with it the plugins that are listed there. What remains are the skills in
  // the tool's own folder and the plugins that come with the account.
  async skills(): Promise<OwnSkill[]> {
    const [installed] = await askCodex(this.bin, this.signIn, [PLUGINS]);
    if (!installed) throw new Error('it does not say which plugins it has');
    const plugins = (installed.marketplaces ?? []).filter((m: any) => !m.path).flatMap((m: any) => (m.plugins ?? []).filter((p: any) => p.installed && p.enabled).map((p: any) => [String(m.name), String(p.name)]));
    const ofPlugins = plugins.map(([market, plugin]: string[]) => {
      const dir = this.home('plugins', 'cache', market, plugin);
      const versions = existsSync(dir) ? readdirSync(dir).filter((d) => !d.startsWith('.')).map((d) => join(dir, d)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs) : [];
      return versions.length ? skillsIn(join(versions[0], 'skills'), 'account', `${plugin}:`) : [];
    });
    return (await Promise.all([skillsIn(this.home('skills', '.system'), 'vendor'), skillsIn(this.home('skills'), 'user'), ...ofPlugins])).flat();
  }

  async probe(): Promise<ProbeResult> {
    const info = (await readCodexLimits(this.bin, this.signIn)) ?? undefined;
    if (info?.status === 'rejected') return { ok: false, error: 'usage limit reached', info, resetAt: info.resetsAt ?? null };
    const { error } = await this.once('Reply with the single word ok.', { model: specOf('codex').probeModel || null, ms: 120_000 });
    return { ok: !error, error, info, resetAt: error ? (info?.resetsAt ?? null) : null };
  }

  // Codex can hold the last message to a schema, but takes only some of what a schema may say: so it goes along in words.
  async ask(req: AskRequest): Promise<AskOutcome> {
    const { text, error } = await this.once(inWords(req), { model: modelFor('codex', req.size), ms: ASK_TIMEOUT_MS });
    const data = error ? null : objectIn(text);
    return { data, error: data ? undefined : (error ?? `no answer: ${text.slice(0, 300)}`), costUsd: 0 };
  }

  // One prompt and its answer, with nothing to run a command with.
  private async once(prompt: string, { model, ms }: { model: string | null; ms: number }): Promise<{ text: string; error?: string }> {
    const fence = await this.fence();
    const permissions = onWindows && !fence ? UNLIMITED : this.permissions(fence, false, DENIED, []);
    const args = this.args({ cwd: tmpdir(), model, effort: null }, ['--disable', 'shell_tool', ...permissions], await takenBy(this.bin, this.signIn));
    return new Promise((resolve) => {
      const child = start(this.bin, args, { env: agentEnv({ ...this.signIn, ...this.env(fence) }), stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdin!.end(prompt);
      let [text, error, stderr, completed] = ['', '', '', false];
      createInterface({ input: child.stdout! }).on('line', (line) => {
        try {
          const r = readCodexEvent(JSON.parse(line));
          if (r.message) text = r.message;
          if (r.error) error = r.error;
          if (r.usage) completed = true; // what went wrong before that was a connection that came back
        } catch {
          // not JSON
        }
      });
      child.stderr!.on('data', (d) => (stderr = (stderr + d).slice(-500)));
      const timer = setTimeout(() => stop(child), ms);
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve({ text: '', error: e.message });
      });
      child.on('close', () => {
        clearTimeout(timer);
        resolve(completed && text ? { text } : { text, error: error || stderr.trim() || 'no reply' });
      });
    });
  }
}
