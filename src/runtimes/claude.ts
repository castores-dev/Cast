import { createWriteStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { RateLimitInfo } from '../quota.ts';
import { ASK_TIMEOUT_MS, modelFor } from './ask.ts';
import { specOf } from './catalog.ts';
import { elsewhere, LIMITED_THERE, modelThere, SIGNED_OUT_THERE, TRIES, type Elsewhere } from './claude-elsewhere.ts';
import { CLAUDE_LIMIT_TEXT, claudeLimitResetAt, parseClaudeRateLimit } from './claude-limits.ts';
import { agentEnv, runCli } from './env.ts';
import type { OwnSkill } from './own-skills.ts';
import { cacheEnv, toolsInHome } from './room.ts';
import { onWindows, start, stop } from './start.ts';
import type { Account, AskOutcome, AskRequest, Model, ProbeResult, RunOutcome, RunRequest, Runtime } from './types.ts';

const TALK_TIMEOUT_MS = 30_000;

// Without limits nothing is asked and nothing refused. As root Claude Code does not offer that: there the settings name
// every tool (scheduler.ts).
const UNLIMITED = process.getuid?.() === 0 ? 'dontAsk' : 'bypassPermissions';

const noTools = (): string => {
  const mcp = join(tmpdir(), 'coord-probe-mcp.json');
  writeFileSync(mcp, '{"mcpServers":{}}');
  return mcp;
};

// What there is to call has the descriptions, what fills the context says which of it an agent is told about and where
// that comes from.
export function readClaudeSkills(commands: any, usage: any): OwnSkill[] | undefined {
  if (!Array.isArray(usage?.skills?.skillFrontmatter)) return;
  const said = new Map<string, string>((commands?.commands ?? []).map((c: any) => [String(c.name), String(c.description ?? '').slice(0, -String(c.descriptionEnding ?? '').length || undefined)]));
  const origins: Record<string, OwnSkill['origin']> = { 'built-in': 'vendor', bundled: 'vendor', syncedSkills: 'account', userSettings: 'user', plugin: 'user' };
  return usage.skills.skillFrontmatter
    .filter((s: any) => origins[s.source])
    .map((s: any) => ({
      name: String(s.name),
      description: (said.get(s.name) ?? [...said].find(([n]) => n.endsWith(`:${s.name}`))?.[1] ?? '').trim(),
      origin: origins[s.source],
      path: s.path ? String(s.path) : null,
      ...(Number.isInteger(s.tokens) && { tokens: s.tokens }),
    }));
}

// Its sandbox gives commands a temporary folder that all runs share, unless it is told of another one, with a short path.
const ownTemp = (dir?: string): Record<string, string> => (dir && !onWindows ? { CLAUDE_CODE_TMPDIR: dir } : {});

// What keeps the commands of a run to its project (tried 2027-01-01 with 2.1.358): Claude Code's own sandbox. macOS
// brings along what it needs; on Linux it is bubblewrap and socat, and without them commands run as they are. There is
// none on Windows: what holds there are the rules for Claude Code's own tools for files (scheduler.ts).
const boxed = ({ cache, read }: NonNullable<RunRequest['room']>) => ({
  enabled: true,
  allowUnsandboxedCommands: false,
  autoAllowBashIfSandboxed: true,
  network: { allowedDomains: ['*'], allowLocalBinding: true },
  filesystem: { allowRead: [cache, ...read, ...toolsInHome()], allowWrite: [cache] },
});

// Drives the Claude Code CLI in headless mode (`claude -p`), so it runs on the user's
// subscription login. One call = one turn of a long-lived agent; the session is resumed by id.
export class ClaudeCodeRuntime implements Runtime {
  private readonly bin: string;
  private readonly signIn: Record<string, string>; // which account: see accountEnv()

  constructor(bin: string, signIn: Record<string, string> = {}) {
    this.bin = bin;
    this.signIn = signIn;
  }

  // What a call is started with. Cast's own models are named as Claude Code names them: `model` is what to ask for here.
  private setup(extra: Record<string, string> = {}): { env: NodeJS.ProcessEnv; there: Elsewhere | null; model: (name: string) => string } {
    const env = agentEnv({ ...extra, ...this.signIn });
    const there = elsewhere(env);
    return { env: there ? { ...env, ...TRIES } : env, there, model: (name) => (there ? modelThere(name, there) : name) };
  }

  run(req: RunRequest): Promise<RunOutcome> {
    const box = req.access === 'project' && req.room && !onWindows ? req.room : null;
    if (req.skillsOff?.length || box) {
      const settings = JSON.parse(readFileSync(req.settingsPath, 'utf8'));
      if (req.skillsOff?.length) settings.skillOverrides = Object.fromEntries(req.skillsOff.map((s) => [s, 'off']));
      if (box) Object.assign(settings, { permissions: { ...settings.permissions, blockReadsOutsideWorkingDirectories: true }, sandbox: boxed(box) });
      writeFileSync(req.settingsPath, JSON.stringify(settings, null, 2));
    }
    if (box) mkdirSync(box.cache, { recursive: true });
    const { env, there, model } = this.setup({ ...(box && { ...cacheEnv(box.cache), NODE_USE_ENV_PROXY: '1' }), ...ownTemp(req.env?.TMPDIR), ...req.env }); // the way out is a proxy
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--mcp-config', req.mcpConfigPath,
      '--strict-mcp-config',
      '--settings', req.settingsPath,
      '--permission-mode', req.access === 'full' ? UNLIMITED : req.permissionMode,
      // Nobody is there to answer prompts: anything the settings do not pre-approve is denied.
      '--permission-prompts', 'none',
      '--max-turns', String(req.maxTurns),
      '--append-system-prompt-file', req.roleFile,
    ];
    if (req.model) args.push('--model', model(req.model));
    if (req.effort) args.push('--effort', req.effort);
    for (const dir of req.addDirs ?? []) args.push('--add-dir', dir);
    if (req.autocompactTokens) args.push('--autocompact', String(req.autocompactTokens));
    if (req.sessionId) args.push('--resume', req.sessionId);
    if (req.kind === 'search' && req.access !== 'full') args.push('--tools', 'WebSearch,WebFetch'); // nothing else is there, whatever a page says

    const log = createWriteStream(req.logPath, { flags: 'a' });
    const child = start(this.bin, args, { cwd: req.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin!.end(req.prompt);

    const kill = () => stop(child);
    req.signal.addEventListener('abort', kill, { once: true });
    if (req.signal.aborted) kill(); // while it was being prepared

    const out: RunOutcome = { sessionId: req.sessionId, resultText: null, isError: false };
    let stderr = '';
    let begun = false; // it has said something
    let rateLimit: RateLimitInfo | null = null;
    child.stderr!.on('data', (d) => {
      stderr += d;
      log.write(JSON.stringify({ type: 'stderr', text: String(d) }) + '\n');
    });

    const lines = createInterface({ input: child.stdout! });
    lines.on('line', (line) => {
      log.write(line + '\n');
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.session_id) out.sessionId = ev.session_id;
      begun = true;
      if (ev.type === 'system' && ev.subtype === 'init' && ev.model) out.model = String(ev.model);
      const callUsage = ev.type === 'assistant' ? ev.message?.usage : null;
      if (callUsage) {
        const ctx = (callUsage.input_tokens ?? 0) + (callUsage.cache_read_input_tokens ?? 0) + (callUsage.cache_creation_input_tokens ?? 0);
        out.contextTokens = Math.max(out.contextTokens ?? 0, ctx);
      }
      if (ev.type === 'rate_limit_event') {
        rateLimit = parseClaudeRateLimit(ev.rate_limit_info);
        if (rateLimit) req.onRateLimit?.(rateLimit);
      }
      if (ev.type === 'result') {
        out.resultText = ev.result ?? null;
        out.hitTurnLimit = ev.subtype === 'error_max_turns';
        out.isError = !out.hitTurnLimit && (Boolean(ev.is_error) || ev.subtype !== 'success');
        if (out.isError) out.error = ev.is_error && ev.result ? String(ev.result) : (ev.subtype ?? 'error');
        if (!there) out.costUsd = ev.total_cost_usd; // it reckons with the prices of Claude
        const u = ev.usage ?? {};
        out.inputTokens =
          (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        out.outputTokens = u.output_tokens;
        const room = Object.values<any>(ev.modelUsage ?? {}).map((m) => m?.contextWindow).filter((n) => n > 0);
        if (!there && room.length) out.contextWindow = Math.min(...room); // it does not know the other models
      }
    });

    return new Promise((resolve) => {
      let settled = false;
      child.on('error', (e) => {
        if (settled) return;
        settled = true;
        req.signal.removeEventListener('abort', kill);
        log.end();
        resolve({ ...out, isError: true, unstarted: true, error: `cannot start ${this.bin}: ${e.message}` });
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        req.signal.removeEventListener('abort', kill);
        log.end();
        if (req.signal.aborted) {
          out.isError = true;
          out.error = 'killed (timeout or pause)';
        } else if (code !== 0 && !out.error) {
          out.isError = true;
          out.error = `exit ${code}: ${stderr.slice(-1500)}`;
        }
        if (req.sessionId && /no conversation found|session.*not found/i.test(stderr)) out.sessionLost = true;
        if (out.isError) {
          const text = `${out.error ?? ''}
${stderr}`;
          out.signedOut = Boolean(there) && SIGNED_OUT_THERE.test(out.error ?? '');
          out.limited = !out.signedOut && (CLAUDE_LIMIT_TEXT.test(text) || rateLimit?.status === 'rejected' || (there !== null && LIMITED_THERE.test(out.error ?? '')));
          const resetAt = claudeLimitResetAt(text) ?? (out.limited ? rateLimit?.resetsAt : undefined);
          if (resetAt) out.quotaResetAt = resetAt;
          out.unstarted = !begun && !out.limited && !out.signedOut && !out.sessionLost && !req.signal.aborted;
        }
        resolve(out);
      });
    });
  }

  // `claude auth status` answers in JSON; only whether it is signed in and the plan are taken from it.
  async account(): Promise<Account> {
    const { installed, ok, out } = await runCli(this.bin, ['auth', 'status'], this.signIn);
    let status: any = null;
    try {
      status = JSON.parse(out);
    } catch {
      // an older CLI answers in words: its exit code has to do
    }
    const { there } = this.setup();
    // the search is done by Anthropic's servers; elsewhere it may come back empty without a word
    return { installed, loggedIn: status?.loggedIn ?? ok, plan: status?.subscriptionType ?? null, ...(there && { at: there.host }), can: { code: true, review: true, research: true, search: !there, image: false } };
  }

  async skills(): Promise<OwnSkill[]> {
    return this.talk(async (ask) => {
      const list = readClaudeSkills(await ask({ subtype: 'initialize' }), await ask({ subtype: 'get_context_usage' }));
      if (!list) throw new Error('it does not say which skills it has');
      return list;
    });
  }

  async models(): Promise<Model[]> {
    return this.talk(async (ask) => {
      const offered: any[] = (await ask({ subtype: 'initialize' }))?.models ?? [];
      const usual = offered.find((m) => m.value === 'default')?.resolvedModel;
      const list: Model[] = [];
      for (const m of offered.filter((x) => x.value !== 'default')) {
        await ask({ subtype: 'set_model', model: m.value });
        const effort = (await ask({ subtype: 'get_settings' }))?.applied?.effort ?? null;
        const is = String(m.resolvedModel ?? m.value);
        list.push({ id: String(m.value), is, label: String(m.displayName ?? m.value), effort, usual: is === usual && !list.some((x) => x.usual), ...(m.overflow && { old: true }) });
      }
      return list;
    });
  }

  // Asks what the terminal asks it when it opens: no model is called.
  private talk<T>(what: (ask: (request: object) => Promise<any>) => Promise<T>): Promise<T> {
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--mcp-config', noTools(), '--strict-mcp-config'];
    const child = start(this.bin, args, { cwd: tmpdir(), env: agentEnv(this.signIn), stdio: ['pipe', 'pipe', 'ignore'] });
    const waiting = new Map<string, (answer: any) => void>();
    const gone = new Promise<never>((_, reject) => {
      const end = () => reject(new Error('it did not answer'));
      const timer = setTimeout(end, TALK_TIMEOUT_MS);
      child.on('error', end);
      child.on('close', () => (clearTimeout(timer), end()));
    });
    child.stdin!.on('error', () => undefined);
    createInterface({ input: child.stdout! }).on('line', (line) => {
      try {
        const { type, response } = JSON.parse(line);
        if (type === 'control_response') waiting.get(response.request_id)?.(response.response);
      } catch {
        // not one of its answers
      }
    });
    const ask = (request: object) => new Promise<any>((resolve) => {
      const id = String(waiting.size);
      waiting.set(id, resolve);
      child.stdin!.write(`${JSON.stringify({ type: 'control_request', request_id: id, request })}\n`);
    });
    return Promise.race([what(ask), gone]).finally(() => stop(child));
  }

  // A one-word call on the cheapest model with a minimal system prompt and no tools: when the
  // limit is hit it is refused at once and costs nothing; otherwise a few hundred tokens.
  probe(): Promise<ProbeResult> {
    const { env, model } = this.setup();
    const args = [
      '-p', '--output-format', 'stream-json', '--verbose',
      '--model', model(specOf('claude').probeModel), '--max-turns', '1',
      '--mcp-config', noTools(), '--strict-mcp-config',
      '--system-prompt', 'Reply with the single word ok.',
      '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    ];
    return new Promise((resolve) => {
      const child = start(this.bin, args, { cwd: tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdin!.end('ok');
      let info: RateLimitInfo | undefined;
      let result: any = null;
      let stderr = '';
      child.stderr!.on('data', (d) => (stderr += d));
      createInterface({ input: child.stdout! }).on('line', (line) => {
        try {
          const ev = JSON.parse(line);
          if (ev.type === 'rate_limit_event') info = parseClaudeRateLimit(ev.rate_limit_info) ?? info;
          if (ev.type === 'result') result = ev;
        } catch {
          // not JSON
        }
      });
      const timer = setTimeout(() => stop(child), 120_000);
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve({ ok: false, error: e.message });
      });
      child.on('close', () => {
        clearTimeout(timer);
        const ok = Boolean(result) && !result.is_error && result.subtype === 'success' && info?.status !== 'rejected';
        const error = ok ? undefined : String(result?.result ?? stderr.slice(-500) ?? 'no result');
        resolve({ ok, error, info, resetAt: ok ? null : (claudeLimitResetAt(error ?? '') ?? info?.resetsAt ?? null) });
      });
    });
  }
  // Nothing but the question: no tools, no user settings, nothing kept on disk.
  ask(req: AskRequest): Promise<AskOutcome> {
    const { env, there, model } = this.setup();
    const args = [
      '-p', '--output-format', 'json', '--model', model(modelFor('claude', req.size)!), '--system-prompt', req.system, '--json-schema', JSON.stringify(req.schema),
      '--tools', '', '--strict-mcp-config', '--safe-mode', '--no-session-persistence',
      '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    ];
    return new Promise((resolve) => {
      const child = start(this.bin, args, { cwd: tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdin!.end(req.prompt);
      let [stdout, stderr] = ['', ''];
      child.stdout!.setEncoding('utf8').on('data', (d) => (stdout += d));
      child.stderr!.on('data', (d) => (stderr += d));
      const timer = setTimeout(() => stop(child), ASK_TIMEOUT_MS);
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve({ data: null, error: e.message, costUsd: 0 });
      });
      child.on('close', () => {
        clearTimeout(timer);
        let r: any = null;
        try {
          r = JSON.parse(stdout);
        } catch {
          // killed, or it never got as far as an answer
        }
        const data = r?.is_error ? null : (r?.structured_output ?? null);
        resolve({ data, error: data ? undefined : String(r?.result || stderr.slice(-500) || 'no answer'), costUsd: (!there && r?.total_cost_usd) || 0 });
      });
    });
  }
}
