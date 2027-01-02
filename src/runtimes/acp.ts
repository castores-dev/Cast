import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ASK_TIMEOUT_MS, inWords, objectIn } from './ask.ts';
import { FENCED } from './catalog.ts';
import { agentEnv } from './env.ts';
import { historyOf } from './history.ts';
import { NoProgram, programOf, which } from './program.ts';
import { homeEnv, makeHome } from './home.ts';
import { cacheEnv, settingsAround, toolsInHome } from './room.ts';
import { KEYCHAINS, SANDBOX_EXEC, seatbelt } from './seatbelt.ts';
import { skillsOfHome, type OwnSkill } from './own-skills.ts';
import { onWindows, start, stop } from './start.ts';
import type { Account, AskOutcome, AskRequest, Model, ProbeResult, RunOutcome, RunRequest, Runtime } from './types.ts';

// Drives any command line tool that speaks the Agent Client Protocol (https://agentclientprotocol.com, version 1):
// JSON-RPC, a message per line, over the standard input and output of the tool. One call = one one-shot agent, or
// one run of a standing one, whose session the tool keeps in its home directory until the next run.
//
// The protocol lets an agent ask before it does something, but does not make it: what a run may touch is up to
// the tool. So where a project holds its agents in, the whole tool runs inside a fence of ours (seatbelt.ts), which only
// macOS has; elsewhere such a project does without these tools. A project without limits needs no fence. Each account
// has a home directory of its own, and the user signs in there: the settings the user has for the same tool stay apart.

const DENIED = ['**/.env', '**/.env.*'];
const ONLY_MAC = 'This project lists the commands that its agents may run, and that works with this tool on macOS only';
const SIGNED_OUT = -32000; // the protocol's code for "sign in first"
const LIMITED = /usage.?limit|rate.?limit|too many requests|quota|out of credits|(no|insufficient|not enough).{0,20}credits|premium requests|\b(429|402)\b/i;
// What the user's shell may hold for other programs. An API key would also win over the subscription and be billed by use.
const NOT_FOR_IT = /(_KEY|_TOKEN|_SECRET|_PASSWORD|_CREDENTIALS)$|^XDG_/;
const START_MS = 30_000;
const LOAD_MS = 120_000; // a long session is told again from its beginning
const LEAVE_MS = 3000;
const NO_SESSION = [-32002, -32602]; // "not found", and "invalid params", of which the session is the only one that can have gone bad
const NO_SESSION_TEXT = /(session|conversation)\b.{0,80}(not found|not exist|unknown)|(no|unknown|invalid) (session|conversation)/i;
const IMAGES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const TEAM = 'team'; // next to the protocol's kinds of calls: one of the coordinator's tools

// free: nothing is refused; inside: nothing in the project is, and nothing outside of it is for the run; search: it is
// there to look something up
type May = { write: boolean; online: boolean; commands: boolean; standing?: boolean; free?: boolean; inside?: boolean; search?: boolean };
const NOTHING: May = { write: false, online: false, commands: false };
type Update = { sessionUpdate: string; [k: string]: any };

// The answer to "may I?". The fence holds whatever is said here; this keeps a run from wasting steps on what it
// cannot do, and is what keeps it off the web, where the tool itself has to be let through to its vendor. A call that
// says nothing about itself may go there, too: a standing agent, which reads the whole project, is refused those.
export function answerTo(kind: string, options: { optionId: string; kind: string }[], may: May): object {
  const no = !may.free && !may.inside && ((['edit', 'delete', 'move'].includes(kind) && !may.write) || (kind === 'fetch' && !may.online) || (kind === 'execute' && !may.commands) || (kind === 'other' && may.standing));
  const pick = (no ? ['reject_once', 'reject_always'] : ['allow_once', 'allow_always']).map((k) => options.find((o) => o.kind === k)).find(Boolean);
  return { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } };
}

