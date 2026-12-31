import { createWriteStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'cross-spawn';
import type { RateLimitInfo } from '../quota.ts';
import { specOf } from './catalog.ts';
import { agentEnv, runCli } from './env.ts';
import { commitPaths, historyOf } from './history.ts';
import type { Account, ProbeResult, RunOutcome, RunRequest, Runtime } from './types.ts';

// Drives the OpenAI Codex CLI headless (`codex exec --json`) on the user's ChatGPT login.
// Used for one-shot workers and reviewers, so no session resume.
// Flags and event shapes checked against codex-cli 0.180.0 (thread.started / turn.started /
// item.completed / turn.completed / error / turn.failed). The events carry no usage windows:
// those come from its app server (readCodexLimits).

const LIMIT_TEXT = /usage limit|rate limit|too many requests|quota|429/i;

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
const CAPABILITIES = 'modelProvider/capabilities/read'; // whether it offers web search and pictures

// Asks codex's own server; the answers come in the order of `methods`, undefined for one it does not know.
// No model is called, so this costs nothing.
function askCodex(bin: string, signIn: Record<string, string>, methods: string[]): Promise<any[]> {
  return new Promise((resolve) => {
    const child = spawn(bin, ['app-server'], { env: agentEnv(signIn), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const answers: any[] = methods.map(() => undefined);
    const waiting = new Set(methods.keys());
    const finish = () => {
      clearTimeout(timer);
      child.kill();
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

// What a run may touch. Codex's own read-only sandbox stops writing but lets a run read the whole
// disk, our .env and its own login included (tried 2026-12-29). So: nothing but the system's files,
// the installed tools, the worktree and the git data behind it; no network.
const DENIED = ['**/.env', '**/.env.*'];
// Single files of the clone can be opened for a commit in the macOS sandbox. Elsewhere that is untried, and work that
// cannot be committed is lost: there codex reviews and answers, and leaves the code to others.
const COMMITS = process.platform === 'darwin';
const TOOLS = ['/opt/homebrew', '/usr/local', '/home/linuxbrew/.linuxbrew', '/Library/Developer/CommandLineTools'];

export function codexPermissions(write: boolean, denied: string[], readable: string[], writable: string[] = [], kept: string[] = []): string[] {
  const toml = (o: Record<string, string>) => `{${Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}=${v.startsWith('{') ? v : JSON.stringify(v)}`).join(',')}}`;
  const inside = Object.fromEntries([['.', write ? 'write' : 'read'], ...denied.map((p) => [p, 'deny'])]);
  const filesystem = { ':minimal': 'read', ...Object.fromEntries([...readable.map((p) => [p, 'read']), ...writable.map((p) => [p, 'write']), ...kept.map((p) => [p, 'read'])]), ':workspace_roots': toml(inside) };
  return ['-c', 'default_permissions="coordinator"', '-c', `permissions.coordinator.filesystem=${toml(filesystem)}`];
}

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

  // One-shot and isolated: no saved session, none of the user's own config or connected apps (login
  // still comes from CODEX_HOME), no nested subagents; the final message can be held to a JSON schema.
  private args(cwd: string, permissions: string[], model: string | null, effort: string | null, outputSchema?: string, online = false): string[] {
    const args = ['exec', '--json', '--ephemeral', '--ignore-user-config', '--no-subagents', '--skip-git-repo-check', '-C', cwd];
    for (const f of ['apps', 'browser_use', 'computer_use']) args.push('--disable', f);
    args.push('--web-search', online ? 'live' : 'disabled'); // done by the vendor: the commands of a run stay without a network
    if (online) args.push('--disable', 'shell_tool'); // whoever reads web pages runs nothing
    args.push('-c', 'project_doc_fallback_filenames=["CLAUDE.md"]'); // the project's rules, which Claude Code loads by itself
    args.push(...permissions); // not together with --sandbox, which would win over them
    args.push('-c', 'approval_policy="never"'); // nobody is there to approve: never ask
    if (model) args.push('-m', model);
    if (effort) args.push('--effort', effort);
    if (outputSchema) args.push('--output-schema', outputSchema);
    args.push('-'); // prompt from stdin
    return args;
  }

  async run(req: RunRequest): Promise<RunOutcome> {
    // codex has no "append to system prompt": role instructions lead the prompt
    const prompt = `${readFileSync(req.roleFile, 'utf8')}\n\n---\n\n${req.prompt}`;
    const write = req.permissionMode === 'acceptEdits';
    const history = await historyOf(req.cwd);
    const readable = [...TOOLS.filter((d) => existsSync(d)), ...(history ? [history.common] : []), ...(req.addDirs ?? [])];
    const commits = write && COMMITS && history ? commitPaths(history) : { write: [], keep: [] };
    const permissions = codexPermissions(write, req.deniedPaths ?? DENIED, readable, commits.write, commits.keep);
    const log = createWriteStream(req.logPath, { flags: 'a' });
    const child = spawn(this.bin, this.args(req.cwd, permissions, req.model, req.effort, req.outputSchemaPath, req.kind === 'search'), {
      cwd: req.cwd,
      env: { ...agentEnv({ ...req.env, ...this.signIn }), GIT_CONFIG_GLOBAL: '/dev/null' }, // git gives up on a config it may not read
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdin!.end(prompt);
    const kill = () => {
      if (child.pid === undefined || child.exitCode !== null) return;
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
      else child.kill('SIGTERM');
    };
    req.signal.addEventListener('abort', kill, { once: true });

    const out: RunOutcome = { sessionId: null, resultText: null, isError: false };
    let stderr = '';
    child.stderr!.on('data', (d) => {
      stderr += d;
      log.write(JSON.stringify({ type: 'stderr', text: String(d) }) + '\n');
    });
    createInterface({ input: child.stdout! }).on('line', (line) => {
      log.write(line + '\n');
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      const r = readCodexEvent(ev);
      if (r.threadId) out.sessionId = r.threadId;
      if (r.message) out.resultText = r.message;
      if (r.usage) {
        out.inputTokens = (out.inputTokens ?? 0) + (r.usage.input ?? 0);
        out.outputTokens = (out.outputTokens ?? 0) + (r.usage.output ?? 0);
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
        resolve(o);
      };
      child.on('error', (e) => finish({ ...out, isError: true, error: `cannot start ${this.bin}: ${e.message}` }));
      child.on('close', (code) => {
        if (req.signal.aborted) Object.assign(out, { isError: true, error: 'killed (timeout or pause)' });
        else if (code !== 0 && !out.isError) Object.assign(out, { isError: true, error: `exit ${code}: ${stderr.slice(-1500)}` });
        if (out.isError) out.limited = LIMIT_TEXT.test(`${out.error ?? ''}\n${stderr}`);
        finish(out);
      });
    });
    await ended;
    if (req.kind === 'image' && out.sessionId) out.pictures = this.pictures(out.sessionId);
    const limits = await readCodexLimits(this.bin, this.signIn);
    if (limits) req.onRateLimit?.(limits);
    if (out.isError && limits?.status === 'rejected') out.limited = true;
    if (out.limited && limits?.resetsAt) out.quotaResetAt = limits.resetsAt;
    return out;
  }

  // What the run has drawn. Codex keeps it in its own directory, by the id of the run, out of the run's reach.
  private pictures(thread: string): string[] {
    const dir = join(this.signIn[specOf('codex').homeVar] ?? process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'generated_images', thread);
    if (!/^[\w-]+$/.test(thread) || !existsSync(dir)) return [];
    const at = (f: string) => statSync(f).mtimeMs;
    return readdirSync(dir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).map((f) => join(dir, f)).sort((a, b) => at(a) - at(b));
  }

  async account(): Promise<Account> {
    const [login, [limits, offers]] = await Promise.all([runCli(this.bin, ['login', 'status'], this.signIn), askCodex(this.bin, this.signIn, [LIMITS, CAPABILITIES])]);
    const info = parseCodexRateLimits(limits);
    const can = { code: COMMITS, review: true, research: true, search: offers?.webSearch, image: offers?.imageGeneration };
    return { installed: login.installed, loggedIn: login.ok, plan: (info?.raw as any)?.plan ?? null, info: info ?? undefined, can };
  }

  async probe(): Promise<ProbeResult> {
    const info = (await readCodexLimits(this.bin, this.signIn)) ?? undefined;
    if (info?.status === 'rejected') return { ok: false, error: 'usage limit reached', info, resetAt: info.resetsAt ?? null };
    const model = specOf('codex').probeModel || null;
    return new Promise((resolve) => {
      const child = spawn(this.bin, this.args(tmpdir(), codexPermissions(false, DENIED, []), model, null), { env: agentEnv(this.signIn), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      child.stdin!.end('Reply with the single word ok.');
      let message = '';
      let error = '';
      createInterface({ input: child.stdout! }).on('line', (line) => {
        try {
          const r = readCodexEvent(JSON.parse(line));
          if (r.message) message = r.message;
          if (r.error) error = r.error;
        } catch {
          // not JSON
        }
      });
      child.stderr!.on('data', (d) => (error ||= String(d).slice(0, 300)));
      const timer = setTimeout(() => child.kill(), 120_000);
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve({ ok: false, error: e.message });
      });
      child.on('close', () => {
        clearTimeout(timer);
        const ok = Boolean(message) && !error;
        resolve({ ok, error: ok ? undefined : error || 'no reply', info, resetAt: ok ? null : (info?.resetsAt ?? null) });
      });
    });
  }
}