// Which of the coordinator's tools a call is for, if any. The protocol has a field for the name of a tool, but few fill
// it in. The others name it in the title, each in its own way: mcp__coord__x, coord_x, coord-x, @coord/x, "Tool: coord/x",
// "x (coord MCP Server)", or x alone, some with an argument after it. A title can hold words of the model's as well: it
// counts only where the call is not said to be of some other kind, and only with the name of a tool the server really has.
export function teamTool(call: any, tools: ReadonlySet<string>): string | null {
  const text = call?.name ?? ((call?.kind ?? 'other') === 'other' ? call?.title : null);
  const [, tool] = /^@?(?:(?:tool|mcp|coord)(?:_+|\W+))*(\w+)(?: \(coord MCP Server\))?(?:: |$)/i.exec(String(text ?? '')) ?? [];
  return tool && tools.has(tool) ? tool : null;
}

// The end of what a command has printed and what it came back with, where the agent hands that on: that is where tests
// say how they went (test-runs.ts).
const MAX_PRINTED = 4000;
export function printedBy(call: any): { output: string; exit?: number } {
  const raw = call.rawOutput;
  const told = (Array.isArray(call.content) ? call.content : []).map((c: any) => c?.content?.text ?? '').filter(Boolean).join('\n');
  const own = typeof raw === 'string' ? raw : raw?.formatted_output ?? raw?.aggregated_output ?? raw?.output ?? raw?.stdout;
  const exit = [raw?.exit_code, raw?.exitCode, raw?.metadata?.exit].find((n) => typeof n === 'number');
  return { output: String(typeof own === 'string' && own ? own : told).slice(-MAX_PRINTED), ...(exit !== undefined && { exit }) };
}

type Team = { url: string; token: string };
async function toolsOf({ url, token }: Team): Promise<Set<string>> {
  const client = new Client({ name: 'castores', version: '0' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }), { timeout: START_MS });
    return new Set((await client.listTools(undefined, { timeout: START_MS })).tools.map((t) => t.name));
  } catch (e: any) {
    throw new Error(`the coordinator's tools do not answer: ${e?.message ?? e}`);
  } finally {
    await client.close();
  }
}

export class AcpError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
class SessionLost extends Error {}

// The two ends of one conversation with a tool.
class Line {
  private next = 0;
  private readonly waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private readonly child: ChildProcess;

  constructor(child: ChildProcess, on: { update: (u: Update) => void; permission: (params: any) => object }) {
    this.child = child;
    child.stdin!.on('error', () => undefined);
    createInterface({ input: child.stdout! }).on('line', (line) => {
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        return; // some print a greeting
      }
      if (m.method === 'session/update') on.update(m.params?.update ?? {});
      else if (m.method === 'session/request_permission' && m.id !== undefined) this.send({ id: m.id, result: on.permission(m.params ?? {}) });
      else if (m.method && m.id !== undefined) this.send({ id: m.id, error: { code: -32601, message: 'not offered' } });
      else if (!m.method && this.waiting.has(m.id)) {
        const { resolve, reject } = this.waiting.get(m.id)!;
        this.waiting.delete(m.id);
        if (m.error) reject(new AcpError(m.error.code, [m.error.message, typeof m.error.data === 'string' ? m.error.data : m.error.data && JSON.stringify(m.error.data)].filter(Boolean).join(': ')));
        else resolve(m.result ?? {});
      }
    });
  }
  private send(m: object): void {
    if (this.child.stdin!.writable) this.child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  }
  tell(method: string, params: object): void {
    this.send({ method, params });
  }
  ask(method: string, params: object, ms = 0): Promise<any> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = ms ? setTimeout(() => (this.waiting.delete(id), reject(new Error(`no answer to ${method} within ${ms / 1000} seconds`))), ms) : undefined;
      const done = <T>(f: (v: T) => void) => (v: T) => (clearTimeout(timer), f(v));
      this.waiting.set(id, { resolve: done(resolve), reject: done(reject) });
      this.send({ id, method, params });
    });
  }
  hangUp(why: string): void {
    for (const { reject } of this.waiting.values()) reject(new Error(why));
    this.waiting.clear();
  }
}

// What the fence means for the work, so that no step is wasted on finding out.
const ABOUT = ({ write, online, commands, standing, free, inside }: May) =>
  [
    ...(free
      ? ['You work without a sandbox, with the rights of the user: you can read and change files, run commands and go online.', 'What you change in the workspace you commit to the branch that is checked out, and to no other.']
      : inside
      ? ['You can read and change the files of the workspace, run any command and go online. Leave everything outside the workspace alone, but for temporary files, which go to $TMPDIR.', 'What you change you commit to the branch that is checked out, and to no other.']
      : [
          'You work in a sandbox. Nothing outside the workspace can be read; temporary files go to $TMPDIR.',
          write ? 'You can commit to the branch that is checked out, and to no other.' : 'The workspace is read-only.',
          online ? 'You may search and read the web, and do nothing else.' : 'You have no network, local servers included, and must not use web tools.',
          commands ? '' : 'You cannot run commands.',
        ]),
    standing
      ? 'What you do reach are the tools of the MCP server "coord". Nobody can answer you in here: ask and report through them.'
      : 'Nobody can answer questions: decide yourself and say so in the result.',
  ].filter(Boolean).join(' ');

type Job = {
  cwd: string | null; may: May; signal: AbortSignal; env?: Record<string, string>; room?: RunRequest['room']; addDirs?: string[]; denied?: string[]; log?: (o: object) => void; pictures?: string;
  team?: Team; // where a standing agent has the coordinator's tools
  resume?: string | null; // its session
  images?: string[];
};
// What the tool says of itself in its first answer. `again`: how it goes on with a session, best without telling it all again.
type Can = { again: 'session/resume' | 'session/load' | null; http: boolean; sees: boolean };
type Talk = { line: Line; can: Can; cwd: string; session?: any; heard: Heard; scratch: string };

const canOf = ({ agentCapabilities: a }: any): Can => ({
  again: a?.sessionCapabilities?.resume ? 'session/resume' : a?.loadSession ? 'session/load' : null,
  http: Boolean(a?.mcpCapabilities?.http),
  sees: Boolean(a?.promptCapabilities?.image),
});

// What came in during a turn, put together.
class Heard {
  private readonly kinds = new Map<string, string>(); // tool call → its kind
  private readonly job: Job;
  private text = '';
  private message: string | undefined;
  readonly pictures: string[] = [];
  final = ''; // the last message
  online = false; // it has looked something up
  strayed = false; // … although it may not
  used = 0; // the largest context it reported
  room: number | undefined; // and how much fits into it
  tools: ReadonlySet<string> = new Set(); // the coordinator's
  private total: number | undefined; // what the session has cost
  private before: number | undefined = 0; // … up to this run
  private earlier = false; // it is telling of earlier runs

  constructor(job: Job) {
    this.job = job;
  }
  // From here to begin() everything belongs to the runs before this one.
  recall(): void {
    [this.earlier, this.before] = [true, undefined];
  }
  begin(): void {
    this.earlier = false;
  }
  get cost(): number | undefined {
    if (this.total === undefined || this.before === undefined) return undefined;
    return this.total < this.before ? this.total : this.total - this.before; // some count anew with every start
  }
  // chunks of a message are logged as one
  flush(): void {
    if (this.text.trim()) {
      this.final = this.text;
      this.job.log?.({ type: 'acp', sessionUpdate: 'agent_message', text: this.text });
    }
    this.text = '';
  }
  private keep(ext: string, write: (file: string) => void): void {
    if (!this.job.pictures) return;
    mkdirSync(this.job.pictures, { recursive: true });
    const file = join(this.job.pictures, `${this.pictures.length + 1}${ext}`);
    write(file);
    this.pictures.push(file);
  }
  private picture(block: any): void {
    if (block?.type !== 'image' || typeof block.data !== 'string') return;
    this.keep(/jpe?g/.test(block.mimeType) ? '.jpg' : /webp/.test(block.mimeType) ? '.webp' : '.png', (file) => writeFileSync(file, Buffer.from(block.data, 'base64')));
  }
  // pictures that a tool has put into a file rather than into its answer
  collect(dir: string): void {
    const files = readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && /\.(png|jpe?g|webp)$/i.test(f.name));
    for (const f of files) this.keep(extname(f.name).toLowerCase(), (file) => copyFileSync(join(dir, f.name), file));
  }
  kindOf(call: any): string {
    const known = this.kinds.get(call?.toolCallId);
    if (known === TEAM || teamTool(call, this.tools)) return TEAM;
    // some ask with less than they have said of the call before
    const kind = (this.job.team && call?.kind === 'other' ? known : undefined) ?? call?.kind ?? known ?? 'other';
    // a tool that is not said to go online, but is given an address
    return kind === 'other' && /^https?:/.test(String(call?.rawInput?.url ?? '')) ? 'fetch' : kind;
  }
  take(u: Update): void {
    if (this.earlier) {
      if (u.sessionUpdate === 'usage_update' && u.cost?.currency === 'USD') this.before = u.cost.amount;
      return;
    }
    if (u.sessionUpdate === 'agent_message_chunk') {
      if (u.messageId && this.message && u.messageId !== this.message) this.flush();
      this.message = u.messageId ?? this.message;
      if (u.content?.type === 'text') this.text += u.content.text;
      this.picture(u.content);
      return;
    }
    if (u.sessionUpdate === 'agent_thought_chunk') return;
    this.flush();
    if (u.sessionUpdate === 'usage_update') {
      this.used = Math.max(this.used, u.used ?? 0);
      if (u.size > 0) this.room = u.size;
      if (u.cost?.currency === 'USD') this.total = u.cost.amount;
      return;
    }
    if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
      const kind = this.kindOf(u);
      this.kinds.set(u.toolCallId, kind);
      if (u.status === 'completed') {
        // a run that may go online has nothing else to look at
        if (this.job.may.online) this.online ||= ['fetch', 'search', 'other'].includes(kind);
        else this.strayed ||= kind === 'fetch';
      }
      for (const c of u.content ?? []) this.picture(c.content);
      const { content: _c, rawOutput: _o, ...short } = u; // what a tool returned can be megabytes
      const tool = teamTool(u, this.tools);
      const ended = kind === 'execute' && ['completed', 'failed'].includes(u.status) && printedBy(u);
      this.job.log?.({ type: 'acp', ...short, ...(tool && { title: tool }), kind, ...ended });
      return;
    }
    if (u.sessionUpdate === 'plan') this.job.log?.({ type: 'acp', ...u });
  }
}

export class AcpRuntime implements Runtime {
  private readonly command: readonly string[];
  private readonly home: string;
  private readonly env: Record<string, string>;

  constructor(command: readonly string[], home: string, env: Record<string, string> = {}) {
    this.command = command;
    this.home = home;
    this.env = env;
  }

  // Starts the tool in its fence, and leaves nothing behind but the account's home directory.
  private async open<T>(job: Job, what: (t: Talk) => Promise<T>): Promise<T> {
    const fenced = !job.may.free && (FENCED || (job.cwd !== null && !job.may.inside));
    if (fenced && !FENCED) throw new Error(ONLY_MAC);
    // two directories: what a run may write to, and the program it runs on, which it may not
    const [scratch, own] = ['castores-run-', 'castores-cli-'].map((n) => realpathSync(mkdtempSync(join(tmpdir(), n))));
    let child: ChildProcess | undefined;
    const kill = () => {
      if (onWindows) return void (child && stop(child));
      try {
        process.kill(-child!.pid!, 'SIGTERM'); // with everything it has started
      } catch {
        // gone already
      }
    };
    try {
      const cwd = realpathSync(job.cwd ?? scratch);
      makeHome(this.home);
      const program = fenced ? await this.held(job, cwd, scratch, own) : [this.command[0]];
      const clean = Object.fromEntries(Object.entries(agentEnv()).filter(([k]) => !NOT_FOR_IT.test(k)));
      const ofGit = [process.env.GIT_CONFIG_GLOBAL, join(homedir(), '.gitconfig')].find((f) => f && existsSync(f)); // the home directory is another one
      const env: NodeJS.ProcessEnv = {
        ...clean, ...(fenced && job.room && cacheEnv(job.room.cache)), ...job.env, ...this.env, ...homeEnv(this.home), TMPDIR: scratch, ...(onWindows && { TEMP: scratch, TMP: scratch }),
        // git and npm give up on a config they may not read
        ...(fenced ? { GIT_CONFIG_GLOBAL: '/dev/null', NPM_CONFIG_USERCONFIG: '/dev/null', ...(!job.room && { npm_config_cache: join(scratch, 'npm') }) } : ofGit && { GIT_CONFIG_GLOBAL: ofGit }),
      };
      // the coordinator's tools, and the token for them, are not for a proxy
      if (job.team) env.NO_PROXY = env.no_proxy = [env.NO_PROXY ?? env.no_proxy, new URL(job.team.url).hostname].filter(Boolean).join(',');
      child = start(program[0], [...program.slice(1), ...this.command.slice(1)], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: !onWindows });
      const heard = new Heard(job);
      const line: Line = new Line(child, {
        update: (u) => {
          heard.take(u);
          if (heard.strayed && talk?.session) line.tell('session/cancel', { sessionId: talk.session.sessionId });
        },
        permission: (p) => {
          const kind = heard.kindOf(p.toolCall);
          const answer = answerTo(kind, p.options ?? [], job.may);
          job.log?.({ type: 'acp', sessionUpdate: 'permission', kind, title: p.toolCall?.title, answer });
          return answer;
        },
      });
      let talk: Talk | undefined;
      let stderr = '';
      child.stderr!.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
      child.on('error', (e) => line.hangUp(`cannot start ${this.command[0]}: ${e.message}`));
      child.on('close', (code) => line.hangUp(`${this.command[0]} ended (${code}): ${stderr.trim().slice(-1500)}`));
      job.signal.addEventListener('abort', kill, { once: true });
      if (job.signal.aborted) throw new Error('killed');
      const hello = await line.ask('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'castores', title: 'Cast', version: '0' } }, START_MS);
      if (hello.protocolVersion !== 1) throw new Error(`${this.command[0]} speaks version ${hello.protocolVersion} of the protocol, not 1`);
      talk = { line, can: canOf(hello), cwd, heard, scratch };
      return await what(talk);
    } finally {
      job.signal.removeEventListener('abort', kill);
      if (job.team && child?.pid && child.exitCode === null && child.signalCode === null) {
        // it may still be writing down the session
        child.stdin!.end();
        await once(child, 'exit', { signal: AbortSignal.timeout(LEAVE_MS) }).catch(() => undefined);
      }
      if (child?.pid) kill();
      for (const dir of [scratch, own]) {
        try {
          rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); // something it started may still be writing
        } catch (e: any) {
          console.error(`[acp] ${dir} stays behind:`, e?.message ?? e);
        }
      }
    }
  }

  // What starts the tool inside its fence.
  private async held(job: Job, cwd: string, scratch: string, own: string): Promise<string[]> {
    const program = programOf(this.command[0], own);
    if (program.pack && `${program.pack}/`.startsWith(`${cwd}/`)) throw new NoProgram(`${this.command[0]} lies in the project itself, where a run could change it`, true);
    if (job.room) mkdirSync(job.room.cache, { recursive: true });
    const fence = seatbelt({
      bin: program.bin, pack: program.pack, cwd, write: job.may.write, online: job.may.inside, cache: job.room?.cache, git: job.cwd ? await historyOf(cwd) : null, scratch,
      own: { read: [this.home, ...KEYCHAINS], write: [this.home] },
      readable: [...program.readable, ...(job.cwd ? settingsAround(cwd) : []), ...(job.addDirs ?? []), ...(job.room ? [...job.room.read, ...toolsInHome()] : [])], denied: job.denied ?? DENIED, port: job.team ? Number(new URL(job.team.url).port) : null,
    });
    return [SANDBOX_EXEC, '-p', fence, program.bin, ...program.args];
  }

  private async enter(talk: Talk, { team, resume }: Job): Promise<void> {
    const { line, can, cwd, heard } = talk;
    if (team) {
      if (!can.http || !can.again) throw new Error(`${this.command[0]} cannot carry an agent of the team: it ${can.http ? 'does not go on with a session' : 'takes no tools over HTTP'}`);
      heard.tools = await toolsOf(team);
    }
    const mcpServers = team ? [{ type: 'http', name: 'coord', url: team.url, headers: [{ name: 'Authorization', value: `Bearer ${team.token}` }] }] : [];
    if (!resume) {
      talk.session = await line.ask('session/new', { cwd, mcpServers }, START_MS);
      return;
    }
    heard.recall();
    const loaded = await line.ask(can.again!, { sessionId: resume, cwd, mcpServers }, LOAD_MS).catch((e) => {
      throw e instanceof AcpError && (NO_SESSION.includes(e.code) || NO_SESSION_TEXT.test(e.message)) ? new SessionLost(e.message) : e;
    });
    talk.session = { ...loaded, sessionId: resume };
  }

  // The model and the effort are choices the tool offers by its own names, if it offers any.
  private async choose({ line, session }: Talk, category: string, value: string | null | undefined): Promise<void> {
    const option = value && session.configOptions?.find((o: any) => o.category === category && o.type === 'select');
    const offered = option && option.options.flatMap((o: any) => o.options ?? [o]).some((o: any) => o.value === value);
    if (offered) await line.ask('session/set_config_option', { sessionId: session.sessionId, configId: option.id, value }, START_MS);
  }

  private async turn(job: Job, prompt: string, model?: string | null, effort?: string | null): Promise<RunOutcome> {
    const out: RunOutcome = { sessionId: job.resume ?? null, resultText: null, isError: false };
    let begun = false;
    try {
      await this.open(job, async (talk) => {
        await this.enter(talk, job);
        begun = true;
        if (job.team) out.sessionId = talk.session.sessionId;
        await this.choose(talk, 'model', model);
        await this.choose(talk, 'thought_level', effort);
        const { heard, line, can, session, scratch } = talk;
        const images = (can.sees ? (job.images ?? []) : []).filter((f) => IMAGES[extname(f).toLowerCase()] && existsSync(f));
        const blocks = images.map((f) => ({ type: 'image', mimeType: IMAGES[extname(f).toLowerCase()], data: readFileSync(f, 'base64') }));
        heard.begin();
        const { stopReason } = await line.ask('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: prompt }, ...blocks] }).finally(() => heard.flush());
        heard.collect(scratch);
        Object.assign(out, { resultText: heard.final || null, pictures: heard.pictures, contextTokens: heard.used || undefined, contextWindow: heard.room, costUsd: heard.cost });
        if (heard.strayed) Object.assign(out, { isError: true, error: 'stopped: it went online in a task that may not' });
        else if (stopReason === 'max_turn_requests' || stopReason === 'max_tokens') out.hitTurnLimit = true;
        else if (stopReason !== 'end_turn') Object.assign(out, { isError: true, error: `it ended with "${stopReason}"` });
        else if (job.may.search && !heard.online) out.cannot = true;
      });
    } catch (e: any) {
      Object.assign(out, { isError: true, error: String(e?.message ?? e), signedOut: e instanceof AcpError && e.code === SIGNED_OUT });
      if (e instanceof SessionLost) out.sessionLost = true;
      out.limited = !out.signedOut && !out.sessionLost && LIMITED.test(out.error!);
      out.unstarted = !begun && !out.signedOut && !out.sessionLost && !out.limited && !job.signal.aborted;
    }
    if (job.signal.aborted) Object.assign(out, { isError: true, error: 'killed (timeout or pause)', limited: false, signedOut: false });
    return out;
  }

  async run(req: RunRequest): Promise<RunOutcome> {
    const log = createWriteStream(req.logPath, { flags: 'a' });
    const free = req.access === 'full';
    const search = req.kind === 'search';
    const inside = req.access === 'project' && !search;
    const team = req.token && req.toolsUrl ? { url: req.toolsUrl, token: req.token } : undefined;
    const resume = team && req.sessionId;
    const may = { write: free || (req.permissionMode === 'acceptEdits' && !search), online: free || inside || search, commands: free || !search, standing: Boolean(team), free, inside, search };
    // no "append to system prompt": the project's rules and the role instructions lead the first prompt of a session
    const rules = ['AGENTS.md', 'CLAUDE.md'].map((f) => join(req.cwd, f)).find(existsSync);
    const lead = resume ? [] : [rules && readFileSync(rules, 'utf8').trim(), ABOUT(may), readFileSync(req.roleFile, 'utf8')];
    // the protocol has no switch for a skill
    const without = req.skillsOff?.length ? `这个项目不用下面这些自带的 skill，不要读，也不要照着做：${req.skillsOff.join('、')}` : '';
    const prompt = [...lead, without, req.prompt].filter(Boolean).join('\n\n---\n\n');
    const out = await this.turn(
      { cwd: req.cwd, may, team, resume, images: req.images, signal: req.signal, env: req.env, room: inside ? req.room : undefined, addDirs: req.addDirs, denied: req.deniedPaths, log: (o) => log.write(JSON.stringify({ at: new Date().toISOString(), ...o }) + '\n'), pictures: `${req.logPath}.pictures` },
      prompt, req.model, req.effort,
    );
    if (out.error) log.write(JSON.stringify({ type: 'error', message: out.error }) + '\n');
    await new Promise<void>((done) => log.end(() => done())); // whoever reads it next finds all of it
    return out;
  }

  skills(): Promise<OwnSkill[]> {
    return skillsOfHome(this.home);
  }

  // What a new session has to choose from, and what stands there when nobody chooses.
  async models(): Promise<Model[]> {
    const job = { cwd: null, may: NOTHING, signal: AbortSignal.timeout(2 * START_MS) };
    return this.open(job, async (talk) => {
      await this.enter(talk, job);
      const select = (category: string) => talk.session.configOptions?.find((o: any) => o.category === category && o.type === 'select');
      const model = select('model');
      const effort = select('thought_level')?.currentValue ?? null;
      return (model?.options ?? []).flatMap((o: any) => o.options ?? [o]).map((o: any) => ({ id: String(o.value), is: String(o.value), label: String(o.name ?? o.value), effort, usual: o.value === model.currentValue }));
    });
  }

  // Some tools do not start inside the fence; a project without limits can use them all the same.
  async account(): Promise<Account> {
    if (!FENCED) return { ...(await this.look(NOTHING)), held: { trouble: ONLY_MAC, listed: true } };
    const held = await this.look(NOTHING);
    if (!held.trouble) return held;
    const free = await this.look({ ...NOTHING, free: true });
    return free.trouble ? held : { ...free, held: { trouble: held.trouble } };
  }

  // Opening a session calls no model: a tool that nobody is signed in to refuses it.
  private async look(may: May): Promise<Account> {
    if (!which(this.command[0])) return { installed: false, loggedIn: false, plan: null };
    let said: Pick<Account, 'standing' | 'sees'> = {}; // it says so before it looks who is signed in
    try {
      const job = { cwd: null, may, signal: AbortSignal.timeout(2 * START_MS) };
      await this.open(job, async (talk) => {
        said = { standing: talk.can.http && talk.can.again !== null, sees: talk.can.sees };
        await this.enter(talk, job);
      });
      return { installed: true, loggedIn: true, plan: null, ...said };
    } catch (e: any) {
      if (e instanceof NoProgram && !e.installed) return { installed: false, loggedIn: false, plan: null };
      const signedOut = e instanceof AcpError && e.code === SIGNED_OUT;
      return { installed: true, loggedIn: false, plan: null, ...said, ...(signedOut ? {} : { trouble: String(e?.message ?? e).slice(0, 300) }) };
    }
  }

  async probe(): Promise<ProbeResult> {
    const out = await this.turn({ cwd: null, may: NOTHING, signal: AbortSignal.timeout(120_000) }, 'Reply with the single word ok.');
    const ok = Boolean(out.resultText) && !out.isError;
    return { ok, error: ok ? undefined : (out.error ?? 'no reply') };
  }

  // On the model that the tool takes by itself: what the others of its vendor are good for, it does not say.
  async ask(req: AskRequest): Promise<AskOutcome> {
    const out = await this.turn({ cwd: null, may: NOTHING, signal: AbortSignal.timeout(ASK_TIMEOUT_MS) }, inWords(req));
    const data = out.isError ? null : objectIn(out.resultText);
    return { data, error: data ? undefined : out.error || `no answer: ${(out.resultText ?? '').slice(0, 300)}`, costUsd: out.costUsd ?? 0 };
  }
}
